package v1alpha1

import (
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// RouterAttachment phase values.
const (
	RouterAttachmentPhasePending = "Pending"
	RouterAttachmentPhaseReady   = "Ready"
	RouterAttachmentPhaseError   = "Error"
)

// Condition types for RouterAttachment.
const (
	RouterAttachmentConditionReady = "Ready"
)

// Finalizer written by the RouterAttachment controller.
const (
	RouterAttachmentFinalizer = "kmc.ianunruh.com/routerattachment"
)

// RouterAttachmentRouterRef identifies the Router this attachment binds.
type RouterAttachmentRouterRef struct {
	// Name of the Router.
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:MinLength=1
	Name string `json:"name"`

	// Namespace of the Router. Empty means this object's namespace.
	// Cross-namespace attach is how AZ VPCs share a region router.
	// +optional
	Namespace string `json:"namespace,omitempty"`
}

// RouterAttachmentSpec binds a VPC to a Router (private Multus NIC + DHCP/DNS).
// The object lives in the VPC's namespace. A VPC may have at most one
// non-deleting attachment.
type RouterAttachmentSpec struct {
	// Router to attach.
	// +kubebuilder:validation:Required
	RouterRef RouterAttachmentRouterRef `json:"routerRef"`

	// VPC to attach (same namespace as this object).
	// +kubebuilder:validation:Required
	VPCRef corev1.LocalObjectReference `json:"vpcRef"`

	// Optional gateway IPv4 inside the VPC CIDR. Empty means the VPC gateway
	// or the first usable host.
	// +optional
	Gateway string `json:"gateway,omitempty"`

	// Optional BGP listen-range toward guests on this VPC (e.g. MetalLB
	// speakers). Requires Router.spec.bgp. Node IPs are DHCP and are not
	// listed here.
	// +optional
	BGP *RouterAttachmentBGPSpec `json:"bgp,omitempty"`
}

// RouterAttachmentBGPSpec is a tenant-side BGP session on the VPC NIC.
// The controller compiles a listen range on the gateway (.1), not a
// neighbor per node.
type RouterAttachmentBGPSpec struct {
	// Enable the listen-range session. Requires Router.spec.bgp.
	Enabled bool `json:"enabled"`

	// Remote ASN (guest speakers). Must differ from Router.spec.bgp.asn.
	// +kubebuilder:validation:Minimum=64512
	// +kubebuilder:validation:Maximum=65534
	PeerASN int32 `json:"peerASN,omitempty"`

	// Listen range. Empty means the attachment CIDR (VPC /24).
	// +optional
	ListenRange string `json:"listenRange,omitempty"`

	// Optional TCP MD5 password. The Secret must live in the Router
	// namespace (the agent ServiceAccount is namespaced there). Never
	// projected into policy.json — name/key only.
	// +optional
	PasswordSecretRef *RouterSecretKeyRef `json:"passwordSecretRef,omitempty"`
}

// RouterAttachmentStatus is the observed state of a VPC↔Router join.
type RouterAttachmentStatus struct {
	// Phase is a high-level summary: Pending, Ready, or Error.
	// +optional
	Phase string `json:"phase,omitempty"`

	// Private CIDR of the attached VPC.
	// +optional
	CIDR string `json:"cidr,omitempty"`

	// Gateway IPv4 programmed on the router interface.
	// +optional
	Gateway string `json:"gateway,omitempty"`

	// MAC assigned to the router Multus NIC.
	// +optional
	MAC string `json:"mac,omitempty"`

	// DHCP domain (e.g. app-net.vpc.local).
	// +optional
	Domain string `json:"domain,omitempty"`

	// Prefix length of the VPC CIDR.
	// +optional
	PrefixLength int32 `json:"prefixLength,omitempty"`

	// Programmed is true when the Router has this VPC in status.interfaces.
	// +optional
	Programmed bool `json:"programmed,omitempty"`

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
// +kubebuilder:resource:shortName=rtratt
// +kubebuilder:printcolumn:name="Router",type=string,JSONPath=`.spec.routerRef.name`
// +kubebuilder:printcolumn:name="VPC",type=string,JSONPath=`.spec.vpcRef.name`
// +kubebuilder:printcolumn:name="Gateway",type=string,JSONPath=`.status.gateway`
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// RouterAttachment is a namespaced join between a Router and a VPC.
// It replaces Router.spec.vpcs: create an attachment (in the VPC namespace)
// to add a private interface on the router appliance.
//
// GVK: routerattachments.kmc.ianunruh.com (shortName rtratt).
type RouterAttachment struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   RouterAttachmentSpec   `json:"spec,omitempty"`
	Status RouterAttachmentStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// RouterAttachmentList contains a list of RouterAttachment.
type RouterAttachmentList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []RouterAttachment `json:"items"`
}

func init() {
	SchemeBuilder.Register(&RouterAttachment{}, &RouterAttachmentList{})
}
