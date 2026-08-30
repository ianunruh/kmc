package controller

import (
	"context"
	"fmt"
	"strings"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	"sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	"github.com/ianunruh/kmc/internal/ipam"
	rt "github.com/ianunruh/kmc/internal/router"
)

// RouterAttachmentReconciler validates RouterAttachment objects and mirrors
// programmed status from the referenced Router. NIC/policy realization is
// done by the Router controller.
type RouterAttachmentReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=routerattachments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=routerattachments/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=routerattachments/finalizers,verbs=update
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=routers,verbs=get;list;watch
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=vpcs,verbs=get;list;watch
// +kubebuilder:rbac:groups="",resources=events,verbs=create;patch

func (r *RouterAttachmentReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	logger := log.FromContext(ctx)

	var obj kmcv1alpha1.RouterAttachment
	if err := r.Get(ctx, req.NamespacedName, &obj); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	if !obj.DeletionTimestamp.IsZero() {
		if controllerutil.ContainsFinalizer(&obj, kmcv1alpha1.RouterAttachmentFinalizer) {
			controllerutil.RemoveFinalizer(&obj, kmcv1alpha1.RouterAttachmentFinalizer)
			if err := r.Update(ctx, &obj); err != nil {
				return ctrl.Result{}, err
			}
			logger.Info("removed finalizer")
		}
		return ctrl.Result{}, nil
	}

	if !controllerutil.ContainsFinalizer(&obj, kmcv1alpha1.RouterAttachmentFinalizer) {
		controllerutil.AddFinalizer(&obj, kmcv1alpha1.RouterAttachmentFinalizer)
		if err := r.Update(ctx, &obj); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{Requeue: true}, nil
	}

	if err := validateRouterAttachmentSpec(&obj); err != nil {
		_ = r.patchStatus(ctx, &obj, func(o *kmcv1alpha1.RouterAttachment) {
			o.Status.Phase = kmcv1alpha1.RouterAttachmentPhaseError
			o.Status.Programmed = false
			o.Status.ObservedGeneration = o.Generation
			meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
				Type:               kmcv1alpha1.RouterAttachmentConditionReady,
				Status:             metav1.ConditionFalse,
				Reason:             "InvalidSpec",
				Message:            err.Error(),
				ObservedGeneration: o.Generation,
			})
		})
		if r.Recorder != nil {
			r.Recorder.Event(&obj, corev1.EventTypeWarning, "InvalidSpec", err.Error())
		}
		return ctrl.Result{}, nil
	}

	if err := r.stampLabelsAndOwner(ctx, &obj); err != nil {
		return ctrl.Result{}, err
	}

	if dup, err := r.duplicateAttachment(ctx, &obj); err != nil {
		return ctrl.Result{}, err
	} else if dup {
		msg := fmt.Sprintf("VPC %s/%s already has another RouterAttachment", obj.Namespace, attachmentVPCName(&obj))
		_ = r.patchStatus(ctx, &obj, func(o *kmcv1alpha1.RouterAttachment) {
			o.Status.Phase = kmcv1alpha1.RouterAttachmentPhaseError
			o.Status.Programmed = false
			o.Status.ObservedGeneration = o.Generation
			meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
				Type:               kmcv1alpha1.RouterAttachmentConditionReady,
				Status:             metav1.ConditionFalse,
				Reason:             "AlreadyAttached",
				Message:            msg,
				ObservedGeneration: o.Generation,
			})
		})
		if r.Recorder != nil {
			r.Recorder.Event(&obj, corev1.EventTypeWarning, "AlreadyAttached", msg)
		}
		return ctrl.Result{}, nil
	}

	routerNS := attachmentRouterNamespace(&obj)
	routerName := strings.TrimSpace(obj.Spec.RouterRef.Name)
	var router kmcv1alpha1.Router
	if err := r.Get(ctx, client.ObjectKey{Namespace: routerNS, Name: routerName}, &router); err != nil {
		if apierrors.IsNotFound(err) {
			return r.pending(ctx, &obj, "WaitingForRouter",
				fmt.Sprintf("waiting for Router %s/%s", routerNS, routerName))
		}
		return ctrl.Result{}, err
	}

	if obj.Spec.BGP != nil && obj.Spec.BGP.Enabled && router.Spec.BGP == nil {
		msg := fmt.Sprintf("spec.bgp requires Router %s/%s spec.bgp", routerNS, routerName)
		_ = r.patchStatus(ctx, &obj, func(o *kmcv1alpha1.RouterAttachment) {
			o.Status.Phase = kmcv1alpha1.RouterAttachmentPhaseError
			o.Status.Programmed = false
			o.Status.ObservedGeneration = o.Generation
			meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
				Type:               kmcv1alpha1.RouterAttachmentConditionReady,
				Status:             metav1.ConditionFalse,
				Reason:             "RouterBGPDisabled",
				Message:            msg,
				ObservedGeneration: o.Generation,
			})
		})
		if r.Recorder != nil {
			r.Recorder.Event(&obj, corev1.EventTypeWarning, "RouterBGPDisabled", msg)
		}
		return ctrl.Result{}, nil
	}

	vpcName := attachmentVPCName(&obj)
	var vpc kmcv1alpha1.VPC
	if err := r.Get(ctx, client.ObjectKey{Namespace: obj.Namespace, Name: vpcName}, &vpc); err != nil {
		if apierrors.IsNotFound(err) {
			return r.pending(ctx, &obj, "WaitingForVPC",
				fmt.Sprintf("waiting for VPC %s/%s", obj.Namespace, vpcName))
		}
		return ctrl.Result{}, err
	}

	iface := matchingRouterInterface(&router, obj.Namespace, vpcName)
	programmed := iface != nil
	phase := kmcv1alpha1.RouterAttachmentPhasePending
	reason := "WaitingForRouter"
	msg := fmt.Sprintf("router %s/%s found; waiting for interface to be programmed", routerNS, routerName)
	ready := false
	if programmed {
		ready = true
		phase = kmcv1alpha1.RouterAttachmentPhaseReady
		reason = "Ready"
		msg = "router has programmed this VPC interface"
	}

	if err := r.patchStatus(ctx, &obj, func(o *kmcv1alpha1.RouterAttachment) {
		o.Status.Phase = phase
		o.Status.Programmed = programmed
		o.Status.ObservedGeneration = o.Generation
		if iface != nil {
			o.Status.CIDR = iface.CIDR
			o.Status.Gateway = iface.Gateway
			o.Status.MAC = iface.MAC
			o.Status.Domain = iface.Domain
		}
		status := metav1.ConditionFalse
		if ready {
			status = metav1.ConditionTrue
		}
		meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
			Type:               kmcv1alpha1.RouterAttachmentConditionReady,
			Status:             status,
			Reason:             reason,
			Message:            msg,
			ObservedGeneration: o.Generation,
		})
	}); err != nil {
		return ctrl.Result{}, err
	}

	return ctrl.Result{}, nil
}

