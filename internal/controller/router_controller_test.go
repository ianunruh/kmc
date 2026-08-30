package controller

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	utilruntime "k8s.io/apimachinery/pkg/util/runtime"
	clientgoscheme "k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	rt "github.com/ianunruh/kmc/internal/router"
)

func routerTestScheme(t *testing.T) *runtime.Scheme {
	t.Helper()
	s := runtime.NewScheme()
	utilruntime.Must(clientgoscheme.AddToScheme(s))
	utilruntime.Must(kmcv1alpha1.AddToScheme(s))
	return s
}

func testRouterAttachment(router *kmcv1alpha1.Router, vpcNamespace, vpcName, gateway string) *kmcv1alpha1.RouterAttachment {
	if vpcNamespace == "" {
		vpcNamespace = router.Namespace
	}
	att := &kmcv1alpha1.RouterAttachment{
		ObjectMeta: metav1.ObjectMeta{
			Name:      vpcName,
			Namespace: vpcNamespace,
		},
		Spec: kmcv1alpha1.RouterAttachmentSpec{
			RouterRef: kmcv1alpha1.RouterAttachmentRouterRef{Name: router.Name},
			VPCRef:    corev1.LocalObjectReference{Name: vpcName},
			Gateway:   gateway,
		},
	}
	if vpcNamespace != router.Namespace {
		att.Spec.RouterRef.Namespace = router.Namespace
	}
	return att
}

func TestValidateRouterSpec(t *testing.T) {
	cores := int32(2)
	base := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{Name: "shared", Namespace: "default"},
		Spec: kmcv1alpha1.RouterSpec{
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:         kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				CPUCores:      &cores,
				Memory:        "2Gi",
				DiskSize:      "20Gi",
				SSHPublicKeys: []string{"ssh-ed25519 AAAA test"},
			},
		},
	}
	if err := validateRouterSpec(base); err != nil {
		t.Fatal(err)
	}
	bad := base.DeepCopy()
	bad.Spec.Appliance.SSHPublicKeys = nil
	if err := validateRouterSpec(bad); err == nil {
		t.Fatal("expected error for empty sshPublicKeys")
	}

	ts := base.DeepCopy()
	ts.Spec.Tailscale = &kmcv1alpha1.RouterTailscaleSpec{
		AuthKeySecretRef: kmcv1alpha1.RouterSecretKeyRef{Name: "ts-auth", Key: "TS_AUTHKEY"},
	}
	if err := validateRouterSpec(ts); err == nil {
		t.Fatal("expected error for tailscale without external")
	}
	ts.Spec.External = &kmcv1alpha1.RouterExternalSpec{MultusNetwork: "bridge-external"}
	if err := validateRouterSpec(ts); err != nil {
		t.Fatalf("tailscale with external should be ok: %v", err)
	}
	ts.Spec.Tailscale.ExtraRoutes = []string{"0.0.0.0/0"}
	if err := validateRouterSpec(ts); err == nil {
		t.Fatal("expected error for extra 0.0.0.0/0")
	}
	ts.Spec.Tailscale.ExtraRoutes = []string{"10.99.0.0/16"}
	ts.Spec.Tailscale.Hostname = "Not_DNS"
	if err := validateRouterSpec(ts); err == nil {
		t.Fatal("expected error for invalid hostname")
	}

	bgp := base.DeepCopy()
	bgp.Spec.BGP = &kmcv1alpha1.RouterBGPSpec{
		ASN: 65041,
		Import: kmcv1alpha1.RouterBGPImportSpec{
			Prefixes: []string{"10.50.0.0/24"},
		},
	}
	if err := validateRouterSpec(bgp); err != nil {
		t.Fatalf("valid bgp: %v", err)
	}
	bgp.Spec.BGP.ASN = 64496
	if err := validateRouterSpec(bgp); err == nil {
		t.Fatal("expected error for public ASN")
	}
	bgp.Spec.BGP.ASN = 65041
	bgp.Spec.BGP.Import.Prefixes = nil
	if err := validateRouterSpec(bgp); err == nil {
		t.Fatal("expected error for empty import")
	}
	bgp.Spec.BGP.Import.Prefixes = []string{"0.0.0.0/0"}
	if err := validateRouterSpec(bgp); err == nil {
		t.Fatal("expected error for default import")
	}
	bgp.Spec.BGP.Import.Prefixes = []string{"10.50.0.0/24"}
	bgp.Spec.BGP.RouterID = "not-an-ip"
	if err := validateRouterSpec(bgp); err == nil {
		t.Fatal("expected error for invalid router-id")
	}
}

