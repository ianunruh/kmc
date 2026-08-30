// Package router holds pure helpers for shared-router policy documents and naming.
package router

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// PolicyAPIVersion and PolicyKind match the console RouterPolicyDoc contract.
const (
	PolicyAPIVersion = "kmc.ianunruh.com/v1alpha1"
	PolicyKind       = "RouterPolicy"

	// ConfigMapNamePrefix is used as kmc-router-<name>.
	ConfigMapNamePrefix = "kmc-router-"
	// ServiceAccountNamePrefix is used as kmc-router-<name>.
	ServiceAccountNamePrefix = "kmc-router-"
	// RoleNamePrefix is used as kmc-router-<name>.
	RoleNamePrefix = "kmc-router-"

	DefaultDHCPLeaseTime = "12h"
	ParentDNSDomain      = "vpc.local"
)

// PolicyDoc is the JSON document stored in the router policy ConfigMap (policy.json).
// Shape matches console RouterPolicyDoc so the same in-guest agent can apply it.
type PolicyDoc struct {
	APIVersion    string              `json:"apiVersion"`
	Kind          string              `json:"kind"`
	Metadata      PolicyMetadata      `json:"metadata"`
	Interfaces    []PolicyInterface   `json:"interfaces"`
	External      *PolicyExternal     `json:"external"`
	Transit       []PolicyTransit     `json:"transit"`
	Tailscale     *PolicyTailscale    `json:"tailscale,omitempty"`
	BGP           *PolicyBGP          `json:"bgp,omitempty"`
	ClusterRoutes []string            `json:"clusterRoutes"`
	Leases        []PolicyLease       `json:"leases"`
	FloatingIPs   []PolicyFloatingIP  `json:"floatingIPs"`
	PortForwards  []PolicyPortForward `json:"portForwards"`
}

// PolicyTailscale is the subnet-router block (no auth key).
type PolicyTailscale struct {
	Hostname          string   `json:"hostname"`
	AuthKeySecretName string   `json:"authKeySecretName"`
	AuthKeySecretKey  string   `json:"authKeySecretKey"`
	AdvertiseRoutes   []string `json:"advertiseRoutes"`
}

// Policy BGP neighbor kinds compiled by the controller (not user-authored).
const (
	BGPNeighborListenRange = "listenRange"
	BGPNeighborEBGP        = "ebgp"
)

// PolicyBGP is the compiled ToR/PE BGP block (no raw FRR config).
type PolicyBGP struct {
	ASN       int32               `json:"asn"`
	RouterID  string              `json:"routerId"`
	BFD       bool                `json:"bfd,omitempty"`
	Neighbors []PolicyBGPNeighbor `json:"neighbors"`
}

// PolicyBGPNeighbor is one listen-range (VPC guests) or eBGP (transit) session.
type PolicyBGPNeighbor struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	MAC       string   `json:"mac,omitempty"`
	Range     string   `json:"range,omitempty"`
	Address   string   `json:"address,omitempty"`
	PeerASN   int32    `json:"peerASN"`
	Import    []string `json:"import"`
	Export    []string `json:"export"`
	MaxPrefix int32    `json:"maxPrefix,omitempty"`
	BFD       bool     `json:"bfd,omitempty"`
	// Local IPv4 used as BGP update-source (VPC gateway or transit address).
	UpdateSource string `json:"updateSource,omitempty"`
	// Secret in the router namespace; agent reads it. Never the secret value.
	PasswordSecretName string `json:"passwordSecretName,omitempty"`
	PasswordSecretKey  string `json:"passwordSecretKey,omitempty"`
}

// PolicyMetadata is embedded in policy.json (not Kubernetes metadata).
type PolicyMetadata struct {
	Name       string `json:"name"`
	Namespace  string `json:"namespace"`
	Generation int64  `json:"generation"`
}

// PolicyInterface is one private VPC attachment.
type PolicyInterface struct {
	VPC       string     `json:"vpc"`
	Namespace string     `json:"namespace,omitempty"`
	CIDR      string     `json:"cidr"`
	Gateway   string     `json:"gateway"`
	MAC       string     `json:"mac"`
	Domain    string     `json:"domain"`
	DHCP      PolicyDHCP `json:"dhcp"`
}

// PolicyTransit is one TransitGateway NIC plus routes via other attachments.
type PolicyTransit struct {
	Gateway string              `json:"gateway"`
	MAC     string              `json:"mac"`
	Address string              `json:"address"`
	Network string              `json:"network,omitempty"`
	Peers   []PolicyTransitPeer `json:"peers"`
	Routes  []PolicyRoute       `json:"routes"`
	QoS     *PolicyTransitQoS   `json:"qos,omitempty"`
}

