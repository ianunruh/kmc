package controller

import (
	"context"
	"fmt"
	"sort"
	"strings"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	"github.com/ianunruh/kmc/internal/ipam"
)

func (r *RouterReconciler) resolveTransitAttachments(ctx context.Context, obj *kmcv1alpha1.Router) ([]resolvedTransit, error) {
	var list kmcv1alpha1.TransitGatewayList
	if err := r.List(ctx, &list); err != nil {
		return nil, err
	}

	macByGW := map[string]string{}
	for _, st := range obj.Status.Transit {
		if st.Gateway != "" && st.MAC != "" {
			macByGW[st.Gateway] = strings.ToLower(st.MAC)
		}
	}

	var out []resolvedTransit
	for i := range list.Items {
		tgw := &list.Items[i]
		att := attachmentForRouter(tgw, obj.Namespace, obj.Name)
		if att == nil || !att.Ready || strings.TrimSpace(att.Address) == "" {
			continue
		}
		prefix := att.PrefixLength
		if prefix == 0 {
			if n, err := ipam.ParseIPv4CIDR(tgw.Spec.CIDR); err == nil {
				ones, _ := n.Mask.Size()
				prefix = int32(ones)
			} else {
				prefix = 24
			}
		}
		mac := macByGW[tgw.Name]
		if mac == "" {
			var err error
			mac, err = ipam.GenerateLocalMAC()
			if err != nil {
				return nil, err
			}
		}
		peers := make([]resolvedPeer, 0)
		routes := make([]resolvedRoute, 0)
		for _, other := range tgw.Status.Attachments {
			if other.Name == att.Name || !other.Ready {
				continue
			}
			via := strings.TrimSpace(other.Address)
			if via == "" {
				continue
			}
			peers = append(peers, resolvedPeer{
				Name:            strings.TrimSpace(other.Name),
				Address:         via,
				RouterName:      strings.TrimSpace(other.RouterName),
				RouterNamespace: strings.TrimSpace(other.RouterNamespace),
			})
			for _, p := range other.Prefixes {
				p = strings.TrimSpace(p)
				if p == "" {
					continue
				}
				routes = append(routes, resolvedRoute{Destination: p, Via: via})
			}
		}
		sort.Slice(peers, func(i, j int) bool {
			if peers[i].Name != peers[j].Name {
				return peers[i].Name < peers[j].Name
			}
			return peers[i].Address < peers[j].Address
		})
		network := strings.TrimSpace(att.Network)
		if network == "" {
			network = kmcv1alpha1.TransitGatewayNetworkName(tgw.Name)
		}
		out = append(out, resolvedTransit{
			Gateway:     tgw.Name,
			Network:     network,
			Address:     strings.TrimSpace(att.Address),
			Prefix:      prefix,
			PrimaryCIDR: fmt.Sprintf("%s/%d", strings.TrimSpace(att.Address), prefix),
			MAC:         mac,
			Peers:       peers,
			Routes:      routes,
			QoS:         qosForPolicy(tgw, att.Name),
		})
	}
	return out, nil
}

func attachmentForRouter(tgw *kmcv1alpha1.TransitGateway, namespace, name string) *kmcv1alpha1.TransitGatewayAttachmentStatus {
	for i := range tgw.Status.Attachments {
		st := &tgw.Status.Attachments[i]
		if st.RouterNamespace == namespace && st.RouterName == name {
			return st
		}
	}
	return nil
}
