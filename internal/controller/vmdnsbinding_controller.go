package controller

import (
	"context"
	"net/netip"
	"reflect"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/validation"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/handler"

	kmc "github.com/ianunruh/kmc/api/v1alpha1"
)

const (
	dnsNamespace      = "kmc-system"
	dnsConfigName     = "kmc-vm-dns"
	dnsNamespaceIndex = "spec.vmRef.namespace"
)

type VMDNSBindingReconciler struct {
	client.Client
	// Direct reads keep ExternalDNS optional and require only namespaced RBAC.
	APIReader client.Reader
}

// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=vmdnsbindings,verbs=get;list;watch;delete
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=vmdnsbindings/status,verbs=get;patch;update
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=vmdnsbindings/finalizers,verbs=update
// +kubebuilder:rbac:groups=externaldns.k8s.io,resources=dnsendpoints,verbs=get;create;update;delete,namespace=kmc-system

func (r *VMDNSBindingReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	var binding kmc.VMDNSBinding
	if err := r.Get(ctx, req.NamespacedName, &binding); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if !binding.DeletionTimestamp.IsZero() {
		return ctrl.Result{}, nil // The endpoint is a GC dependent.
	}
	ref := binding.Spec.VMRef
	vm := newVMUnstructured(ref.Namespace, ref.Name)
	err := r.Get(ctx, client.ObjectKeyFromObject(vm), vm)
	if err != nil && !apierrors.IsNotFound(err) {
		return ctrl.Result{}, err
	}
	if apierrors.IsNotFound(err) || !vm.GetDeletionTimestamp().IsZero() || string(vm.GetUID()) != ref.UID {
		// A cluster-scoped object cannot be GC-owned by a namespaced VM.
		return ctrl.Result{}, client.IgnoreNotFound(r.Delete(ctx, &binding, client.Preconditions{UID: &binding.UID}))
	}

	var config corev1.ConfigMap
	err = r.Get(ctx, client.ObjectKey{Namespace: dnsNamespace, Name: dnsConfigName}, &config)
	if err != nil && !apierrors.IsNotFound(err) {
		return ctrl.Result{}, err
	}
	status := kmc.VMDNSBindingStatus{Phase: "Pending", Message: "Waiting for an address bound to this VM."}
	switch {
	case !allowedDNSName(binding.Name, config.Data["zones"]):
		status.Phase, status.Message = "Error", "Hostname is outside the configured VM DNS zones."
	case vm.GetLabels()[kmc.LabelRole] == kmc.RoleRouter:
		status.Phase, status.Message = "Error", "Router appliances cannot have VM DNS bindings."
	default:
		status.Address, err = r.resolveAddress(ctx, binding.Spec)
		if err != nil {
			return ctrl.Result{}, err
		}
	}
	err = r.syncEndpoint(ctx, &binding, &status)
	if err != nil {
		status = kmc.VMDNSBindingStatus{Phase: "Error", Message: "Cannot reconcile the ExternalDNS endpoint. Check the CRD and controller permissions."}
	}
	status.ObservedGeneration = binding.Generation
	if binding.Status != status {
		before := binding.DeepCopy()
		binding.Status = status
		if e := r.Status().Patch(ctx, &binding, client.MergeFromWithOptions(before, client.MergeFromWithOptimisticLock{})); e != nil {
			return ctrl.Result{}, e
		}
	}
	// Check endpoint observation, drift and zone configuration without a
	// cluster-wide informer on the optional ExternalDNS API.
	return ctrl.Result{RequeueAfter: time.Minute}, err
}

func allowedDNSName(name, zones string) bool {
	if len(validation.IsDNS1123Subdomain(name)) > 0 {
		return false
	}
	for _, label := range strings.Split(name, ".") {
		if len(label) > 63 {
			return false
		}
	}
	for _, zone := range strings.Split(zones, ",") {
		zone = strings.TrimSpace(zone)
		if strings.Contains(zone, ".") && strings.HasSuffix(name, "."+zone) {
			return true
		}
	}
	return false
}

// Pre-claimed static leases have no claimRef UID. IPAM adopts them by
// setting the VM controller reference before they become eligible here.
func boundDNSClaim(ip *kmc.IPAddress, kind, name, uid string) bool {
	ref := ip.Spec.ClaimRef
	owner := metav1.GetControllerOf(ip)
	addr, err := netip.ParseAddr(ip.Spec.Address)
	return err == nil && addr.Is4() && ip.DeletionTimestamp.IsZero() &&
		ip.Status.Phase == kmc.IPAddressPhaseBound && ip.Status.ObservedGeneration == ip.Generation &&
		ref != nil && ref.Kind == kind && ref.Name == name && (ref.Namespace == "" || ref.Namespace == ip.Namespace) &&
		(ref.UID == "" || string(ref.UID) == uid) &&
		owner != nil && owner.Kind == kind && owner.Name == name && string(owner.UID) == uid
}