// PolicyTransitPeer is another attachment on the same TransitGateway.
// The agent pings Address from the transit NIC to report RTT.
type PolicyTransitPeer struct {
	// Spec attachment name.
	Name string `json:"name,omitempty"`
	// Transit IPv4 of the peer (no prefix).
	Address string `json:"address"`
	// Peer router name.
	Router string `json:"router,omitempty"`
	// Peer router namespace.
	Namespace string `json:"namespace,omitempty"`
}

// PolicyTransitQoS is WAN simulation applied with tc netem on the transit NIC.
type PolicyTransitQoS struct {
	// Default one-way egress delay for unmatched destinations (tc netem TIME).
	Delay string `json:"delay,omitempty"`
	// Optional jitter added to the default delay.
	Jitter string `json:"jitter,omitempty"`
	// Per-destination overrides (peer prefixes / transit /32).
	Rules []PolicyTransitQoSRule `json:"rules,omitempty"`
}

// PolicyTransitQoSRule is one destination prefix with its own netem delay.
type PolicyTransitQoSRule struct {
	Destination string `json:"dst"`
	Delay       string `json:"delay,omitempty"`
	Jitter      string `json:"jitter,omitempty"`
}

// PolicyRoute is a static IPv4 route programmed on a transit NIC.
type PolicyRoute struct {
	Destination string `json:"dst"`
	Via         string `json:"via"`
}

// PolicyDHCP configures dnsmasq for an interface.
type PolicyDHCP struct {
	Enabled       bool   `json:"enabled"`
	LeaseTime     string `json:"leaseTime"`
	Authoritative bool   `json:"authoritative,omitempty"`
}

// PolicyExternal is the optional public Multus gateway.
type PolicyExternal struct {
	MultusNetwork string `json:"multusNetwork"`
	PrimaryCIDR   string `json:"primaryCidr,omitempty"`
	Gateway       string `json:"gateway,omitempty"`
	MAC           string `json:"mac,omitempty"`
	SNAT          bool   `json:"snat,omitempty"`
}

// PolicyLease is a static DHCP lease (projected from IPAddress).
type PolicyLease struct {
	VPC       string `json:"vpc"`
	Namespace string `json:"namespace,omitempty"`
	MAC       string `json:"mac"`
	IP        string `json:"ip"`
	Hostname  string `json:"hostname"`
	VM        string `json:"vm,omitempty"`
}

// PolicyFloatingIP is a 1:1 public↔private mapping.
type PolicyFloatingIP struct {
	ID       string `json:"id"`
	Public   string `json:"public"`
	Prefix   int    `json:"prefix"`
	Private  string `json:"private,omitempty"`
	TargetVM string `json:"targetVm,omitempty"`
	VPC      string `json:"vpc,omitempty"`
	Protocol string `json:"protocol,omitempty"`
}

// PolicyPortForward is a port-level DNAT rule.
type PolicyPortForward struct {
	ID          string `json:"id"`
	Public      string `json:"public"`
	PublicPort  int32  `json:"publicPort"`
	Private     string `json:"private"`
	PrivatePort int32  `json:"privatePort"`
	Protocol    string `json:"protocol"`
	TargetVM    string `json:"targetVm,omitempty"`
	VPC         string `json:"vpc,omitempty"`
}

// ConfigMapName returns the policy ConfigMap name for a router.
func ConfigMapName(routerName string) string {
	return ConfigMapNamePrefix + strings.TrimSpace(routerName)
}

// ServiceAccountName returns the agent ServiceAccount name.
func ServiceAccountName(routerName string) string {
	return ServiceAccountNamePrefix + strings.TrimSpace(routerName)
}

// RoleName returns the agent Role / RoleBinding name.
func RoleName(routerName string) string {
	return RoleNamePrefix + strings.TrimSpace(routerName)
}

// CloudInitSecretName returns the cloud-init user-data Secret name.
func CloudInitSecretName(routerName string) string {
	return strings.TrimSpace(routerName) + "-cloudinit"
}

// DefaultDomain returns the DHCP/DNS zone for a VPC (console parity).
func DefaultDomain(vpcName string) string {
	return strings.TrimSpace(vpcName) + "." + ParentDNSDomain
}

// EmptyPolicyDoc returns a minimal policy document.
func EmptyPolicyDoc(routerName, namespace string) PolicyDoc {
	return PolicyDoc{
		APIVersion: PolicyAPIVersion,
		Kind:       PolicyKind,
		Metadata: PolicyMetadata{
			Name:       strings.TrimSpace(routerName),
			Namespace:  strings.TrimSpace(namespace),
			Generation: 1,
		},
		Interfaces:    []PolicyInterface{},
		External:      nil,
		Transit:       []PolicyTransit{},
		ClusterRoutes: []string{},
		Leases:        []PolicyLease{},
		FloatingIPs:   []PolicyFloatingIP{},
		PortForwards:  []PolicyPortForward{},
	}
}

