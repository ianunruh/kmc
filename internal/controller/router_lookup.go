package controller

import (
	"context"
	"strings"

	"sigs.k8s.io/controller-runtime/pkg/client"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
)

// routerProgramming describes whether a Router is projecting and applying rules.
type routerProgramming struct {
	Name  string
	Found bool
	// PolicyReady: control plane has rendered policy for attached VPC.
	PolicyReady bool
	// AgentReady: in-guest agent reports Ready.
	AgentReady bool
}

// lookupRouterForVPC finds a Router that should program rules for vpcName.
// Prefer explicit routerRef; else first Router in the namespace attaching the VPC.
func lookupRouterForVPC(
	ctx context.Context,
	c client.Client,
	namespace, vpcName string,
	routerRefName string,
) (routerProgramming, error) {
	vpcName = strings.TrimSpace(vpcName)
	routerRefName = strings.TrimSpace(routerRefName)

	if routerRefName != "" {
		var rt kmcv1alpha1.Router
		if err := c.Get(ctx, client.ObjectKey{Namespace: namespace, Name: routerRefName}, &rt); err != nil {
			return routerProgramming{Name: routerRefName, Found: false}, client.IgnoreNotFound(err)
		}
		return programmingFromRouter(&rt, namespace, vpcName), nil
	}

	if vpcName == "" {
		return routerProgramming{}, nil
	}

	atts, err := listAttachmentsForVPC(ctx, c, namespace, vpcName)
	if err != nil {
		return routerProgramming{}, err
	}
	for i := range atts {
		att := &atts[i]
		rname := strings.TrimSpace(att.Spec.RouterRef.Name)
		if rname == "" {
			continue
		}
		rns := attachmentRouterNamespace(att)
		var rt kmcv1alpha1.Router
		if err := c.Get(ctx, client.ObjectKey{Namespace: rns, Name: rname}, &rt); err != nil {
			if client.IgnoreNotFound(err) != nil {
				return routerProgramming{}, err
			}
			continue
		}
		return programmingFromRouter(&rt, namespace, vpcName), nil
	}

	var list kmcv1alpha1.RouterList
	if err := c.List(ctx, &list); err != nil {
		return routerProgramming{}, err
	}
	for i := range list.Items {
		rt := &list.Items[i]
		if routerAttachesVPC(rt, namespace, vpcName) {
			return programmingFromRouter(rt, namespace, vpcName), nil
		}
	}
	return routerProgramming{}, nil
}

func routerAttachesVPC(rt *kmcv1alpha1.Router, vpcNamespace, vpcName string) bool {
	return matchingRouterInterface(rt, vpcNamespace, vpcName) != nil
}

func programmingFromRouter(rt *kmcv1alpha1.Router, vpcNamespace, vpcName string) routerProgramming {
	out := routerProgramming{Name: rt.Name, Found: true}
	if !routerAttachesVPC(rt, vpcNamespace, vpcName) && vpcName != "" {
		// Explicit ref but VPC not attached — treat as found but not policy-ready.
		return out
	}
	if rt.Status.PolicyConfigMap != "" && rt.Status.PolicyGeneration > 0 {
		out.PolicyReady = true
	}
	if rt.Status.Agent != nil && strings.EqualFold(rt.Status.Agent.Status, "Ready") {
		out.AgentReady = true
	}
	// Control-plane-only readiness when agent skipped / pending still allows programmed=true.
	if !out.PolicyReady {
		for _, c := range rt.Status.Conditions {
			if c.Type == kmcv1alpha1.RouterConditionPolicy && c.Status == "True" {
				out.PolicyReady = true
			}
			if c.Type == kmcv1alpha1.RouterConditionControlPlane && c.Status == "True" {
				out.PolicyReady = true
			}
		}
	}
	return out
}
