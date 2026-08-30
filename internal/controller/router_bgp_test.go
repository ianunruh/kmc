package controller

import (
	"context"
	"encoding/json"
	"testing"

	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	rt "github.com/ianunruh/kmc/internal/router"
)

func testBGPRouter(name, ns, gateway string, asn int32) *kmcv1alpha1.Router {
	cores := int32(2)
	obj := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{
			Name: name, Namespace: ns, Generation: 1, UID: types.UID("router-uid-" + name),
		},
		Spec: kmcv1alpha1.RouterSpec{
			BGP: &kmcv1alpha1.RouterBGPSpec{
				ASN: asn,
				BFD: true,
				Import: kmcv1alpha1.RouterBGPImportSpec{
					Prefixes:  []string{"10.50.0.0/24"},
					MaxPrefix: 64,
				},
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
	controllerutil.AddFinalizer(obj, kmcv1alpha1.RouterFinalizer)
	_ = gateway
	return obj
}

func TestRouterReconcile_BGPListenRange(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "iad-a", Namespace: "k8s-iad-a"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.41.1.0/24",
			Gateway:     "10.41.1.1",
		},
		Status: kmcv1alpha1.VPCStatus{VLAN: 100, Phase: kmcv1alpha1.VPCPhaseReady},
	}
	nad := newNADUnstructured("k8s-iad-a", "iad-a")
	nad.SetAnnotations(map[string]string{
		kmcv1alpha1.AnnotationCIDR:    "10.41.1.0/24",
		kmcv1alpha1.AnnotationGateway: "10.41.1.1",
	})
	router := testBGPRouter("iad", "k8s-iad", "10.41.1.1", 65041)
	att := testRouterAttachment(router, "k8s-iad-a", "iad-a", "")
	att.Name = "iad-a"
	att.Spec.BGP = &kmcv1alpha1.RouterAttachmentBGPSpec{
		Enabled:           true,
		PeerASN:           65141,
		PasswordSecretRef: &kmcv1alpha1.RouterSecretKeyRef{Name: "iad-a-bgp", Key: "password"},
	}
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: "iad-a-bgp", Namespace: "k8s-iad"},
		Data:       map[string][]byte{"password": []byte("secret")},
	}

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}, &kmcv1alpha1.IPAddress{}, &kmcv1alpha1.VPC{}).
		WithObjects(vpc, nad, router, att, secret).
		Build()

	r := &RouterReconciler{
		Client:              c,
		Scheme:              scheme,
		Recorder:            record.NewFakeRecorder(20),
		SkipAppliance:       true,
		ClusterPodCIDRs:     []string{"10.19.0.0/16"},
		ClusterServiceCIDRs: []string{"10.20.0.0/16"},
		ReservedASNs:        []int32{64600, 64700},
	}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: router.Name, Namespace: router.Namespace},
	}); err != nil {
		t.Fatal(err)
	}

	var cm corev1.ConfigMap
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "k8s-iad", Name: rt.ConfigMapName("iad"),
	}, &cm); err != nil {
		t.Fatal(err)
	}
	doc, err := rt.ParsePolicyDoc(cm.Data[kmcv1alpha1.RouterPolicyDataKey])
	if err != nil || doc == nil || doc.BGP == nil {
		t.Fatalf("policy bgp: %v %#v", err, doc)
	}
	if doc.BGP.ASN != 65041 || doc.BGP.RouterID != "10.41.1.1" || !doc.BGP.BFD {
		t.Fatalf("identity = %+v", doc.BGP)
	}
	if len(doc.BGP.Neighbors) != 1 {
		t.Fatalf("neighbors = %+v", doc.BGP.Neighbors)
	}
	n := doc.BGP.Neighbors[0]
	if n.Name != "vpc:k8s-iad-a/iad-a" || n.Kind != rt.BGPNeighborListenRange {
		t.Fatalf("neighbor name/kind = %+v", n)
	}
	if n.Range != "10.41.1.0/24" || n.PeerASN != 65141 || n.MaxPrefix != 64 {
		t.Fatalf("listen = %+v", n)
	}
	if len(n.Import) != 1 || n.Import[0] != "10.50.0.0/24" || len(n.Export) != 0 {
		t.Fatalf("import/export = %+v", n)
	}
	if n.PasswordSecretName != "iad-a-bgp" || n.PasswordSecretKey != "password" {
		t.Fatalf("password ref = %+v", n)
	}
	if n.UpdateSource != "10.41.1.1" {
		t.Fatalf("updateSource = %q", n.UpdateSource)
	}

	var role rbacv1.Role
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "k8s-iad", Name: rt.RoleName("iad"),
	}, &role); err != nil {
		t.Fatal(err)
	}
	var sawSecret bool
	for _, rule := range role.Rules {
		for _, res := range rule.Resources {
			if res == "secrets" {
				sawSecret = true
				if len(rule.ResourceNames) != 1 || rule.ResourceNames[0] != "iad-a-bgp" {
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
	cond := metaFind(got.Status.Conditions, kmcv1alpha1.RouterConditionBGP)
	if cond == nil || cond.Status != metav1.ConditionFalse {
		t.Fatalf("BGPReady = %+v", cond)
	}

	// Import overlapping attached VPC CIDR must fail.
	got.Spec.BGP.Import.Prefixes = []string{"10.41.1.0/24"}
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

func TestRouterReconcile_BGPReservedASN(t *testing.T) {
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
	nad.SetAnnotations(map[string]string{
		kmcv1alpha1.AnnotationCIDR:    "10.40.1.0/24",
		kmcv1alpha1.AnnotationGateway: "10.40.1.1",
	})
	router := testBGPRouter("shared", "default", "10.40.1.1", 64600)
	att := testRouterAttachment(router, "default", "app-net", "")
	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}, &kmcv1alpha1.IPAddress{}, &kmcv1alpha1.VPC{}).
		WithObjects(vpc, nad, router, att).
		Build()
	r := &RouterReconciler{
		Client:        c,
		Scheme:        scheme,
		Recorder:      record.NewFakeRecorder(8),
		SkipAppliance: true,
		ReservedASNs:  []int32{64600, 64700},
	}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: router.Name, Namespace: router.Namespace},
	}); err != nil {
		t.Fatal(err)
	}
	var got kmcv1alpha1.Router
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(router), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != kmcv1alpha1.RouterPhaseError {
		t.Fatalf("phase = %q want Error", got.Status.Phase)
	}
}

