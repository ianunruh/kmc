package router

import "testing"

func TestCollectClusterRoutes(t *testing.T) {
	got, err := CollectClusterRoutes(
		[]string{"10.19.0.0/16", ""},
		[]string{"10.20.0.0/16", "10.19.0.0/16"},
	)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"10.19.0.0/16", "10.20.0.0/16"}
	if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("got %v want %v", got, want)
	}
	if _, err := CollectClusterRoutes([]string{"0.0.0.0/0"}, nil); err == nil {
		t.Fatal("expected error for default route")
	}
}

func TestIsPrivateASN(t *testing.T) {
	if !IsPrivateASN(65041) || IsPrivateASN(64511) || IsPrivateASN(65535) {
		t.Fatal("private ASN range")
	}
}

func TestCollectBGPImportPrefixes(t *testing.T) {
	got, err := CollectBGPImportPrefixes([]string{" 10.50.0.0/24 ", "10.50.0.1/24", "10.51.0.0/16"})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"10.50.0.0/24", "10.51.0.0/16"}
	if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("got %v want %v", got, want)
	}
	if _, err := CollectBGPImportPrefixes(nil); err == nil {
		t.Fatal("empty import")
	}
	if _, err := CollectBGPImportPrefixes([]string{"0.0.0.0/0"}); err == nil {
		t.Fatal("default route")
	}
	if _, err := CollectBGPImportPrefixes([]string{"10.50.0.0/0"}); err == nil {
		t.Fatal("prefix length 0")
	}
}

func TestRejectForbiddenBGPImport(t *testing.T) {
	prefixes := []string{"10.50.0.0/24"}
	if err := RejectForbiddenBGPImport(prefixes, []string{"10.19.0.0/16"}); err != nil {
		t.Fatal(err)
	}
	if err := RejectForbiddenBGPImport([]string{"10.41.1.0/24"}, []string{"10.41.1.0/24"}); err == nil {
		t.Fatal("vpc cidr overlap")
	}
	if err := RejectForbiddenBGPImport([]string{"10.50.0.0/24"}, []string{"10.50.0.0/16"}); err == nil {
		t.Fatal("cover overlap")
	}
}

func TestDefaultBGPRouterID(t *testing.T) {
	id, err := DefaultBGPRouterID("", []string{"10.70.0.2/24"}, []string{"10.41.1.1"})
	if err != nil || id != "10.70.0.2" {
		t.Fatalf("transit default: %q %v", id, err)
	}
	id, err = DefaultBGPRouterID("", nil, []string{"10.41.1.1"})
	if err != nil || id != "10.41.1.1" {
		t.Fatalf("vpc default: %q %v", id, err)
	}
	id, err = DefaultBGPRouterID("10.70.0.9", []string{"10.70.0.2/24"}, nil)
	if err != nil || id != "10.70.0.9" {
		t.Fatalf("explicit: %q %v", id, err)
	}
	if _, err := DefaultBGPRouterID("", nil, nil); err == nil {
		t.Fatal("expected error with no addresses")
	}
}

func TestCIDRContainsCIDR(t *testing.T) {
	ok, err := CIDRContainsCIDR("10.41.1.0/24", "10.41.1.0/24")
	if err != nil || !ok {
		t.Fatalf("equal: %v %v", ok, err)
	}
	ok, err = CIDRContainsCIDR("10.41.1.0/24", "10.41.1.0/25")
	if err != nil || !ok {
		t.Fatalf("subset: %v %v", ok, err)
	}
	ok, err = CIDRContainsCIDR("10.41.1.0/24", "10.41.2.0/24")
	if err != nil || ok {
		t.Fatalf("other: %v %v", ok, err)
	}
}

func TestNeighborNames(t *testing.T) {
	if VPCNeighborName("k8s-iad-a", "iad-a") != "vpc:k8s-iad-a/iad-a" {
		t.Fatal(VPCNeighborName("k8s-iad-a", "iad-a"))
	}
	if TGWNeighborName("lab", "ord") != "tgw:lab/ord" {
		t.Fatal(TGWNeighborName("lab", "ord"))
	}
}
