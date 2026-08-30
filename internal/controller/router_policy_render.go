package controller

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"sigs.k8s.io/controller-runtime/pkg/client"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	rt "github.com/ianunruh/kmc/internal/router"
)

// buildPolicyDoc renders the full policy document from resolved interfaces + cluster CRs.
func (r *RouterReconciler) buildPolicyDoc(
	ctx context.Context,
	obj *kmcv1alpha1.Router,
	ifaces []resolvedInterface,
	ext *resolvedExternal,
	transits []resolvedTransit,
	prevGen int64,
) (*rt.PolicyDoc, error) {
	doc := rt.EmptyPolicyDoc(obj.Name, obj.Namespace)
	if prevGen > 0 {
		doc.Metadata.Generation = prevGen
	}

	doc.Interfaces = make([]rt.PolicyInterface, 0, len(ifaces))
	for _, iface := range ifaces {
		pi := rt.PolicyInterface{
			VPC:     iface.VPC,
			CIDR:    iface.CIDR,
			Gateway: iface.Gateway,
			MAC:     iface.MAC,
			Domain:  iface.Domain,
			DHCP:    rt.DefaultDHCP(),
		}
		if iface.Namespace != "" && iface.Namespace != obj.Namespace {
			pi.Namespace = iface.Namespace
		}
		doc.Interfaces = append(doc.Interfaces, pi)
	}

	doc.Transit = make([]rt.PolicyTransit, 0, len(transits))
	for _, t := range transits {
		pt := rt.PolicyTransit{
			Gateway: t.Gateway,
			MAC:     t.MAC,
			Address: t.PrimaryCIDR,
			Network: t.Network,
			Peers:   make([]rt.PolicyTransitPeer, 0, len(t.Peers)),
			Routes:  make([]rt.PolicyRoute, 0, len(t.Routes)),
			QoS:     t.QoS,
		}
		for _, p := range t.Peers {
			pt.Peers = append(pt.Peers, rt.PolicyTransitPeer{
				Name:      p.Name,
				Address:   p.Address,
				Router:    p.RouterName,
				Namespace: p.RouterNamespace,
			})
		}
		for _, rte := range t.Routes {
			pt.Routes = append(pt.Routes, rt.PolicyRoute{Destination: rte.Destination, Via: rte.Via})
		}
		doc.Transit = append(doc.Transit, pt)
	}

	clusterRoutes, err := rt.CollectClusterRoutes(r.ClusterPodCIDRs, r.ClusterServiceCIDRs)
	if err != nil {
		return nil, fmt.Errorf("cluster routes: %w", err)
	}
	doc.ClusterRoutes = clusterRoutes

	if ext != nil {
		doc.External = &rt.PolicyExternal{
			MultusNetwork: ext.MultusNetwork,
			PrimaryCIDR:   ext.PrimaryCIDR,
			Gateway:       ext.Gateway,
			MAC:           ext.MAC,
			SNAT:          ext.SNAT,
		}
	} else {
		doc.External = nil
	}

	ts, err := r.buildTailscalePolicy(obj, ifaces)
	if err != nil {
		return nil, err
	}
	doc.Tailscale = ts

	bgp, err := r.buildBGPPolicy(ctx, obj, ifaces, transits)
	if err != nil {
		return nil, err
	}
	doc.BGP = bgp

	leases, err := r.projectLeases(ctx, ifaces)
	if err != nil {
		return nil, err
	}
	if leases == nil {
		leases = []rt.PolicyLease{}
	}
	sortPolicyLeases(leases)
	doc.Leases = leases

	fips, err := r.projectFloatingIPs(ctx, obj, ifaces)
	if err != nil {
		return nil, err
	}
	if fips == nil {
		fips = []rt.PolicyFloatingIP{}
	}
	sortPolicyFloatingIPs(fips)
	doc.FloatingIPs = fips

	pfs, err := r.projectPortForwards(ctx, obj, ifaces)
	if err != nil {
		return nil, err
	}
	if pfs == nil {
		pfs = []rt.PolicyPortForward{}
	}

	// Conflict: public address used as full FIP association and port-forward host.
	associatedPublic := map[string]struct{}{}
	for _, f := range doc.FloatingIPs {
		if strings.TrimSpace(f.Private) != "" {
			associatedPublic[f.Public] = struct{}{}
		}
	}
	filteredPF := make([]rt.PolicyPortForward, 0, len(pfs))
	for _, pf := range pfs {
		if _, ok := associatedPublic[pf.Public]; ok {
			continue // skip conflicting PF (FIP wins)
		}
		filteredPF = append(filteredPF, pf)
	}
	sortPolicyPortForwards(filteredPF)
	doc.PortForwards = filteredPF

	return &doc, nil
}

