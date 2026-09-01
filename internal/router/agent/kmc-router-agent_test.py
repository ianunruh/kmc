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


class TestBGPPrefixHelpers(unittest.TestCase):
    def test_collect_route_cidrs_advertised_map(self) -> None:
        raw = {
            "advertisedRoutes": {
                "10.50.0.10/32": [{"network": "10.50.0.10/32"}],
                "10.50.0.11/32": {"network": "10.50.0.11/32"},
            },
            "totalPrefixCounter": 2,
        }
        self.assertEqual(
            agent.collect_route_cidrs(raw),
            ["10.50.0.10/32", "10.50.0.11/32"],
        )

    def test_collect_route_cidrs_nested_routes(self) -> None:
        raw = {"routes": {"10.41.1.0/24": [{"prefix": "10.41.1.0/24"}]}}
        self.assertEqual(agent.collect_route_cidrs(raw), ["10.41.1.0/24"])

    def test_prefixes_for_nexthops(self) -> None:
        prefixes = [
            {"cidr": "10.50.0.10/32", "nextHops": ["10.41.1.15"]},
            {"cidr": "10.50.0.11/32", "nextHops": ["10.70.0.1"]},
            {"cidr": "10.50.0.12/32", "nextHops": ["10.41.1.15", "10.41.1.16"]},
        ]
        self.assertEqual(
            agent.prefixes_for_nexthops(prefixes, ["10.41.1.15"]),
            ["10.50.0.10/32", "10.50.0.12/32"],
        )

    def test_match_and_attach_neighbor_prefixes(self) -> None:
        policy = [
            {
                "name": "vpc:k8s-iad-a/iad-a",
                "kind": "listenRange",
                "range": "10.41.1.0/24",
                "peerASN": 65141,
            },
            {
                "name": "tgw:lab/ord",
                "kind": "ebgp",
                "address": "10.70.0.1",
                "peerASN": 65040,
            },
        ]
        peers = {
            "10.41.1.16": {
                "state": "Established",
                "remoteAs": 65141,
                "pfxRcd": 1,
                "pfxSnt": 0,
            },
            "10.41.1.15": {
                "state": "Established",
                "remoteAs": 65141,
                "pfxRcd": 2,
                "pfxSnt": 0,
            },
            "10.70.0.1": {
                "state": "Established",
                "remoteAs": 65040,
                "pfxRcd": 2,
                "pfxSnt": 1,
            },
        }
        neighbors = agent.match_policy_neighbors(policy, peers)
        vpc = [n for n in neighbors if n["name"].startswith("vpc:")]
        tgw = [n for n in neighbors if n["name"].startswith("tgw:")]
        self.assertEqual([n["peerAddress"] for n in vpc], ["10.41.1.15", "10.41.1.16"])
        self.assertEqual(vpc[0]["prefixesReceived"], 2)
        self.assertEqual(vpc[1]["prefixesReceived"], 1)
        self.assertEqual(tgw[0]["prefixesAdvertised"], 1)
        prefixes = [
            {"cidr": "10.50.0.10/32", "nextHops": ["10.41.1.15"], "path": "65141"},
            {"cidr": "10.50.0.11/32", "nextHops": ["10.41.1.16"], "path": "65141"},
            {"cidr": "10.50.0.20/32", "nextHops": ["10.70.0.1"], "path": "65040"},
        ]
        advertised = {
            "10.70.0.1": ["10.50.0.10/32"],
            "10.41.1.15": [],
            "10.41.1.16": [],
        }
        agent.attach_neighbor_prefixes(
            neighbors, prefixes, advertised_for=lambda a: advertised.get(a, [])
        )
        self.assertEqual(vpc[0]["received"], ["10.50.0.10/32"])
        self.assertEqual(vpc[1]["received"], ["10.50.0.11/32"])
        self.assertEqual(vpc[0]["advertised"], [])
        self.assertEqual(tgw[0]["received"], ["10.50.0.20/32"])
        self.assertEqual(tgw[0]["advertised"], ["10.50.0.10/32"])

    def test_listen_range_idle_when_no_speakers(self) -> None:
        policy = [
            {
                "name": "vpc:k8s-iad-a/iad-a",
                "kind": "listenRange",
                "range": "10.41.1.0/24",
                "peerASN": 65141,
            }
        ]
        neighbors = agent.match_policy_neighbors(policy, {})
        self.assertEqual(len(neighbors), 1)
        self.assertEqual(neighbors[0]["state"], "Idle")
        self.assertEqual(neighbors[0]["peerAddress"], "")

    def test_safe_ipv4_rejects_garbage(self) -> None:
        self.assertEqual(agent.safe_ipv4("10.1.2.3"), "10.1.2.3")
        self.assertEqual(agent.safe_ipv4("10.1.2.3/32"), "10.1.2.3")
        self.assertEqual(agent.safe_ipv4("10.1.2"), "")
        self.assertEqual(agent.safe_ipv4("not-an-ip"), "")


class TestRenderFrrConf(unittest.TestCase):
    def test_ebgp_and_listen_range_enable_ecmp(self) -> None:
        conf = agent.render_frr_conf(
            {
                "asn": 65041,
                "routerId": "10.70.0.2",
                "neighbors": [
                    {
                        "name": "vpc:k8s-iad-a/iad-a",
                        "kind": "listenRange",
                        "range": "10.41.1.0/24",
                        "peerASN": 65141,
                        "import": ["10.50.0.0/24"],
                        "export": [],
                        "maxPrefix": 64,
                        "updateSource": "10.41.1.1",
                    },
                    {
                        "name": "tgw:lab/ord",
                        "kind": "ebgp",
                        "address": "10.70.0.1",
                        "peerASN": 65040,
                        "import": ["10.50.0.0/24"],
                        "export": ["10.50.0.0/24"],
                        "maxPrefix": 64,
                        "updateSource": "10.70.0.2",
                    },
                ],
            },
            "kmc-k8s-lab-iad",
        )
        self.assertIn("router bgp 65041", conf)
        self.assertIn("bgp router-id 10.70.0.2", conf)
        self.assertIn("bgp bestpath as-path multipath-relax", conf)
        self.assertIn("maximum-paths 32", conf)
        self.assertIn("bgp listen range 10.41.1.0/24 peer-group", conf)
        self.assertIn("neighbor 10.70.0.1 remote-as 65040", conf)
        self.assertIn("neighbor 10.70.0.1 update-source 10.70.0.2", conf)
        self.assertIn('neighbor 10.70.0.1 description "tgw:lab/ord"', conf)
        self.assertIn("ip prefix-list PL-DENY-ALL seq 5 deny any", conf)
        self.assertIn("le 32", conf)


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