func TestValidateRouterAttachmentSpec(t *testing.T) {
	att := &kmcv1alpha1.RouterAttachment{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default"},
		Spec: kmcv1alpha1.RouterAttachmentSpec{
			RouterRef: kmcv1alpha1.RouterAttachmentRouterRef{Name: "shared"},
			VPCRef:    corev1.LocalObjectReference{Name: "app-net"},
		},
	}
	if err := validateRouterAttachmentSpec(att); err != nil {
		t.Fatal(err)
	}
	bad := att.DeepCopy()
	bad.Spec.RouterRef.Name = ""
	if err := validateRouterAttachmentSpec(bad); err == nil {
		t.Fatal("expected error for empty routerRef.name")
	}
	bad = att.DeepCopy()
	bad.Spec.VPCRef.Name = ""
	if err := validateRouterAttachmentSpec(bad); err == nil {
		t.Fatal("expected error for empty vpcRef.name")
	}
	bad = att.DeepCopy()
	bad.Spec.Gateway = "not-an-ip"
	if err := validateRouterAttachmentSpec(bad); err == nil {
		t.Fatal("expected error for invalid gateway")
	}
	cross := att.DeepCopy()
	cross.Spec.RouterRef.Namespace = "region"
	if err := validateRouterAttachmentSpec(cross); err != nil {
		t.Fatalf("cross-ns routerRef should be ok: %v", err)
	}
	bgp := att.DeepCopy()
	bgp.Spec.BGP = &kmcv1alpha1.RouterAttachmentBGPSpec{Enabled: true, PeerASN: 65141}
	if err := validateRouterAttachmentSpec(bgp); err != nil {
		t.Fatalf("valid attachment bgp: %v", err)
	}
	bgp.Spec.BGP.PeerASN = 1
	if err := validateRouterAttachmentSpec(bgp); err == nil {
		t.Fatal("expected error for public peer ASN")
	}
	bgp.Spec.BGP.PeerASN = 65141
	bgp.Spec.BGP.ListenRange = "not-a-cidr"
	if err := validateRouterAttachmentSpec(bgp); err == nil {
		t.Fatal("expected error for invalid listenRange")
	}
	bgp.Spec.BGP.ListenRange = ""
	bgp.Spec.BGP.PasswordSecretRef = &kmcv1alpha1.RouterSecretKeyRef{Name: "pw", Key: ""}
	if err := validateRouterAttachmentSpec(bgp); err == nil {
		t.Fatal("expected error for empty password key")
	}
}