func (r *RouterAttachmentReconciler) pending(ctx context.Context, obj *kmcv1alpha1.RouterAttachment, reason, msg string) (ctrl.Result, error) {
	_ = r.patchStatus(ctx, obj, func(o *kmcv1alpha1.RouterAttachment) {
		o.Status.Phase = kmcv1alpha1.RouterAttachmentPhasePending
		o.Status.Programmed = false
		o.Status.ObservedGeneration = o.Generation
		meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
			Type:               kmcv1alpha1.RouterAttachmentConditionReady,
			Status:             metav1.ConditionFalse,
			Reason:             reason,
			Message:            msg,
			ObservedGeneration: o.Generation,
		})
	})
	return ctrl.Result{}, nil
}

func (r *RouterAttachmentReconciler) stampLabelsAndOwner(ctx context.Context, obj *kmcv1alpha1.RouterAttachment) error {
	before := obj.DeepCopy()
	labels := obj.Labels
	if labels == nil {
		labels = map[string]string{}
	}
	labels[kmcv1alpha1.LabelManagedBy] = kmcv1alpha1.ManagedByKMC
	labels[kmcv1alpha1.LabelResource] = kmcv1alpha1.ResourceRouterAttachment
	labels[kmcv1alpha1.LabelRouter] = strings.TrimSpace(obj.Spec.RouterRef.Name)
	if vpc := attachmentVPCName(obj); vpc != "" {
		labels[kmcv1alpha1.LabelVPC] = vpc
	}
	obj.Labels = labels

	routerNS := attachmentRouterNamespace(obj)
	if routerNS == obj.Namespace {
		var router kmcv1alpha1.Router
		if err := r.Get(ctx, client.ObjectKey{Namespace: routerNS, Name: obj.Spec.RouterRef.Name}, &router); err == nil {
			if err := controllerutil.SetControllerReference(&router, obj, r.Scheme); err != nil {
				return err
			}
		} else if !apierrors.IsNotFound(err) {
			return err
		}
	}

	if !mapsEqual(before.Labels, obj.Labels) || !ownerRefsEqual(before.OwnerReferences, obj.OwnerReferences) {
		return r.Patch(ctx, obj, client.MergeFrom(before))
	}
	return nil
}

