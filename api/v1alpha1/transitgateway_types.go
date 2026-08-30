package v1alpha1

import (
	"strings"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// TransitGateway phase values.
const (
	TransitGatewayPhasePending = "Pending"
	TransitGatewayPhaseReady   = "Ready"
	TransitGatewayPhaseError   = "Error"
)

// Condition types for TransitGateway.
const (
	TransitGatewayConditionReady = "Ready"
)

// Finalizer written by the TransitGateway controller.
const (
	TransitGatewayFinalizer = "kmc.ianunruh.com/transitgateway"
)

// Labels / annotations for transit NADs and IP claims.
const (
	LabelTransitGateway      = "kmc.ianunruh.com/transit-gateway"
	ResourceTransitGateway   = "transit-gateway"
	AnnotationTransitGateway = "kmc.ianunruh.com/transit-gateway"
)

// TransitGatewayNetworkName is the Multus NAD name cloned into each attached
// router namespace (tgw-<name>).
func TransitGatewayNetworkName(tgwName string) string {
	return "tgw-" + strings.TrimSpace(tgwName)
}

// TransitGatewayAttachment is one router spoke on the transit fabric.
type TransitGatewayAttachment struct {
	// Unique name for this attachment (status key).
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	Name string `json:"name"`

	// Router to attach. namespace and name are required.
	// +kubebuilder:validation:Required
	RouterRef corev1.ObjectReference `json:"routerRef"`

	// Optional preferred IPv4 on the transit CIDR. Empty means allocate.
	// +optional
	Address string `json:"address,omitempty"`

	// Extra CIDRs advertised to other attachments (e.g. a region aggregate).
	// The router's attached VPC CIDRs are always advertised in addition.
	// Static prefixes stay on the ip-route path; they are never BGP-exported.
	// +optional
	Prefixes []string `json:"prefixes,omitempty"`
}

// TransitGatewayBGPSpec enables eBGP among attachments whose Routers have
// spec.bgp.asn. Static spec.attachments[].prefixes still apply. Learned
// more-specifics (exportLearned) ride BGP; do not also list those covers
// as static prefixes.
type TransitGatewayBGPSpec struct {
	// Form eBGP sessions on the transit fabric between BGP-capable routers.
	Enabled bool `json:"enabled"`

	// Re-advertise imported prefixes (Router.spec.bgp.import) to other
	// attachments. Defaults to true. Static aggregates are never exported.
	// +optional
	ExportLearned *bool `json:"exportLearned,omitempty"`
}

// ReexportLearned reports whether learned prefixes should be advertised to
// other TGW attachments. Defaults to true when the BGP block is set.
func (s *TransitGatewayBGPSpec) ReexportLearned() bool {
	if s == nil || s.ExportLearned == nil {
		return true
	}
	return *s.ExportLearned
}

// TransitGatewayQoS simulates WAN characteristics on the transit fabric.
// The router agent applies this as egress `tc qdisc ... netem` on each
// attachment's transit NIC. Omitted or empty means no shaping.
//
// Delay is one-way. Each side of a pair delays egress toward the peer, so
// ping RTT is about 2× the path delay. Use paths for different latencies
// (iad↔ord vs iad↔pdx); delay is the default for pairs not listed.
type TransitGatewayQoS struct {
	// Default one-way delay for attachment pairs not listed in paths
	// (tc netem TIME). Examples: "50ms", "1s", "800us". Zero ("0ms") means
	// no default delay. Pairs in paths always override this.
	// +optional
	// +kubebuilder:validation:Pattern=`^([0-9]+(\.[0-9]+)?)(us|ms|s)$`
	Delay string `json:"delay,omitempty"`

	// Optional jitter added to the default delay (tc netem). Requires delay.
	// +optional
	// +kubebuilder:validation:Pattern=`^([0-9]+(\.[0-9]+)?)(us|ms|s)$`
	Jitter string `json:"jitter,omitempty"`

	// Per-pair delays. Each entry is an undirected pair of attachment names;
	// the same one-way delay is applied in both directions.
	// +optional
	// +listType=atomic
	Paths []TransitGatewayQoSPath `json:"paths,omitempty"`
}

// TransitGatewayQoSPath is a symmetric delay between two attachments.
type TransitGatewayQoSPath struct {
	// Two attachment names (spec.attachments[].name). Order does not matter.
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinItems=2
	// +kubebuilder:validation:MaxItems=2
	// +listType=atomic
	Attachments []string `json:"attachments"`

	// One-way delay for this pair (tc netem TIME). Applied on each side's
	// egress toward the other. "0ms" overrides spec.qos.delay (no delay).
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:Pattern=`^([0-9]+(\.[0-9]+)?)(us|ms|s)$`
	Delay string `json:"delay"`

	// Optional jitter added to this path's delay. Requires a non-zero delay.
	// +optional
	// +kubebuilder:validation:Pattern=`^([0-9]+(\.[0-9]+)?)(us|ms|s)$`
	Jitter string `json:"jitter,omitempty"`
}

// TransitGatewaySpec defines a cluster-scoped transit fabric (shared VLAN +
// per-router IPs + propagated routes). AWS Transit Gateway analogue.
type TransitGatewaySpec struct {
	// Transit IPv4 CIDR (e.g. 10.70.0.0/24). Attachment addresses are taken
	// from this range.
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	CIDR string `json:"cidr"`

	// VLANPool to allocate (or pin) a VLAN from.
	// +kubebuilder:validation:Required
	VLANPoolRef corev1.LocalObjectReference `json:"vlanPoolRef"`

	// Optional pinned VLAN id. Empty (0) means allocate the next free id.
	// +optional
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=4094
	VLAN int32 `json:"vlan,omitempty"`

	// Optional WAN simulation applied on each attachment's transit NIC.
	// +optional
	QoS *TransitGatewayQoS `json:"qos,omitempty"`

	// Optional eBGP mesh on the transit CIDR for learned more-specifics.
	// Omit to keep static-only prefix propagation.
	// +optional
	BGP *TransitGatewayBGPSpec `json:"bgp,omitempty"`

	// Router attachments. Each gets a Multus NIC on the transit VLAN.
	// +optional
	Attachments []TransitGatewayAttachment `json:"attachments,omitempty"`
}

// TransitGatewayAttachmentStatus is the observed state of one spoke.
type TransitGatewayAttachmentStatus struct {
	// Spec attachment name.
	// +optional
	Name string `json:"name,omitempty"`

	// Router namespace.
	// +optional
	RouterNamespace string `json:"routerNamespace,omitempty"`

	// Router name.
	// +optional
	RouterName string `json:"routerName,omitempty"`

	// Assigned transit IPv4.
	// +optional
	Address string `json:"address,omitempty"`

	// Prefix length of the transit CIDR.
	// +optional
	PrefixLength int32 `json:"prefixLength,omitempty"`

	// Multus NAD name in the router namespace.
	// +optional
	Network string `json:"network,omitempty"`

	// CIDRs advertised to other attachments (VPC CIDRs + spec.prefixes).
	// +optional
	Prefixes []string `json:"prefixes,omitempty"`

	// True when NAD + address are ready for the router to program.
	// +optional
	Ready bool `json:"ready,omitempty"`

	// Human-readable attachment error or pending reason.
	// +optional
	Message string `json:"message,omitempty"`
}

// TransitGatewayStatus defines the observed state of TransitGateway.
type TransitGatewayStatus struct {
	// Phase is a high-level summary: Pending, Ready, or Error.
	// +optional
	Phase string `json:"phase,omitempty"`

	// VLAN assigned from the VLANPool (immutable once set).
	// +optional
	VLAN int32 `json:"vlan,omitempty"`

	// Bridge copied from the VLANPool at assignment time.
	// +optional
	Bridge string `json:"bridge,omitempty"`

	// Multus NAD name cloned into attachment namespaces.
	// +optional
	Network string `json:"network,omitempty"`

	// Observed attachments.
	// +optional
	Attachments []TransitGatewayAttachmentStatus `json:"attachments,omitempty"`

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
// +kubebuilder:resource:scope=Cluster,shortName=tgw
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`
// +kubebuilder:printcolumn:name="VLAN",type=integer,JSONPath=`.status.vlan`
// +kubebuilder:printcolumn:name="CIDR",type=string,JSONPath=`.spec.cidr`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// TransitGateway is a cluster-scoped hub that interconnects Routers over a
// dedicated VLAN. Each attachment is a NIC on that L2 plus routes for the
// other attachments' advertised prefixes. Not a tenant VPC (no DHCP, no
// single .1 gateway) and not spec.external (that remains IGW/NAT).
type TransitGateway struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   TransitGatewaySpec   `json:"spec,omitempty"`
	Status TransitGatewayStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// TransitGatewayList contains a list of TransitGateway.
type TransitGatewayList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []TransitGateway `json:"items"`
}

func init() {
	SchemeBuilder.Register(&TransitGateway{}, &TransitGatewayList{})
}