// Stable ordering so apiserver List order cannot flip policy.json and race
// generation upward (write → agent apply → annotation watch → reconcile → bump).
func sortPolicyLeases(in []rt.PolicyLease) {
	sort.Slice(in, func(i, j int) bool {
		if in[i].VPC != in[j].VPC {
			return in[i].VPC < in[j].VPC
		}
		if in[i].IP != in[j].IP {
			return in[i].IP < in[j].IP
		}
		return in[i].MAC < in[j].MAC
	})
}

func sortPolicyFloatingIPs(in []rt.PolicyFloatingIP) {
	sort.Slice(in, func(i, j int) bool {
		return in[i].Public < in[j].Public
	})
}

func sortPolicyPortForwards(in []rt.PolicyPortForward) {
	sort.Slice(in, func(i, j int) bool {
		return in[i].ID < in[j].ID
	})
}

func attachedVPCSet(ifaces []resolvedInterface) map[string]string {
	// key namespace/name -> vpc name
	out := map[string]string{}
	for _, iface := range ifaces {
		out[vpcKey(iface.Namespace, iface.VPC)] = iface.VPC
	}
	return out
}

func (r *RouterReconciler) projectLeases(ctx context.Context, ifaces []resolvedInterface) ([]rt.PolicyLease, error) {
	attached := attachedVPCSet(ifaces)
	seenNS := map[string]struct{}{}
	for _, iface := range ifaces {
		seenNS[iface.Namespace] = struct{}{}
	}
	var out []rt.PolicyLease
	for ns := range seenNS {
		var list kmcv1alpha1.IPAddressList
		if err := r.List(ctx, &list, client.InNamespace(ns)); err != nil {
			return nil, err
		}
		for i := range list.Items {
			ip := &list.Items[i]
			if ip.Spec.PoolRef.Kind != "VPC" {
				continue
			}
			vpc := strings.TrimSpace(ip.Spec.PoolRef.Name)
			if _, ok := attached[vpcKey(ns, vpc)]; !ok {
				continue
			}
			if ip.Spec.Interface == nil || strings.TrimSpace(ip.Spec.Interface.MAC) == "" {
				continue
			}
			if ip.Spec.ClaimRef != nil && ip.Spec.ClaimRef.Kind == "Router" {
				continue
			}
			hostname := strings.TrimSpace(ip.Spec.Interface.Hostname)
			vm := ""
			if ip.Spec.ClaimRef != nil && ip.Spec.ClaimRef.Kind == "VirtualMachine" {
				vm = ip.Spec.ClaimRef.Name
			}
			if hostname == "" {
				hostname = vm
			}
			if hostname == "" {
				hostname = "host"
			}
			lease := rt.PolicyLease{
				VPC:      vpc,
				MAC:      strings.ToLower(strings.TrimSpace(ip.Spec.Interface.MAC)),
				IP:       strings.TrimSpace(ip.Spec.Address),
				Hostname: hostname,
				VM:       vm,
			}
			if ns != "" {
				lease.Namespace = ns
			}
			out = append(out, lease)
		}
	}
	return out, nil
}

