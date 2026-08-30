package router

import (
	"strings"
	"testing"
)

func TestDefaultTailscaleHostname(t *testing.T) {
	got := DefaultTailscaleHostname("default", "shared")
	if got != "kmc-default-shared" {
		t.Fatalf("got %q", got)
	}
	longNS := strings.Repeat("n", 40)
	longName := strings.Repeat("r", 40)
	h := DefaultTailscaleHostname(longNS, longName)
	if len(h) > 63 {
		t.Fatalf("hostname too long: %q (%d)", h, len(h))
	}
	if strings.HasSuffix(h, "-") {
		t.Fatalf("hostname ends with hyphen: %q", h)
	}
}

func TestCollectTailscaleRoutes(t *testing.T) {
	got, err := CollectTailscaleRoutes(
		[]string{"10.40.1.1/24", "10.40.2.0/24", "10.40.2.0/24"},
		[]string{" 10.99.0.0/16 ", "10.40.1.0/24"},
		true,
	)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"10.40.1.0/24", "10.40.2.0/24", "10.99.0.0/16"}
	if len(got) != len(want) {
		t.Fatalf("got %v want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got %v want %v", got, want)
		}
	}

	none, err := CollectTailscaleRoutes([]string{"10.40.1.0/24"}, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(none) != 0 {
		t.Fatalf("expected no vpc routes: %v", none)
	}

	if _, err := CollectTailscaleRoutes(nil, []string{"0.0.0.0/0"}, false); err == nil {
		t.Fatal("expected error for default route")
	}
	if _, err := CollectTailscaleRoutes(nil, []string{"2001:db8::/32"}, false); err == nil {
		t.Fatal("expected error for IPv6")
	}
}

func TestRejectForbiddenTailscaleRoutes(t *testing.T) {
	routes := []string{"10.40.1.0/24", "10.19.0.0/24"}
	if err := RejectForbiddenTailscaleRoutes(routes, []string{"10.19.0.0/16", "10.20.0.0/16"}); err == nil {
		t.Fatal("expected overlap with pod CIDR")
	}
	if err := RejectForbiddenTailscaleRoutes([]string{"10.40.1.0/24"}, []string{"10.19.0.0/16"}); err != nil {
		t.Fatal(err)
	}
}
