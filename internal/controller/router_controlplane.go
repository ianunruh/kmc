package controller

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/util/retry"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	"github.com/ianunruh/kmc/internal/router"
	"github.com/ianunruh/kmc/internal/router/agent"
)

// ensureRouterControlPlane creates/updates SA, Role, RoleBinding, and policy ConfigMap.
// It does not mint tokens (that happens when building appliance cloud-init).
func (r *RouterReconciler) ensureRouterControlPlane(ctx context.Context, obj *kmcv1alpha1.Router, doc *router.PolicyDoc) error {
	ns := obj.Namespace
	name := obj.Name
	labels := routerManagedLabels(name)
	saName := router.ServiceAccountName(name)
	roleName := router.RoleName(name)
	cmName := router.ConfigMapName(name)

	// ServiceAccount
	sa := &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{Name: saName, Namespace: ns},
	}
	if _, err := controllerutil.CreateOrUpdate(ctx, r.Client, sa, func() error {
		sa.Labels = mergeLabels(sa.Labels, labels)
		return controllerutil.SetControllerReference(obj, sa, r.Scheme)
	}); err != nil {
		return fmt.Errorf("serviceaccount: %w", err)
	}

	// Role — get/update/patch the policy CM by name; list/watch configmaps.
	role := &rbacv1.Role{
		ObjectMeta: metav1.ObjectMeta{Name: roleName, Namespace: ns},
	}
	if _, err := controllerutil.CreateOrUpdate(ctx, r.Client, role, func() error {
		role.Labels = mergeLabels(role.Labels, labels)
		role.Rules = []rbacv1.PolicyRule{
			{
				APIGroups:     []string{""},
				Resources:     []string{"configmaps"},
				ResourceNames: []string{cmName},
				Verbs:         []string{"get", "update", "patch"},
			},
			{
				APIGroups: []string{""},
				Resources: []string{"configmaps"},
				Verbs:     []string{"list", "watch"},
			},
		}
		if secs := agentSecretNames(obj, doc); len(secs) > 0 {
			role.Rules = append(role.Rules, rbacv1.PolicyRule{
				APIGroups:     []string{""},
				Resources:     []string{"secrets"},
				ResourceNames: secs,
				Verbs:         []string{"get"},
			})
		}
		return controllerutil.SetControllerReference(obj, role, r.Scheme)
	}); err != nil {
		return fmt.Errorf("role: %w", err)
	}

	// RoleBinding
	rb := &rbacv1.RoleBinding{
		ObjectMeta: metav1.ObjectMeta{Name: roleName, Namespace: ns},
	}
	if _, err := controllerutil.CreateOrUpdate(ctx, r.Client, rb, func() error {
		rb.Labels = mergeLabels(rb.Labels, labels)
		rb.RoleRef = rbacv1.RoleRef{
			APIGroup: "rbac.authorization.k8s.io",
			Kind:     "Role",
			Name:     roleName,
		}
		rb.Subjects = []rbacv1.Subject{{
			Kind:      "ServiceAccount",
			Name:      saName,
			Namespace: ns,
		}}
		return controllerutil.SetControllerReference(obj, rb, r.Scheme)
	}); err != nil {
		return fmt.Errorf("rolebinding: %w", err)
	}

	// Policy ConfigMap — only write data keys when they change, and retry on
	// conflict with agent annotation heartbeats (same object).
	policyJSON, err := router.MarshalPolicyDoc(doc)
	if err != nil {
		return err
	}
	script := agent.Script
	if !strings.HasSuffix(script, "\n") {
		script += "\n"
	}

	if err := retry.RetryOnConflict(retry.DefaultBackoff, func() error {
		cm := &corev1.ConfigMap{}
		err := r.Get(ctx, client.ObjectKey{Namespace: ns, Name: cmName}, cm)
		if apierrors.IsNotFound(err) {
			cm = &corev1.ConfigMap{
				ObjectMeta: metav1.ObjectMeta{
					Name:      cmName,
					Namespace: ns,
					Labels:    labels,
					Annotations: map[string]string{
						kmcv1alpha1.AnnotationAgentStatus: "Pending",
					},
				},
				Data: map[string]string{
					kmcv1alpha1.RouterPolicyDataKey:  policyJSON,
					kmcv1alpha1.RouterAgentScriptKey: script,
				},
			}
			if err := controllerutil.SetControllerReference(obj, cm, r.Scheme); err != nil {
				return err
			}
			return r.Create(ctx, cm)
		}
		if err != nil {
			return err
		}

		before := cm.DeepCopy()
		cm.Labels = mergeLabels(cm.Labels, labels)
		if cm.Annotations == nil {
			cm.Annotations = map[string]string{}
		}
		if _, ok := cm.Annotations[kmcv1alpha1.AnnotationAgentStatus]; !ok {
			cm.Annotations[kmcv1alpha1.AnnotationAgentStatus] = "Pending"
		}
		if cm.Data == nil {
			cm.Data = map[string]string{}
		}
		// Skip no-op data rewrites so we do not fight the agent on resourceVersion
		// when policy generation is stable.
		dataChanged := cm.Data[kmcv1alpha1.RouterPolicyDataKey] != policyJSON ||
			cm.Data[kmcv1alpha1.RouterAgentScriptKey] != script
		if dataChanged {
			cm.Data[kmcv1alpha1.RouterPolicyDataKey] = policyJSON
			cm.Data[kmcv1alpha1.RouterAgentScriptKey] = script
		}
		if err := controllerutil.SetControllerReference(obj, cm, r.Scheme); err != nil {
			return err
		}
		// No meaningful change (data stable, labels/owners already set).
		if !dataChanged &&
			mapsEqual(before.Labels, cm.Labels) &&
			mapsEqual(before.Annotations, cm.Annotations) &&
			ownerRefsEqual(before.OwnerReferences, cm.OwnerReferences) {
			return nil
		}
		return r.Update(ctx, cm)
	}); err != nil {
		return fmt.Errorf("configmap: %w", err)
	}
	return nil
}

