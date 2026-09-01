#!/usr/bin/env python3
"""Unit tests for kmc-router-agent helpers (no root, no FRR)."""

from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path

_SPEC = importlib.util.spec_from_file_location(
    "kmc_router_agent",
    Path(__file__).with_name("kmc-router-agent.py"),
)
assert _SPEC and _SPEC.loader
agent = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(agent)


class TestPickPodIface(unittest.TestCase):
    def test_prefers_masquerade_over_unknown_vpc_mac(self) -> None:
        ifaces = [
            ("enp11s0", "9e:70:9b:21:d4:37", ["10.41.3.1/24"]),
            ("enp1s0", "2a:15:b4:51:6b:2b", ["10.0.2.2/24"]),
            ("enp4s0", "4a:e7:8c:51:19:cf", ["10.41.1.1/24"]),
        ]
        skip = {"4a:e7:8c:51:19:cf"}  # iad-c missing, as on a stale cloud-init
        got = agent.pick_pod_iface_from(ifaces, skip)
        self.assertEqual(got, "enp1s0")

    def test_falls_back_to_non_policy_mac(self) -> None:
        ifaces = [
            ("enp3s0", "22:41:e1:0c:95:2a", ["10.30.0.3/24"]),
            ("enp1s0", "2a:15:b4:51:6b:2b", ["10.1.0.2/24"]),
        ]
        skip = {"22:41:e1:0c:95:2a"}
        got = agent.pick_pod_iface_from(ifaces, skip)
        self.assertEqual(got, "enp1s0")


class TestPodIsolationPlan(unittest.TestCase):
    def test_drops_masquerade_clears_hotplugged_vpc(self) -> None:
        ifaces = [
            ("enp11s0", "9e:70:9b:21:d4:37", ["10.41.3.1/24"]),
            ("enp1s0", "2a:15:b4:51:6b:2b", ["10.0.2.2/24"]),
            ("enp4s0", "4a:e7:8c:51:19:cf", ["10.41.1.1/24"]),
        ]
        skip = {"4a:e7:8c:51:19:cf", "9e:70:9b:21:d4:37"}
        drop, clear = agent.pod_isolation_plan(ifaces, skip)
        self.assertEqual(drop, "enp1s0")
        self.assertEqual(set(clear), {"enp11s0", "enp4s0"})

    def test_no_drop_when_masquerade_missing(self) -> None:
        ifaces = [
            ("enp11s0", "9e:70:9b:21:d4:37", ["10.41.3.1/24"]),
        ]
        skip = {"9e:70:9b:21:d4:37"}
        drop, clear = agent.pod_isolation_plan(ifaces, skip)
        self.assertIsNone(drop)
        self.assertEqual(clear, ["enp11s0"])


class TestPolicyMultusMacs(unittest.TestCase):
    def test_collects_vpc_external_transit(self) -> None:
        doc = {
            "interfaces": [{"mac": "AA:BB:CC:DD:EE:01"}],
            "external": {"mac": "aa:bb:cc:dd:ee:02"},
            "transit": [{"mac": "aa:bb:cc:dd:ee:03"}],
        }
        got = agent.policy_multus_macs(doc)
        self.assertEqual(
            got,
            {"aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:02", "aa:bb:cc:dd:ee:03"},
        )


class TestTailscaleUpArgv(unittest.TestCase):
    def test_passes_auth_key_flag(self) -> None:
        args = agent.tailscale_up_argv(
            hostname="kmc-k8s-lab-iad",
            route_flag="10.41.1.0/24,10.41.2.0/24",
            auth_key="tskey-auth-test",
        )
        self.assertIn("--auth-key=tskey-auth-test", args)
        self.assertIn("--timeout=60s", args)
        self.assertIn("--hostname=kmc-k8s-lab-iad", args)
        self.assertEqual(args[0:2], ["tailscale", "up"])


if __name__ == "__main__":
    unittest.main()
