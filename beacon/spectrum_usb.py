"""One explicitly selected ESP USB Serial/JTAG port, with a bounded reader."""
from collections import deque
from contextlib import contextmanager
import secrets
import sys
import threading
import time

from . import spectrum_device as device, spectrum_protocol as protocol

if sys.platform == "darwin":
    from Foundation import NSActivityUserInitiatedAllowingIdleSystemSleep, NSProcessInfo


def ports():
    try:
        from serial.tools import list_ports
    except ImportError as exc:
        raise RuntimeError("Install pySerial 3.5 in this environment for USB capture.") from exc
    # Several chips share this ID. Never open any port during enumeration.
    return {p.device: str(p.serial_number or "") for p in list_ports.comports()
            if (p.vid, p.pid) == (0x303A, 0x1001)}


def open_port(path):
    import serial
    windows = sys.platform == "win32"
    port = serial.Serial(port=None, baudrate=2000000, timeout=.08, write_timeout=.5,
                         exclusive=None if windows else True)
    try:
        if windows:
            port.dtr = port.rts = False
        port.port = path
        port.open()
        if not windows:
            # macOS raises both lines on open. The chip resets if DTR falls while
            # RTS is high, and pySerial lowers DTR first when told before opening.
            port.rts = False
            port.dtr = False
        return port
    except OSError as exc:
        port.close()
        raise RuntimeError("Cannot open this USB receiver. Check permissions, cable and other serial clients.") from exc


@contextmanager
def _awake():
    """Stop macOS slowing Beacon down about 30 s after its window is covered."""
    if sys.platform != "darwin":
        yield
        return
    process = NSProcessInfo.processInfo()
    activity = process.beginActivityWithOptions_reason_(
        NSActivityUserInitiatedAllowingIdleSystemSleep, "USB spectrum capture")
    try:
        yield
    finally:
        process.endActivity_(activity)


class Receiver:
    def __init__(self, enumerate_ports=ports, opener=open_port, timeout=3):
        self._enumerate = enumerate_ports
        self._open = opener
        self._timeout = timeout
        self._control = threading.RLock()
        self._data = threading.Lock()
        self._choices = {}
        self._port = self._worker = self._ticket = None
        self._cancel = threading.Event()
        self._closing = self._abandoned = False

    def choices(self):
        with self._control:
            self._choices = {secrets.token_hex(12): pair for pair in self._enumerate().items()}
            return [{"key": k, "label": path + (" · " + serial if serial else "")}
                    for k, (path, serial) in self._choices.items()]

    def connect(self, key):
        with self._control:
            if self._abandoned:
                # Stop gave up waiting for this one, so the page no longer has its ticket.
                if self._worker.is_alive():
                    raise RuntimeError("USB still closing. Wait before reconnecting.")
                self._worker = self._port = self._ticket = None
                self._abandoned = False
            if self._closing or self._port or self._ticket:
                raise RuntimeError("Disconnect the previous session first.")
            if key not in self._choices:
                raise ValueError("Select an ESP USB receiver from the current list.")
            path, serial = self._choices.pop(key)
            if self._enumerate().get(path) != serial:
                raise RuntimeError("Receiver missing or changed. Refresh the port list.")
            port = self._open(path)
            try:
                self._identity = device.identify(port)
            except Exception:
                port.close()
                raise
            self._port = port
            self._receiver = "C5-" + (serial[:80] or "session-" + secrets.token_hex(8))
            self._ticket = secrets.token_hex(16)
            self._queue = deque()
            self._worker = None
            self._error = ""
            self._cancel = threading.Event()
            return dict(self._identity, ticket=self._ticket, receiver=self._receiver)

    def _check(self, ticket):
        if not ticket or ticket != self._ticket:
            raise ValueError("Stale USB session. Reconnect the selected receiver.")

    def start(self, ticket, channel, bins, gain):
        with self._control:
            self._check(ticket)
            if self._worker or self._closing:
                raise RuntimeError("Receiver already started or closing.")
            try:
                config = protocol.configuration(channel, bins, gain)
                self._decoder = protocol.Decoder(self._receiver, config)
                device.start(self._port, self._identity, channel, bins, gain)
                self._worker = threading.Thread(target=self._receive, daemon=True, name="Beacon spectrum")
                self._worker.start()
                return config
            except Exception:
                # A failed start may have left a stream in progress.
                self._port.close()
                self._ticket = self._port = self._worker = None
                raise

    def _stream_error(self, message):
        # A failed stop or release must not hide an earlier loss of samples.
        with self._data:
            self._error = f"{self._error} {message}" if self._error else message

    @_awake()
    def _receive(self):
        port, decoder = self._port, self._decoder
        deadline = time.monotonic() + self._timeout
        stopping = False
        try:
            while decoder.end is None:
                if self._cancel.is_set() and not stopping:
                    stopping = True
                    port.write(b"\n")
                    deadline = time.monotonic() + 1.5
                if time.monotonic() > deadline:
                    raise TimeoutError("No valid USB data or end record. Reconnect before capturing again.")
                data = port.read(min(16384, max(1, port.in_waiting)))
                events = decoder.feed(data) if data else []
                if events:
                    if not stopping:
                        deadline = time.monotonic() + self._timeout
                    with self._data:
                        # Bound the queue even if the window is suspended. Refuse
                        # to discard old evidence and label the interrupted tail.
                        # It holds about 5 s from a real board, for when the computer is busy.
                        capacity = min(16384, 4194304 // events[0]["config"]["bins"])
                        if len(self._queue) + len(events) > capacity:
                            self._error = "Capture interrupted. Reader queue full. Tail samples lost."
                            self._cancel.set()
                        elif not self._error:
                            self._queue.extend(events)
            if decoder.end[0] or not stopping:
                self._stream_error(f"Unexpected spectrum end (status {decoder.end[0]}).")
            device.release(port)
        except Exception as exc:
            self._stream_error(f"Receiver disconnected or stream interrupted. {exc}")
        finally:
            port.close()

    def _drain(self):
        # Hand over everything waiting. A covered or minimised window reads only a few
        # times a second, so a row limit on each read would let the queue fill.
        with self._data:
            events = list(self._queue)
            self._queue.clear()
            return dict(events=events, error=self._error, invalid=self._decoder.errors,
                        ended=not self._worker.is_alive())

    def read(self, ticket):
        with self._control:
            self._check(ticket)
            if not self._worker:
                raise RuntimeError("Start capture first.")
            return self._drain()

    def stop(self, ticket):
        with self._control:
            self._check(ticket)
            if self._worker:
                self._cancel.set()
                self._worker.join(3)
                if self._worker.is_alive():
                    self._port.close()
                    self._worker.join(1)
                    if self._worker.is_alive():
                        self._abandoned = True
                        raise RuntimeError("USB still closing. Wait before reconnecting.")
                result = self._drain()
            else:
                try:
                    device.release(self._port)
                except (OSError, ValueError):
                    pass
                finally:
                    self._port.close()
                result = dict(events=[], ended=True, error="", invalid=0)
            self._worker = self._port = self._ticket = None
            self._abandoned = False
            return result

    def cancel(self):
        """Ask a running capture to end, without waiting for it."""
        self._cancel.set()

    def shutdown(self):
        with self._control:
            self._closing = True
            if self._ticket:
                self.stop(self._ticket)