func (r *RouterReconciler) projectFloatingIPs(ctx context.Context, obj *kmcv1alpha1.Router, ifaces []resolvedInterface) ([]rt.PolicyFloatingIP, error) {
	attached := attachedVPCSet(ifaces)
	seenNS := map[string]struct{}{}
	for _, iface := range ifaces {
		seenNS[iface.Namespace] = struct{}{}
	}
	var out []rt.PolicyFloatingIP
	for ns := range seenNS {
		var list kmcv1alpha1.FloatingIPList
		if err := r.List(ctx, &list, client.InNamespace(ns)); err != nil {
			return nil, err
		}
		for i := range list.Items {
			fip := &list.Items[i]
			vpc := strings.TrimSpace(fip.Spec.VPCRef.Name)
			if _, ok := attached[vpcKey(ns, vpc)]; !ok {
				continue
			}
			if fip.Spec.RouterRef != nil {
				if n := strings.TrimSpace(fip.Spec.RouterRef.Name); n != "" && n != obj.Name {
					continue
				}
			}
			public := strings.TrimSpace(fip.Status.Address)
			if public == "" {
				public = strings.TrimSpace(fip.Spec.Address)
			}
			if public == "" {
				continue
			}
			prefix := int(fip.Status.PrefixLength)
			if prefix == 0 {
				prefix = 32
			}
			entry := rt.PolicyFloatingIP{
				ID:     rt.FloatingIPID(public),
				Public: public,
				Prefix: prefix,
				VPC:    vpc,
			}
			if priv := strings.TrimSpace(fip.Spec.PrivateAddress); priv != "" {
				entry.Private = priv
			}
			if fip.Spec.TargetVM != nil {
				entry.TargetVM = strings.TrimSpace(fip.Spec.TargetVM.Name)
			}
			out = append(out, entry)
		}
	}
	return out, nil
}

func (r *RouterReconciler) projectPortForwards(ctx context.Context, obj *kmcv1alpha1.Router, ifaces []resolvedInterface) ([]rt.PolicyPortForward, error) {
	attached := attachedVPCSet(ifaces)
	seenNS := map[string]struct{}{}
	for _, iface := range ifaces {
		seenNS[iface.Namespace] = struct{}{}
	}
	var out []rt.PolicyPortForward
	for ns := range seenNS {
		var list kmcv1alpha1.PortForwardList
		if err := r.List(ctx, &list, client.InNamespace(ns)); err != nil {
			return nil, err
		}
		for i := range list.Items {
			pf := &list.Items[i]
			vpc := strings.TrimSpace(pf.Spec.VPCRef.Name)
			if _, ok := attached[vpcKey(ns, vpc)]; !ok {
				continue
			}
			if pf.Spec.RouterRef != nil {
				if n := strings.TrimSpace(pf.Spec.RouterRef.Name); n != "" && n != obj.Name {
					continue
				}
			}
			public := strings.TrimSpace(pf.Spec.PublicAddress)
			proto := strings.ToUpper(strings.TrimSpace(pf.Spec.Protocol))
			entry := rt.PolicyPortForward{
				ID:          rt.PortForwardID(public, proto, pf.Spec.PublicPort),
				Public:      public,
				PublicPort:  pf.Spec.PublicPort,
				Private:     strings.TrimSpace(pf.Spec.PrivateAddress),
				PrivatePort: pf.Spec.PrivatePort,
				Protocol:    proto,
				VPC:         vpc,
			}
			if pf.Spec.TargetVM != nil {
				entry.TargetVM = strings.TrimSpace(pf.Spec.TargetVM.Name)
			}
			out = append(out, entry)
		}
	}
	return out, nil
}

// nextPolicyGeneration returns prev+1 when desired content changed, else prev.
func nextPolicyGeneration(prev *rt.PolicyDoc, next *rt.PolicyDoc) int64 {
	if next != nil && next.Metadata.Generation <= 0 {
		next.Metadata.Generation = 1
	}
	if prev == nil {
		if next != nil && next.Metadata.Generation > 0 {
			return next.Metadata.Generation
		}
		return 1
	}
	if rt.PolicyEqualDesired(prev, next) {
		g := prev.Metadata.Generation
		if g < 1 {
			return 1
		}
		return g
	}
	g := prev.Metadata.Generation + 1
	if g < 1 {
		g = 1
	}
	return g
}

func statusInterfaces(ifaces []resolvedInterface) []kmcv1alpha1.RouterInterfaceStatus {
	out := make([]kmcv1alpha1.RouterInterfaceStatus, 0, len(ifaces))
	for _, iface := range ifaces {
		st := kmcv1alpha1.RouterInterfaceStatus{
			VPC:     iface.VPC,
			CIDR:    iface.CIDR,
			Gateway: iface.Gateway,
			MAC:     iface.MAC,
			Domain:  iface.Domain,
		}
		if iface.Namespace != "" {
			st.Namespace = iface.Namespace
		}
		out = append(out, st)
	}
	return out
}