func mapsEqual(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

func ownerRefsEqual(a, b []metav1.OwnerReference) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].UID != b[i].UID || a[i].Name != b[i].Name || a[i].Kind != b[i].Kind {
			return false
		}
	}
	return true
}

func (r *RouterReconciler) deleteRouterControlPlane(ctx context.Context, obj *kmcv1alpha1.Router) error {
	ns := obj.Namespace
	name := obj.Name
	// ConfigMap
	cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: router.ConfigMapName(name), Namespace: ns}}
	if err := r.Delete(ctx, cm); err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	// RoleBinding
	rb := &rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: router.RoleName(name), Namespace: ns}}
	if err := r.Delete(ctx, rb); err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	// Role
	role := &rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: router.RoleName(name), Namespace: ns}}
	if err := r.Delete(ctx, role); err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	// ServiceAccount
	sa := &corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: router.ServiceAccountName(name), Namespace: ns}}
	if err := r.Delete(ctx, sa); err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	return nil
}

func mergeLabels(existing, add map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range existing {
		out[k] = v
	}
	for k, v := range add {
		out[k] = v
	}
	return out
}

func agentStatusFromConfigMap(cm *corev1.ConfigMap) *kmcv1alpha1.RouterAgentStatus {
	if cm == nil {
		return nil
	}
	ann := cm.Annotations
	if ann == nil {
		return nil
	}
	status := strings.TrimSpace(ann[kmcv1alpha1.AnnotationAgentStatus])
	if status == "" &&
		ann[kmcv1alpha1.AnnotationAgentHeartbeatAt] == "" &&
		ann[kmcv1alpha1.AnnotationAgentVersion] == "" {
		return nil
	}
	return &kmcv1alpha1.RouterAgentStatus{
		Status:             status,
		ObservedGeneration: strings.TrimSpace(ann[kmcv1alpha1.AnnotationAgentObservedGeneration]),
		LastError:          strings.TrimSpace(ann[kmcv1alpha1.AnnotationAgentLastError]),
		AppliedAt:          strings.TrimSpace(ann[kmcv1alpha1.AnnotationAgentAppliedAt]),
		HeartbeatAt:        strings.TrimSpace(ann[kmcv1alpha1.AnnotationAgentHeartbeatAt]),
		Version:            strings.TrimSpace(ann[kmcv1alpha1.AnnotationAgentVersion]),
	}
}

// agentPeerSample is one ICMP probe written by the router agent.
type agentPeerSample struct {
	Gateway   string `json:"gateway"`
	Name      string `json:"name"`
	Address   string `json:"address"`
	RTTMs     *int32 `json:"rttMs"`
	Loss      *int32 `json:"loss"`
	Reachable bool   `json:"reachable"`
	CheckedAt string `json:"checkedAt"`
}

func tailscaleAuthSecretName(obj *kmcv1alpha1.Router) string {
	if obj == nil || obj.Spec.Tailscale == nil {
		return ""
	}
	return strings.TrimSpace(obj.Spec.Tailscale.AuthKeySecretRef.Name)
}

func tailscaleStatusFromConfigMap(cm *corev1.ConfigMap) *kmcv1alpha1.RouterTailscaleStatus {
	if cm == nil || cm.Annotations == nil {
		return nil
	}
	raw := strings.TrimSpace(cm.Annotations[kmcv1alpha1.AnnotationAgentTailscale])
	if raw == "" {
		return nil
	}
	var st kmcv1alpha1.RouterTailscaleStatus
	if err := json.Unmarshal([]byte(raw), &st); err != nil {
		return nil
	}
	return &st
}