func (r *RouterAttachmentReconciler) duplicateAttachment(ctx context.Context, obj *kmcv1alpha1.RouterAttachment) (bool, error) {
	vpcName := attachmentVPCName(obj)
	atts, err := listAttachmentsForVPC(ctx, r.Client, obj.Namespace, vpcName)
	if err != nil {
		return false, err
	}
	for i := range atts {
		other := &atts[i]
		if other.UID != "" && other.UID == obj.UID {
			continue
		}
		if other.Name == obj.Name && other.Namespace == obj.Namespace {
			continue
		}
		return true, nil
	}
	return false, nil
}

func matchingRouterInterface(rt *kmcv1alpha1.Router, vpcNamespace, vpcName string) *kmcv1alpha1.RouterInterfaceStatus {
	vpcName = strings.TrimSpace(vpcName)
	vpcNamespace = strings.TrimSpace(vpcNamespace)
	for i := range rt.Status.Interfaces {
		iface := &rt.Status.Interfaces[i]
		ns := strings.TrimSpace(iface.Namespace)
		if ns == "" {
			ns = rt.Namespace
		}
		if strings.TrimSpace(iface.VPC) == vpcName && ns == vpcNamespace {
			return iface
		}
	}
	return nil
}

func validateRouterAttachmentSpec(obj *kmcv1alpha1.RouterAttachment) error {
	if obj == nil {
		return fmt.Errorf("routerattachment is nil")
	}
	if strings.TrimSpace(obj.Spec.RouterRef.Name) == "" {
		return fmt.Errorf("spec.routerRef.name is required")
	}
	if !dns1123Label.MatchString(strings.TrimSpace(obj.Spec.RouterRef.Name)) {
		return fmt.Errorf("spec.routerRef.name must be a DNS-1123 label")
	}
	if ns := strings.TrimSpace(obj.Spec.RouterRef.Namespace); ns != "" && !dns1123Label.MatchString(ns) {
		return fmt.Errorf("spec.routerRef.namespace must be a DNS-1123 label")
	}
	if strings.TrimSpace(obj.Spec.VPCRef.Name) == "" {
		return fmt.Errorf("spec.vpcRef.name is required")
	}
	if !dns1123Label.MatchString(strings.TrimSpace(obj.Spec.VPCRef.Name)) {
		return fmt.Errorf("spec.vpcRef.name must be a DNS-1123 label")
	}
	if gw := strings.TrimSpace(obj.Spec.Gateway); gw != "" {
		if err := ipam.ValidateIPv4Address(gw); err != nil {
			return fmt.Errorf("spec.gateway: %w", err)
		}
	}
	if err := validateRouterAttachmentBGPSpec(obj); err != nil {
		return err
	}
	return nil
}

