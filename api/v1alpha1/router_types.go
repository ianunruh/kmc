package v1alpha1

import (
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Router phase values.
const (
	RouterPhasePending = "Pending"
	RouterPhaseReady   = "Ready"
	RouterPhaseError   = "Error"
)

// Condition types for Router.
const (
	RouterConditionReady        = "Ready"
	RouterConditionControlPlane = "ControlPlaneReady"
	RouterConditionPolicy       = "PolicyReady"
	RouterConditionAppliance    = "ApplianceReady"
	RouterConditionAgent        = "AgentReady"
	RouterConditionTailscale    = "TailscaleReady"
	RouterConditionBGP          = "BGPReady"
)

// Finalizer written by the Router controller.
const (
	RouterFinalizer = "kmc.ianunruh.com/router"
)

// Labels / annotations shared with the console router path.
const (
	LabelRole   = "kmc.ianunruh.com/role"
	LabelRouter = "kmc.ianunruh.com/router"
	LabelVPC    = "kmc.ianunruh.com/vpc"

	RoleRouter               = "router"
	ResourceRouterPolicy     = "router-policy"
	ResourceRouterAttachment = "router-attachment"

	AnnotationAgentStatus             = "kmc.ianunruh.com/agent-status"
	AnnotationAgentObservedGeneration = "kmc.ianunruh.com/agent-observed-generation"
	AnnotationAgentLastError          = "kmc.ianunruh.com/agent-last-error"
	AnnotationAgentAppliedAt          = "kmc.ianunruh.com/agent-applied-at"
	AnnotationAgentHeartbeatAt        = "kmc.ianunruh.com/agent-heartbeat-at"
	AnnotationAgentVersion            = "kmc.ianunruh.com/agent-version"
	// AnnotationAgentPeerLatency is JSON of ICMP probes to TransitGateway peers.
	// Written by the router agent on apply/heartbeat; projected into
	// status.transit[].peers.
	AnnotationAgentPeerLatency = "kmc.ianunruh.com/agent-peer-latency"
	// AnnotationAgentTailscale is JSON of Tailscale subnet-router status written
	// by the agent; projected into status.tailscale.
	AnnotationAgentTailscale = "kmc.ianunruh.com/agent-tailscale"
	// AnnotationAgentBGP is JSON of FRR/BGP session and prefix status written
	// by the agent; projected into status.bgp.
	AnnotationAgentBGP = "kmc.ianunruh.com/agent-bgp"

	// AnnotationRecreateAppliance requests a full appliance rebuild: delete the
	// KubeVirt VirtualMachine and cloud-init Secret so the next reconcile remints
	// cloud-init (new agent token) and recreates the VM. Set to a unique nonce
	// (UUID or RFC3339). The controller processes when the value differs from
	// status.applianceRecreateNonce, then records the nonce.
	AnnotationRecreateAppliance = "kmc.ianunruh.com/recreate-appliance"

	// Max Multus NICs (VPCs + optional external + transit) on a single router appliance.
	MaxMultusAttachments = 8

	// Policy ConfigMap data keys.
	RouterPolicyDataKey  = "policy.json"
	RouterAgentScriptKey = "agent.py"
)

// RouterSecretKeyRef names a key in a Secret in the same namespace.
type RouterSecretKeyRef struct {
	// Secret name in the router namespace.
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	Name string `json:"name"`

	// Key within the Secret (e.g. TS_AUTHKEY).
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	Key string `json:"key"`
}

// RouterTailscaleSpec makes the appliance a Tailscale subnet router for
// attached VPC CIDRs. Requires spec.external (the appliance has no default
// route on the pod NIC). Auth key stays in a Secret; it is never written to
// the policy ConfigMap.
type RouterTailscaleSpec struct {
	// Secret containing a tagged Tailscale auth key.
	// +kubebuilder:validation:Required
	AuthKeySecretRef RouterSecretKeyRef `json:"authKeySecretRef"`

	// Tailnet hostname. Empty means kmc-<namespace>-<router>.
	// +optional
	Hostname string `json:"hostname,omitempty"`

	// Advertise attached VPC CIDRs. Defaults to true when omitted.
	// +optional
	AdvertiseVpcCIDRs *bool `json:"advertiseVpcCIDRs,omitempty"`

	// Extra IPv4 CIDRs to advertise in addition to VPC CIDRs.
	// Must not overlap cluster pod/service CIDRs or be 0.0.0.0/0.
	// +optional
	// +listType=atomic
	ExtraRoutes []string `json:"extraRoutes,omitempty"`
}

// AdvertiseAttachedVPCs reports whether VPC CIDRs should be advertised.
func (s *RouterTailscaleSpec) AdvertiseAttachedVPCs() bool {
	if s == nil || s.AdvertiseVpcCIDRs == nil {
		return true
	}
	return *s.AdvertiseVpcCIDRs
}

// Private 16-bit ASN range and the default per-neighbor prefix cap.
const (
	BGPASNMin           int32 = 64512
	BGPASNMax           int32 = 65534
	DefaultBGPMaxPrefix int32 = 32
)

// RouterBGPImportSpec is the fail-closed allow-list of prefixes guests (and
// TransitGateway peers) may announce. Empty import does not enable BGP.
type RouterBGPImportSpec struct {
	// IPv4 prefixes that may be accepted. More-specifics (e.g. /32 inside a
	// /24) are allowed up to maxPrefix. Required; at least one entry.
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinItems=1
	// +listType=atomic
	Prefixes []string `json:"prefixes"`

	// Maximum prefixes accepted from any one neighbor. Defaults to 32.
	// +optional
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=4096
	MaxPrefix int32 `json:"maxPrefix,omitempty"`
}

// RouterBGPSpec is optional ToR/PE BGP identity. Omit for today's static-only
// router. The controller compiles this plus RouterAttachment/TransitGateway
// knobs into policy.json; FRR is an appliance implementation detail.
type RouterBGPSpec struct {
	// Local AS number. Must be a 16-bit private ASN (64512–65534) and not in
	// the controller --reserved-asns list.
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:Minimum=64512
	// +kubebuilder:validation:Maximum=65534
	ASN int32 `json:"asn"`

	// BGP router-id (IPv4). Empty means the first TransitGateway address,
	// else the first attached VPC gateway.
	// +optional
	RouterID string `json:"routerId,omitempty"`

	// Enable BFD on sessions. Defaults to false; holdtime still applies.
	// +optional
	BFD bool `json:"bfd,omitempty"`

	// Fail-closed import allow-list. Required when this block is set.
	// +kubebuilder:validation:Required
	Import RouterBGPImportSpec `json:"import"`
}

// MaxPrefixOrDefault is spec.import.maxPrefix, or DefaultBGPMaxPrefix.
func (s *RouterBGPSpec) MaxPrefixOrDefault() int32 {
	if s == nil || s.Import.MaxPrefix < 1 {
		return DefaultBGPMaxPrefix
	}
	return s.Import.MaxPrefix
}

// RouterExternalSpec configures the optional public Multus gateway (SNAT + FIPs).
type RouterExternalSpec struct {
	// Multus network name (or IPPool name when MultusNetwork matches pool id).
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	MultusNetwork string `json:"multusNetwork"`

	// Optional preferred public IPv4. Empty means allocate from the matching IPPool.
	// +optional
	Address string `json:"address,omitempty"`

	// SNAT (MASQUERADE) for guest egress. Defaults to true when omitted.
	// +optional
	SNAT *bool `json:"snat,omitempty"`
}

// RouterImageRef points at a golden-image PVC (CDI DataVolume source).
type RouterImageRef struct {
	// Kind of image source. Only "pvc" is supported.
	// +kubebuilder:validation:Enum=pvc
	// +kubebuilder:default=pvc
	// +optional
	Kind string `json:"kind,omitempty"`

	// Namespace of the source PVC (e.g. vm-images).
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	Namespace string `json:"namespace"`

	// Name of the source PVC.
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	Name string `json:"name"`
}

// RouterApplianceSpec describes the KubeVirt router VM.
type RouterApplianceSpec struct {
	// Golden image to clone for the root disk.
	// +kubebuilder:validation:Required
	Image RouterImageRef `json:"image"`

	// Optional cluster instance type name.
	// +optional
	InstanceType string `json:"instanceType,omitempty"`

	// CPU cores when not using instanceType.
	// +optional
	// +kubebuilder:validation:Minimum=1
	CPUCores *int32 `json:"cpuCores,omitempty"`

	// Memory quantity when not using instanceType (e.g. 2Gi).
	// +optional
	Memory string `json:"memory,omitempty"`

	// Root disk size (e.g. 20Gi).
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	DiskSize string `json:"diskSize"`

	// Optional storage class for the root DataVolume.
	// +optional
	StorageClass string `json:"storageClass,omitempty"`

	// SSH public keys injected via cloud-init.
	// +kubebuilder:validation:MinItems=1
	SSHPublicKeys []string `json:"sshPublicKeys"`

	// KubeVirt run strategy. Defaults to Always.
	// +optional
	// +kubebuilder:validation:Enum=Always;Halted;Manual;RerunOnFailure
	RunStrategy string `json:"runStrategy,omitempty"`
}

// RouterSpec defines the desired state of a shared router.
// Private VPC NICs come from RouterAttachment objects that reference this
// Router (not from an inline spec.vpcs list).
type RouterSpec struct {
	// Optional public Multus external gateway.
	// +optional
	External *RouterExternalSpec `json:"external,omitempty"`

	// Optional Tailscale subnet router (advertise attached VPC CIDRs).
	// Requires External. Omit (or set null) to disable.
	// +optional
	Tailscale *RouterTailscaleSpec `json:"tailscale,omitempty"`

	// Optional BGP ToR/PE identity (local AS, import allow-list). Omit for
	// static-only. Sessions come from RouterAttachment (listen-range) and
	// TransitGateway.spec.bgp (eBGP on the transit fabric).
	// +optional
	BGP *RouterBGPSpec `json:"bgp,omitempty"`

	// Appliance sizing, image, and access.
	// +kubebuilder:validation:Required
	Appliance RouterApplianceSpec `json:"appliance"`
}

// RouterInterfaceStatus is an observed private interface.
type RouterInterfaceStatus struct {
	// VPC / NAD name.
	// +optional
	VPC string `json:"vpc,omitempty"`

	// Namespace of the VPC. Empty means the router's namespace.
	// +optional
	Namespace string `json:"namespace,omitempty"`

	// Private CIDR.
	// +optional
	CIDR string `json:"cidr,omitempty"`

	// Gateway IPv4 on this interface.
	// +optional
	Gateway string `json:"gateway,omitempty"`

	// MAC address assigned to the Multus NIC.
	// +optional
	MAC string `json:"mac,omitempty"`

	// DHCP domain (e.g. app-net.vpc.local).
	// +optional
	Domain string `json:"domain,omitempty"`
}

// RouterExternalStatus is the observed external gateway.
type RouterExternalStatus struct {
	// Multus network name.
	// +optional
	MultusNetwork string `json:"multusNetwork,omitempty"`

	// Primary public address/prefix (e.g. 74.82.62.10/27).
	// +optional
	PrimaryCIDR string `json:"primaryCidr,omitempty"`

	// Public default gateway.
	// +optional
	Gateway string `json:"gateway,omitempty"`

	// MAC of the external Multus NIC.
	// +optional
	MAC string `json:"mac,omitempty"`

	// Whether SNAT is enabled.
	// +optional
	SNAT bool `json:"snat,omitempty"`
}

// RouterTransitPeerStatus is one other attachment on the same TransitGateway,
// with optional agent-measured ICMP latency.
type RouterTransitPeerStatus struct {
	// Spec attachment name of the peer.
	// +optional
	Name string `json:"name,omitempty"`

	// Peer router namespace.
	// +optional
	RouterNamespace string `json:"routerNamespace,omitempty"`

	// Peer router name.
	// +optional
	RouterName string `json:"routerName,omitempty"`

	// Transit IPv4 of the peer (no prefix).
	// +optional
	Address string `json:"address,omitempty"`

	// ICMP round-trip average in milliseconds from the last probe.
	// Omitted when the peer is unreachable or has not been probed.
	// +optional
	RTTMs *int32 `json:"rttMs,omitempty"`

	// Packet loss percent (0-100) from the last probe.
	// +optional
	Loss *int32 `json:"loss,omitempty"`

	// True when at least one ICMP reply was received.
	// +optional
	Reachable bool `json:"reachable,omitempty"`

	// RFC3339 timestamp of the last probe.
	// +optional
	CheckedAt string `json:"checkedAt,omitempty"`
}

// RouterTransitStatus is an observed TransitGateway NIC on the appliance.
type RouterTransitStatus struct {
	// TransitGateway object name.
	// +optional
	Gateway string `json:"gateway,omitempty"`

	// Multus NAD name in the router namespace (tgw-<gateway>).
	// +optional
	Network string `json:"network,omitempty"`

	// Assigned address/prefix on the transit CIDR (e.g. 10.70.0.1/24).
	// +optional
	Address string `json:"address,omitempty"`

	// MAC of the transit Multus NIC.
	// +optional
	MAC string `json:"mac,omitempty"`

	// Other attachments on this transit fabric, with last-probe latency.
	// +optional
	Peers []RouterTransitPeerStatus `json:"peers,omitempty"`
}

// RouterBGPNeighborStatus is one FRR session as reported by the agent.
// VPC listen-range policy neighbors expand to one entry per speaker IP.
type RouterBGPNeighborStatus struct {
	// Policy neighbor name (vpc:<ns>/<att> or tgw:<gw>/<att>). Shared by
	// every speaker in a listen-range; distinguish those by peerAddress.
	// +optional
	Name string `json:"name,omitempty"`

	// FRR peer state (Established, Active, Idle, …).
	// +optional
	State string `json:"state,omitempty"`

	// Remote IPv4 when known (DHCP speaker or transit peer).
	// +optional
	PeerAddress string `json:"peerAddress,omitempty"`

	// Prefixes received from this peer. Listen-range speakers are one
	// status entry each (not summed onto the compiled session).
	// +optional
	PrefixesReceived int32 `json:"prefixesReceived,omitempty"`

	// Prefixes advertised to this peer.
	// +optional
	PrefixesAdvertised int32 `json:"prefixesAdvertised"`

	// Advertised IPv4 prefixes (Adj-RIB-Out). Capped by the agent.
	// Empty means the agent reported none (VPC listen-range is import-only).
	// +optional
	// +listType=atomic
	Advertised []string `json:"advertised"`

	// Received IPv4 prefixes accepted from this neighbor. Capped by the agent.
	// +optional
	// +listType=atomic
	Received []string `json:"received"`
}

// RouterBGPPrefixStatus is one prefix in the loc-RIB.
type RouterBGPPrefixStatus struct {
	// Learned IPv4 prefix (often a /32 inside the import cover).
	// +optional
	CIDR string `json:"cidr,omitempty"`

	// ECMP next hops.
	// +optional
	// +listType=atomic
	NextHops []string `json:"nextHops,omitempty"`

	// AS_PATH as a string (e.g. "65141").
	// +optional
	Path string `json:"path,omitempty"`
}

// RouterBGPStatus is observed FRR/BGP state from the agent.
type RouterBGPStatus struct {
	// Local AS.
	// +optional
	ASN int32 `json:"asn,omitempty"`

	// Router-id in use.
	// +optional
	RouterID string `json:"routerId,omitempty"`

	// Print-column summary (e.g. "2/3 1 pfx").
	// +optional
	Summary string `json:"summary,omitempty"`

	// Compiled neighbors with last-known session state. Listen-range
	// (VPC) sessions are one entry per speaker, not one per attachment.
	// +optional
	Neighbors []RouterBGPNeighborStatus `json:"neighbors,omitempty"`

	// Learned prefixes (more-specifics inside the import allow-list).
	// +optional
	Prefixes []RouterBGPPrefixStatus `json:"prefixes,omitempty"`

	// Last agent error while installing or configuring FRR.
	// +optional
	LastError string `json:"lastError,omitempty"`
}

// RouterTailscaleStatus is observed Tailscale subnet-router state from the agent.
type RouterTailscaleStatus struct {
	// BackendState from `tailscale status` (Running, NeedsLogin, Stopped, …).
	// +optional
	BackendState string `json:"backendState,omitempty"`

	// Tailnet IPv4 (CGNAT 100.x).
	// +optional
	TailnetIPv4 string `json:"tailnetIPv4,omitempty"`

	// MagicDNS name (no trailing dot).
	// +optional
	DNSName string `json:"dnsName,omitempty"`

	// Routes the agent asked Tailscale to advertise.
	// +optional
	AdvertisedRoutes []string `json:"advertisedRoutes,omitempty"`

	// Routes currently offered (ACL-approved) according to tailscale status.
	// +optional
	ApprovedRoutes []string `json:"approvedRoutes,omitempty"`

	// True when the node is online on the tailnet.
	// +optional
	Online bool `json:"online,omitempty"`

	// True when at least one advertised route is not yet approved.
	// +optional
	NeedsApproval bool `json:"needsApproval,omitempty"`

	// Last agent error while joining or advertising.
	// +optional
	LastError string `json:"lastError,omitempty"`
}

// RouterAgentStatus mirrors agent annotations on the policy ConfigMap.
type RouterAgentStatus struct {
	// Ready | Pending | Error | Stale
	// +optional
	Status string `json:"status,omitempty"`

	// Agent-reported observed policy generation.
	// +optional
	ObservedGeneration string `json:"observedGeneration,omitempty"`

	// Last agent error message.
	// +optional
	LastError string `json:"lastError,omitempty"`

	// Last successful apply timestamp (RFC3339).
	// +optional
	AppliedAt string `json:"appliedAt,omitempty"`

	// Last heartbeat timestamp (RFC3339).
	// +optional
	HeartbeatAt string `json:"heartbeatAt,omitempty"`

	// Agent version / script hash prefix.
	// +optional
	Version string `json:"version,omitempty"`
}

// RouterStatus defines the observed state of Router.
type RouterStatus struct {
	// Phase is a high-level summary: Pending, Ready, or Error.
	// +optional
	Phase string `json:"phase,omitempty"`

	// PolicyConfigMap is the name of the owned policy ConfigMap.
	// +optional
	PolicyConfigMap string `json:"policyConfigMap,omitempty"`

	// PolicyGeneration is the generation embedded in policy.json metadata.
	// +optional
	PolicyGeneration int64 `json:"policyGeneration,omitempty"`

	// Observed private interfaces.
	// +optional
	Interfaces []RouterInterfaceStatus `json:"interfaces,omitempty"`

	// Observed external gateway.
	// +optional
	External *RouterExternalStatus `json:"external,omitempty"`

	// Observed TransitGateway attachments programmed on this router.
	// +optional
	Transit []RouterTransitStatus `json:"transit,omitempty"`

	// Observed Tailscale subnet-router status (omitted when spec.tailscale is unset).
	// +optional
	Tailscale *RouterTailscaleStatus `json:"tailscale,omitempty"`

	// Observed BGP/FRR status (omitted when spec.bgp is unset).
	// +optional
	BGP *RouterBGPStatus `json:"bgp,omitempty"`

	// Appliance VirtualMachine name (same namespace).
	// +optional
	VMName string `json:"vmName,omitempty"`

	// Appliance VM printable status when known.
	// +optional
	VMStatus string `json:"vmStatus,omitempty"`

	// ApplianceReady is true when the VirtualMachine exists and is Ready.
	// +optional
	VMReady bool `json:"vmReady,omitempty"`

	// VMMissing is true when the policy exists but the appliance VM does not.
	// +optional
	VMMissing bool `json:"vmMissing,omitempty"`

	// ApplianceRecreateNonce is the last processed value of
	// annotation kmc.ianunruh.com/recreate-appliance. When the annotation is
	// set to a different value, the controller tears down the appliance VM and
	// cloud-init Secret, then rebuilds them.
	// +optional
	ApplianceRecreateNonce string `json:"applianceRecreateNonce,omitempty"`

	// Agent status projected from policy ConfigMap annotations.
	// +optional
	Agent *RouterAgentStatus `json:"agent,omitempty"`

	// ObservedGeneration is the .metadata.generation last processed.
	// +optional
	ObservedGeneration int64 `json:"observedGeneration,omitempty"`

	// Conditions represent the latest available observations.
	// +optional
	// +listType=map
	// +listMapKey=type
	Conditions []metav1.Condition `json:"conditions,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:shortName=rtr
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`
// +kubebuilder:printcolumn:name="VPCs",type=string,JSONPath=`.status.interfaces[*].vpc`
// +kubebuilder:printcolumn:name="External",type=string,JSONPath=`.status.external.primaryCidr`
// +kubebuilder:printcolumn:name="Tailscale",type=string,JSONPath=`.status.tailscale.tailnetIPv4`
// +kubebuilder:printcolumn:name="BGP",type=string,JSONPath=`.status.bgp.summary`
// +kubebuilder:printcolumn:name="Agent",type=string,JSONPath=`.status.agent.status`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// Router is a namespaced shared router (DHCP/DNS gateway + optional external SNAT).
// It owns the policy ConfigMap, agent RBAC, gateway IPAddress claims, and the
// KubeVirt appliance VirtualMachine. VPC interfaces are selected by
// RouterAttachment objects that reference this Router. FloatingIP and
// PortForward CRs are projected into the policy document; DHCP leases
// project from IPAddress.spec.interface. Optional spec.tailscale makes the
// appliance a Tailscale subnet router for attached VPC CIDRs. Optional
// spec.bgp makes the appliance a ToR/PE: listen-range toward VPC guests and
// eBGP on TransitGateway for learned more-specifics. FRR is not a CR.
//
// GVK: routers.kmc.ianunruh.com (shortName rtr).
type Router struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   RouterSpec   `json:"spec,omitempty"`
	Status RouterStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// RouterList contains a list of Router.
type RouterList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []Router `json:"items"`
}

// RouterLocalRef is a convenience for LocalObjectReference to this router.
func RouterLocalRef(name string) *corev1.LocalObjectReference {
	return &corev1.LocalObjectReference{Name: name}
}

func init() {
	SchemeBuilder.Register(&Router{}, &RouterList{})
}
