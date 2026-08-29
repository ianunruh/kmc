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
)

func TestRouterAttachmentReconcile_PendingThenReady(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default"},
		Spec: kmcv1alpha1.VPCSpec{
			VLANPoolRef: corev1.LocalObjectReference{Name: "default"},
			CIDR:        "10.40.1.0/24",
		},
	}
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{Name: "shared", Namespace: "default", UID: "router-uid"},
		Spec: kmcv1alpha1.RouterSpec{
			Appliance: kmcv1alpha1.RouterApplianceSpec{
				Image:         kmcv1alpha1.RouterImageRef{Namespace: "vm-images", Name: "ubuntu"},
				DiskSize:      "10Gi",
				SSHPublicKeys: []string{"ssh-ed25519 AAAA"},
			},
		},
	}
	att := &kmcv1alpha1.RouterAttachment{
		ObjectMeta: metav1.ObjectMeta{
			Name: "app-net", Namespace: "default", Generation: 1, UID: "att-uid",
		},
		Spec: kmcv1alpha1.RouterAttachmentSpec{
			RouterRef: kmcv1alpha1.RouterAttachmentRouterRef{Name: "shared"},
			VPCRef:    corev1.LocalObjectReference{Name: "app-net"},
		},
	}
	controllerutil.AddFinalizer(att, kmcv1alpha1.RouterAttachmentFinalizer)

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.RouterAttachment{}, &kmcv1alpha1.Router{}).
		WithObjects(vpc, router, att).
		Build()

	r := &RouterAttachmentReconciler{Client: c, Scheme: scheme, Recorder: record.NewFakeRecorder(5)}
	req := ctrl.Request{NamespacedName: types.NamespacedName{Name: "app-net", Namespace: "default"}}
	if _, err := r.Reconcile(context.Background(), req); err != nil {
		t.Fatal(err)
	}

	var got kmcv1alpha1.RouterAttachment
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(att), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != kmcv1alpha1.RouterAttachmentPhasePending {
		t.Fatalf("phase = %s", got.Status.Phase)
	}
	if got.Status.Programmed {
		t.Fatal("expected programmed=false before router interface exists")
	}
	if got.Labels[kmcv1alpha1.LabelRouter] != "shared" {
		t.Fatalf("labels = %+v", got.Labels)
	}
	if len(got.OwnerReferences) != 1 || got.OwnerReferences[0].Name != "shared" {
		t.Fatalf("ownerRefs = %+v", got.OwnerReferences)
	}

	router.Status.Interfaces = []kmcv1alpha1.RouterInterfaceStatus{{
		VPC: "app-net", Namespace: "default", CIDR: "10.40.1.0/24", Gateway: "10.40.1.1", MAC: "02:aa:bb:cc:dd:ee",
	}}
	if err := c.Status().Update(context.Background(), router); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Reconcile(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(att), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != kmcv1alpha1.RouterAttachmentPhaseReady || !got.Status.Programmed {
		t.Fatalf("status = %+v", got.Status)
	}
	if got.Status.Gateway != "10.40.1.1" {
		t.Fatalf("gateway = %s", got.Status.Gateway)
	}
}

func TestRouterAttachmentReconcile_DuplicateRejected(t *testing.T) {
	scheme := routerTestScheme(t)
	vpc := &kmcv1alpha1.VPC{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default"},
		Spec:       kmcv1alpha1.VPCSpec{VLANPoolRef: corev1.LocalObjectReference{Name: "default"}, CIDR: "10.40.1.0/24"},
	}
	router := &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{Name: "shared", Namespace: "default", UID: "router-uid"},
	}
	first := &kmcv1alpha1.RouterAttachment{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net", Namespace: "default", UID: "att-1", Generation: 1},
		Spec: kmcv1alpha1.RouterAttachmentSpec{
			RouterRef: kmcv1alpha1.RouterAttachmentRouterRef{Name: "shared"},
			VPCRef:    corev1.LocalObjectReference{Name: "app-net"},
		},
	}
	second := &kmcv1alpha1.RouterAttachment{
		ObjectMeta: metav1.ObjectMeta{Name: "app-net-dup", Namespace: "default", UID: "att-2", Generation: 1},
		Spec: kmcv1alpha1.RouterAttachmentSpec{
			RouterRef: kmcv1alpha1.RouterAttachmentRouterRef{Name: "other"},
			VPCRef:    corev1.LocalObjectReference{Name: "app-net"},
		},
	}
	controllerutil.AddFinalizer(second, kmcv1alpha1.RouterAttachmentFinalizer)

	c := fake.NewClientBuilder().WithScheme(scheme).
		WithStatusSubresource(&kmcv1alpha1.RouterAttachment{}).
		WithObjects(vpc, router, first, second).
		Build()

	r := &RouterAttachmentReconciler{Client: c, Scheme: scheme, Recorder: record.NewFakeRecorder(5)}
	if _, err := r.Reconcile(context.Background(), ctrl.Request{
		NamespacedName: types.NamespacedName{Name: "app-net-dup", Namespace: "default"},
	}); err != nil {
		t.Fatal(err)
	}
	var got kmcv1alpha1.RouterAttachment
	if err := c.Get(context.Background(), client.ObjectKeyFromObject(second), &got); err != nil {
		t.Fatal(err)
	}
	if got.Status.Phase != kmcv1alpha1.RouterAttachmentPhaseError {
		t.Fatalf("phase = %s", got.Status.Phase)
	}
}
