package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// DNSVirtualMachineRef pins a name to one VM lifetime.
type DNSVirtualMachineRef struct {
	// +kubebuilder:validation:MinLength=1
	Namespace string `json:"namespace"`
	// +kubebuilder:validation:MinLength=1
	Name string `json:"name"`
	// +kubebuilder:validation:MinLength=1
	UID string `json:"uid"`
}

// DNSAddressRef selects a KMC resource in the VM namespace, never a literal address.
type DNSAddressRef struct {
	// +kubebuilder:validation:Enum=IPAddress;FloatingIP
	Kind string `json:"kind"`
	// +kubebuilder:validation:MinLength=1
	Name string `json:"name"`
}

type VMDNSBindingSpec struct {
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="vmRef is immutable"
	VMRef     DNSVirtualMachineRef `json:"vmRef"`
	TargetRef DNSAddressRef        `json:"targetRef"`
}

type VMDNSBindingStatus struct {
	// Phase is Pending, Submitted, Observed, Conflict or Error.
	// Observed means ExternalDNS has read the endpoint, not that DNS has propagated.
	Phase              string `json:"phase,omitempty"`
	Address            string `json:"address,omitempty"`
	Message            string `json:"message,omitempty"`
	ObservedGeneration int64  `json:"observedGeneration,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Cluster,shortName=vmdns
// +kubebuilder:printcolumn:name="Namespace",type=string,JSONPath=`.spec.vmRef.namespace`
// +kubebuilder:printcolumn:name="VM",type=string,JSONPath=`.spec.vmRef.name`
// +kubebuilder:printcolumn:name="Address",type=string,JSONPath=`.status.address`
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`

// VMDNSBinding reserves one fully qualified hostname (metadata.name) across
// namespaces. The controller releases the reservation when the VM is deleted.
type VMDNSBinding struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   VMDNSBindingSpec   `json:"spec"`
	Status VMDNSBindingStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

type VMDNSBindingList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []VMDNSBinding `json:"items"`
}

func init() {
	SchemeBuilder.Register(&VMDNSBinding{}, &VMDNSBindingList{})
}