// ParsePolicyDoc unmarshals policy.json; returns nil, nil when raw is empty.
func ParsePolicyDoc(raw string) (*PolicyDoc, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var doc PolicyDoc
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		return nil, fmt.Errorf("parse policy.json: %w", err)
	}
	if doc.APIVersion == "" {
		doc.APIVersion = PolicyAPIVersion
	}
	if doc.Kind == "" {
		doc.Kind = PolicyKind
	}
	if doc.Interfaces == nil {
		doc.Interfaces = []PolicyInterface{}
	}
	if doc.Transit == nil {
		doc.Transit = []PolicyTransit{}
	}
	if doc.ClusterRoutes == nil {
		doc.ClusterRoutes = []string{}
	}
	if doc.Leases == nil {
		doc.Leases = []PolicyLease{}
	}
	if doc.FloatingIPs == nil {
		doc.FloatingIPs = []PolicyFloatingIP{}
	}
	if doc.PortForwards == nil {
		doc.PortForwards = []PolicyPortForward{}
	}
	if doc.Tailscale != nil && doc.Tailscale.AdvertiseRoutes == nil {
		doc.Tailscale.AdvertiseRoutes = []string{}
	}
	normalizeBGP(&doc)
	return &doc, nil
}

// MarshalPolicyDoc returns pretty-printed JSON (console uses 2-space indent).
// Empty lists are emitted as [] (never null) so re-parse + re-render is stable.
// Projected list fields are sorted for deterministic generation fingerprints.
func MarshalPolicyDoc(doc *PolicyDoc) (string, error) {
	if doc == nil {
		return "", fmt.Errorf("policy doc is nil")
	}
	normalizePolicySlices(doc)
	sortPolicyLists(doc)
	b, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return "", err
	}
	return string(b) + "\n", nil
}

// normalizePolicySlices ensures list fields are non-nil so JSON uses [] not null.
func normalizePolicySlices(doc *PolicyDoc) {
	if doc == nil {
		return
	}
	if doc.Interfaces == nil {
		doc.Interfaces = []PolicyInterface{}
	}
	if doc.Transit == nil {
		doc.Transit = []PolicyTransit{}
	}
	if doc.ClusterRoutes == nil {
		doc.ClusterRoutes = []string{}
	}
	if doc.Leases == nil {
		doc.Leases = []PolicyLease{}
	}
	if doc.FloatingIPs == nil {
		doc.FloatingIPs = []PolicyFloatingIP{}
	}
	if doc.PortForwards == nil {
		doc.PortForwards = []PolicyPortForward{}
	}
	if doc.Tailscale != nil && doc.Tailscale.AdvertiseRoutes == nil {
		doc.Tailscale.AdvertiseRoutes = []string{}
	}
	normalizeBGP(doc)
}

func normalizeBGP(doc *PolicyDoc) {
	if doc == nil || doc.BGP == nil {
		return
	}
	if doc.BGP.Neighbors == nil {
		doc.BGP.Neighbors = []PolicyBGPNeighbor{}
	}
	for i := range doc.BGP.Neighbors {
		if doc.BGP.Neighbors[i].Import == nil {
			doc.BGP.Neighbors[i].Import = []string{}
		}
		if doc.BGP.Neighbors[i].Export == nil {
			doc.BGP.Neighbors[i].Export = []string{}
		}
	}
}

// PortForwardID builds a stable id for a port-forward rule.
func PortForwardID(publicAddr, protocol string, publicPort int32) string {
	return fmt.Sprintf("%s-%s-%d", strings.TrimSpace(publicAddr), strings.ToLower(strings.TrimSpace(protocol)), publicPort)
}

// FloatingIPID builds a stable id for a floating IP entry (public address).
func FloatingIPID(publicAddr string) string {
	return strings.TrimSpace(publicAddr)
}

// DefaultDHCP returns the console-default DHCP block for an interface.
func DefaultDHCP() PolicyDHCP {
	return PolicyDHCP{
		Enabled:       true,
		LeaseTime:     DefaultDHCPLeaseTime,
		Authoritative: true,
	}
}

// PolicyEqualDesired compares control-plane-owned sections (ignores generation).
// Used to decide whether to bump policy generation.
//
// Normalizes nil vs empty slices and sorts projected list fields so apiserver
// List order cannot look like a desired change (which races generation upward:
// ConfigMap write → agent apply → annotation watch → reconcile → bump).
func PolicyEqualDesired(a, b *PolicyDoc) bool {
	if a == nil || b == nil {
		return a == b
	}
	ac := *a
	bc := *b
	ac.Metadata.Generation = 0
	bc.Metadata.Generation = 0
	normalizePolicySlices(&ac)
	normalizePolicySlices(&bc)
	// Defensive: compare in sorted order even if a caller forgot to sort on write.
	sortPolicyLists(&ac)
	sortPolicyLists(&bc)
	aj, _ := json.Marshal(ac)
	bj, _ := json.Marshal(bc)
	return string(aj) == string(bj)
}

