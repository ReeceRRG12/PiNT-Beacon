"""Bound, cancellable client from PiNT Flow 0.6.7 transport (ReeceRRG12, MIT).

Use the packaged Flow 0.4 channel for framing and reads. The AV protocol also
requires short writes and interruptible bound pairing. No listener in Beacon.
"""
import errno
import hashlib
import json
import secrets
import select
import socket
import ssl
from time import monotonic

from flow.network import validate_bind
from flow.safety import require_live
from flow.transport import Channel as BaseChannel


class Channel(BaseChannel):
    def send(self, message: dict, *, timeout=.25):
        if not isinstance(message, dict):
            raise ValueError("Expected an object")
        try:
            data = json.dumps(
                message, allow_nan=False, ensure_ascii=False, separators=(",", ":")
            ).encode()
        except (TypeError, ValueError, RecursionError):
            raise ValueError("Invalid control message") from None
        if len(data) > 16384:
            raise ValueError("Control message too large")
        with self._write:
            deadline = monotonic() + timeout
            view = memoryview(len(data).to_bytes(4, "big") + data)
            try:
                while view:
                    size = self._transfer(deadline, view)
                    if not size:
                        raise ConnectionError("Control channel closed")
                    view = view[size:]
            except OSError:
                self.close()
                raise


def _check_pairing(cancel, deadline):
    if cancel.is_set():
        raise ValueError("Pairing cancelled.")
    if monotonic() >= deadline:
        raise TimeoutError("Pairing timed out.")


def _wait_socket(sock, writing, cancel, deadline):
    while True:
        _check_pairing(cancel, deadline)
        read, write, errors = select.select(
            [] if writing else [sock], [sock] if writing else [], [sock], 0.025
        )
        if read or write or errors:
            return


def _bound_connect(sock, source, address, cancel, deadline):
    """One non-blocking IPv4 attempt, cancellable even before TLS starts."""
    _check_pairing(cancel, deadline)
    sock.setblocking(False)
    sock.bind((validate_bind(source), 0))
    code = sock.connect_ex(address)
    if code in (errno.EINPROGRESS, errno.EWOULDBLOCK, errno.EALREADY):
        _wait_socket(sock, True, cancel, deadline)
        code = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
    if code:
        raise OSError(code, "Connection failed")
    if sock.getsockname()[0] != source:
        raise ValueError("The control connection left the approved address.")


def _handshake(sock, cancel, deadline):
    while True:
        _check_pairing(cancel, deadline)
        try:
            sock.do_handshake()
            return
        except ssl.SSLWantReadError:
            _wait_socket(sock, False, cancel, deadline)
        except ssl.SSLWantWriteError:
            _wait_socket(sock, True, cancel, deadline)


def join(link, invitation, cancel):
    require_live()
    pin, token = invitation.split(".")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    # As in Flow, the private invitation pins this session's ephemeral certificate.
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    deadline = monotonic() + 5
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        _bound_connect(sock, link.local_ip, (link.peer_ip, link.control_port), cancel, deadline)
        sock = context.wrap_socket(sock, do_handshake_on_connect=False)
        _handshake(sock, cancel, deadline)
        digest = hashlib.sha256(sock.getpeercert(binary_form=True)).hexdigest()
        if not secrets.compare_digest(pin, digest):
            raise ValueError("The AV invitation does not match this peer.")
        sock.setblocking(False)
        channel = Channel(sock)
        _check_pairing(cancel, deadline)
        channel.send({"ticket": token}, timeout=.25)
        while True:
            _check_pairing(cancel, deadline)
            try:
                if channel.receive(.025, limit=256) != {"paired": True}:
                    raise ValueError("The AV peer refused the invitation.")
                return channel
            except TimeoutError:
                continue
    except BaseException:
        sock.close()
        raise
