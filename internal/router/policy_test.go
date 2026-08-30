package router

import (
	"strings"
	"testing"
)

func TestPolicyRoundTrip(t *testing.T) {
	doc := EmptyPolicyDoc("shared", "default")
	doc.Interfaces = []PolicyInterface{{
		VPC: "app-net", CIDR: "10.40.1.0/24", Gateway: "10.40.1.1",
		MAC: "02:00:00:00:00:01", Domain: DefaultDomain("app-net"), DHCP: DefaultDHCP(),
	}}
	doc.Tailscale = &PolicyTailscale{
		Hostname:          "kmc-default-shared",
		AuthKeySecretName: "kmc-tailscale-auth",
		AuthKeySecretKey:  "TS_AUTHKEY",
		AdvertiseRoutes:   []string{"10.40.2.0/24", "10.40.1.0/24"},
	}
	doc.BGP = &PolicyBGP{
		ASN:      65041,
		RouterID: "10.70.0.2",
		BFD:      true,
		Neighbors: []PolicyBGPNeighbor{
			{
				Name:         "vpc:k8s-iad-a/iad-a",
				Kind:         BGPNeighborListenRange,
				MAC:          "02:00:00:00:00:01",
				Range:        "10.41.1.0/24",
				PeerASN:      65141,
				Import:       []string{"10.50.0.0/24"},
				Export:       []string{},
				MaxPrefix:    64,
				BFD:          true,
				UpdateSource: "10.41.1.1",
			},
			{
				Name:         "tgw:lab/ord",
				Kind:         BGPNeighborEBGP,
				MAC:          "02:00:00:00:00:99",
				Address:      "10.70.0.1",
				PeerASN:      65040,
				Import:       []string{"10.50.0.0/24"},
				Export:       []string{"10.50.0.0/24"},
				UpdateSource: "10.70.0.2",
			},
		},
	}
	doc.Transit = []PolicyTransit{{
		Gateway: "lab", MAC: "02:00:00:00:00:99", Address: "10.70.0.1/24",
		Network: "tgw-lab",
		Peers: []PolicyTransitPeer{
			{Name: "iad", Address: "10.70.0.2", Router: "iad-router", Namespace: "az-iad"},
		},
		Routes: []PolicyRoute{
			{Destination: "10.41.0.0/16", Via: "10.70.0.2"},
		},
		QoS: &PolicyTransitQoS{
			Delay: "50ms",
			Rules: []PolicyTransitQoSRule{
				{Destination: "10.41.0.0/16", Delay: "8ms"},
			},
		},
	}}
	raw, err := MarshalPolicyDoc(&doc)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParsePolicyDoc(raw)
	if err != nil || parsed == nil {
		t.Fatalf("parse: %v", err)
	}
	if len(parsed.Interfaces) != 1 || parsed.Interfaces[0].Gateway != "10.40.1.1" {
		t.Fatalf("%+v", parsed.Interfaces)
	}
	if len(parsed.Transit) != 1 || parsed.Transit[0].Gateway != "lab" ||
		len(parsed.Transit[0].Routes) != 1 || parsed.Transit[0].Routes[0].Via != "10.70.0.2" {
		t.Fatalf("transit = %+v", parsed.Transit)
	}
	if len(parsed.Transit[0].Peers) != 1 ||
		parsed.Transit[0].Peers[0].Name != "iad" ||
		parsed.Transit[0].Peers[0].Address != "10.70.0.2" ||
		parsed.Transit[0].Peers[0].Router != "iad-router" {
		t.Fatalf("peers = %+v", parsed.Transit[0].Peers)
	}
	if parsed.Tailscale == nil ||
		parsed.Tailscale.Hostname != "kmc-default-shared" ||
		parsed.Tailscale.AuthKeySecretName != "kmc-tailscale-auth" ||
		len(parsed.Tailscale.AdvertiseRoutes) != 2 ||
		parsed.Tailscale.AdvertiseRoutes[0] != "10.40.1.0/24" {
		t.Fatalf("tailscale = %+v", parsed.Tailscale)
	}
	if parsed.BGP == nil || parsed.BGP.ASN != 65041 || parsed.BGP.RouterID != "10.70.0.2" ||
		len(parsed.BGP.Neighbors) != 2 {
		t.Fatalf("bgp = %+v", parsed.BGP)
	}
	if parsed.BGP.Neighbors[0].Name != "tgw:lab/ord" || parsed.BGP.Neighbors[0].Kind != BGPNeighborEBGP {
		t.Fatalf("neighbors sorted = %+v", parsed.BGP.Neighbors)
	}
	if parsed.BGP.Neighbors[1].Name != "vpc:k8s-iad-a/iad-a" ||
		parsed.BGP.Neighbors[1].Range != "10.41.1.0/24" ||
		parsed.BGP.Neighbors[1].Export == nil {
		t.Fatalf("listen-range = %+v", parsed.BGP.Neighbors[1])
	}
	if parsed.Transit[0].QoS == nil || parsed.Transit[0].QoS.Delay != "50ms" ||
		len(parsed.Transit[0].QoS.Rules) != 1 ||
		parsed.Transit[0].QoS.Rules[0].Destination != "10.41.0.0/16" ||
		parsed.Transit[0].QoS.Rules[0].Delay != "8ms" {
		t.Fatalf("qos = %+v", parsed.Transit[0].QoS)
	}
}

