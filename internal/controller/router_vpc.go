package controller

import (
	"context"
	"fmt"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"sigs.k8s.io/controller-runtime/pkg/client"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
)

// stampVPCRouterMetadata sets NAD annotations for router attachment (console parity).
func (r *RouterReconciler) stampVPCRouterMetadata(ctx context.Context, namespace, vpcName string, obj *kmcv1alpha1.Router, gateway, cidr string) error {
	nad := newNADUnstructured(namespace, vpcName)
	if err := r.Get(ctx, client.ObjectKey{Namespace: namespace, Name: vpcName}, nad); err != nil {
		if apierrors.IsNotFound(err) {
			// VPC CR may exist without NAD yet; skip until NAD appears.
			return nil
		}
		return err
	}
	ann := nad.GetAnnotations()
	if ann == nil {
		ann = map[string]string{}
	}
	existing := strings.TrimSpace(ann[kmcv1alpha1.AnnotationRouter])
	if existing != "" && !routerOwnsAnnotation(existing, obj.Namespace, obj.Name) {
		return fmt.Errorf("VPC %s/%s is already attached to router %s", namespace, vpcName, existing)
	}

	before := nad.DeepCopy()
	if namespace == obj.Namespace {
		ann[kmcv1alpha1.AnnotationRouter] = obj.Name
	} else {
		ann[kmcv1alpha1.AnnotationRouter] = routerOwnerAnnotation(obj)
	}
	if cidr != "" {
		ann[kmcv1alpha1.AnnotationCIDR] = cidr
	}
	if gateway != "" {
		ann[kmcv1alpha1.AnnotationGateway] = gateway
		ann[kmcv1alpha1.AnnotationDNS] = gateway
	}
	nad.SetAnnotations(ann)
	return r.Patch(ctx, nad, client.MergeFrom(before))
}

func (r *RouterReconciler) clearVPCRouterAnnotation(ctx context.Context, namespace, vpcName string, obj *kmcv1alpha1.Router) error {
	nad := newNADUnstructured(namespace, vpcName)
	if err := r.Get(ctx, client.ObjectKey{Namespace: namespace, Name: vpcName}, nad); err != nil {
		if apierrors.IsNotFound(err) {
			return nil
		}
		return err
	}
	ann := nad.GetAnnotations()
	if ann == nil {
		return nil
	}
	if !routerOwnsAnnotation(ann[kmcv1alpha1.AnnotationRouter], obj.Namespace, obj.Name) {
		return nil
	}
	before := nad.DeepCopy()
	delete(ann, kmcv1alpha1.AnnotationRouter)
	nad.SetAnnotations(ann)
	return r.Patch(ctx, nad, client.MergeFrom(before))
}

func (r *RouterReconciler) clearAllVPCRouterAnnotations(ctx context.Context, obj *kmcv1alpha1.Router) error {
	for _, iface := range obj.Status.Interfaces {
		if iface.VPC == "" {
			continue
		}
		ns := strings.TrimSpace(iface.Namespace)
		if ns == "" {
			ns = obj.Namespace
		}
		if err := r.clearVPCRouterAnnotation(ctx, ns, iface.VPC, obj); err != nil {
			return err
		}
	}
	atts, err := listAttachmentsForRouter(ctx, r.Client, obj)
	if err != nil {
		return err
	}
	for i := range atts {
		att := &atts[i]
		if n := attachmentVPCName(att); n != "" {
			ns := strings.TrimSpace(att.Namespace)
			if ns == "" {
				ns = obj.Namespace
			}
			if err := r.clearVPCRouterAnnotation(ctx, ns, n, obj); err != nil {
				return err
			}
		}
	}
	return nil
}