func TestRouterReconcile_ControlPlaneAndGateway(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.40.1.0/24",
			Gateway:     "10.40.1.1",
		},
		Status: kmcv1alpha1.VPCStatus{VLAN: 100, Phase: kmcv1alpha1.VPCPhaseReady},
	}
	// Multus NAD with CIDR annotation
	nad := newNADUnstructured("default", "app-net")
	nad.SetAnnotations(map[string]string{
		kmcv1alpha1.AnnotationCIDR:    "10.40.1.0/24",
		kmcv1alpha1.AnnotationGateway: "10.40.1.1",
	})

	cores := int32(2)
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{
			Name:       "shared",
			Namespace:  "default",
			Generation: 1,
			UID:        "router-uid-1",
		},
		Spec: kmcv1alpha1.RouterSpec{
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:         kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				CPUCores:      &cores,
				Memory:        "2Gi",
				DiskSize:      "20Gi",
				SSHPublicKeys: []string{"ssh-ed25519 AAAA test"},
			},
		},
	}
	controllerutil.AddFinalizer(router, kmcv1alpha1.RouterFinalizer)
	att := testRouterAttachment(router, "default", "app-net", "")

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}, &kmcv1alpha1.IPAddress{}, &kmcv1alpha1.VPC{}).
		WithObjects(vpc, nad, router, att).
		Build()

	r := &RouterReconciler{
		Client:        c,
		Scheme:        scheme,
		Recorder:      record.NewFakeRecorder(20),
		SkipAppliance: true,
	}

	// Finalizer already present; first reconcile does work.
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: router.Name, Namespace: router.Namespace},
	}); err != nil {
		t.Fatal(err)
	}

	var got kmcv1alpha1.Router
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(router), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.PolicyConfigMap != rt.ConfigMapName("shared") {
		t.Fatalf("policyConfigMap = %q", got.Status.PolicyConfigMap)
	}
	if len(got.Status.Interfaces) != 1 || got.Status.Interfaces[0].Gateway != "10.40.1.1" {
		t.Fatalf("interfaces = %+v", got.Status.Interfaces)
	}
	if got.Status.Interfaces[0].MAC == "" {
		t.Fatal("expected MAC assigned")
	}

	// Policy ConfigMap
	var cm corev1.ConfigMap
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "default", Name: rt.ConfigMapName("shared"),
	}, &cm); err != nil {
		t.Fatalf("expected policy ConfigMap: %v", err)
	}
	if cm.Data[kmcv1alpha1.RouterPolicyDataKey] == "" {
		t.Fatal("missing policy.json")
	}
	if cm.Data[kmcv1alpha1.RouterAgentScriptKey] == "" {
		t.Fatal("missing agent.py")
	}
	doc, err := rt.ParsePolicyDoc(cm.Data[kmcv1alpha1.RouterPolicyDataKey])
	if err != nil || doc == nil {
		t.Fatalf("parse policy: %v", err)
	}
	if len(doc.Interfaces) != 1 || doc.Interfaces[0].VPC != "app-net" {
		t.Fatalf("policy interfaces = %+v", doc.Interfaces)
	}

	// Gateway IPAddress claim
	var ip kmcv1alpha1.IPAddress
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "default", Name: "10-40-1-1",
	}, &ip); err != nil {
		t.Fatalf("expected gateway IPAddress: %v", err)
	}
	if ip.Spec.ClaimRef == nil || ip.Spec.ClaimRef.Kind != "Router" {
		t.Fatalf("claimRef = %+v", ip.Spec.ClaimRef)
	}

	// SA + Role
	var sa corev1.ServiceAccount
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "default", Name: rt.ServiceAccountName("shared"),
	}, &sa); err != nil {
		t.Fatalf("expected SA: %v", err)
	}
	var role rbacv1.Role
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "default", Name: rt.RoleName("shared"),
	}, &role); err != nil {
		t.Fatalf("expected Role: %v", err)
	}

	// NAD stamped
	gotNAD := newNADUnstructured("default", "app-net")
	if err := c.Get(context.Background(), client.ObjectKey{Namespace: "default", Name: "app-net"}, gotNAD); err != nil {
		t.Fatal(err)
	}
	if gotNAD.GetAnnotations()[kmcv1alpha1.AnnotationRouter] != "shared" {
		t.Fatalf("router ann = %q", gotNAD.GetAnnotations()[kmcv1alpha1.AnnotationRouter])
	}
}

