package controller

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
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

func TestTransitGatewayReconcile_AllocatesAndAttaches(t *testing.T) {
	scheme := routerTestScheme(t)
	pool := &kmcv1alpha1.VLANPool{
		ObjectMeta: metav1.ObjectMeta{Name: "default", Generation: 1},
		Spec: kmcv1alpha1.VLANPoolSpec{
			Start:   3000,
			End:     3100,
			Bridge:  "br0",
			Exclude: []int32{3000},
		},
	}
	ordVPC := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "ord", Namespace: "k8s-ord"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.40.0.0/24",
			Gateway:     "10.40.0.1",
		},
		Status: kmcv1alpha1.VPCStatus{VLAN: 3001, Phase: kmcv1alpha1.VPCPhaseReady},
	}
	iadVPC := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "iad-a", Namespace: "k8s-iad-a"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.41.1.0/24",
			Gateway:     "10.41.1.1",
		},
		Status: kmcv1alpha1.VPCStatus{VLAN: 3002, Phase: kmcv1alpha1.VPCPhaseReady},
	}
	cores := int32(1)
	app := kmcv1alpha1.RouterApplianceSpec{
		Image:         kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
		CPUCores:      &cores,
		Memory:        "1Gi",
		DiskSize:      "10Gi",
		SSHPublicKeys: []string{"ssh-ed25519 AAAA"},
	}
	ordR := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{Name: "ord", Namespace: "k8s-ord", UID: "ord-uid", Generation: 1},
		Spec: kmcv1alpha1.RouterSpec{
			VPCs:      []kmcv1alpha1.RouterVPCAttachment{{Name: "ord"}},
			Appliance: app,
		},
	}
	iadR := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{Name: "iad", Namespace: "k8s-iad-a", UID: "iad-uid", Generation: 1},
		Spec: kmcv1alpha1.RouterSpec{
			VPCs:      []kmcv1alpha1.RouterVPCAttachment{{Name: "iad-a"}},
			Appliance: app,
		},
	}
	controllerutil.AddFinalizer(ordR, kmcv1alpha1.RouterFinalizer)
	controllerutil.AddFinalizer(iadR, kmcv1alpha1.RouterFinalizer)

	ordNAD := newNADUnstructured("k8s-ord", "ord")
	ordNAD.SetAnnotations(map[string]string{kmcv1alpha1.AnnotationCIDR: "10.40.0.0/24"})
	iadNAD := newNADUnstructured("k8s-iad-a", "iad-a")
	iadNAD.SetAnnotations(map[string]string{kmcv1alpha1.AnnotationCIDR: "10.41.1.0/24"})

	tgw := &kmcv1alpha1.TransitGateway{
		ObjectMeta: metav1.ObjectMeta{Name: "lab", Generation: 1, UID: "tgw-uid"},
		Spec: kmcv1alpha1.TransitGatewaySpec{
			CIDR:        "10.70.0.0/24",
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			QoS: &kmcv1alpha1.TransitGatewayQoS{
				Paths: []kmcv1alpha1.TransitGatewayQoSPath{
					{Attachments: []string{"iad", "ord"}, Delay: "8ms"},
				},
			},
			Attachments: []kmcv1alpha1.TransitGatewayAttachment{
				{
					Name: "ord",
					RouterRef: corev1.ObjectReference{
						Namespace: "k8s-ord", Name: "ord",
					},
					Address:  "10.70.0.1",
					Prefixes: []string{"10.40.0.0/16"},
				},
				{
					Name: "iad",
					RouterRef: corev1.ObjectReference{
						Namespace: "k8s-iad-a", Name: "iad",
					},
					Address:  "10.70.0.2",
					Prefixes: []string{"10.41.0.0/16"},
				},
			},
		},
	}
	controllerutil.AddFinalizer(tgw, kmcv1alpha1.TransitGatewayFinalizer)

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(
			&kmcv1alpha1.TransitGateway{},
			&kmcv1alpha1.Router{},
			&kmcv1alpha1.IPAddress{},
			&kmcv1alpha1.VPC{},
			&kmcv1alpha1.VLANPool{},
		).
		WithObjects(pool, ordVPC, iadVPC, ordR, iadR, ordNAD, iadNAD, tgw).
		Build()

	tg := &TransitGatewayReconciler{Client: c, Scheme: scheme, Recorder: record.NewFakeRecorder(20)}
	if _, err := tg.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: "lab"},
	}); err != nil {
		t.Fatal(err)
	}
	var got kmcv1alpha1.TransitGateway
	if err := c.Get(context.Background(), client.ObjectKey{Name: "lab"}, &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.VLAN == 0 {
		// first pass allocated VLAN; reconcile again for attachments
		if _, err := tg.Reconcile(context.Background(), ctrl.Request{
			NamespacedName: types.NamespacedName{Name: "lab"},
		}); err != nil {
			t.Fatal(err)
		}
		if err := c.Get(context.Background(), client.ObjectKey{Name: "lab"}, &got); err != nil {
			t.Fatal(err)
		}
	}
	if got.Status.VLAN == 3001 || got.Status.VLAN == 3002 {
		t.Fatalf("transit VLAN collided with VPC vlan %d", got.Status.VLAN)
	}
	if got.Status.VLAN < 3003 {
		t.Fatalf("vlan = %d, want next free after 3000 exclude + 3001/3002 VPCs", got.Status.VLAN)
	}
	if got.Status.Phase != kmcv1alpha1.TransitGatewayPhaseReady {
		t.Fatalf("phase = %s attachments=%+v", got.Status.Phase, got.Status.Attachments)
	}
	if len(got.Status.Attachments) != 2 {
		t.Fatalf("attachments = %+v", got.Status.Attachments)
	}

	nadName := kmcv1alpha1.TransitGatewayNetworkName("lab")
	for _, ns := range []string{"k8s-ord", "k8s-iad-a"} {
		n := newNADUnstructured(ns, nadName)
		if err := c.Get(context.Background(), client.ObjectKey{Namespace: ns, Name: nadName}, n); err != nil {
			t.Fatalf("expected NAD %s/%s: %v", ns, nadName, err)
		}
	}
	var ip kmcv1alpha1.IPAddress
	if err := c.Get(context.Background(), client.ObjectKey{Namespace: "k8s-ord", Name: "10-70-0-1"}, &ip); err != nil {
		t.Fatalf("expected transit IP: %v", err)
	}
	if ip.Spec.PoolRef.Kind != "TransitGateway" {
		t.Fatalf("poolRef = %+v", ip.Spec.PoolRef)
	}

	rr := &RouterReconciler{Client: c, Scheme: scheme, SkipAppliance: true, Recorder: record.NewFakeRecorder(10)}
	if _, err := rr.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: "ord", Namespace: "k8s-ord"},
	}); err != nil {
		t.Fatal(err)
	}
	var cm corev1.ConfigMap
	if err := c.Get(context.Background(), client.ObjectKey{
		Namespace: "k8s-ord", Name: rt.ConfigMapName("ord"),
	}, &cm); err != nil {
		t.Fatal(err)
	}
	doc, err := rt.ParsePolicyDoc(cm.Data[kmcv1alpha1.RouterPolicyDataKey])
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Transit) != 1 {
		t.Fatalf("transit = %+v", doc.Transit)
	}
	if doc.Transit[0].Address != "10.70.0.1/24" {
		t.Fatalf("address = %q", doc.Transit[0].Address)
	}
	if len(doc.Transit[0].Routes) == 0 {
		t.Fatal("expected routes to iad prefixes")
	}
	saw := false
	for _, rte := range doc.Transit[0].Routes {
		if rte.Destination == "10.41.0.0/16" && rte.Via == "10.70.0.2" {
			saw = true
		}
	}
	if !saw {
		t.Fatalf("routes = %+v", doc.Transit[0].Routes)
	}
	if doc.Transit[0].QoS == nil {
		t.Fatal("expected qos on transit policy")
	}
	sawDst := false
	for _, rule := range doc.Transit[0].QoS.Rules {
		if rule.Destination == "10.41.0.0/16" && rule.Delay == "8ms" {
			sawDst = true
		}
	}
	if !sawDst {
		t.Fatalf("qos rules = %+v", doc.Transit[0].QoS.Rules)
	}
}