func validateRouterAttachmentBGPSpec(obj *kmcv1alpha1.RouterAttachment) error {
	bgp := obj.Spec.BGP
	if bgp == nil || !bgp.Enabled {
		return nil
	}
	if !rt.IsPrivateASN(bgp.PeerASN) {
		return fmt.Errorf("spec.bgp.peerASN must be a 16-bit private ASN (%d–%d)", kmcv1alpha1.BGPASNMin, kmcv1alpha1.BGPASNMax)
	}
	if r := strings.TrimSpace(bgp.ListenRange); r != "" {
		if err := ipam.ValidateIPv4CIDR(r); err != nil {
			return fmt.Errorf("spec.bgp.listenRange: %w", err)
		}
		c, err := ipam.ParseIPv4CIDR(r)
		if err != nil {
			return fmt.Errorf("spec.bgp.listenRange: %w", err)
		}
		ones, _ := c.Mask.Size()
		if ones < 1 || ones > 32 {
			return fmt.Errorf("spec.bgp.listenRange prefix length must be 1–32")
		}
	}
	if ref := bgp.PasswordSecretRef; ref != nil {
		if strings.TrimSpace(ref.Name) == "" || strings.TrimSpace(ref.Key) == "" {
			return fmt.Errorf("spec.bgp.passwordSecretRef.name and key are required")
		}
	}
	return nil
}

func (r *RouterAttachmentReconciler) patchStatus(ctx context.Context, obj *kmcv1alpha1.RouterAttachment, mutate func(*kmcv1alpha1.RouterAttachment)) error {
	latest := &kmcv1alpha1.RouterAttachment{}
	if err := r.Get(ctx, client.ObjectKeyFromObject(obj), latest); err != nil {
		return err
	}
	before := latest.DeepCopy()
	mutate(latest)
	return r.Status().Patch(ctx, latest, client.MergeFrom(before))
}

// SetupWithManager registers the controller.
func (r *RouterAttachmentReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&kmcv1alpha1.RouterAttachment{}).
		Watches(&kmcv1alpha1.Router{}, handler.EnqueueRequestsFromMapFunc(r.mapRouterToAttachments)).
		Watches(&kmcv1alpha1.VPC{}, handler.EnqueueRequestsFromMapFunc(r.mapVPCToAttachments)).
		Named("routerattachment").
		Complete(r)
}

func (r *RouterAttachmentReconciler) mapRouterToAttachments(ctx context.Context, obj client.Object) []reconcile.Request {
	rt, ok := obj.(*kmcv1alpha1.Router)
	if !ok {
		return nil
	}
	var list kmcv1alpha1.RouterAttachmentList
	if err := r.List(ctx, &list); err != nil {
		return nil
	}
	var reqs []reconcile.Request
	for i := range list.Items {
		att := &list.Items[i]
		if !attachmentMatchesRouter(att, rt.Namespace, rt.Name) {
			continue
		}
		reqs = append(reqs, reconcile.Request{
			NamespacedName: types.NamespacedName{Namespace: att.Namespace, Name: att.Name},
		})
	}
	return reqs
}

func (r *RouterAttachmentReconciler) mapVPCToAttachments(ctx context.Context, obj client.Object) []reconcile.Request {
	vpc, ok := obj.(*kmcv1alpha1.VPC)
	if !ok {
		return nil
	}
	atts, err := listAttachmentsForVPC(ctx, r.Client, vpc.Namespace, vpc.Name)
	if err != nil {
		return nil
	}
	reqs := make([]reconcile.Request, 0, len(atts))
	for i := range atts {
		reqs = append(reqs, reconcile.Request{
			NamespacedName: types.NamespacedName{Namespace: atts[i].Namespace, Name: atts[i].Name},
		})
	}
	return reqs
}
