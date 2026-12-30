package controller

import (
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"

	kmc "github.com/ianunruh/kmc/api/v1alpha1"
)

func TestAllowedDNSName(t *testing.T) {
	for _, name := range []string{"web.example.org", "test.web.example.com"} {
		if !allowedDNSName(name, "example.com, example.org") {
			t.Errorf("rejected %s", name)
		}
	}
	for _, name := range []string{"example.com", "web.notexample.com", "web.example.com.evil.test",
		"*.example.com", "-web.example.com", "web..example.com", strings.Repeat("a", 64) + ".example.com"} {
		if allowedDNSName(name, "example.com") {
			t.Errorf("accepted %s", name)
		}
	}
}

func dnsClaim(address, kind, name string, uid types.UID) *kmc.IPAddress {
	return &kmc.IPAddress{
		ObjectMeta: metav1.ObjectMeta{Name: strings.ReplaceAll(address, ".", "-"), Namespace: "dev",
			OwnerReferences: []metav1.OwnerReference{{Kind: kind, Name: name, UID: uid, Controller: boolPtr(true)}}},
		Spec: kmc.IPAddressSpec{Address: address, PoolRef: kmc.PoolReference{Kind: "VPC", Name: "lan"},
			ClaimRef: &corev1.ObjectReference{Kind: kind, Name: name, UID: uid}},
		Status: kmc.IPAddressStatus{Phase: kmc.IPAddressPhaseBound},
	}
}

func dnsFixture(t *testing.T, extra ...client.Object) (*VMDNSBindingReconciler, *kmc.VMDNSBinding, *kmc.IPAddress) {
	t.Helper()
	vm := testVM("dev", "web", "lan", "")
	ip := dnsClaim("10.0.1.2", "VirtualMachine", vm.GetName(), vm.GetUID())
	ip.Spec.ClaimRef.UID = "" // adopted static lease
	b := &kmc.VMDNSBinding{
		ObjectMeta: metav1.ObjectMeta{Name: "web.example.com", UID: "binding-1", Generation: 1},
		Spec: kmc.VMDNSBindingSpec{
			VMRef:     kmc.DNSVirtualMachineRef{Namespace: "dev", Name: "web", UID: string(vm.GetUID())},
			TargetRef: kmc.DNSAddressRef{Kind: "IPAddress", Name: ip.Name},
		},
	}
	cfg := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: dnsConfigName, Namespace: dnsNamespace},
		Data: map[string]string{"zones": "example.com"}}
	c := fake.NewClientBuilder().WithScheme(vmIPAMScheme(t)).
		WithStatusSubresource(b).WithObjects(b, vm, ip, cfg).WithObjects(extra...).Build()
	return &VMDNSBindingReconciler{Client: c, APIReader: c}, b, ip
}

func reconcileDNS(t *testing.T, r *VMDNSBindingReconciler, b *kmc.VMDNSBinding, phase string) {
	t.Helper()
	key := client.ObjectKeyFromObject(b)
	if _, err := r.Reconcile(t.Context(), ctrl.Request{NamespacedName: key}); err != nil {
		t.Fatal(err)
	}
	if err := r.Get(t.Context(), key, b); err != nil || b.Status.Phase != phase || b.Status.ObservedGeneration != b.Generation {
		t.Fatalf("want %s, got %+v, err %v", phase, b.Status, err)
	}
}

func TestVMDNSBindingLifecycle(t *testing.T) {
	ctx := t.Context()
	r, b, ip := dnsFixture(t)
	reconcileDNS(t, r, b, "Submitted")
	ep := newDNSEndpoint(b.Name)
	key := client.ObjectKeyFromObject(ep)
	if err := r.Get(ctx, key, ep); err != nil {
		t.Fatal(err)
	}
	records, _, err := unstructured.NestedSlice(ep.Object, "spec", "endpoints")
	if err != nil || len(records) != 1 {
		t.Fatalf("expected one DNS record, got %v: %v", records, err)
	}
	record := records[0].(map[string]any)
	if !metav1.IsControlledBy(ep, b) || ep.GetLabels()[kmc.LabelResource] != "vm-dns" ||
		record["dnsName"] != b.Name || record["recordType"] != "A" ||
		record["recordTTL"] != int64(60) || record["targets"].([]any)[0] != ip.Spec.Address {
		t.Fatalf("wrong endpoint: %+v", ep)
	}
	ep.Object["status"] = map[string]any{"observedGeneration": ep.GetGeneration()}
	if err := r.Update(ctx, ep); err != nil {
		t.Fatal(err)
	}
	reconcileDNS(t, r, b, "Observed")
	rv, endpointRV := b.ResourceVersion, ep.GetResourceVersion()
	reconcileDNS(t, r, b, "Observed")
	if err := r.Get(ctx, key, ep); err != nil || b.ResourceVersion != rv || ep.GetResourceVersion() != endpointRV {
		t.Fatalf("repeated reconcile changed status or endpoint: %v", err)
	}

	// Reusing the same IPv4/name for another VM must withdraw the record.
	ip.OwnerReferences[0].UID = "another-vm"
	if err := r.Update(ctx, ip); err != nil {
		t.Fatal(err)
	}
	reconcileDNS(t, r, b, "Pending")
	if err := r.Get(ctx, key, ep); !apierrors.IsNotFound(err) || b.Status.Address != "" {
		t.Fatalf("stale record for reassigned address: %v", err)
	}
}