func TestValidateTransitGatewaySpec(t *testing.T) {
	obj := &kmcv1alpha1.TransitGateway{
		ObjectMeta: metav1.ObjectMeta{Name: "lab"},
		Spec: kmcv1alpha1.TransitGatewaySpec{
			CIDR:        "10.70.0.0/24",
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			Attachments: []kmcv1alpha1.TransitGatewayAttachment{
				{
					Name: "ord",
					RouterRef: corev1.ObjectReference{
						Namespace: "k8s-ord", Name: "ord",
					},
				},
			},
		},
	}
	if err := validateTransitGatewaySpec(obj); err != nil {
		t.Fatal(err)
	}
	obj.Spec.QoS = &kmcv1alpha1.TransitGatewayQoS{Delay: "50ms", Jitter: "5ms"}
	if err := validateTransitGatewaySpec(obj); err != nil {
		t.Fatal(err)
	}
	obj.Spec.Attachments = append(obj.Spec.Attachments, kmcv1alpha1.TransitGatewayAttachment{
		Name: "iad",
		RouterRef: corev1.ObjectReference{
			Namespace: "k8s-iad-a", Name: "iad",
		},
	})
	obj.Spec.QoS = &kmcv1alpha1.TransitGatewayQoS{
		Paths: []kmcv1alpha1.TransitGatewayQoSPath{
			{Attachments: []string{"ord", "iad"}, Delay: "8ms"},
		},
	}
	if err := validateTransitGatewaySpec(obj); err != nil {
		t.Fatal(err)
	}
	obj.Spec.QoS = &kmcv1alpha1.TransitGatewayQoS{Jitter: "5ms"}
	if err := validateTransitGatewaySpec(obj); err == nil {
		t.Fatal("expected jitter without delay")
	}
	obj.Spec.QoS = &kmcv1alpha1.TransitGatewayQoS{Delay: "11s"}
	if err := validateTransitGatewaySpec(obj); err == nil {
		t.Fatal("expected delay over 10s")
	}
	obj.Spec.QoS = &kmcv1alpha1.TransitGatewayQoS{Delay: "50"}
	if err := validateTransitGatewaySpec(obj); err == nil {
		t.Fatal("expected delay without unit")
	}
	obj.Spec.QoS = nil
	obj.Spec.Attachments[0].RouterRef.Namespace = ""
	if err := validateTransitGatewaySpec(obj); err == nil {
		t.Fatal("expected missing router namespace")
	}
}