func (r *VMDNSBindingReconciler) resolveAddress(ctx context.Context, spec kmc.VMDNSBindingSpec) (string, error) {
	vm, target := spec.VMRef, spec.TargetRef
	var claims kmc.IPAddressList
	if err := r.List(ctx, &claims, client.InNamespace(vm.Namespace)); err != nil {
		return "", err
	}
	if target.Kind == "IPAddress" {
		for i := range claims.Items {
			ip := &claims.Items[i]
			if ip.Name == target.Name && boundDNSClaim(ip, "VirtualMachine", vm.Name, vm.UID) {
				return ip.Spec.Address, nil
			}
		}
		return "", nil
	}
	if target.Kind != "FloatingIP" {
		return "", nil
	}
	var fip kmc.FloatingIP
	if err := r.Get(ctx, client.ObjectKey{Namespace: vm.Namespace, Name: target.Name}, &fip); err != nil {
		return "", client.IgnoreNotFound(err)
	}
	if !fip.DeletionTimestamp.IsZero() || fip.Status.Phase != kmc.FloatingIPPhaseAssociated ||
		fip.Status.ObservedGeneration != fip.Generation ||
		(fip.Spec.TargetVM != nil && fip.Spec.TargetVM.Name != vm.Name) {
		return "", nil
	}
	// FIPs can be associated by private IP alone. Require both sides of
	// the mapping, including the same VPC, even when targetVM is present.
	var private, public bool
	for i := range claims.Items {
		ip := &claims.Items[i]
		if ip.Spec.Address == fip.Spec.PrivateAddress && ip.Spec.PoolRef.Kind == "VPC" &&
			ip.Spec.PoolRef.Name == fip.Spec.VPCRef.Name && boundDNSClaim(ip, "VirtualMachine", vm.Name, vm.UID) {
			private = true
		}
		if ip.Spec.Address == fip.Status.Address && boundDNSClaim(ip, "FloatingIP", fip.Name, string(fip.UID)) {
			public = true
		}
	}
	if private && public {
		return fip.Status.Address, nil
	}
	return "", nil
}

func newDNSEndpoint(name string) *unstructured.Unstructured {
	obj := &unstructured.Unstructured{}
	obj.SetAPIVersion("externaldns.k8s.io/v1alpha1")
	obj.SetKind("DNSEndpoint")
	obj.SetNamespace(dnsNamespace)
	obj.SetName(name)
	return obj
}

func (r *VMDNSBindingReconciler) syncEndpoint(ctx context.Context, binding *kmc.VMDNSBinding, status *kmc.VMDNSBindingStatus) error {
	ep := newDNSEndpoint(binding.Name)
	err := r.APIReader.Get(ctx, client.ObjectKeyFromObject(ep), ep)
	missing := apierrors.IsNotFound(err)
	if err != nil && !missing {
		return err
	}
	if !missing && !metav1.IsControlledBy(ep, binding) {
		*status = kmc.VMDNSBindingStatus{Phase: "Conflict", Message: "A different resource owns this DNS endpoint."}
		return nil
	}
	if status.Address == "" {
		if missing {
			return nil
		}
		uid := ep.GetUID()
		return client.IgnoreNotFound(r.Delete(ctx, ep, client.Preconditions{UID: &uid}))
	}

	spec := map[string]any{"endpoints": []any{map[string]any{
		"dnsName": binding.Name, "recordType": "A", "recordTTL": int64(60),
		"targets": []any{status.Address},
	}}}
	status.Phase, status.Message = "Submitted", "Waiting for ExternalDNS to read the record."
	labels := ep.GetLabels()
	if missing {
		if err := controllerutil.SetControllerReference(binding, ep, r.Scheme()); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(ep.Object["spec"], spec) || labels[kmc.LabelResource] != "vm-dns" {
		ep.Object["spec"] = spec
		if labels == nil {
			labels = make(map[string]string)
		}
		labels[kmc.LabelResource] = "vm-dns"
		ep.SetLabels(labels)
		if missing {
			return r.Create(ctx, ep)
		}
		return r.Update(ctx, ep)
	}
	observed, found, _ := unstructured.NestedInt64(ep.Object, "status", "observedGeneration")
	if found && observed == ep.GetGeneration() {
		status.Phase, status.Message = "Observed", "ExternalDNS has read the record. DNS resolution is unverified."
	}
	return nil
}

func (r *VMDNSBindingReconciler) SetupWithManager(mgr ctrl.Manager) error {
	if err := mgr.GetFieldIndexer().IndexField(context.Background(), &kmc.VMDNSBinding{}, dnsNamespaceIndex,
		func(obj client.Object) []string {
			return []string{obj.(*kmc.VMDNSBinding).Spec.VMRef.Namespace}
		}); err != nil {
		return err
	}
	enqueue := handler.EnqueueRequestsFromMapFunc(r.bindingsForObject)
	return ctrl.NewControllerManagedBy(mgr).
		For(&kmc.VMDNSBinding{}).
		Watches(newVMUnstructured("", ""), enqueue).
		Watches(&kmc.IPAddress{}, enqueue).
		Watches(&kmc.FloatingIP{}, enqueue).
		Complete(r)
}

func (r *VMDNSBindingReconciler) bindingsForObject(ctx context.Context, obj client.Object) []ctrl.Request {
	var list kmc.VMDNSBindingList
	if err := r.List(ctx, &list, client.MatchingFields{dnsNamespaceIndex: obj.GetNamespace()}); err != nil {
		ctrl.LoggerFrom(ctx).Error(err, "list VM DNS bindings")
		return nil
	}
	var result []ctrl.Request
	for i := range list.Items {
		b := &list.Items[i]
		target := b.Spec.TargetRef
		switch obj.(type) {
		case *unstructured.Unstructured:
			if obj.GetName() != b.Spec.VMRef.Name {
				continue
			}
		case *kmc.FloatingIP:
			if target.Kind != "FloatingIP" || target.Name != obj.GetName() {
				continue
			}
		case *kmc.IPAddress:
			// Either side of a floating IP mapping can change independently.
			if target.Kind == "IPAddress" && target.Name != obj.GetName() {
				continue
			}
		}
		result = append(result, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(b)})
	}
	return result
}
