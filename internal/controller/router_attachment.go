package controller

import (
	"context"
	"sort"
	"strings"

	"sigs.k8s.io/controller-runtime/pkg/client"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
)

// attachmentRouterNamespace is the Router namespace referenced by an attachment.
func attachmentRouterNamespace(att *kmcv1alpha1.RouterAttachment) string {
	if ns := strings.TrimSpace(att.Spec.RouterRef.Namespace); ns != "" {
		return ns
	}
	return strings.TrimSpace(att.Namespace)
}

func attachmentMatchesRouter(att *kmcv1alpha1.RouterAttachment, routerNS, routerName string) bool {
	if att == nil {
		return false
	}
	if strings.TrimSpace(att.Spec.RouterRef.Name) != strings.TrimSpace(routerName) {
		return false
	}
	return attachmentRouterNamespace(att) == strings.TrimSpace(routerNS)
}

func attachmentVPCName(att *kmcv1alpha1.RouterAttachment) string {
	if att == nil {
		return ""
	}
	return strings.TrimSpace(att.Spec.VPCRef.Name)
}

// listAttachmentsForRouter returns non-deleting RouterAttachments that reference router.
// Order is stable (namespace/vpc/name) so policy generation does not flap.
func listAttachmentsForRouter(ctx context.Context, c client.Client, router *kmcv1alpha1.Router) ([]kmcv1alpha1.RouterAttachment, error) {
	var list kmcv1alpha1.RouterAttachmentList
	if err := c.List(ctx, &list); err != nil {
		return nil, err
	}
	out := make([]kmcv1alpha1.RouterAttachment, 0, len(list.Items))
	for i := range list.Items {
		att := list.Items[i]
		if !att.DeletionTimestamp.IsZero() {
			continue
		}
		if !attachmentMatchesRouter(&att, router.Namespace, router.Name) {
			continue
		}
		if attachmentVPCName(&att) == "" {
			continue
		}
		out = append(out, att)
	}
	sort.Slice(out, func(i, j int) bool {
		ki := vpcKey(out[i].Namespace, attachmentVPCName(&out[i]))
		kj := vpcKey(out[j].Namespace, attachmentVPCName(&out[j]))
		if ki != kj {
			return ki < kj
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

func listAttachmentsForVPC(ctx context.Context, c client.Client, vpcNamespace, vpcName string) ([]kmcv1alpha1.RouterAttachment, error) {
	vpcName = strings.TrimSpace(vpcName)
	vpcNamespace = strings.TrimSpace(vpcNamespace)
	if vpcName == "" {
		return nil, nil
	}
	var list kmcv1alpha1.RouterAttachmentList
	if err := c.List(ctx, &list, client.InNamespace(vpcNamespace)); err != nil {
		return nil, err
	}
	out := make([]kmcv1alpha1.RouterAttachment, 0, len(list.Items))
	for i := range list.Items {
		att := list.Items[i]
		if !att.DeletionTimestamp.IsZero() {
			continue
		}
		if attachmentVPCName(&att) != vpcName {
			continue
		}
		out = append(out, att)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func routerVPCNamesInNamespace(rt *kmcv1alpha1.Router, atts []kmcv1alpha1.RouterAttachment, namespace string) map[string]struct{} {
	namespace = strings.TrimSpace(namespace)
	out := map[string]struct{}{}
	for _, att := range atts {
		if strings.TrimSpace(att.Namespace) != namespace {
			continue
		}
		if n := attachmentVPCName(&att); n != "" {
			out[n] = struct{}{}
		}
	}
	if rt != nil {
		for _, iface := range rt.Status.Interfaces {
			ns := strings.TrimSpace(iface.Namespace)
			if ns == "" {
				ns = rt.Namespace
			}
			if ns != namespace {
				continue
			}
			if n := strings.TrimSpace(iface.VPC); n != "" {
				out[n] = struct{}{}
			}
		}
	}
	return out
}
