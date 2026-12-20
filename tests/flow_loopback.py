"""Explicit opt-in only. Two or four Flow client endpoints and one server on 127.0.0.1."""
import argparse
from pathlib import Path
import socket
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from beacon import flow_control


def exercise(executable, root, count=2):
    from beacon.flow import read
    from flow.exchange import export
    from flow import network
    from flow.control import Endpoint
    from flow.engine import discover
    from flow.model import Plan
    from flow.pilot import LOOP, free_ports, wait_for
    from flow.storage import Store

    engine = discover(str(executable))
    session = flow_control.Managed()
    workspace = root / "loopback.beacon"

    def dispatch(action, **data):
        return session.request(action, data, workspace)

    cfg = Plan(host=LOOP, duration=2, rate=4, port=free_ports(count), interval=.5)
    settings = {k: getattr(cfg, k) for k in flow_control._PLAN}
    endpoints = []
    permission = dict(authorised=True, experimental=True)
    with patch.object(flow_control.updates, "preference", return_value=root / "test"), \
            patch.object(network, "_mac_wifi", return_value={}), \
            patch.object(network, "_windows_wifi", return_value={}), \
            patch.object(socket, "gethostname", return_value="loopback"):
        try:
            assert dispatch("check")["available"]
            control_port = free_ports(count+1)
            control_port = next(k for k in range(control_port, control_port + count+1)
                                if k not in range(cfg.port, cfg.port + count))
            dispatch("open", bind=LOOP, port=control_port, **permission)
            for index in range(count+1):
                peer = Endpoint(engine, Store(root / str(index)), f"Loopback {index}",
                                "A" if index % 2 else "B", cfg, slots=count, server=index == 0)
                endpoints.append(peer)
                peer.connect(LOOP, control_port, dispatch("invite"))
                wait_for(lambda: len(dispatch("status")["peers"]) == index+1)
                dispatch("approve", id=peer.store.endpoint, code=peer.code)

            clients = [ep.store.endpoint for ep in endpoints[1:]]
            review = dispatch("review", plan=settings, assignments=clients, baseline=100,
                              experiment="LOOPBACK", run="local", code="LOOP-01")
            state = dispatch("start", ticket=review["ticket"], **permission)
            wait_for(lambda: not session.running, seconds=25)
            documents = dispatch("results", group=state["group"])
            group = documents[-1]
            assert group["schema"] == "network.group/1" and group["expected"] == clients
            assert len(documents) == count+1 and not group["missing"], group["warnings"]
            for item in documents[:-1]:
                assert item["source"] == "live" and item["outcome"] == "completed"
                assert item["config"]["host"] == LOOP and item["path"]["destination"] == LOOP
                assert group["clients"][item["endpoint_id"]]["run_id"] == item["id"]
                assert item["clock"]["samples"] == 5
                assert any(row["role"] == "receiver" for row in item["intervals"])
                assert not item.keys() & {"raw", "code", "ticket", "invitation"}
                target = root / (item["id"] + ".json")
                export(item, target, "json")
                assert read(target) == item
                export(item, target, "json", redact=True)
                assert read(target)["redacted"]
            return documents
        finally:
            session.shutdown()
            for peer in endpoints:
                peer.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, required=True)
    parser.add_argument("--clients", type=int, choices=(2, 4), default=2)
    args = parser.parse_args()
    with TemporaryDirectory() as folder:
        exercise(args.engine, Path(folder), args.clients)
        print(f"Managed Flow loopback · {args.clients} receiver exports and group report passed.")