func bgpStatusFromConfigMap(cm *corev1.ConfigMap) *kmcv1alpha1.RouterBGPStatus {
	if cm == nil || cm.Annotations == nil {
		return nil
	}
	raw := strings.TrimSpace(cm.Annotations[kmcv1alpha1.AnnotationAgentBGP])
	if raw == "" {
		return nil
	}
	var st kmcv1alpha1.RouterBGPStatus
	if err := json.Unmarshal([]byte(raw), &st); err != nil {
		return nil
	}
	return &st
}

func bgpSummary(st *kmcv1alpha1.RouterBGPStatus) string {
	if st == nil {
		return ""
	}
	est := 0
	for _, n := range st.Neighbors {
		if strings.EqualFold(strings.TrimSpace(n.State), "Established") {
			est++
		}
	}
	return fmt.Sprintf("%d/%d %d pfx", est, len(st.Neighbors), len(st.Prefixes))
}

func setBGPCondition(o *kmcv1alpha1.Router, st *kmcv1alpha1.RouterBGPStatus) {
	if o.Spec.BGP == nil {
		o.Status.BGP = nil
		meta.RemoveStatusCondition(&o.Status.Conditions, kmcv1alpha1.RouterConditionBGP)
		return
	}
	if st != nil {
		st.Summary = bgpSummary(st)
		if st.ASN == 0 {
			st.ASN = o.Spec.BGP.ASN
		}
		o.Status.BGP = st
	} else {
		o.Status.BGP = &kmcv1alpha1.RouterBGPStatus{
			ASN:     o.Spec.BGP.ASN,
			Summary: "pending",
		}
	}
	status := metav1.ConditionFalse
	reason := "Pending"
	msg := "waiting for agent to configure BGP"
	if st != nil {
		switch {
		case strings.TrimSpace(st.LastError) != "":
			reason = "Error"
			msg = st.LastError
		case st.Summary != "":
			status = metav1.ConditionTrue
			reason = "Ready"
			msg = st.Summary
			if st.RouterID != "" {
				msg = st.RouterID + " " + msg
			}
		default:
			reason = "Pending"
			msg = "FRR not reporting yet"
		}
	}
	meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
		Type:               kmcv1alpha1.RouterConditionBGP,
		Status:             status,
		Reason:             reason,
		Message:            msg,
		ObservedGeneration: o.Generation,
	})
}

func setTailscaleCondition(o *kmcv1alpha1.Router, ts *kmcv1alpha1.RouterTailscaleStatus) {
	if o.Spec.Tailscale == nil {
		o.Status.Tailscale = nil
		meta.RemoveStatusCondition(&o.Status.Conditions, kmcv1alpha1.RouterConditionTailscale)
		return
	}
	o.Status.Tailscale = ts
	status := metav1.ConditionFalse
	reason := "Pending"
	msg := "waiting for agent to join tailnet"
	if ts != nil {
		switch {
		case strings.EqualFold(ts.BackendState, "Running") && !ts.NeedsApproval:
			status = metav1.ConditionTrue
			reason = "Ready"
			if ts.TailnetIPv4 != "" {
				msg = "tailnet " + ts.TailnetIPv4
			} else {
				msg = "connected"
			}
			if n := len(ts.AdvertisedRoutes); n > 0 {
				msg = fmt.Sprintf("%s advertising %d route(s)", msg, n)
			}
		case ts.NeedsApproval:
			reason = "NeedsApproval"
			msg = "advertised routes waiting for Tailscale ACL approval"
		case strings.TrimSpace(ts.LastError) != "":
			reason = "Error"
			msg = ts.LastError
		case strings.TrimSpace(ts.BackendState) != "":
			reason = ts.BackendState
			msg = ts.BackendState
		}
	}
	meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
		Type:               kmcv1alpha1.RouterConditionTailscale,
		Status:             status,
		Reason:             reason,
		Message:            msg,
		ObservedGeneration: o.Generation,
	})
}

func peerLatencyFromConfigMap(cm *corev1.ConfigMap) []agentPeerSample {
	if cm == nil || cm.Annotations == nil {
		return nil
	}
	raw := strings.TrimSpace(cm.Annotations[kmcv1alpha1.AnnotationAgentPeerLatency])
	if raw == "" {
		return nil
	}
	var samples []agentPeerSample
	if err := json.Unmarshal([]byte(raw), &samples); err != nil {
		return nil
	}
	return samples
}
