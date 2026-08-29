package controller

import (
	"encoding/json"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
)

func TestPeerLatencyFromConfigMap(t *testing.T) {
	if peerLatencyFromConfigMap(nil) != nil {
		t.Fatal("nil cm")
	}
	cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{
		kmcv1alpha1.AnnotationAgentPeerLatency: `not-json`,
	}}}
	if peerLatencyFromConfigMap(cm) != nil {
		t.Fatal("invalid json should be ignored")
	}

	rtt := int32(16)
	loss := int32(0)
	raw, err := json.Marshal([]agentPeerSample{{
		Gateway: "lab", Name: "ord", Address: "10.70.0.2",
		RTTMs: &rtt, Loss: &loss, Reachable: true, CheckedAt: "2026-08-29T18:00:00Z",
	}})
	if err != nil {
		t.Fatal(err)
	}
	cm.Annotations[kmcv1alpha1.AnnotationAgentPeerLatency] = string(raw)
	got := peerLatencyFromConfigMap(cm)
	if len(got) != 1 || got[0].Gateway != "lab" || got[0].Address != "10.70.0.2" ||
		got[0].RTTMs == nil || *got[0].RTTMs != 16 || !got[0].Reachable {
		t.Fatalf("got %+v", got)
	}
}

func TestStatusTransitMergesPeerLatency(t *testing.T) {
	rtt := int32(12)
	loss := int32(0)
	unreachLoss := int32(100)
	transits := []resolvedTransit{{
		Gateway:     "lab",
		Network:     "tgw-lab",
		PrimaryCIDR: "10.70.0.1/24",
		MAC:         "02:00:00:00:00:01",
		Peers: []resolvedPeer{
			{Name: "ord", Address: "10.70.0.2", RouterName: "ord-rtr", RouterNamespace: "az-ord"},
			{Name: "pdx", Address: "10.70.0.3", RouterName: "pdx-rtr", RouterNamespace: "az-pdx"},
		},
	}}
	samples := []agentPeerSample{
		{
			Gateway: "lab", Name: "ord", Address: "10.70.0.2",
			RTTMs: &rtt, Loss: &loss, Reachable: true, CheckedAt: "t1",
		},
		{
			Gateway: "lab", Name: "pdx", Address: "10.70.0.3",
			Loss: &unreachLoss, Reachable: false, CheckedAt: "t1",
		},
		// Stale peer no longer attached — must not appear.
		{Gateway: "lab", Name: "sfo", Address: "10.70.0.9", Reachable: true, CheckedAt: "t0"},
	}

	got := statusTransit(transits, samples)
	if len(got) != 1 {
		t.Fatalf("gateways = %d", len(got))
	}
	if got[0].Gateway != "lab" || got[0].Address != "10.70.0.1/24" {
		t.Fatalf("gateway = %+v", got[0])
	}
	if len(got[0].Peers) != 2 {
		t.Fatalf("peers = %+v", got[0].Peers)
	}
	ord, pdx := got[0].Peers[0], got[0].Peers[1]
	if ord.Name != "ord" || ord.RouterName != "ord-rtr" || ord.Address != "10.70.0.2" {
		t.Fatalf("ord identity = %+v", ord)
	}
	if !ord.Reachable || ord.RTTMs == nil || *ord.RTTMs != 12 || ord.CheckedAt != "t1" {
		t.Fatalf("ord latency = %+v", ord)
	}
	if pdx.Name != "pdx" || pdx.Reachable || pdx.RTTMs != nil || pdx.Loss == nil || *pdx.Loss != 100 {
		t.Fatalf("pdx latency = %+v", pdx)
	}

	// No samples yet — peers listed, latency empty.
	pending := statusTransit(transits, nil)
	if len(pending[0].Peers) != 2 || pending[0].Peers[0].Reachable || pending[0].Peers[0].RTTMs != nil {
		t.Fatalf("unprobed = %+v", pending[0].Peers)
	}

	if statusTransit(nil, samples) != nil {
		t.Fatal("empty transits")
	}
}

func TestStatusTransitMatchesPeerByName(t *testing.T) {
	rtt := int32(8)
	transits := []resolvedTransit{{
		Gateway: "lab",
		Peers:   []resolvedPeer{{Name: "ord", Address: "10.70.0.2"}},
	}}
	samples := []agentPeerSample{{
		Gateway: "lab", Name: "ord", Address: "10.70.0.99",
		RTTMs: &rtt, Reachable: true, CheckedAt: "t",
	}}
	got := statusTransit(transits, samples)
	if len(got) != 1 || len(got[0].Peers) != 1 {
		t.Fatalf("got %+v", got)
	}
	if !got[0].Peers[0].Reachable || got[0].Peers[0].RTTMs == nil || *got[0].Peers[0].RTTMs != 8 {
		t.Fatalf("name fallback = %+v", got[0].Peers[0])
	}
}
