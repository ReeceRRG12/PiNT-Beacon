"""Managed control boundary tests. Local library methods only, no sockets or engine."""
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import app
from beacon import flow_control


PLAN = dict(host="192.0.2.10", port=5201, protocol="TCP", rate=20, streams=2,
            direction="upload", interval=1, idle=0, recovery=0, payload=1200,
            duration=10, warmup=2, dscp=-1)
OPEN = dict(authorised=True, experimental=True, bind="192.0.2.20", port=5210)
SERVER = "10000000-0000-0000-0000-000000000000"
A = "20000000-0000-0000-0000-000000000000"
B = "30000000-0000-0000-0000-000000000000"
GROUP = "40000000-0000-0000-0000-000000000000"
EXPERIMENT = "50000000-0000-0000-0000-000000000000"


class ControllerTests(unittest.TestCase):
    def setUp(self):
        self.session = flow_control.Managed()
        self.path = Path("test.beacon")
        self.control = Mock()
        self.c = self.control.Controller.return_value
        self.c.job = None
        self.c.closed.is_set.return_value = False
        self.c.report = {}
        self.c.warnings = []
        self.c.group = GROUP
        self.c.records = {}
        self.peers = [
            dict(id=SERVER, role="server", state="Ready", slots=2),
            dict(id=A, role="client", state="Ready", slots=2),
            dict(id=B, role="client", state="Ready", slots=2),
        ]
        self.c.peers.return_value = self.peers
        self.c.status = "Listening"
        self.c.port = 5210
        self.enterContext(patch.object(flow_control.updates, "preference", return_value=self.path))
        self.library = self.enterContext(patch.object(flow_control, "_library", return_value=(
            self.control, Mock(), lambda **kw: SimpleNamespace(**kw, load=kw["rate"]))))
        self.addCleanup(self.session.shutdown)

    def call(self, action, **data):
        return self.session.request(action, data, self.path)

    def review(self, assignments=None, **kwargs):
        return self.call("review", assignments=[A, B] if assignments is None else assignments,
                         plan=dict(PLAN, **kwargs), baseline=100,
                         experiment=EXPERIMENT, run="RUN-ID", code="PILOT-01")

    def start(self, ticket, **kwargs):
        return self.call("start", authorised=True, experimental=True, ticket=ticket, **kwargs)

    def test_capability_missing_and_no_implicit_start(self):
        self.library.side_effect = ValueError("unavailable")
        self.assertFalse(self.call("check")["available"])
        self.control.Controller.assert_not_called()
        with self.assertRaises(ValueError):
            self.session.request("open", OPEN, None)
        with self.assertRaises(ValueError):
            self.call("open", **dict(OPEN, authorised=False))
        self.library.assert_called_once()
        self.c.start.assert_not_called()

    def test_no_external_control_address_no_windows_bypass(self):
        for address in ("0.0.0.0", "public.example", "200.1.1.1"):
            with self.assertRaises(ValueError):
                self.call("open", **dict(OPEN, bind=address))
        with patch.object(flow_control.sys, "platform", "win32"):
            with self.assertRaisesRegex(ValueError, "experimental"):
                self.call("open", **dict(OPEN, experimental=False))
        self.library.assert_not_called()

    def test_pairing_code_verified_out_of_band(self):
        self.peers[1].update(state="Pending", code="000123", ticket="private")
        state = self.call("open", **OPEN)
        self.assertNotIn("code", state["peers"][1])
        self.assertNotIn("ticket", state["peers"][1])
        with self.assertRaisesRegex(ValueError, "code mismatch"):
            self.call("approve", id=A, code="111111")
        self.c.approve.assert_not_called()
        self.call("approve", id=A, code="000123")
        self.c.approve.assert_called_once_with(A)
        self.call("revoke", id=A)
        self.c.revoke.assert_called_once_with(A)

    def test_plan_restricted_and_reduced_membership_explicit(self):
        self.call("open", **OPEN)
        for values in ({"argv": []}, {"host": "example.invalid"}, {"probe": "192.0.2.1"}):
            with self.assertRaises(ValueError):
                self.review(**values)
        for ids in ([A, A], ["", ""], [A, "missing"], [A] * 5):
            with self.assertRaises(ValueError):
                self.review(ids)
        reduced = self.review([A, ""])
        self.assertEqual(reduced["total"], 20)
        with self.assertRaisesRegex(ValueError, "reduced"):
            self.start(reduced["ticket"])
        self.c.start.assert_not_called()
        ticket = self.review([A, ""])["ticket"]
        self.start(ticket, reduced=True)
        with self.assertRaises(ValueError):
            self.start(ticket, reduced=True)
        self.c.start.assert_called_once()
        plan, ids, baseline, experiment, notes = self.c.start.call_args.args
        self.assertEqual((plan.streams, ids, baseline, experiment), (2, [A], 100, EXPERIMENT))
        self.assertIn("PILOT-01", notes)

    def test_no_stale_authorisation_across_files_and_roster_changes(self):
        self.call("open", **OPEN)
        ticket = self.review()["ticket"]
        with self.assertRaisesRegex(ValueError, "workspace"):
            self.session.request("start", dict(OPEN, ticket=ticket), Path("other.beacon"))
        self.peers[-1].update(state="Missing")
        with self.assertRaisesRegex(ValueError, "selected client"):
            self.start(ticket)
        self.c.start.assert_not_called()

    def test_reconcile_retires_pending_ticket_before_refusing_a_late_start(self):
        self.c.group = ""
        self.call("open", **OPEN)
        ticket = self.review()["ticket"]
        with self.assertRaises(ValueError):
            self.call("status", reconcile="other")
        with self.assertRaises(ValueError):
            self.session.request("status", {"reconcile": ticket}, Path("other.beacon"))
        self.assertFalse(self.call("status", reconcile=ticket)["started"])
        self.assertFalse(self.call("status", reconcile=ticket)["started"])
        with self.assertRaises(ValueError):
            self.start(ticket)
        self.c.start.assert_not_called()
        newer = self.review()["ticket"]
        with self.assertRaises(ValueError):
            self.start(ticket)
        self.start(newer)
        self.c.start.assert_called_once()

    def test_refusal_before_dispatch_consumes_approval_but_allows_fresh_review(self):
        self.c.group = ""
        self.call("open", **OPEN)
        self.c.start.side_effect = ValueError("Session closed or busy")
        ticket = self.review()["ticket"]
        with self.assertRaises(ValueError):
            self.start(ticket)
        self.assertFalse(self.call("status", reconcile=ticket)["started"])
        with self.assertRaises(ValueError):
            self.start(ticket)
        self.assertNotEqual(ticket, self.review()["ticket"])

    def test_ambiguous_start_and_failed_cancel_never_retry(self):
        self.call("open", **OPEN)
        ticket = self.review()["ticket"]
        self.c.start.side_effect = ConnectionError("Lost reply")
        with self.assertRaises(ConnectionError):
            self.start(ticket)
        with self.assertRaises(ValueError):
            self.start(ticket)
        self.c.start.assert_called_once()
        self.assertTrue(self.call("status", reconcile=ticket)["started"])
        self.c.job = Mock()
        self.c.job.is_alive.return_value = True
        self.c.cancel.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            self.call("cancel", group=GROUP)
        status = self.call("status")
        self.assertTrue(status["active"])
        self.assertFalse(status["cancelled"])
        self.assertFalse(status["final"])
        with self.assertRaises(ValueError):
            self.call("close")
        self.c.cancel.side_effect = None
        state = self.call("cancel", group=GROUP)
        self.assertTrue(state["cancelled"])
        self.assertTrue(state["active"])

    def test_speed_blocks_a_reviewed_managed_start(self):
        desktop = app.Desktop(lab=True)
        desktop._live_file, desktop._path, desktop._flow = True, self.path, self.session
        self.call("open", **OPEN)
        start = dict(ticket=self.review()["ticket"], authorised=True, experimental=True)

        def measuring(*args):
            with self.assertRaises(ValueError):
                desktop.flow_control("start", start)

        with patch.object(app.throughput, "measure", side_effect=measuring):
            desktop.speed("fixture")
            self.c.start.assert_not_called()

    def test_managed_run_blocks_speed_but_can_be_cancelled(self):
        desktop = app.Desktop(lab=True)
        desktop._live_file, desktop._path, desktop._flow = True, self.path, self.session
        self.call("open", **OPEN)
        self.start(self.review()["ticket"])
        self.c.job = Mock()
        self.c.job.is_alive.return_value = True
        with patch.object(app.throughput, "measure") as measure:
            with self.assertRaises(ValueError):
                desktop.speed("fixture")
            measure.assert_not_called()
            self.assertTrue(desktop.flow_control("cancel", dict(group=GROUP))["cancelled"])
            self.c.cancel.assert_called_once()

    def test_local_archive_retry_never_asks_a_peer_or_requires_reconnection(self):
        from flow.control import Controller
        self.call("open", **OPEN)
        self.c.report = dict(expected=[A, B], missing=[B])
        self.c.unsaved = {B: "Waiting for a peer"}
        self.c.clients = [Mock(id=A, info=dict(name="Station", state="Missing"))]
        self.c.records = {A: {"id": "saved-result", "outcome": "completed"}}
        self.c.store.save.side_effect = [OSError("Full"), OSError("Full"), None]
        self.c._note.side_effect = lambda *args: Controller._note(self.c, *args)
        self.c._save.side_effect = lambda *args: Controller._save(self.c, *args)
        self.c.recover.side_effect = lambda key: Controller.recover(self.c, key)
        self.c._save(self.c.clients[0], self.c.records[A])
        self.c.peers.return_value = []
        self.assertEqual(self.call("status")["archive"], [A])
        self.c.job = Mock()
        self.c.job.is_alive.return_value = True
        with self.assertRaises(ValueError):
            self.call("archive", id=A, group=GROUP)
        self.c.job = None
        with self.assertRaises(ValueError):
            self.session.request("archive", dict(id=A, group=GROUP), Path("other.beacon"))
        for key, group in ((B, GROUP), (A, EXPERIMENT)):
            with self.assertRaises(ValueError):
                self.call("archive", id=key, group=group)
        self.c.recover.assert_not_called()
        for expected in ([A], []):
            self.assertEqual(self.call("archive", id=A, group=GROUP)["archive"], expected)
        self.assertEqual(self.c.store.save.call_count, 3)
        self.c.clients[0].call.assert_not_called()
        with self.assertRaises(ValueError):
            self.call("archive", id=A, group=GROUP)

    def test_connected_client_that_was_slow_to_stop_can_be_recovered(self):
        self.call("open", **OPEN)
        self.start(self.review()["ticket"])
        self.c.status = "Stopped"
        self.c.report = dict(schema="network.group/1", experiment_id=EXPERIMENT, group_id=GROUP,
                             source="live", settings=PLAN, directions={}, expected=[A, B],
                             missing=[A], server_id=SERVER, clients={A: {}, B: {}})
        # Flow 0.6 leaves it Stopped and still approved. Its own recovery accepts that.
        self.peers[1]["state"] = "Stopped"
        self.call("recover", id=A, group=GROUP)
        self.c.recover.assert_called_once_with(A)
        self.peers[2]["state"] = "Stopped"
        with self.assertRaises(ValueError):
            self.call("recover", id=B, group=GROUP)

    def test_terminal_partial_group_and_recovery_only_by_current_id(self):
        self.call("open", **OPEN)
        ticket = self.review()["ticket"]
        self.start(ticket)
        self.c.status = "Partial"
        self.c.report = dict(schema="network.group/1", experiment_id=EXPERIMENT, group_id=GROUP,
                             source="live", settings=PLAN, directions={}, expected=[A, B],
                             missing=[A, B], server_id=SERVER, clients={A: {}, B: {}})
        for state in ("Missing", "Pending", "Failed"):
            self.peers[1]["state"] = state
            with self.assertRaises(ValueError):
                self.call("recover", id=A, group=GROUP)
        self.peers[1]["state"] = "Ready"
        with self.assertRaises(ValueError):
            self.call("recover", id=A, group=EXPERIMENT)
        self.c.recover.assert_not_called()
        self.call("recover", id=A, group=GROUP)
        self.c.recover.assert_called_once_with(A)
        self.assertEqual(self.call("results", group=GROUP), [self.c.report])
        self.assertEqual(self.call("results", group=GROUP), [self.c.report])
        self.c.start.assert_called_once()
        self.call("close")
        self.c.close.assert_called_once()
        with self.assertRaises(ValueError):
            self.call("recover", id=A, group=GROUP)
