package controller

import (
	"context"
	"fmt"
	"sort"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"sigs.k8s.io/controller-runtime/pkg/client"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	rt "github.com/ianunruh/kmc/internal/router"
)

func (r *RouterReconciler) buildBGPPolicy(
	ctx context.Context,
	obj *kmcv1alpha1.Router,
	ifaces []resolvedInterface,
	transits []resolvedTransit,
) (*rt.PolicyBGP, error) {
	spec := obj.Spec.BGP
	if spec == nil {
		return nil, nil
	}
	if err := rt.RejectReservedASN(spec.ASN, r.ReservedASNs); err != nil {
		return nil, fmt.Errorf("spec.bgp.asn: %w", err)
	}

	importPrefixes, err := rt.CollectBGPImportPrefixes(spec.Import.Prefixes)
	if err != nil {
		return nil, fmt.Errorf("spec.bgp.import.prefixes: %w", err)
	}

	forbidden := append([]string{}, r.ClusterPodCIDRs...)
	forbidden = append(forbidden, r.ClusterServiceCIDRs...)
	vpcCIDRs := make([]string, 0, len(ifaces))
	vpcGateways := make([]string, 0, len(ifaces))
	for _, iface := range ifaces {
		if c := strings.TrimSpace(iface.CIDR); c != "" {
			vpcCIDRs = append(vpcCIDRs, c)
			forbidden = append(forbidden, c)
		}
		if g := strings.TrimSpace(iface.Gateway); g != "" {
			vpcGateways = append(vpcGateways, g)
		}
	}
	if err := rt.RejectForbiddenBGPImport(importPrefixes, forbidden); err != nil {
		return nil, fmt.Errorf("spec.bgp.import.prefixes: %w", err)
	}

	transitAddrs := make([]string, 0, len(transits))
	for _, t := range transits {
		if a := strings.TrimSpace(t.Address); a != "" {
			transitAddrs = append(transitAddrs, a)
		} else if a := strings.TrimSpace(t.PrimaryCIDR); a != "" {
			transitAddrs = append(transitAddrs, a)
		}
	}
	routerID, err := rt.DefaultBGPRouterID(spec.RouterID, transitAddrs, vpcGateways)
	if err != nil {
		return nil, fmt.Errorf("spec.bgp: %w", err)
	}

	maxPrefix := spec.MaxPrefixOrDefault()
	neighbors := make([]rt.PolicyBGPNeighbor, 0)

	atts, err := listAttachmentsForRouter(ctx, r.Client, obj)
	if err != nil {
		return nil, err
	}
	ifaceByVPC := map[string]resolvedInterface{}
	for _, iface := range ifaces {
		ifaceByVPC[vpcKey(iface.Namespace, iface.VPC)] = iface
	}
	for i := range atts {
		n, err := vpcBGPNeighbor(obj, spec, &atts[i], ifaceByVPC, importPrefixes, maxPrefix)
		if err != nil {
			return nil, err
		}
		if n != nil {
			neighbors = append(neighbors, *n)
		}
	}

	tgwNeighbors, err := r.tgwBGPNeighbors(ctx, obj, spec, transits, importPrefixes, maxPrefix)
	if err != nil {
		return nil, err
	}
	neighbors = append(neighbors, tgwNeighbors...)

	sort.Slice(neighbors, func(i, j int) bool {
		return neighbors[i].Name < neighbors[j].Name
	})
	if neighbors == nil {
		neighbors = []rt.PolicyBGPNeighbor{}
	}
	return &rt.PolicyBGP{
		ASN:       spec.ASN,
		RouterID:  routerID,
		BFD:       spec.BFD,
		Neighbors: neighbors,
	}, nil
}

func vpcBGPNeighbor(
	router *kmcv1alpha1.Router,
	spec *kmcv1alpha1.RouterBGPSpec,
	att *kmcv1alpha1.RouterAttachment,
	ifaceByVPC map[string]resolvedInterface,
	importPrefixes []string,
	maxPrefix int32,
) (*rt.PolicyBGPNeighbor, error) {
	if att.Spec.BGP == nil || !att.Spec.BGP.Enabled {
		return nil, nil
	}
	peerASN := att.Spec.BGP.PeerASN
	if !rt.IsPrivateASN(peerASN) {
		return nil, fmt.Errorf("RouterAttachment %s/%s spec.bgp.peerASN must be a 16-bit private ASN", att.Namespace, att.Name)
	}
	if peerASN == spec.ASN {
		return nil, fmt.Errorf("RouterAttachment %s/%s spec.bgp.peerASN %d equals Router.spec.bgp.asn; eBGP requires distinct ASNs", att.Namespace, att.Name, peerASN)
	}
	vpcNS := strings.TrimSpace(att.Namespace)
	vpcName := attachmentVPCName(att)
	iface, ok := ifaceByVPC[vpcKey(vpcNS, vpcName)]
	if !ok {
		return nil, nil
	}
	listen := strings.TrimSpace(att.Spec.BGP.ListenRange)
	if listen == "" {
		listen = strings.TrimSpace(iface.CIDR)
	}
	canon, err := rt.CanonicalIPv4CIDR(listen, "listen range")
	if err != nil {
		return nil, fmt.Errorf("RouterAttachment %s/%s spec.bgp.listenRange: %w", att.Namespace, att.Name, err)
	}
	if cidr := strings.TrimSpace(iface.CIDR); cidr != "" {
		ok, err := rt.CIDRContainsCIDR(cidr, canon)
		if err != nil {
			return nil, fmt.Errorf("RouterAttachment %s/%s spec.bgp.listenRange: %w", att.Namespace, att.Name, err)
		}
		if !ok {
			return nil, fmt.Errorf("RouterAttachment %s/%s spec.bgp.listenRange %s is outside VPC CIDR %s", att.Namespace, att.Name, canon, cidr)
		}
	}
	imp := append([]string{}, importPrefixes...)
	n := &rt.PolicyBGPNeighbor{
		Name:         rt.VPCNeighborName(vpcNS, att.Name),
		Kind:         rt.BGPNeighborListenRange,
		MAC:          strings.ToLower(strings.TrimSpace(iface.MAC)),
		Range:        canon,
		PeerASN:      peerASN,
		Import:       imp,
		Export:       []string{},
		MaxPrefix:    maxPrefix,
		BFD:          spec.BFD,
		UpdateSource: rt.HostFromCIDR(iface.Gateway),
	}
	if ref := att.Spec.BGP.PasswordSecretRef; ref != nil {
		n.PasswordSecretName = strings.TrimSpace(ref.Name)
		n.PasswordSecretKey = strings.TrimSpace(ref.Key)
	}
	return n, nil
}

