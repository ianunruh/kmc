package router

import (
	"fmt"
	"net"
	"sort"
	"strings"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	"github.com/ianunruh/kmc/internal/ipam"
)

// IsPrivateASN reports whether asn is in the 16-bit private range.
func IsPrivateASN(asn int32) bool {
	return asn >= kmcv1alpha1.BGPASNMin && asn <= kmcv1alpha1.BGPASNMax
}

// RejectReservedASN errors if asn is in reserved.
func RejectReservedASN(asn int32, reserved []int32) error {
	for _, r := range reserved {
		if asn == r {
			return fmt.Errorf("ASN %d is reserved", asn)
		}
	}
	return nil
}

// HostFromCIDR returns the IPv4 host of an address or CIDR (strips /prefix).
func HostFromCIDR(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '/'); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s)
}

// CanonicalIPv4CIDR parses and returns the canonical form (network address).
func CanonicalIPv4CIDR(raw, src string) (string, error) {
	c, err := ipam.ParseIPv4CIDR(raw)
	if err != nil {
		return "", fmt.Errorf("%s %q: %w", src, raw, err)
	}
	ones, bits := c.Mask.Size()
	if bits != 32 || ones < 1 || ones > 32 {
		return "", fmt.Errorf("%s %q: prefix length must be 1–32", src, raw)
	}
	return c.String(), nil
}

// CollectClusterRoutes canonicalizes controller --cluster-pod-cidrs and
// --cluster-service-cidrs for policy.json (agent installs these via the
// masquerade NIC so the apiserver stays reachable after the external default).
func CollectClusterRoutes(podCIDRs, serviceCIDRs []string) ([]string, error) {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(podCIDRs)+len(serviceCIDRs))
	add := func(raw, src string) error {
		if strings.TrimSpace(raw) == "" {
			return nil
		}
		c, err := CanonicalIPv4CIDR(raw, src)
		if err != nil {
			return err
		}
		if _, ok := seen[c]; ok {
			return nil
		}
		seen[c] = struct{}{}
		out = append(out, c)
		return nil
	}
	for _, p := range podCIDRs {
		if err := add(p, "cluster pod cidr"); err != nil {
			return nil, err
		}
	}
	for _, p := range serviceCIDRs {
		if err := add(p, "cluster service cidr"); err != nil {
			return nil, err
		}
	}
	sort.Strings(out)
	return out, nil
}

// CollectBGPImportPrefixes canonicalizes, dedups, and sorts import prefixes.
// 0.0.0.0/0 is rejected.
func CollectBGPImportPrefixes(raw []string) ([]string, error) {
	if len(raw) == 0 {
		return nil, fmt.Errorf("at least one import prefix is required")
	}
	seen := map[string]struct{}{}
	out := make([]string, 0, len(raw))
	for _, p := range raw {
		if strings.TrimSpace(p) == "" {
			continue
		}
		c, err := CanonicalIPv4CIDR(p, "import prefix")
		if err != nil {
			return nil, err
		}
		if _, ok := seen[c]; ok {
			continue
		}
		seen[c] = struct{}{}
		out = append(out, c)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("at least one import prefix is required")
	}
	sort.Strings(out)
	return out, nil
}

// RejectForbiddenBGPImport errors if any import prefix is the default route
// or overlaps a forbidden CIDR (cluster pod/service, attached VPC).
func RejectForbiddenBGPImport(prefixes, forbiddenCIDRs []string) error {
	for _, p := range prefixes {
		for _, f := range forbiddenCIDRs {
			f = strings.TrimSpace(f)
			if f == "" || !strings.Contains(f, "/") {
				continue
			}
			ok, err := ipam.CIDRsOverlap(p, f)
			if err != nil {
				continue
			}
			if ok {
				return fmt.Errorf("import prefix %s overlaps %s", p, f)
			}
		}
	}
	return nil
}

// CIDRContainsCIDR reports whether child is equal to or inside parent.
func CIDRContainsCIDR(parent, child string) (bool, error) {
	p, err := ipam.ParseIPv4CIDR(parent)
	if err != nil {
		return false, err
	}
	c, err := ipam.ParseIPv4CIDR(child)
	if err != nil {
		return false, err
	}
	pOnes, _ := p.Mask.Size()
	cOnes, _ := c.Mask.Size()
	return p.Contains(c.IP) && cOnes >= pOnes, nil
}

// DefaultBGPRouterID picks a router-id: explicit spec, else first transit
// host address (stable gateway-name order already applied by caller), else
// first VPC gateway.
func DefaultBGPRouterID(explicit string, transitAddrs, vpcGateways []string) (string, error) {
	if id := strings.TrimSpace(explicit); id != "" {
		if err := ipam.ValidateIPv4Address(id); err != nil {
			return "", fmt.Errorf("router-id: %w", err)
		}
		return id, nil
	}
	for _, a := range transitAddrs {
		if h := HostFromCIDR(a); h != "" {
			if err := ipam.ValidateIPv4Address(h); err == nil {
				return h, nil
			}
		}
	}
	for _, g := range vpcGateways {
		if h := HostFromCIDR(g); h != "" {
			if err := ipam.ValidateIPv4Address(h); err == nil {
				return h, nil
			}
		}
	}
	return "", fmt.Errorf("router-id: no transit or VPC gateway to default from; set spec.bgp.routerId")
}

// VPCNeighborName is vpc:<namespace>/<attachment>.
func VPCNeighborName(namespace, attachment string) string {
	return "vpc:" + strings.TrimSpace(namespace) + "/" + strings.TrimSpace(attachment)
}

// TGWNeighborName is tgw:<gateway>/<attachment>.
func TGWNeighborName(gateway, attachment string) string {
	return "tgw:" + strings.TrimSpace(gateway) + "/" + strings.TrimSpace(attachment)
}

// IPv4InCIDR reports whether address (no prefix) sits inside cidr.
func IPv4InCIDR(address, cidr string) bool {
	n, err := ipam.ParseIPv4CIDR(cidr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(strings.TrimSpace(address))
	if ip == nil || ip.To4() == nil {
		return false
	}
	return n.Contains(ip)
}