func TestPolicyEqualDesiredTailscale(t *testing.T) {
	a := EmptyPolicyDoc("r", "ns")
	b := EmptyPolicyDoc("r", "ns")
	if !PolicyEqualDesired(&a, &b) {
		t.Fatal("empty equal")
	}
	b.Tailscale = &PolicyTailscale{
		Hostname:          "h",
		AuthKeySecretName: "s",
		AuthKeySecretKey:  "k",
		AdvertiseRoutes:   []string{"10.0.0.0/24"},
	}
	if PolicyEqualDesired(&a, &b) {
		t.Fatal("adding tailscale must change desired policy")
	}
}

func TestPolicyEqualDesiredBGP(t *testing.T) {
	a := EmptyPolicyDoc("r", "ns")
	b := EmptyPolicyDoc("r", "ns")
	b.BGP = &PolicyBGP{
		ASN:      65041,
		RouterID: "10.70.0.2",
		Neighbors: []PolicyBGPNeighbor{{
			Name:    "vpc:ns/a",
			Kind:    BGPNeighborListenRange,
			Range:   "10.41.1.0/24",
			PeerASN: 65141,
			Import:  []string{"10.50.0.0/24"},
			Export:  []string{},
		}},
	}
	if PolicyEqualDesired(&a, &b) {
		t.Fatal("adding bgp must change desired policy")
	}
	c := b
	c.BGP = &PolicyBGP{
		ASN:      65041,
		RouterID: "10.70.0.2",
		Neighbors: []PolicyBGPNeighbor{{
			Name:    "vpc:ns/a",
			Kind:    BGPNeighborListenRange,
			Range:   "10.41.1.0/24",
			PeerASN: 65141,
			Import:  []string{"10.50.0.0/24"},
			Export:  nil,
		}},
	}
	if !PolicyEqualDesired(&b, &c) {
		t.Fatal("nil vs empty export should be equal")
	}
}

func TestConfigMapName(t *testing.T) {
	if ConfigMapName("shared") != "kmc-router-shared" {
		t.Fatal(ConfigMapName("shared"))
	}
}