func TestRouterReconcile_CrossNamespaceVPC(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "iad-b", Namespace: "k8s-iad-b"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.41.2.0/24",
			Gateway:     "10.41.2.1",
		},
		Status: kmcv1alpha1.VPCStatus{VLAN: 3003, Phase: kmcv1alpha1.VPCPhaseReady},
	}
	nad := newNADUnstructured("k8s-iad-b", "iad-b")
	nad.SetAnnotations(map[string]string{
		kmcv1alpha1.AnnotationCIDR:    "10.41.2.0/24",
		kmcv1alpha1.AnnotationGateway: "10.41.2.1",
	})
	local := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "iad-a", Namespace: "k8s-iad-a"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.41.1.0/24",
			Gateway:     "10.41.1.1",
		},
		Status: kmcv1alpha1.VPCStatus{VLAN: 3002, Phase: kmcv1alpha1.VPCPhaseReady},
	}
	localNAD := newNADUnstructured("k8s-iad-a", "iad-a")
	localNAD.SetAnnotations(map[string]string{kmcv1alpha1.AnnotationCIDR: "10.41.1.0/24"})

	guest := &kmcv1alpha1.IPAddress{
		ObjectMeta: metav1.ObjectMeta{Name: "10-41-2-10", Namespace: "k8s-iad-b"},
		Spec: kmcv1alpha1.IPAddressSpec{
			Address:      "10.41.2.10",
			PrefixLength: 24,
			PoolRef:      kmcv1alpha1.PoolReference{Kind: "VPC", Name: "iad-b"},
			ClaimRef:     &corev1.ObjectReference{Kind: "VirtualMachine", Name: "w1"},
			Interface:    &kmcv1alpha1.InterfaceBinding{MAC: "02:11:22:33:44:55", Hostname: "w1"},
		},
	}

	cores := int32(1)
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{
			Name: "iad", Namespace: "k8s-iad-a", Generation: 1, UID: "router-uid-xns",
		},
		Spec: kmcv1alpha1.RouterSpec{
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:    kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				CPUCores: &cores, Memory: "1Gi", DiskSize: "10Gi",
				SSHPublicKeys: []string{"ssh-ed25519 AAAA"},
			},
		},
	}
	controllerutil.AddFinalizer(router, kmcv1alpha1.RouterFinalizer)
	localAtt := testRouterAttachment(router, "k8s-iad-a", "iad-a", "")
	crossAtt := testRouterAttachment(router, "k8s-iad-b", "iad-b", "")

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}, &kmcv1alpha1.IPAddress{}, &kmcv1alpha1.VPC{}).
		WithObjects(vpc, nad, local, localNAD, guest, router, localAtt, crossAtt).
		Build()

	r := &RouterReconciler{Client: c, Scheme: scheme, SkipAppliance: true, Recorder: record.NewFakeRecorder(10)}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: "iad", Namespace: "k8s-iad-a"},
	}); err != nil {
		t.Fatal(err)
	}

	var gw kmcv1alpha1.IPAddress
	if err := c.Get(context.Background(), client.ObjectKey{Namespace: "k8s-iad-b", Name: "10-41-2-1"}, &gw); err != nil {
		t.Fatalf("expected gateway IPAddress in VPC namespace: %v", err)
	}
	if gw.Spec.ClaimRef == nil || gw.Spec.ClaimRef.Namespace != "k8s-iad-a" {
		t.Fatalf("claimRef = %+v", gw.Spec.ClaimRef)
	}

	gotNAD := newNADUnstructured("k8s-iad-b", "iad-b")
	if err := c.Get(context.Background(), client.ObjectKey{Namespace: "k8s-iad-b", Name: "iad-b"}, gotNAD); err != nil {
		t.Fatal(err)
	}
	if gotNAD.GetAnnotations()[kmcv1alpha1.AnnotationRouter] != "k8s-iad-a/iad" {
		t.Fatalf("router ann = %q", gotNAD.GetAnnotations()[kmcv1alpha1.AnnotationRouter])
	}

	var cm corev1.ConfigMap
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "k8s-iad-a", Name: rt.ConfigMapName("iad"),
	}, &cm); err != nil {
		t.Fatal(err)
	}
	doc, err := rt.ParsePolicyDoc(cm.Data[kmcv1alpha1.RouterPolicyDataKey])
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Interfaces) != 2 {
		t.Fatalf("interfaces = %+v", doc.Interfaces)
	}
	var sawCross bool
	for _, iface := range doc.Interfaces {
		if iface.VPC == "iad-b" {
			sawCross = true
			if iface.Namespace != "k8s-iad-b" {
				t.Fatalf("expected namespace on cross-ns interface: %+v", iface)
			}
		}
	}
	if !sawCross {
		t.Fatalf("missing iad-b interface: %+v", doc.Interfaces)
	}
	if len(doc.Leases) != 1 || doc.Leases[0].IP != "10.41.2.10" {
		t.Fatalf("leases = %+v", doc.Leases)
	}
}