func TestRouterReconcile_BGPImportClusterCIDR(t *testing.T) {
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
	nad.SetAnnotations(map[string]string{
		kmcv1alpha1.AnnotationCIDR:    "10.40.1.0/24",
		kmcv1alpha1.AnnotationGateway: "10.40.1.1",
	})
	router := testBGPRouter("shared", "default", "10.40.1.1", 65041)
	router.Spec.BGP.Import.Prefixes = []string{"10.19.1.0/24"}
	att := testRouterAttachment(router, "default", "app-net", "")
	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}, &kmcv1alpha1.IPAddress{}, &kmcv1alpha1.VPC{}).
		WithObjects(vpc, nad, router, att).
		Build()
	r := &RouterReconciler{
		Client:          c,
		Scheme:          scheme,
		Recorder:        record.NewFakeRecorder(8),
		SkipAppliance:   true,
		ClusterPodCIDRs: []string{"10.19.0.0/16"},
	}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: router.Name, Namespace: router.Namespace},
	}); err != nil {
		t.Fatal(err)
	}
	var got kmcv1alpha1.Router
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(router), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != kmcv1alpha1.RouterPhaseError {
		t.Fatalf("phase = %q want Error", got.Status.Phase)
	}
}

func TestRouterReconcile_TGWebGP(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "iad-a", Namespace: "k8s-iad"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.41.1.0/24",
			Gateway:     "10.41.1.1",
		},
	}
	nad := newNADUnstructured("k8s-iad", "iad-a")
	nad.SetAnnotations(map[string]string{
		kmcv1alpha1.AnnotationCIDR:    "10.41.1.0/24",
		kmcv1alpha1.AnnotationGateway: "10.41.1.1",
	})
	iad := testBGPRouter("iad", "k8s-iad", "10.41.1.1", 65041)
	ord := testBGPRouter("ord", "k8s-ord", "10.40.1.1", 65040)
	pdx := testBGPRouter("pdx", "k8s-pdx", "10.42.1.1", 65042)
	pdx.Spec.BGP = nil // static-only peer — no eBGP neighbor
	att := testRouterAttachment(iad, "k8s-iad", "iad-a", "")
	tgw := &kmcv1alpha1.TransitGateway{
		ObjectMeta: metav1.ObjectMeta{Name: "lab"},
		Spec: kmcv1alpha1.TransitGatewaySpec{
			CIDR:        "10.70.0.0/24",
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			BGP:         &kmcv1alpha1.TransitGatewayBGPSpec{Enabled: true},
			Attachments: []kmcv1alpha1.TransitGatewayAttachment{
				{Name: "iad", RouterRef: corev1.ObjectReference{Namespace: "k8s-iad", Name: "iad"}, Address: "10.70.0.2"},
				{Name: "ord", RouterRef: corev1.ObjectReference{Namespace: "k8s-ord", Name: "ord"}, Address: "10.70.0.1"},
				{Name: "pdx", RouterRef: corev1.ObjectReference{Namespace: "k8s-pdx", Name: "pdx"}, Address: "10.70.0.3"},
			},
		},
		Status: kmcv1alpha1.TransitGatewayStatus{
			VLAN: 3099, Phase: kmcv1alpha1.TransitGatewayPhaseReady,
			Attachments: []kmcv1alpha1.TransitGatewayAttachmentStatus{
				{Name: "iad", RouterNamespace: "k8s-iad", RouterName: "iad", Address: "10.70.0.2", PrefixLength: 24, Network: "tgw-lab", Ready: true, Prefixes: []string{"10.41.0.0/16"}},
				{Name: "ord", RouterNamespace: "k8s-ord", RouterName: "ord", Address: "10.70.0.1", PrefixLength: 24, Network: "tgw-lab", Ready: true, Prefixes: []string{"10.40.0.0/16"}},
				{Name: "pdx", RouterNamespace: "k8s-pdx", RouterName: "pdx", Address: "10.70.0.3", PrefixLength: 24, Network: "tgw-lab", Ready: true, Prefixes: []string{"10.42.0.0/16"}},
			},
		},
	}

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.Router{}, &kmcv1alpha1.IPAddress{}, &kmcv1alpha1.VPC{}, &kmcv1alpha1.TransitGateway{}).
		WithObjects(vpc, nad, iad, ord, pdx, att, tgw).
		Build()
	r := &RouterReconciler{
		Client:        c,
		Scheme:        scheme,
		Recorder:      record.NewFakeRecorder(20),
		SkipAppliance: true,
	}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: iad.Name, Namespace: iad.Namespace},
	}); err != nil {
		t.Fatal(err)
	}

	var cm corev1.ConfigMap
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "k8s-iad", Name: rt.ConfigMapName("iad"),
	}, &cm); err != nil {
		t.Fatal(err)
	}
	doc, err := rt.ParsePolicyDoc(cm.Data[kmcv1alpha1.RouterPolicyDataKey])
	if err != nil || doc == nil || doc.BGP == nil {
		t.Fatalf("policy: %v %#v", err, doc)
	}
	if doc.BGP.RouterID != "10.70.0.2" {
		t.Fatalf("router-id should prefer transit address, got %q", doc.BGP.RouterID)
	}
	var ebgp []rt.PolicyBGPNeighbor
	for _, n := range doc.BGP.Neighbors {
		if n.Kind == rt.BGPNeighborEBGP {
			ebgp = append(ebgp, n)
		}
	}
	if len(ebgp) != 1 || ebgp[0].Name != "tgw:lab/ord" || ebgp[0].Address != "10.70.0.1" || ebgp[0].PeerASN != 65040 {
		t.Fatalf("ebgp neighbors = %+v", ebgp)
	}
	if len(ebgp[0].Export) != 1 || ebgp[0].Export[0] != "10.50.0.0/24" {
		t.Fatalf("exportLearned = %+v", ebgp[0].Export)
	}
	if len(doc.Transit) != 1 || len(doc.Transit[0].Routes) == 0 {
		t.Fatalf("static TGW routes should still apply: %+v", doc.Transit)
	}
}