func TestVMDNSBindingFloatingIP(t *testing.T) {
	ctx := t.Context()
	fip := &kmc.FloatingIP{
		ObjectMeta: metav1.ObjectMeta{Name: "public", Namespace: "dev", UID: "fip-1"},
		Spec:       kmc.FloatingIPSpec{VPCRef: corev1.LocalObjectReference{Name: "lan"}, PrivateAddress: "10.0.1.2"},
		Status:     kmc.FloatingIPStatus{Phase: kmc.FloatingIPPhaseAssociated, Address: "192.0.2.1"},
	}
	pub := dnsClaim(fip.Status.Address, "FloatingIP", fip.Name, fip.UID)
	r, b, _ := dnsFixture(t, fip, pub)
	reconcileDNS(t, r, b, "Submitted")
	b.Spec.TargetRef = kmc.DNSAddressRef{Kind: "FloatingIP", Name: "public"}
	if err := r.Update(ctx, b); err != nil {
		t.Fatal(err)
	}
	reconcileDNS(t, r, b, "Submitted")
	if b.Status.Address != fip.Status.Address {
		t.Fatal(b.Status)
	}
	ep := newDNSEndpoint(b.Name)
	if err := r.Get(ctx, client.ObjectKeyFromObject(ep), ep); err != nil {
		t.Fatal(err)
	}
	records, _, _ := unstructured.NestedSlice(ep.Object, "spec", "endpoints")
	if len(records) != 1 || records[0].(map[string]any)["targets"].([]any)[0] != fip.Status.Address {
		t.Fatalf("retarget did not replace the guest address: %v", records)
	}
	for _, mutate := range []func(*kmc.FloatingIP){
		func(f *kmc.FloatingIP) { f.Spec.PrivateAddress = "" },
		func(f *kmc.FloatingIP) { f.Spec.TargetVM = &corev1.LocalObjectReference{Name: "another"} },
		func(f *kmc.FloatingIP) { f.Spec.VPCRef.Name = "another" },
		func(f *kmc.FloatingIP) { f.Status.Phase = kmc.FloatingIPPhaseHeld },
		func(f *kmc.FloatingIP) { f.Status.Address = "192.0.2.9" },
	} {
		obj := fip.DeepCopy()
		mutate(obj)
		if err := r.Update(ctx, obj); err != nil {
			t.Fatal(err)
		}
		fip.ResourceVersion = obj.ResourceVersion
		reconcileDNS(t, r, b, "Pending")
		if err := r.Get(ctx, client.ObjectKeyFromObject(ep), ep); !apierrors.IsNotFound(err) {
			t.Fatalf("kept floating record: %v", err)
		}
	}
}

func TestVMDNSBindingConflictAndDeletion(t *testing.T) {
	ctx := t.Context()
	foreign := newDNSEndpoint("web.example.com")
	r, b, _ := dnsFixture(t, foreign)
	reconcileDNS(t, r, b, "Conflict")
	if err := r.Get(ctx, client.ObjectKeyFromObject(foreign), foreign); err != nil || foreign.Object["spec"] != nil {
		t.Fatalf("touched foreign endpoint: %v", err)
	}
	vm := newVMUnstructured("dev", "web")
	if err := r.Delete(ctx, vm); err != nil {
		t.Fatal(err)
	}
	replacement := testVM("dev", "web", "lan", "")
	replacement.SetUID("new-uid")
	if err := r.Create(ctx, replacement); err != nil {
		t.Fatal(err)
	}
	key := client.ObjectKeyFromObject(b)
	if _, err := r.Reconcile(ctx, ctrl.Request{NamespacedName: key}); err != nil {
		t.Fatal(err)
	}
	if err := r.Get(ctx, key, b); !apierrors.IsNotFound(err) {
		t.Fatalf("replacement VM inherited DNS: %v", err)
	}
}

func TestVMDNSBindingDisabled(t *testing.T) {
	r, b, _ := dnsFixture(t)
	reconcileDNS(t, r, b, "Submitted")
	if err := r.Delete(t.Context(), &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: dnsConfigName, Namespace: dnsNamespace}}); err != nil {
		t.Fatal(err)
	}
	reconcileDNS(t, r, b, "Error")
	ep := newDNSEndpoint(b.Name)
	if err := r.Get(t.Context(), client.ObjectKeyFromObject(ep), ep); !apierrors.IsNotFound(err) {
		t.Fatalf("kept forbidden endpoint: %v", err)
	}
}