func TestRouterReconcile_ProjectsFloatingIPAndLease(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.40.1.0/24",
			Gateway:     "10.40.1.1",
		},
	}
	nad := newNADUnstructured("default", "app-net")
	nad.SetAnnotations(map[string]string{kmcv1alpha1.AnnotationCIDR: "10.40.1.0/24"})

	guestIP := &kmcv1alpha1.IPAddress{
		ObjectMeta: metav1.ObjectMeta{Name: "10-40-1-20", Namespace: "default"},
		Spec: kmcv1alpha1.IPAddressSpec{
			Address:      "10.40.1.20",
			PrefixLength: 24,
			PoolRef:      kmcv1alpha1.PoolReference{Kind: "VPC", Name: "app-net"},
			ClaimRef: &corev1.ObjectReference{
				Kind: "VirtualMachine",
				Name: "web-1",
			},
			Interface: &kmcv1alpha1.InterfaceBinding{
				MAC:      "02:aa:bb:cc:dd:ee",
				Hostname: "web-1",
			},
		},
	}
	fip := &kmcv1alpha1.FloatingIP{
		ObjectMeta: metav1.ObjectMeta{Name: "74-82-62-10", Namespace: "default", UID: "fip-1"},
		Spec: kmcv1alpha1.FloatingIPSpec{
			PoolRef:        kmcv1alpha1.PoolReference{Kind: "IPPool", Name: "public"},
			Address:        "74.82.62.10",
			VPCRef:         corev1.LocalObjectReference{Name: "app-net"},
			PrivateAddress: "10.40.1.20",
		},
		Status: kmcv1alpha1.FloatingIPStatus{
			Address:      "74.82.62.10",
			PrefixLength: 27,
		},
	}

	cores := int32(1)
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{
			Name: "shared", Namespace: "default", Generation: 1, UID: "router-uid-2",
		},
		Spec: kmcv1alpha1.RouterSpec{
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:    kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				CPUCores: &cores, Memory: "1Gi", DiskSize: "10Gi",
				SSHPublicKeys: []string{"ssh-ed25519 AAAA"},
			},
		},
	}
	controllerutil.AddFinalizer(router, kmcv1alpha1.RouterFinalizer)
	att := testRouterAttachment(router, "default", "app-net", "")

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}, &kmcv1alpha1.IPAddress{}, &kmcv1alpha1.FloatingIP{}).
		WithObjects(vpc, nad, guestIP, fip, router, att).
		Build()

	r := &RouterReconciler{Client: c, Scheme: scheme, SkipAppliance: true}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: "shared", Namespace: "default"},
	}); err != nil {
		t.Fatal(err)
	}

	var cm corev1.ConfigMap
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "default", Name: rt.ConfigMapName("shared"),
	}, &cm); err != nil {
		t.Fatal(err)
	}
	doc, err := rt.ParsePolicyDoc(cm.Data[kmcv1alpha1.RouterPolicyDataKey])
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Leases) != 1 || doc.Leases[0].IP != "10.40.1.20" {
		t.Fatalf("leases = %+v", doc.Leases)
	}
	if len(doc.FloatingIPs) != 1 || doc.FloatingIPs[0].Private != "10.40.1.20" {
		t.Fatalf("floatingIPs = %+v", doc.FloatingIPs)
	}
}

func TestFloatingIPReady_WhenRouterPolicyReady(t *testing.T) {
	scheme := routerTestScheme(t)
	pool := &kmcv1alpha1.IPPool{
		ObjectMeta: metav1.ObjectMeta{Name: "public"},
		Spec: kmcv1alpha1.IPPoolSpec{
			MultusNetwork: "bridge-external",
			CIDR:          "74.82.62.0/27",
			Gateway:       "74.82.62.1",
		},
	}
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{Name: "shared", Namespace: "default"},
		Spec:       kmcv1alpha1.RouterSpec{},
		Status: kmcv1alpha1.RouterStatus{
			PolicyConfigMap:  "kmc-router-shared",
			PolicyGeneration: 1,
			Agent:            &kmcv1alpha1.RouterAgentStatus{Status: "Ready"},
			Interfaces: []kmcv1alpha1.RouterInterfaceStatus{{
				VPC: "app-net", Namespace: "default",
			}},
		},
	}
	fip := &kmcv1alpha1.FloatingIP{
		ObjectMeta: metav1.ObjectMeta{
			Name: "74-82-62-10", Namespace: "default", Generation: 1, UID: "fip-uid",
		},
		Spec: kmcv1alpha1.FloatingIPSpec{
			PoolRef: kmcv1alpha1.PoolReference{Kind: "IPPool", Name: "public"},
			Address: "74.82.62.10",
			VPCRef:  corev1.LocalObjectReference{Name: "app-net"},
		},
	}
	controllerutil.AddFinalizer(fip, kmcv1alpha1.FloatingIPFinalizer)

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.FloatingIP{}, &kmcv1alpha1.IPAddress{}).
		WithObjects(pool, router, fip).
		Build()

	r := &FloatingIPReconciler{Client: c, Scheme: scheme, Recorder: record.NewFakeRecorder(5)}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: fip.Name, Namespace: fip.Namespace},
	}); err != nil {
		t.Fatal(err)
	}

	var got kmcv1alpha1.FloatingIP
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(fip), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Status.Programmed {
		t.Fatal("expected programmed=true")
	}
	cond := metaFind(got.Status.Conditions, kmcv1alpha1.FloatingIPConditionReady)
	if cond == nil || cond.Status != metav1.ConditionTrue {
		t.Fatalf("ready condition = %+v", cond)
	}
}