func TestBGPStatusFromConfigMap(t *testing.T) {
	if bgpStatusFromConfigMap(nil) != nil {
		t.Fatal("nil cm")
	}
	raw, err := json.Marshal(kmcv1alpha1.RouterBGPStatus{
		ASN:      65041,
		RouterID: "10.70.0.2",
		Neighbors: []kmcv1alpha1.RouterBGPNeighborStatus{{
			Name: "vpc:k8s-iad-a/iad-a", State: "Established",
			PeerAddress: "10.41.1.15", PrefixesReceived: 1,
		}},
		Prefixes: []kmcv1alpha1.RouterBGPPrefixStatus{{
			CIDR: "10.50.0.10/32", NextHops: []string{"10.41.1.15"}, Path: "65141",
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{
		kmcv1alpha1.AnnotationAgentBGP: string(raw),
	}}}
	st := bgpStatusFromConfigMap(cm)
	if st == nil || st.ASN != 65041 || len(st.Neighbors) != 1 || len(st.Prefixes) != 1 {
		t.Fatalf("got %+v", st)
	}
	if sum := bgpSummary(st); sum != "1/1 1 pfx" {
		t.Fatalf("summary = %q", sum)
	}
}

func TestRouterAttachmentReconcile_BGPRequiresRouterBGP(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default"},
		Spec:       kmcv1alpha1.VPCSpec{VLANPoolRef: corev1.LocalObjectReference{Name: "default"}, CIDR: "10.40.1.0/24"},
	}
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{Name: "shared", Namespace: "default", UID: "router-uid"},
		Spec: kmcv1alpha1.RouterSpec{
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:    kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				DiskSize: "10Gi", SSHPublicKeys: []string{"ssh-ed25519 AAAA"},
			},
		},
	}
	att := &kmcv1alpha1.RouterAttachment{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default", Generation: 1, UID: "att-uid"},
		Spec: kmcv1alpha1.RouterAttachmentSpec{
			RouterRef: kmcv1alpha1.RouterAttachmentRouterRef{Name: "shared"},
			VPCRef:    corev1.LocalObjectReference{Name: "app-net"},
			BGP:       &kmcv1alpha1.RouterAttachmentBGPSpec{Enabled: true, PeerASN: 65141},
		},
	}
	controllerutil.AddFinalizer(att, kmcv1alpha1.RouterAttachmentFinalizer)
	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.RouterAttachment{}, &kmcv1alpha1.Router{}).
		WithObjects(vpc, router, att).
		Build()
	r := &RouterAttachmentReconciler{Client: c, Scheme: scheme, Recorder: record.NewFakeRecorder(5)}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: "app-net", Namespace: "default"},
	}); err != nil {
		t.Fatal(err)
	}
	var got kmcv1alpha1.RouterAttachment
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(att), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != kmcv1alpha1.RouterAttachmentPhaseError {
		t.Fatalf("phase = %s want Error", got.Status.Phase)
	}
	cond := metaFind(got.Status.Conditions, kmcv1alpha1.RouterAttachmentConditionReady)
	if cond == nil || cond.Reason != "RouterBGPDisabled" {
		t.Fatalf("condition = %+v", cond)
	}
}