// Regression: projected list order from apiserver List is not stable. Equality
// must ignore order so generation does not race upward every reconcile.
func TestPolicyEqualDesiredListOrder(t *testing.T) {
	a := EmptyPolicyDoc("r", "ns")
	a.Metadata.Generation = 10
	a.Leases = []PolicyLease{
		{VPC: "v", MAC: "aa", IP: "10.0.0.2", Hostname: "b", VM: "b"},
		{VPC: "v", MAC: "bb", IP: "10.0.0.3", Hostname: "a", VM: "a"},
	}
	a.FloatingIPs = []PolicyFloatingIP{
		{ID: "10.0.0.20", Public: "10.0.0.20", Prefix: 24, VPC: "v"},
		{ID: "10.0.0.10", Public: "10.0.0.10", Prefix: 24, Private: "10.0.0.2", VPC: "v"},
	}
	a.PortForwards = []PolicyPortForward{
		{ID: "10.0.0.20-tcp-22", Public: "10.0.0.20", PublicPort: 22, Private: "10.0.0.3", PrivatePort: 22, Protocol: "TCP"},
		{ID: "10.0.0.20-tcp-80", Public: "10.0.0.20", PublicPort: 80, Private: "10.0.0.3", PrivatePort: 80, Protocol: "TCP"},
	}

	b := EmptyPolicyDoc("r", "ns")
	b.Metadata.Generation = 99
	// Reverse order of every projected list.
	b.Leases = []PolicyLease{a.Leases[1], a.Leases[0]}
	b.FloatingIPs = []PolicyFloatingIP{a.FloatingIPs[1], a.FloatingIPs[0]}
	b.PortForwards = []PolicyPortForward{a.PortForwards[1], a.PortForwards[0]}

	if !PolicyEqualDesired(&a, &b) {
		t.Fatal("list order must not affect PolicyEqualDesired")
	}

	// Marshal must emit a stable sorted order so re-parse stays equal.
	rawA, err := MarshalPolicyDoc(&a)
	if err != nil {
		t.Fatal(err)
	}
	rawB, err := MarshalPolicyDoc(&b)
	if err != nil {
		t.Fatal(err)
	}
	// Generations differ in input; zero them by re-parse compare of desired fields.
	pa, err := ParsePolicyDoc(rawA)
	if err != nil {
		t.Fatal(err)
	}
	pb, err := ParsePolicyDoc(rawB)
	if err != nil {
		t.Fatal(err)
	}
	if !PolicyEqualDesired(pa, pb) {
		t.Fatal("marshal of reordered docs should produce equal desired content")
	}
	// Sorted lease order in JSON (IP ascending).
	if !strings.Contains(rawA, `"ip": "10.0.0.2"`) || !strings.Contains(rawA, `"ip": "10.0.0.3"`) {
		t.Fatalf("unexpected leases in marshal:\n%s", rawA)
	}
	idx2 := strings.Index(rawA, `"ip": "10.0.0.2"`)
	idx3 := strings.Index(rawA, `"ip": "10.0.0.3"`)
	if idx2 < 0 || idx3 < 0 || idx2 > idx3 {
		t.Fatalf("leases not sorted by IP in marshal:\n%s", rawA)
	}
}

// Regression: empty projected lists are nil in Go; stored policy uses [] after
// parse. Equality must treat those as the same so policy generation stays put.
func TestPolicyEqualDesiredNilVsEmptySlices(t *testing.T) {
	a := EmptyPolicyDoc("r", "ns")
	a.Metadata.Generation = 5
	a.Interfaces = []PolicyInterface{{
		VPC: "v", CIDR: "10.0.0.0/24", Gateway: "10.0.0.1",
		MAC: "02:00:00:00:00:01", Domain: "v.vpc.local", DHCP: DefaultDHCP(),
	}}
	a.External = &PolicyExternal{
		MultusNetwork: "external",
		PrimaryCIDR:   "10.30.0.2/24",
		Gateway:       "10.30.0.1",
		MAC:           "02:00:00:00:00:02",
		SNAT:          true,
	}
	// Simulate re-render: nil projected lists (json null) vs parse-normalized [].
	b := a
	b.Metadata.Generation = 999
	b.Leases = nil
	b.FloatingIPs = nil
	b.PortForwards = nil

	if !PolicyEqualDesired(&a, &b) {
		t.Fatal("nil vs empty list fields should be equal (ignoring generation)")
	}

	raw, err := MarshalPolicyDoc(&b)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(raw, `"leases": null`) ||
		strings.Contains(raw, `"floatingIPs": null`) ||
		strings.Contains(raw, `"portForwards": null`) {
		t.Fatalf("marshal should emit empty arrays, got:\n%s", raw)
	}
	parsed, err := ParsePolicyDoc(raw)
	if err != nil {
		t.Fatal(err)
	}
	if !PolicyEqualDesired(&a, parsed) {
		t.Fatal("round-trip through marshal/parse should remain equal")
	}
}