func metaFind(conds []metav1.Condition, t string) *metav1.Condition {
	for i := range conds {
		if conds[i].Type == t {
			return &conds[i]
		}
	}
	return nil
}

func TestMaybeRecreateAppliance(t *testing.T) {
	scheme := routerTestScheme(t)
	cores := int32(2)
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "shared",
			Namespace: "default",
			UID:       "router-uid-1",
			Annotations: map[string]string{
				kmcv1alpha1.AnnotationRecreateAppliance: "nonce-1",
			},
		},
		Spec: kmcv1alpha1.RouterSpec{
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:         kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				CPUCores:      &cores,
				Memory:        "2Gi",
				DiskSize:      "20Gi",
				SSHPublicKeys: []string{"ssh-ed25519 AAAA test"},
			},
		},
		Status: kmcv1alpha1.RouterStatus{
			// Different from annotation → should tear down
			ApplianceRecreateNonce: "",
		},
	}
	controllerutil.AddFinalizer(router, kmcv1alpha1.RouterFinalizer)

	// Existing cloud-init Secret that should be deleted
	sec := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:      rt.CloudInitSecretName("shared"),
			Namespace: "default",
		},
		Data: map[string][]byte{"userdata": []byte("#cloud-config\n")},
	}

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}).
		WithObjects(router, sec).
		Build()

	r := &RouterReconciler{Client: c, Scheme: scheme, Recorder: record.NewFakeRecorder(10)}

	requeue, err := r.maybeRecreateAppliance(context.Background(), router)
	if err != nil {
		t.Fatal(err)
	}
	if !requeue {
		t.Fatal("expected requeue after recreate")
	}

	var got kmcv1alpha1.Router
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(router), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.ApplianceRecreateNonce != "nonce-1" {
		t.Fatalf("nonce = %q", got.Status.ApplianceRecreateNonce)
	}
	if !got.Status.VMMissing {
		t.Fatal("expected VMMissing after tear-down")
	}

	// Secret should be gone
	var gone corev1.Secret
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "default", Name: rt.CloudInitSecretName("shared"),
	}, &gone); !apierrors.IsNotFound(err) {
		t.Fatalf("expected secret deleted, got %v", err)
	}

	// Second call with same nonce should no-op
	requeue2, err := r.maybeRecreateAppliance(context.Background(), &got)
	if err != nil {
		t.Fatal(err)
	}
	if requeue2 {
		t.Fatal("expected no requeue when nonce already processed")
	}
}