// sortPolicyLists sorts leases / floatingIPs / portForwards for stable compare.
func sortPolicyLists(doc *PolicyDoc) {
	if doc == nil {
		return
	}
	if len(doc.Transit) > 1 {
		sort.Slice(doc.Transit, func(i, j int) bool {
			return doc.Transit[i].Gateway < doc.Transit[j].Gateway
		})
	}
	for i := range doc.Transit {
		if len(doc.Transit[i].Routes) > 1 {
			sort.Slice(doc.Transit[i].Routes, func(a, b int) bool {
				if doc.Transit[i].Routes[a].Destination != doc.Transit[i].Routes[b].Destination {
					return doc.Transit[i].Routes[a].Destination < doc.Transit[i].Routes[b].Destination
				}
				return doc.Transit[i].Routes[a].Via < doc.Transit[i].Routes[b].Via
			})
		}
		if doc.Transit[i].Routes == nil {
			doc.Transit[i].Routes = []PolicyRoute{}
		}
		if doc.Transit[i].Peers == nil {
			doc.Transit[i].Peers = []PolicyTransitPeer{}
		}
		if len(doc.Transit[i].Peers) > 1 {
			sort.Slice(doc.Transit[i].Peers, func(a, b int) bool {
				if doc.Transit[i].Peers[a].Name != doc.Transit[i].Peers[b].Name {
					return doc.Transit[i].Peers[a].Name < doc.Transit[i].Peers[b].Name
				}
				return doc.Transit[i].Peers[a].Address < doc.Transit[i].Peers[b].Address
			})
		}
		if doc.Transit[i].QoS != nil && len(doc.Transit[i].QoS.Rules) > 1 {
			sort.Slice(doc.Transit[i].QoS.Rules, func(a, b int) bool {
				return doc.Transit[i].QoS.Rules[a].Destination < doc.Transit[i].QoS.Rules[b].Destination
			})
		}
	}
	if len(doc.ClusterRoutes) > 1 {
		sort.Strings(doc.ClusterRoutes)
	}
	if len(doc.Leases) > 1 {
		sort.Slice(doc.Leases, func(i, j int) bool {
			if doc.Leases[i].Namespace != doc.Leases[j].Namespace {
				return doc.Leases[i].Namespace < doc.Leases[j].Namespace
			}
			if doc.Leases[i].VPC != doc.Leases[j].VPC {
				return doc.Leases[i].VPC < doc.Leases[j].VPC
			}
			if doc.Leases[i].IP != doc.Leases[j].IP {
				return doc.Leases[i].IP < doc.Leases[j].IP
			}
			return doc.Leases[i].MAC < doc.Leases[j].MAC
		})
	}
	if len(doc.FloatingIPs) > 1 {
		sort.Slice(doc.FloatingIPs, func(i, j int) bool {
			return doc.FloatingIPs[i].Public < doc.FloatingIPs[j].Public
		})
	}
	if len(doc.PortForwards) > 1 {
		sort.Slice(doc.PortForwards, func(i, j int) bool {
			return doc.PortForwards[i].ID < doc.PortForwards[j].ID
		})
	}
	if doc.Tailscale != nil && len(doc.Tailscale.AdvertiseRoutes) > 1 {
		sort.Slice(doc.Tailscale.AdvertiseRoutes, func(i, j int) bool {
			return doc.Tailscale.AdvertiseRoutes[i] < doc.Tailscale.AdvertiseRoutes[j]
		})
	}
	if doc.BGP != nil && len(doc.BGP.Neighbors) > 1 {
		sort.Slice(doc.BGP.Neighbors, func(i, j int) bool {
			return doc.BGP.Neighbors[i].Name < doc.BGP.Neighbors[j].Name
		})
	}
	if doc.BGP != nil {
		for i := range doc.BGP.Neighbors {
			if len(doc.BGP.Neighbors[i].Import) > 1 {
				sort.Slice(doc.BGP.Neighbors[i].Import, func(a, b int) bool {
					return doc.BGP.Neighbors[i].Import[a] < doc.BGP.Neighbors[i].Import[b]
				})
			}
			if len(doc.BGP.Neighbors[i].Export) > 1 {
				sort.Slice(doc.BGP.Neighbors[i].Export, func(a, b int) bool {
					return doc.BGP.Neighbors[i].Export[a] < doc.BGP.Neighbors[i].Export[b]
				})
			}
		}
	}
}
