"""Offline DNS-SD fixtures. No multicast, hostname lookup or test connection."""
import asyncio
from ipaddress import IPv4Address
import os
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from beacon import flow_discovery as discovery


SERVICE = "_pint-flow._tcp.local."
SOURCE, OTHER, SERVER = "192.0.2.50", "192.0.2.49", "192.0.2.51"
LOCAL = {SOURCE, OTHER}
SPEED = {b"txtvers": b"1", b"version": b"0.5", b"mode": b"speed", b"wire": b"2", b"seconds": b"10"}
LIMITED = {**SPEED, b"mode": b"limited", b"wire": b"1", b"seconds": b"2", b"max_bps": b"2500000"}
STATE = SimpleNamespace(Added=object(), Updated=object(), Removed=object())


def info(address=SERVER, port=5202, txt=SPEED):
    return SimpleNamespace(addresses=[IPv4Address(address).packed], port=port, properties=txt)


class FlowDiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.cancel = threading.Event()
        self.enterContext(patch.dict(os.environ, PINT_FLOW_OFFLINE="0"))
        self.enterContext(patch.object(self.cancel, "wait", return_value=False))
        self.mdns = MagicMock()
        self.mdns.__aenter__.return_value = self.mdns
        self.mdns.zeroconf.async_wait_for_start = AsyncMock()
        self.mdns.async_get_service_info = AsyncMock()
        self.browser = MagicMock()
        self.api = SimpleNamespace(AsyncZeroconf=MagicMock(return_value=self.mdns),
                                   AsyncServiceBrowser=MagicMock(return_value=self.browser))
        self.enterContext(patch.dict(sys.modules, {
            "zeroconf": SimpleNamespace(IPVersion=SimpleNamespace(V4Only=4), Error=RuntimeError,
                                       ServiceStateChange=STATE),
            "zeroconf.asyncio": self.api,
        }))
        for name in ("socket.getaddrinfo", "socket.create_connection", "beacon.flow_native.run"):
            blocked = self.enterContext(patch(name, side_effect=AssertionError(name)))
            self.addCleanup(blocked.assert_not_called)

    async def announce(self, label, state=STATE.Added, service=SERVICE):
        callback, = self.api.AsyncServiceBrowser.call_args.kwargs["handlers"]
        callback(zeroconf=self.mdns.zeroconf, service_type=service, name=label + "." + service,
                 state_change=state)
        await asyncio.sleep(0)  # Run the pending resolver before the next browser event.

    def scan(self):
        return discovery.browse(SOURCE, LOCAL, self.cancel)

    def test_only_compatible_native_tests_on_remote_lab_addresses(self):
        for host in (SOURCE, OTHER, "127.0.0.1", "0.0.0.0", "224.0.0.251", "8.8.8.8"):
            self.assertIsNone(discovery._server(info(host), LOCAL))
        for port in (0, 5201, 65536, True, None):
            self.assertIsNone(discovery._server(info(port=port), LOCAL))
        for txt in ({}, {**SPEED, b"txtvers": b"2"}, {**SPEED, b"wire": b"1"},
                    {**SPEED, b"mode": b"iperf3"}, {**SPEED, b"seconds": b"2"},
                    {**SPEED, b"max_bps": b"1000000"}, {**LIMITED, b"wire": b"2"},
                    {**LIMITED, b"seconds": b"1"}, {**LIMITED, b"seconds": b"11"}):
            self.assertIsNone(discovery._server(info(txt=txt), LOCAL))
        for cap in (None, b"999999", b"+2000000", b"100000001", b"1e7", b"9" * 255):
            self.assertIsNone(discovery._server(info(txt={**LIMITED, b"max_bps": cap}), LOCAL))
        record = info()
        record.addresses += info(OTHER).addresses
        self.assertIsNone(discovery._server(record, LOCAL))
        record.addresses.clear()
        self.assertIsNone(discovery._server(record, LOCAL))
        limit = {**LIMITED, b"seconds": b"10", b"max_bps": b"100000000"}
        self.assertEqual(discovery._server(info(txt=limit), LOCAL)["maxMbps"], 100)

    def test_one_interface_and_type_with_updates_withdrawals_and_duplicates(self):
        async def events():
            await self.announce("Skip", service="_other._tcp.local.")
            await self.announce("Gone")
            await self.announce("gone", STATE.Removed)
            await self.announce("Gone", STATE.Updated)
            await self.announce("Changed")
            await self.announce("Changed", STATE.Updated)
            for name in ("Duplicate", "Speed", "Conflict", "Conflict2", "Missing", "Malformed"):
                await self.announce(name)

        self.browser.__aenter__.side_effect = events
        self.mdns.async_get_service_info.side_effect = [
            info(port=6000), info(port=6100), info(port=6200, txt=LIMITED), info(port=6200, txt=LIMITED),
            info(txt={**SPEED, b"unknown": b"private"}), info(port=6300), info(port=6300, txt=LIMITED),
            None, ValueError("private")]
        self.assertEqual(self.scan(), [
            dict(address=SERVER, port=5202, mode="speed", maxMbps=None),
            dict(address=SERVER, port=6200, mode="limited", maxMbps=2)])
        self.api.AsyncZeroconf.assert_called_once_with(interfaces=[SOURCE], ip_version=4)
        self.assertEqual(self.api.AsyncServiceBrowser.call_args.args, (self.mdns.zeroconf, SERVICE))
        self.assertEqual(self.mdns.async_get_service_info.await_count, 9)
        self.cancel.wait.assert_called_once_with(3)
        self.browser.__aexit__.assert_awaited_once()
        self.mdns.__aexit__.assert_awaited_once()

    def test_cancel_discards_found_rows_and_closes_pending_resolvers(self):
        finished = []

        async def resolve(service, name, timeout):
            if name.startswith("Ready"):
                return info()
            try:
                await asyncio.Event().wait()
            finally:
                finished.append(name)

        async def events():
            await self.announce("Ready")
            await self.announce("Pending")
            self.cancel.set()

        self.browser.__aenter__.side_effect = events
        self.mdns.async_get_service_info.side_effect = resolve
        self.assertEqual(self.scan(), [])
        self.assertEqual(finished, ["Pending." + SERVICE])
        self.browser.__aexit__.assert_awaited_once()
        self.mdns.__aexit__.assert_awaited_once()

    def test_unavailable_is_distinct_from_no_replies(self):
        self.assertEqual(self.scan(), [])
        self.mdns.zeroconf.engine.senders = []
        with self.assertRaisesRegex(ValueError, "manually"):
            self.scan()
        self.assertEqual(self.mdns.__aexit__.await_count, 2)
        self.api.AsyncZeroconf.side_effect = OSError("private")
        with self.assertRaises(ValueError) as caught:
            self.scan()
        self.assertNotIn("private", str(caught.exception))
        self.assertIsNone(caught.exception.__context__)

    def test_offline_cancelled_or_unreviewed_source_never_opens_mdns(self):
        with patch.dict(os.environ, PINT_FLOW_OFFLINE="1"), self.assertRaises(ValueError):
            self.scan()
        with self.assertRaises(ValueError):
            discovery.browse(SERVER, LOCAL, self.cancel)
        self.cancel.set()
        self.assertEqual(self.scan(), [])
        self.api.AsyncZeroconf.assert_not_called()
