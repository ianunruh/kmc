package router

import (
	"fmt"
	"sort"
	"strings"

	"github.com/ianunruh/kmc/internal/ipam"
)

// DefaultTailscaleHostname is kmc-<namespace>-<name>, truncated to a DNS-1123 label.
func DefaultTailscaleHostname(namespace, name string) string {
	h := "kmc-" + strings.TrimSpace(namespace) + "-" + strings.TrimSpace(name)
	if len(h) <= 63 {
		return h
	}
	h = strings.TrimRight(h[:63], "-")
	if h == "" {
		return "kmc-router"
	}
	return h
}

// CollectTailscaleRoutes returns a sorted unique list of canonical IPv4 CIDRs
// to advertise. Prefix length 0 (default route / exit node) is rejected.
func CollectTailscaleRoutes(vpcCIDRs, extra []string, advertiseVPCs bool) ([]string, error) {
	seen := map[string]struct{}{}
	out := make([]string, 0)
	add := func(raw, src string) error {
		c, err := ipam.ParseIPv4CIDR(raw)
		if err != nil {
			return fmt.Errorf("%s %q: %w", src, raw, err)
		}
		ones, bits := c.Mask.Size()
		if bits != 32 || ones < 1 || ones > 32 {
			return fmt.Errorf("%s %q: prefix length must be 1–32", src, raw)
		}
		key := c.String()
		if _, ok := seen[key]; ok {
			return nil
		}
		seen[key] = struct{}{}
		out = append(out, key)
		return nil
	}
	if advertiseVPCs {
		for _, c := range vpcCIDRs {
			if strings.TrimSpace(c) == "" {
				continue
			}
			if err := add(c, "vpc cidr"); err != nil {
				return nil, err
			}
		}
	}
	for _, c := range extra {
		if strings.TrimSpace(c) == "" {
			continue
		}
		if err := add(c, "extra route"); err != nil {
			return nil, err
		}
	}
	sort.Strings(out)
	return out, nil
}

// RejectForbiddenTailscaleRoutes errors if any advertised route overlaps a
// cluster (pod/service) CIDR. Non-CIDR forbidden entries are ignored.
func RejectForbiddenTailscaleRoutes(routes, forbiddenCIDRs []string) error {
	for _, route := range routes {
		for _, f := range forbiddenCIDRs {
			f = strings.TrimSpace(f)
			if f == "" || !strings.Contains(f, "/") {
				continue
			}
			ok, err := ipam.CIDRsOverlap(route, f)
			if err != nil {
				continue
			}
			if ok {
				return fmt.Errorf("advertised route %s overlaps cluster CIDR %s", route, f)
			}
		}
	}
	return nil
}
