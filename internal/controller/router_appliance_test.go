package controller

import (
	"context"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/tools/record"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	rt "github.com/ianunruh/kmc/internal/router"
)

func testApplianceRouter() *kmcv1alpha1.Router {
	cores := int32(1)
	obj := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "iad",
			Namespace: "k8s-lab",
			UID:       "router-uid-iad",
		},
		Spec: kmcv1alpha1.RouterSpec{
			External: &kmcv1alpha1.RouterExternalSpec{MultusNetwork: "external"},
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:         kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				CPUCores:      &cores,
				Memory:        "3Gi",
				DiskSize:      "10Gi",
				SSHPublicKeys: []string{"ssh-ed25519 AAAA test"},
			},
		},
	}
	controllerutil.AddFinalizer(obj, kmcv1alpha1.RouterFinalizer)
	return obj
}

func sampleResolvedAttachments() ([]resolvedInterface, *resolvedExternal, []resolvedTransit) {
	ifaces := []resolvedInterface{{
		VPC:       "iad-a",
		Namespace: "k8s-iad-a",
		CIDR:      "10.41.1.0/24",
		Gateway:   "10.41.1.1",
		MAC:       "aa:bb:cc:dd:ee:01",
		Prefix:    24,
	}}
	ext := &resolvedExternal{
		MultusNetwork: "external",
		PrimaryCIDR:   "10.30.0.2/24",
		MAC:           "aa:bb:cc:dd:ee:02",
	}
	transits := []resolvedTransit{{
		Gateway:     "lab",
		Network:     "tgw-lab",
		PrimaryCIDR: "10.70.0.2/24",
		MAC:         "aa:bb:cc:dd:ee:03",
	}}
	return ifaces, ext, transits
}

func vmNetworkNames(t *testing.T, vm *unstructured.Unstructured) (ifaces, nets []string) {
	t.Helper()
	rawIfaces, _, _ := unstructured.NestedSlice(vm.Object, "spec", "template", "spec", "domain", "devices", "interfaces")
	for _, item := range rawIfaces {
		m, _ := item.(map[string]interface{})
		ifaces = append(ifaces, m["name"].(string))
	}
	rawNets, _, _ := unstructured.NestedSlice(vm.Object, "spec", "template", "spec", "networks")
	for _, item := range rawNets {
		m, _ := item.(map[string]interface{})
		nets = append(nets, m["name"].(string))
	}
	return ifaces, nets
}

func TestBuildRouterCloudInit_PrefersMasqueradeNIC(t *testing.T) {
	got := buildRouterCloudInit(routerCloudInitInput{
		SSHPublicKeys:   []string{"ssh-ed25519 AAAA"},
		KnownMultusMACs: []string{"aa:bb:cc:dd:ee:01"},
		PodCIDRs:        []string{"10.19.0.0/16"},
		ServiceCIDRs:    []string{"10.20.0.0/16"},
		Namespace:       "k8s-lab",
		PolicyConfigMap: "kmc-router-iad",
		APIServer:       "https://10.20.0.1:443",
		CAData:          "YWJj",
		AgentToken:      "token",
		AgentScript:     "#!/usr/bin/env python3\nprint(1)\n",
	})
	for _, want := range []string{
		`inet 10.0.2.`,
		`CLUSTER_CIDRS="10.19.0.0/16 10.20.0.0/16"`,
		`ip route replace "$cidr" via "$POD_GW" dev "$POD_IF"`,
		`if ! is_known_mac "$POD_IF"; then`,
		`iptables -D FORWARD -i "$iface" -j DROP 2>/dev/null || true`,
		`break 2`,
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("cloud-init missing %q", want)
		}
	}
	idxRoute := strings.Index(got, `ip route replace "$cidr" via "$POD_GW"`)
	idxDel := strings.Index(got, `ip route del default dev "$POD_IF"`)
	if idxRoute < 0 || idxDel < 0 || idxRoute > idxDel {
		t.Fatalf("cluster routes must be installed before deleting the pod default")
	}
}