func (r *RouterReconciler) tgwBGPNeighbors(
	ctx context.Context,
	obj *kmcv1alpha1.Router,
	spec *kmcv1alpha1.RouterBGPSpec,
	transits []resolvedTransit,
	importPrefixes []string,
	maxPrefix int32,
) ([]rt.PolicyBGPNeighbor, error) {
	var list kmcv1alpha1.TransitGatewayList
	if err := r.List(ctx, &list); err != nil {
		return nil, err
	}
	transitByGW := map[string]resolvedTransit{}
	for _, t := range transits {
		transitByGW[t.Gateway] = t
	}
	var out []rt.PolicyBGPNeighbor
	for i := range list.Items {
		tgw := &list.Items[i]
		if tgw.Spec.BGP == nil || !tgw.Spec.BGP.Enabled {
			continue
		}
		local := attachmentForRouter(tgw, obj.Namespace, obj.Name)
		if local == nil || !local.Ready {
			continue
		}
		tr, ok := transitByGW[tgw.Name]
		if !ok {
			continue
		}
		export := []string{}
		if tgw.Spec.BGP.ReexportLearned() {
			export = append([]string{}, importPrefixes...)
		}
		for _, other := range tgw.Status.Attachments {
			if other.Name == local.Name || !other.Ready {
				continue
			}
			peerAddr := strings.TrimSpace(other.Address)
			if peerAddr == "" {
				continue
			}
			peerASN, err := r.peerRouterASN(ctx, other.RouterNamespace, other.RouterName)
			if err != nil {
				return nil, err
			}
			if peerASN == 0 {
				continue
			}
			if peerASN == spec.ASN {
				return nil, fmt.Errorf("TransitGateway %s attachment %s has ASN %d equal to this router; eBGP requires distinct ASNs", tgw.Name, other.Name, peerASN)
			}
			imp := append([]string{}, importPrefixes...)
			exp := append([]string{}, export...)
			out = append(out, rt.PolicyBGPNeighbor{
				Name:         rt.TGWNeighborName(tgw.Name, other.Name),
				Kind:         rt.BGPNeighborEBGP,
				MAC:          strings.ToLower(strings.TrimSpace(tr.MAC)),
				Address:      peerAddr,
				PeerASN:      peerASN,
				Import:       imp,
				Export:       exp,
				MaxPrefix:    maxPrefix,
				BFD:          spec.BFD,
				UpdateSource: rt.HostFromCIDR(tr.Address),
			})
		}
	}
	return out, nil
}

func (r *RouterReconciler) peerRouterASN(ctx context.Context, namespace, name string) (int32, error) {
	namespace = strings.TrimSpace(namespace)
	name = strings.TrimSpace(name)
	if namespace == "" || name == "" {
		return 0, nil
	}
	var peer kmcv1alpha1.Router
	if err := r.Get(ctx, client.ObjectKey{Namespace: namespace, Name: name}, &peer); err != nil {
		if apierrors.IsNotFound(err) {
			return 0, nil
		}
		return 0, err
	}
	if peer.Spec.BGP == nil || peer.Spec.BGP.ASN == 0 {
		return 0, nil
	}
	return peer.Spec.BGP.ASN, nil
}

func bgpPasswordSecretNames(doc *rt.PolicyDoc) []string {
	if doc == nil || doc.BGP == nil {
		return nil
	}
	seen := map[string]struct{}{}
	var out []string
	for _, n := range doc.BGP.Neighbors {
		name := strings.TrimSpace(n.PasswordSecretName)
		if name == "" {
			continue
		}
		if _, ok := seen[name]; ok {
			continue
		}
		seen[name] = struct{}{}
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

func agentSecretNames(obj *kmcv1alpha1.Router, doc *rt.PolicyDoc) []string {
	seen := map[string]struct{}{}
	var out []string
	add := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" {
			return
		}
		if _, ok := seen[name]; ok {
			return
		}
		seen[name] = struct{}{}
		out = append(out, name)
	}
	add(tailscaleAuthSecretName(obj))
	for _, n := range bgpPasswordSecretNames(doc) {
		add(n)
	}
	sort.Strings(out)
	return out
}
