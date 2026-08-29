package controller

import (
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
)

func TestParseNetemTime(t *testing.T) {
	d, err := parseNetemTime("50ms")
	if err != nil || d != 50*time.Millisecond {
		t.Fatalf("50ms: d=%s err=%v", d, err)
	}
	d, err = parseNetemTime("1s")
	if err != nil || d != time.Second {
		t.Fatalf("1s: d=%s err=%v", d, err)
	}
	d, err = parseNetemTime("")
	if err != nil || d != 0 {
		t.Fatalf("empty: d=%s err=%v", d, err)
	}
	if _, err := parseNetemTime("2m"); err == nil {
		t.Fatal("expected reject minutes")
	}
	if _, err := parseNetemTime("11s"); err == nil {
		t.Fatal("expected reject >10s")
	}
	if _, err := parseNetemTime("50"); err == nil {
		t.Fatal("expected reject missing unit")
	}
}

func TestValidateTransitGatewayQoS_Paths(t *testing.T) {
	names := map[string]struct{}{"iad": {}, "ord": {}, "pdx": {}}
	q := &kmcv1alpha1.TransitGatewayQoS{
		Paths: []kmcv1alpha1.TransitGatewayQoSPath{
			{Attachments: []string{"iad", "ord"}, Delay: "8ms"},
			{Attachments: []string{"pdx", "iad"}, Delay: "35ms", Jitter: "5ms"},
		},
	}
	if err := validateTransitGatewayQoS(q, names); err != nil {
		t.Fatal(err)
	}
	q.Paths = append(q.Paths, kmcv1alpha1.TransitGatewayQoSPath{
		Attachments: []string{"ord", "iad"}, Delay: "9ms",
	})
	if err := validateTransitGatewayQoS(q, names); err == nil {
		t.Fatal("expected duplicate pair")
	}
	q.Paths = []kmcv1alpha1.TransitGatewayQoSPath{
		{Attachments: []string{"iad", "sfo"}, Delay: "20ms"},
	}
	if err := validateTransitGatewayQoS(q, names); err == nil {
		t.Fatal("expected unknown attachment")
	}
	q.Paths = []kmcv1alpha1.TransitGatewayQoSPath{
		{Attachments: []string{"iad", "iad"}, Delay: "8ms"},
	}
	if err := validateTransitGatewayQoS(q, names); err == nil {
		t.Fatal("expected same attachment twice")
	}
}

func TestQoSForPolicy_Pairwise(t *testing.T) {
	tgw := &kmcv1alpha1.TransitGateway{
		ObjectMeta: metav1.ObjectMeta{Name: "lab"},
		Spec: kmcv1alpha1.TransitGatewaySpec{
			QoS: &kmcv1alpha1.TransitGatewayQoS{
				Delay: "50ms",
				Paths: []kmcv1alpha1.TransitGatewayQoSPath{
					{Attachments: []string{"iad", "ord"}, Delay: "8ms"},
					{Attachments: []string{"iad", "pdx"}, Delay: "35ms", Jitter: "4ms"},
				},
			},
		},
		Status: kmcv1alpha1.TransitGatewayStatus{
			Attachments: []kmcv1alpha1.TransitGatewayAttachmentStatus{
				{Name: "iad", Address: "10.70.0.1", Prefixes: []string{"10.41.0.0/16"}, Ready: true},
				{Name: "ord", Address: "10.70.0.2", Prefixes: []string{"10.40.0.0/16"}, Ready: true},
				{Name: "pdx", Address: "10.70.0.3", Prefixes: []string{"10.42.0.0/16"}, Ready: true},
			},
		},
	}

	iad := qosForPolicy(tgw, "iad")
	if iad == nil {
		t.Fatal("iad qos is nil")
	}
	if iad.Delay != "50ms" {
		t.Fatalf("iad default delay = %q", iad.Delay)
	}
	got := map[string]string{}
	for _, r := range iad.Rules {
		got[r.Destination] = r.Delay
		if r.Destination == "10.42.0.0/16" && r.Jitter != "4ms" {
			t.Fatalf("pdx jitter = %q", r.Jitter)
		}
	}
	if got["10.40.0.0/16"] != "8ms" || got["10.70.0.2/32"] != "8ms" {
		t.Fatalf("ord rules = %+v", iad.Rules)
	}
	if got["10.42.0.0/16"] != "35ms" || got["10.70.0.3/32"] != "35ms" {
		t.Fatalf("pdx rules = %+v", iad.Rules)
	}

	ord := qosForPolicy(tgw, "ord")
	if ord == nil {
		t.Fatal("ord qos is nil")
	}
	ordGot := map[string]string{}
	for _, r := range ord.Rules {
		ordGot[r.Destination] = r.Delay
	}
	if ordGot["10.41.0.0/16"] != "8ms" {
		t.Fatalf("ord→iad = %+v", ord.Rules)
	}
	if _, ok := ordGot["10.42.0.0/16"]; ok {
		t.Fatalf("ord→pdx should use default, not a rule: %+v", ord.Rules)
	}

	if qosForPolicy(nil, "iad") != nil {
		t.Fatal("nil tgw")
	}
	empty := tgw.DeepCopy()
	empty.Spec.QoS = &kmcv1alpha1.TransitGatewayQoS{}
	if qosForPolicy(empty, "iad") != nil {
		t.Fatal("empty qos")
	}
}