func TestBuildRouterVM_PodNetworkOnly(t *testing.T) {
	obj := testApplianceRouter()
	ifaces, ext, transits := sampleResolvedAttachments()
	r := &RouterReconciler{}
	vm, err := r.buildRouterVM(obj, ifaces, ext, transits, "iad-cloudinit")
	if err != nil {
		t.Fatal(err)
	}
	gotIfaces, gotNets := vmNetworkNames(t, vm)
	if len(gotIfaces) != 1 || gotIfaces[0] != "pod" {
		t.Fatalf("interfaces = %v, want [pod]", gotIfaces)
	}
	if len(gotNets) != 1 || gotNets[0] != "pod" {
		t.Fatalf("networks = %v, want [pod]", gotNets)
	}
	ann := vm.GetAnnotations()
	if ann["kmc.ianunruh.com/ipv4"] == "" {
		t.Fatal("expected ipv4 annotation even when Multus NICs are deferred")
	}
}

func TestVMIIsRunning(t *testing.T) {
	if vmiIsRunning(nil) {
		t.Fatal("nil should not be running")
	}
	vmi := newVMIUnstructured("k8s-lab", "iad")
	if vmiIsRunning(vmi) {
		t.Fatal("missing phase should not be running")
	}
	_ = unstructured.SetNestedField(vmi.Object, "Scheduled", "status", "phase")
	if vmiIsRunning(vmi) {
		t.Fatal("Scheduled should not be running")
	}
	_ = unstructured.SetNestedField(vmi.Object, "Running", "status", "phase")
	if !vmiIsRunning(vmi) {
		t.Fatal("expected Running")
	}
}

func TestEnsureRouterAppliance_DefersMultusUntilVMIRunning(t *testing.T) {
	scheme := routerTestScheme(t)
	obj := testApplianceRouter()
	sec := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:      rt.CloudInitSecretName(obj.Name),
			Namespace: obj.Namespace,
		},
		Data: map[string][]byte{"userdata": []byte("#cloud-config\n")},
	}
	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}).
		WithObjects(obj, sec).
		Build()
	r := &RouterReconciler{
		Client:              c,
		Scheme:              scheme,
		Recorder:            record.NewFakeRecorder(10),
		ClusterPodCIDRs:     []string{"10.19.0.0/16"},
		ClusterServiceCIDRs: []string{"10.20.0.0/16"},
	}
	ifaces, ext, transits := sampleResolvedAttachments()
	ctx := context.Background()

	if _, _, _, err := r.ensureRouterAppliance(ctx, obj, ifaces, ext, transits); err != nil {
		t.Fatal(err)
	}
	vm := newVMUnstructured(obj.Namespace, obj.Name)
	if err := c.Get(ctx, client.ObjectKeyFromObject(vm), vm); err != nil {
		t.Fatal(err)
	}
	gotIfaces, _ := vmNetworkNames(t, vm)
	if len(gotIfaces) != 1 || gotIfaces[0] != "pod" {
		t.Fatalf("after create interfaces = %v, want [pod]", gotIfaces)
	}

	vmi := newVMIUnstructured(obj.Namespace, obj.Name)
	_ = unstructured.SetNestedField(vmi.Object, "Scheduled", "status", "phase")
	if err := c.Create(ctx, vmi); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := r.ensureRouterAppliance(ctx, obj, ifaces, ext, transits); err != nil {
		t.Fatal(err)
	}
	if err := c.Get(ctx, client.ObjectKeyFromObject(vm), vm); err != nil {
		t.Fatal(err)
	}
	gotIfaces, _ = vmNetworkNames(t, vm)
	if len(gotIfaces) != 1 || gotIfaces[0] != "pod" {
		t.Fatalf("while Scheduled interfaces = %v, want [pod]", gotIfaces)
	}

	_ = unstructured.SetNestedField(vmi.Object, "Running", "status", "phase")
	if err := c.Update(ctx, vmi); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := r.ensureRouterAppliance(ctx, obj, ifaces, ext, transits); err != nil {
		t.Fatal(err)
	}
	if err := c.Get(ctx, client.ObjectKeyFromObject(vm), vm); err != nil {
		t.Fatal(err)
	}
	gotIfaces, gotNets := vmNetworkNames(t, vm)
	want := map[string]bool{"pod": true, "mk8siadaiada": true, "external": true, "mtgwlab": true}
	if len(gotIfaces) != len(want) {
		t.Fatalf("after Running interfaces = %v", gotIfaces)
	}
	for _, n := range gotIfaces {
		if !want[n] {
			t.Fatalf("unexpected iface %q in %v", n, gotIfaces)
		}
	}
	if len(gotNets) != len(want) {
		t.Fatalf("after Running networks = %v", gotNets)
	}
}