func TestMapPeerRoutersViaTGW(t *testing.T) {
	scheme := routerTestScheme(t)
	iad := testBGPRouter("iad", "k8s-iad", "", 65041)
	ord := testBGPRouter("ord", "k8s-ord", "", 65040)
	tgw := &kmcv1alpha1.TransitGateway{
		ObjectMeta: metav1.ObjectMeta{Name: "lab"},
		Spec: kmcv1alpha1.TransitGatewaySpec{
			CIDR:        "10.70.0.0/24",
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			Attachments: []kmcv1alpha1.TransitGatewayAttachment{
				{Name: "iad", RouterRef: corev1.ObjectReference{Namespace: "k8s-iad", Name: "iad"}},
				{Name: "ord", RouterRef: corev1.ObjectReference{Namespace: "k8s-ord", Name: "ord"}},
			},
		},
	}
	c := fake.NewClientBuilder().WithScheme(scheme).WithObjects(iad, ord, tgw).Build()
	r := &RouterReconciler{Client: c, Scheme: scheme}
	reqs := r.mapPeerRoutersViaTGW(context.Background(), iad)
	if len(reqs) != 1 || reqs[0].Namespace != "k8s-ord" || reqs[0].Name != "ord" {
		t.Fatalf("reqs = %+v", reqs)
	}
}