func statusTransit(transits []resolvedTransit, samples []agentPeerSample) []kmcv1alpha1.RouterTransitStatus {
	if len(transits) == 0 {
		return nil
	}
	byAddr := map[string]agentPeerSample{}
	byName := map[string]agentPeerSample{}
	for _, s := range samples {
		g := strings.TrimSpace(s.Gateway)
		if a := strings.TrimSpace(s.Address); a != "" {
			byAddr[g+"/"+a] = s
		}
		if n := strings.TrimSpace(s.Name); n != "" {
			byName[g+"/"+n] = s
		}
	}
	out := make([]kmcv1alpha1.RouterTransitStatus, 0, len(transits))
	for _, t := range transits {
		st := kmcv1alpha1.RouterTransitStatus{
			Gateway: t.Gateway,
			Network: t.Network,
			Address: t.PrimaryCIDR,
			MAC:     t.MAC,
		}
		if len(t.Peers) > 0 {
			st.Peers = make([]kmcv1alpha1.RouterTransitPeerStatus, 0, len(t.Peers))
			for _, p := range t.Peers {
				peer := kmcv1alpha1.RouterTransitPeerStatus{
					Name:            p.Name,
					RouterNamespace: p.RouterNamespace,
					RouterName:      p.RouterName,
					Address:         p.Address,
				}
				s, ok := byAddr[t.Gateway+"/"+p.Address]
				if !ok {
					s, ok = byName[t.Gateway+"/"+p.Name]
				}
				if ok {
					peer.RTTMs = s.RTTMs
					peer.Loss = s.Loss
					peer.Reachable = s.Reachable
					peer.CheckedAt = strings.TrimSpace(s.CheckedAt)
				}
				st.Peers = append(st.Peers, peer)
			}
		}
		out = append(out, st)
	}
	return out
}

func statusExternal(ext *resolvedExternal) *kmcv1alpha1.RouterExternalStatus {
	if ext == nil {
		return nil
	}
	return &kmcv1alpha1.RouterExternalStatus{
		MultusNetwork: ext.MultusNetwork,
		PrimaryCIDR:   ext.PrimaryCIDR,
		Gateway:       ext.Gateway,
		MAC:           ext.MAC,
		SNAT:          ext.SNAT,
	}
}

func (r *RouterReconciler) buildTailscalePolicy(obj *kmcv1alpha1.Router, ifaces []resolvedInterface) (*rt.PolicyTailscale, error) {
	spec := obj.Spec.Tailscale
	if spec == nil {
		return nil, nil
	}
	vpcCIDRs := make([]string, 0, len(ifaces))
	for _, iface := range ifaces {
		if c := strings.TrimSpace(iface.CIDR); c != "" {
			vpcCIDRs = append(vpcCIDRs, c)
		}
	}
	routes, err := rt.CollectTailscaleRoutes(vpcCIDRs, spec.ExtraRoutes, spec.AdvertiseAttachedVPCs())
	if err != nil {
		return nil, fmt.Errorf("tailscale routes: %w", err)
	}
	forbidden := append([]string{}, r.ClusterPodCIDRs...)
	forbidden = append(forbidden, r.ClusterServiceCIDRs...)
	if err := rt.RejectForbiddenTailscaleRoutes(routes, forbidden); err != nil {
		return nil, fmt.Errorf("tailscale routes: %w", err)
	}
	host := strings.TrimSpace(spec.Hostname)
	if host == "" {
		host = rt.DefaultTailscaleHostname(obj.Namespace, obj.Name)
	}
	return &rt.PolicyTailscale{
		Hostname:          host,
		AuthKeySecretName: strings.TrimSpace(spec.AuthKeySecretRef.Name),
		AuthKeySecretKey:  strings.TrimSpace(spec.AuthKeySecretRef.Key),
		AdvertiseRoutes:   routes,
	}, nil
}

func ifaceSummary(ifaces []resolvedInterface) string {
	if len(ifaces) == 0 {
		return ""
	}
	names := make([]string, 0, len(ifaces))
	for _, i := range ifaces {
		names = append(names, i.VPC)
	}
	return strings.Join(names, ",")
}