func TestRouterReconcile_TailscalePolicy(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.40.1.0/24",
			Gateway:     "10.40.1.1",
		},
		Status: kmcv1alpha1.VPCStatus{VLAN: 100, Phase: kmcv1alpha1.VPCPhaseReady},
	}
	nad := newNADUnstructured("default", "app-net")
	nad.SetAnnotations(map[string]string{
		kmcv1alpha1.AnnotationCIDR:    "10.40.1.0/24",
		kmcv1alpha1.AnnotationGateway: "10.40.1.1",
	})
	pool := &kmcv1alpha1.IPPool{
		ObjectMeta: metav1.ObjectMeta{Name: "public"},
		Spec: kmcv1alpha1.IPPoolSpec{
			MultusNetwork: "bridge-external",
			CIDR:          "74.82.62.0/27",
			Gateway:       "74.82.62.1",
		},
	}
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "kmc-tailscale-auth", Namespace: "default"},
		Data:       map[string][]byte{"TS_AUTHKEY": []byte("tskey-auth-test")},
	}
	cores := int32(2)
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{
			Name: "shared", Namespace: "default", Generation: 1, UID: "router-uid-ts",
		},
		Spec: kmcv1alpha1.RouterSpec{
			External: &kmcv1alpha1.RouterExternalSpec{MultusNetwork: "bridge-external"},
			Tailscale: &kmcv1alpha1.RouterTailscaleSpec{
				AuthKeySecretRef: kmcv1alpha1.RouterSecretKeyRef{Name: "kmc-tailscale-auth", Key: "TS_AUTHKEY"},
				ExtraRoutes:      []string{"10.99.0.0/16"},
			},
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:         kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				CPUCores:      &cores,
				Memory:        "2Gi",
				DiskSize:      "20Gi",
				SSHPublicKeys: []string{"ssh-ed25519 AAAA test"},
			},
		},
	}
	controllerutil.AddFinalizer(router, kmcv1alpha1.RouterFinalizer)
	att := testRouterAttachment(router, "default", "app-net", "")

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}, &kmcv1alpha1.IPAddress{}, &kmcv1alpha1.VPC{}).
		WithObjects(vpc, nad, pool, secret, router, att).
		Build()

	r := &RouterReconciler{
		Client:              c,
		Scheme:              scheme,
		Recorder:            record.NewFakeRecorder(20),
		SkipAppliance:       true,
		ClusterPodCIDRs:     []string{"10.19.0.0/16"},
		ClusterServiceCIDRs: []string{"10.20.0.0/16"},
	}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: router.Name, Namespace: router.Namespace},
	}); err != nil {
		t.Fatal(err)
	}

	var cm corev1.ConfigMap
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "default", Name: rt.ConfigMapName("shared"),
	}, &cm); err != nil {
		t.Fatal(err)
	}
	doc, err := rt.ParsePolicyDoc(cm.Data[kmcv1alpha1.RouterPolicyDataKey])
	if err != nil || doc == nil || doc.Tailscale == nil {
		t.Fatalf("policy tailscale: %v %#v", err, doc)
	}
	if doc.Tailscale.Hostname != "kmc-default-shared" {
		t.Fatalf("hostname = %q", doc.Tailscale.Hostname)
	}
	if doc.Tailscale.AuthKeySecretName != "kmc-tailscale-auth" || doc.Tailscale.AuthKeySecretKey != "TS_AUTHKEY" {
		t.Fatalf("secret ref = %+v", doc.Tailscale)
	}
	want := []string{"10.40.1.0/24", "10.99.0.0/16"}
	if len(doc.Tailscale.AdvertiseRoutes) != 2 ||
		doc.Tailscale.AdvertiseRoutes[0] != want[0] ||
		doc.Tailscale.AdvertiseRoutes[1] != want[1] {
		t.Fatalf("advertiseRoutes = %v want %v", doc.Tailscale.AdvertiseRoutes, want)
	}
	if len(doc.ClusterRoutes) != 2 ||
		doc.ClusterRoutes[0] != "10.19.0.0/16" ||
		doc.ClusterRoutes[1] != "10.20.0.0/16" {
		t.Fatalf("clusterRoutes = %v", doc.ClusterRoutes)
	}

	var role rbacv1.Role
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "default", Name: rt.RoleName("shared"),
	}, &role); err != nil {
		t.Fatal(err)
	}
	var sawSecret bool
	for _, rule := range role.Rules {
		for _, res := range rule.Resources {
			if res == "secrets" {
				sawSecret = true
				if len(rule.ResourceNames) != 1 || rule.ResourceNames[0] != "kmc-tailscale-auth" {
					t.Fatalf("secret ResourceNames = %v", rule.ResourceNames)
				}
			}
		}
	}
	if !sawSecret {
		t.Fatalf("expected secrets get on agent Role: %+v", role.Rules)
	}

	var got kmcv1alpha1.Router
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(router), &got); err != nil {
		t.Fatal(err)
	}
	cond := metaFind(got.Status.Conditions, kmcv1alpha1.RouterConditionTailscale)
	if cond == nil || cond.Status != metav1.ConditionFalse {
		t.Fatalf("TailscaleReady = %+v", cond)
	}

	// Overlapping extra route with cluster pod CIDR must fail spec.
	got.Spec.Tailscale.ExtraRoutes = []string{"10.19.1.0/24"}
	if err := c.Update(context.Background(), &got); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: router.Name, Namespace: router.Namespace},
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(router), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != kmcv1alpha1.RouterPhaseError {
		t.Fatalf("phase = %q want Error", got.Status.Phase)
	}
}
