package controller

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	"sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	"github.com/ianunruh/kmc/internal/ipam"
)

// TransitGatewayReconciler allocates a transit VLAN, clones Multus NADs into
// attached router namespaces, and claims per-attachment IPv4s.
type TransitGatewayReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=transitgateways,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=transitgateways/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=transitgateways/finalizers,verbs=update
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=vlanpools,verbs=get;list;watch
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=routers,verbs=get;list;watch
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=routerattachments,verbs=get;list;watch
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=vpcs,verbs=get;list;watch
// +kubebuilder:rbac:groups=kmc.ianunruh.com,resources=ipaddresses,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=k8s.cni.cncf.io,resources=network-attachment-definitions,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups="",resources=events,verbs=create;patch

func (r *TransitGatewayReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	logger := log.FromContext(ctx)

	var obj kmcv1alpha1.TransitGateway
	if err := r.Get(ctx, req.NamespacedName, &obj); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	if !obj.DeletionTimestamp.IsZero() {
		return r.reconcileDelete(ctx, &obj)
	}

	if !controllerutil.ContainsFinalizer(&obj, kmcv1alpha1.TransitGatewayFinalizer) {
		controllerutil.AddFinalizer(&obj, kmcv1alpha1.TransitGatewayFinalizer)
		if err := r.Update(ctx, &obj); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{Requeue: true}, nil
	}

	if err := validateTransitGatewaySpec(&obj); err != nil {
		_ = r.patchStatus(ctx, &obj, func(o *kmcv1alpha1.TransitGateway) {
			o.Status.Phase = kmcv1alpha1.TransitGatewayPhaseError
			o.Status.ObservedGeneration = o.Generation
			meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
				Type:               kmcv1alpha1.TransitGatewayConditionReady,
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

	poolName := strings.TrimSpace(obj.Spec.VLANPoolRef.Name)
	var pool kmcv1alpha1.VLANPool
	if err := r.Get(ctx, client.ObjectKey{Name: poolName}, &pool); err != nil {
		if apierrors.IsNotFound(err) {
			return r.pending(ctx, &obj, "VLANPoolNotFound", fmt.Sprintf("VLANPool %q not found", poolName))
		}
		return ctrl.Result{}, err
	}

	if obj.Status.VLAN == 0 {
		vlan, bridge, err := r.allocateVLAN(ctx, &obj, &pool)
		if err != nil {
			return r.fail(ctx, &obj, "VLANAllocateFailed", err.Error())
		}
		if err := r.patchStatus(ctx, &obj, func(o *kmcv1alpha1.TransitGateway) {
			o.Status.VLAN = vlan
			o.Status.Bridge = bridge
			o.Status.Network = kmcv1alpha1.TransitGatewayNetworkName(o.Name)
			o.Status.Phase = kmcv1alpha1.TransitGatewayPhasePending
			o.Status.ObservedGeneration = o.Generation
			meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
				Type:               kmcv1alpha1.TransitGatewayConditionReady,
				Status:             metav1.ConditionFalse,
				Reason:             "VLANAllocated",
				Message:            fmt.Sprintf("assigned VLAN %d from pool %s", vlan, pool.Name),
				ObservedGeneration: o.Generation,
			})
		}); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Get(ctx, req.NamespacedName, &obj); err != nil {
			return ctrl.Result{}, err
		}
		logger.Info("allocated VLAN", "vlan", obj.Status.VLAN, "pool", pool.Name)
	}

	window, err := ipam.ParsePoolWindow(obj.Spec.CIDR, "", "", "", nil)
	if err != nil {
		return r.fail(ctx, &obj, "InvalidSpec", err.Error())
	}
	prefix := window.PrefixLength()
	nadName := kmcv1alpha1.TransitGatewayNetworkName(obj.Name)

	attStatuses := make([]kmcv1alpha1.TransitGatewayAttachmentStatus, 0, len(obj.Spec.Attachments))
	allReady := true
	var firstErr string
	for _, att := range obj.Spec.Attachments {
		st, aerr := r.reconcileAttachment(ctx, &obj, &pool, att, window, prefix, nadName)
		if aerr != nil {
			st.Ready = false
			st.Message = aerr.Error()
		}
		if !st.Ready {
			allReady = false
			if firstErr == "" && st.Message != "" {
				firstErr = st.Message
			}
		}
		attStatuses = append(attStatuses, st)
	}

	if err := checkAdvertisedOverlap(attStatuses); err != nil {
		return r.fail(ctx, &obj, "PrefixOverlap", err.Error())
	}

	phase := kmcv1alpha1.TransitGatewayPhasePending
	readyStatus := metav1.ConditionFalse
	reason := "Pending"
	msg := firstErr
	if msg == "" {
		msg = "waiting for attachments"
	}
	if allReady {
		phase = kmcv1alpha1.TransitGatewayPhaseReady
		readyStatus = metav1.ConditionTrue
		reason = "Ready"
		msg = fmt.Sprintf("VLAN %d; %d attachment(s)", obj.Status.VLAN, len(attStatuses))
	}

	if err := r.patchStatus(ctx, &obj, func(o *kmcv1alpha1.TransitGateway) {
		o.Status.Phase = phase
		o.Status.Network = nadName
		if o.Status.Bridge == "" {
			o.Status.Bridge = pool.Spec.Bridge
		}
		o.Status.Attachments = attStatuses
		o.Status.ObservedGeneration = o.Generation
		meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
			Type:               kmcv1alpha1.TransitGatewayConditionReady,
			Status:             readyStatus,
			Reason:             reason,
			Message:            msg,
			ObservedGeneration: o.Generation,
		})
	}); err != nil {
		return ctrl.Result{}, err
	}

	if phase != kmcv1alpha1.TransitGatewayPhaseReady {
		return ctrl.Result{Requeue: true}, nil
	}
	return ctrl.Result{}, nil
}

func (r *TransitGatewayReconciler) reconcileAttachment(
	ctx context.Context,
	obj *kmcv1alpha1.TransitGateway,
	pool *kmcv1alpha1.VLANPool,
	att kmcv1alpha1.TransitGatewayAttachment,
	window *ipam.PoolWindow,
	prefix int32,
	nadName string,
) (kmcv1alpha1.TransitGatewayAttachmentStatus, error) {
	st := kmcv1alpha1.TransitGatewayAttachmentStatus{
		Name:            strings.TrimSpace(att.Name),
		RouterNamespace: strings.TrimSpace(att.RouterRef.Namespace),
		RouterName:      strings.TrimSpace(att.RouterRef.Name),
		Network:         nadName,
		PrefixLength:    prefix,
	}

	var rtObj kmcv1alpha1.Router
	if err := r.Get(ctx, client.ObjectKey{Namespace: st.RouterNamespace, Name: st.RouterName}, &rtObj); err != nil {
		if apierrors.IsNotFound(err) {
			return st, fmt.Errorf("router %s/%s not found", st.RouterNamespace, st.RouterName)
		}
		return st, err
	}

	if err := r.ensureNAD(ctx, obj, pool, st.RouterNamespace, nadName); err != nil {
		return st, err
	}

	preferred := strings.TrimSpace(att.Address)
	if preferred == "" {
		preferred = addressFromStatus(obj, att.Name)
	}
	address, err := r.ensureAttachmentIP(ctx, obj, &rtObj, window, prefix, preferred)
	if err != nil {
		return st, err
	}
	st.Address = address

	prefixes, err := advertisedPrefixes(ctx, r.Client, &rtObj, att.Prefixes)
	if err != nil {
		return st, err
	}
	st.Prefixes = prefixes
	st.Ready = true
	st.Message = ""
	return st, nil
}

func addressFromStatus(obj *kmcv1alpha1.TransitGateway, attName string) string {
	for _, st := range obj.Status.Attachments {
		if st.Name == attName {
			return strings.TrimSpace(st.Address)
		}
	}
	return ""
}

func advertisedPrefixes(ctx context.Context, c client.Client, rtObj *kmcv1alpha1.Router, extra []string) ([]string, error) {
	seen := map[string]struct{}{}
	var out []string
	add := func(cidr string) error {
		cidr = strings.TrimSpace(cidr)
		if cidr == "" {
			return nil
		}
		if err := ipam.ValidateIPv4CIDR(cidr); err != nil {
			return err
		}
		if _, ok := seen[cidr]; ok {
			return nil
		}
		seen[cidr] = struct{}{}
		out = append(out, cidr)
		return nil
	}
	atts, err := listAttachmentsForRouter(ctx, c, rtObj)
	if err != nil {
		return nil, err
	}
	for i := range atts {
		att := &atts[i]
		ns := strings.TrimSpace(att.Namespace)
		if ns == "" {
			ns = rtObj.Namespace
		}
		name := attachmentVPCName(att)
		var vpc kmcv1alpha1.VPC
		if err := c.Get(ctx, client.ObjectKey{Namespace: ns, Name: name}, &vpc); err != nil {
			if apierrors.IsNotFound(err) {
				continue
			}
			return nil, err
		}
		if err := add(vpc.Spec.CIDR); err != nil {
			return nil, fmt.Errorf("VPC %s/%s: %w", ns, vpc.Name, err)
		}
	}
	for _, p := range extra {
		if err := add(p); err != nil {
			return nil, fmt.Errorf("prefix %q: %w", p, err)
		}
	}
	return out, nil
}

func checkAdvertisedOverlap(atts []kmcv1alpha1.TransitGatewayAttachmentStatus) error {
	type item struct {
		att, cidr string
	}
	var items []item
	for _, st := range atts {
		if !st.Ready {
			continue
		}
		for _, p := range st.Prefixes {
			items = append(items, item{att: st.Name, cidr: p})
		}
	}
	for i := 0; i < len(items); i++ {
		for j := i + 1; j < len(items); j++ {
			if items[i].att == items[j].att {
				continue
			}
			ok, err := ipam.CIDRsOverlap(items[i].cidr, items[j].cidr)
			if err != nil {
				return err
			}
			if ok {
				return fmt.Errorf("attachments %q and %q advertise overlapping CIDRs %s and %s",
					items[i].att, items[j].att, items[i].cidr, items[j].cidr)
			}
		}
	}
	return nil
}

func (r *TransitGatewayReconciler) allocateVLAN(
	ctx context.Context,
	obj *kmcv1alpha1.TransitGateway,
	pool *kmcv1alpha1.VLANPool,
) (vlan int32, bridge string, err error) {
	used, err := usedVLANsInPoolExcept(ctx, r.Client, pool.Name, "", "", obj.Name)
	if err != nil {
		return 0, "", err
	}
	if pin := obj.Spec.VLAN; pin != 0 {
		if pin < pool.Spec.Start || pin > pool.Spec.End {
			return 0, "", fmt.Errorf("pinned VLAN %d is outside pool %s (%d–%d)", pin, pool.Name, pool.Spec.Start, pool.Spec.End)
		}
		// Exclude means "hand-managed"; pinning an excluded id is allowed as long
		// as no other VPC/TGW holds it.
		for _, ex := range pool.Spec.Exclude {
			delete(used, ex)
		}
		if _, taken := used[pin]; taken {
			return 0, "", fmt.Errorf("pinned VLAN %d is already allocated in pool %s", pin, pool.Name)
		}
		return pin, pool.Spec.Bridge, nil
	}
	free, ok := ipam.FirstFreeVLAN(pool.Spec.Start, pool.Spec.End, used)
	if !ok {
		return 0, "", fmt.Errorf("VLAN pool %q exhausted (%d–%d)", pool.Name, pool.Spec.Start, pool.Spec.End)
	}
	return free, pool.Spec.Bridge, nil
}

func (r *TransitGatewayReconciler) ensureNAD(
	ctx context.Context,
	obj *kmcv1alpha1.TransitGateway,
	pool *kmcv1alpha1.VLANPool,
	namespace, nadName string,
) error {
	bridge := obj.Status.Bridge
	if bridge == "" {
		bridge = pool.Spec.Bridge
	}
	config, err := bridgeCNIConfig(nadName, bridge, obj.Status.VLAN)
	if err != nil {
		return err
	}
	labels := map[string]string{
		kmcv1alpha1.LabelManagedBy:      kmcv1alpha1.ManagedByKMC,
		kmcv1alpha1.LabelResource:       kmcv1alpha1.ResourceTransitGateway,
		kmcv1alpha1.LabelTransitGateway: obj.Name,
		kmcv1alpha1.LabelVLAN:           strconv.Itoa(int(obj.Status.VLAN)),
		kmcv1alpha1.LabelVLANPool:       pool.Name,
	}

	existing := newNADUnstructured(namespace, nadName)
	err = r.Get(ctx, client.ObjectKey{Namespace: namespace, Name: nadName}, existing)
	if apierrors.IsNotFound(err) {
		nad := newNADUnstructured(namespace, nadName)
		nad.SetLabels(labels)
		nad.SetAnnotations(map[string]string{
			kmcv1alpha1.AnnotationTransitGateway: obj.Name,
			kmcv1alpha1.AnnotationCIDR:           obj.Spec.CIDR,
		})
		if err := unstructured.SetNestedField(nad.Object, config, "spec", "config"); err != nil {
			return err
		}
		if err := controllerutil.SetControllerReference(obj, nad, r.Scheme); err != nil {
			return err
		}
		return r.Create(ctx, nad)
	}
	if err != nil {
		return err
	}
	before := existing.DeepCopy()
	existing.SetLabels(labels)
	ann := existing.GetAnnotations()
	if ann == nil {
		ann = map[string]string{}
	}
	ann[kmcv1alpha1.AnnotationTransitGateway] = obj.Name
	ann[kmcv1alpha1.AnnotationCIDR] = obj.Spec.CIDR
	existing.SetAnnotations(ann)
	if err := unstructured.SetNestedField(existing.Object, config, "spec", "config"); err != nil {
		return err
	}
	if err := controllerutil.SetControllerReference(obj, existing, r.Scheme); err != nil {
		return err
	}
	return r.Patch(ctx, existing, client.MergeFrom(before))
}

func (r *TransitGatewayReconciler) ensureAttachmentIP(
	ctx context.Context,
	obj *kmcv1alpha1.TransitGateway,
	rtObj *kmcv1alpha1.Router,
	window *ipam.PoolWindow,
	prefix int32,
	preferred string,
) (string, error) {
	used, err := listUsedAddressesByPool(ctx, r.Client, "TransitGateway", obj.Name)
	if err != nil {
		return "", err
	}
	isOurs := func(ip *kmcv1alpha1.IPAddress) bool {
		return isClaimedByTransitGateway(ip, obj) && ip.Namespace == rtObj.Namespace
	}
	address, _, err := allocateIPAddressFromWindow(
		ctx,
		r.Client,
		rtObj.Namespace,
		window,
		"TransitGateway",
		obj.Name,
		preferred,
		used,
		isOurs,
		func(ctx context.Context, address string, prefix int32) error {
			return r.createTransitIPClaim(ctx, obj, rtObj, address, prefix)
		},
	)
	return address, err
}

func (r *TransitGatewayReconciler) createTransitIPClaim(
	ctx context.Context,
	obj *kmcv1alpha1.TransitGateway,
	rtObj *kmcv1alpha1.Router,
	address string,
	prefix int32,
) error {
	name := ipam.AddressObjectName(address)
	ip := &kmcv1alpha1.IPAddress{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: rtObj.Namespace,
			Labels: map[string]string{
				kmcv1alpha1.LabelManagedBy:      kmcv1alpha1.ManagedByKMC,
				kmcv1alpha1.LabelAddress:        address,
				kmcv1alpha1.LabelPool:           obj.Name,
				kmcv1alpha1.LabelTransitGateway: obj.Name,
				kmcv1alpha1.LabelRouter:         rtObj.Name,
			},
		},
		Spec: kmcv1alpha1.IPAddressSpec{
			Address:      address,
			PrefixLength: prefix,
			PoolRef:      kmcv1alpha1.PoolReference{Kind: "TransitGateway", Name: obj.Name},
			ClaimRef: &corev1.ObjectReference{
				APIVersion: kmcv1alpha1.GroupVersion.String(),
				Kind:       "TransitGateway",
				Name:       obj.Name,
				UID:        obj.UID,
			},
		},
	}
	if err := controllerutil.SetControllerReference(obj, ip, r.Scheme); err != nil {
		return err
	}
	return r.Create(ctx, ip)
}

func isClaimedByTransitGateway(ip *kmcv1alpha1.IPAddress, tgw *kmcv1alpha1.TransitGateway) bool {
	for _, ref := range ip.GetOwnerReferences() {
		if ref.UID == tgw.UID {
			return true
		}
	}
	ref := ip.Spec.ClaimRef
	if ref == nil {
		return false
	}
	return ref.Kind == "TransitGateway" && ref.Name == tgw.Name
}

func (r *TransitGatewayReconciler) reconcileDelete(ctx context.Context, obj *kmcv1alpha1.TransitGateway) (ctrl.Result, error) {
	logger := log.FromContext(ctx)
	if !controllerutil.ContainsFinalizer(obj, kmcv1alpha1.TransitGatewayFinalizer) {
		return ctrl.Result{}, nil
	}
	nadName := kmcv1alpha1.TransitGatewayNetworkName(obj.Name)
	seenNS := map[string]struct{}{}
	for _, att := range obj.Spec.Attachments {
		ns := strings.TrimSpace(att.RouterRef.Namespace)
		if ns == "" {
			continue
		}
		seenNS[ns] = struct{}{}
	}
	for _, st := range obj.Status.Attachments {
		if ns := strings.TrimSpace(st.RouterNamespace); ns != "" {
			seenNS[ns] = struct{}{}
		}
	}
	for ns := range seenNS {
		nad := newNADUnstructured(ns, nadName)
		if err := r.Delete(ctx, nad); err != nil && !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
	}
	var list kmcv1alpha1.IPAddressList
	if err := r.List(ctx, &list); err != nil {
		return ctrl.Result{}, err
	}
	for i := range list.Items {
		ip := &list.Items[i]
		if !isClaimedByTransitGateway(ip, obj) {
			continue
		}
		if err := r.Delete(ctx, ip); err != nil && !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
	}
	controllerutil.RemoveFinalizer(obj, kmcv1alpha1.TransitGatewayFinalizer)
	if err := r.Update(ctx, obj); err != nil {
		return ctrl.Result{}, err
	}
	logger.Info("removed finalizer")
	return ctrl.Result{}, nil
}

func validateTransitGatewaySpec(obj *kmcv1alpha1.TransitGateway) error {
	if obj == nil {
		return fmt.Errorf("transitgateway is nil")
	}
	name := strings.TrimSpace(obj.Name)
	if name == "" || len(name) > 63 || !dns1123Label.MatchString(name) {
		return fmt.Errorf("metadata.name must be a DNS-1123 label (≤63 chars)")
	}
	if err := ipam.ValidateIPv4CIDR(obj.Spec.CIDR); err != nil {
		return fmt.Errorf("spec.cidr: %w", err)
	}
	if strings.TrimSpace(obj.Spec.VLANPoolRef.Name) == "" {
		return fmt.Errorf("spec.vlanPoolRef.name is required")
	}
	if obj.Spec.VLAN != 0 {
		if err := ipam.ValidateVLANID(obj.Spec.VLAN); err != nil {
			return fmt.Errorf("spec.vlan: %w", err)
		}
	}
	seenName := map[string]struct{}{}
	seenRouter := map[string]struct{}{}
	for i, att := range obj.Spec.Attachments {
		n := strings.TrimSpace(att.Name)
		if n == "" || !dns1123Label.MatchString(n) {
			return fmt.Errorf("spec.attachments[%d].name must be a DNS-1123 label", i)
		}
		if _, ok := seenName[n]; ok {
			return fmt.Errorf("spec.attachments: duplicate name %q", n)
		}
		seenName[n] = struct{}{}
		rns := strings.TrimSpace(att.RouterRef.Namespace)
		rname := strings.TrimSpace(att.RouterRef.Name)
		if rns == "" || rname == "" {
			return fmt.Errorf("spec.attachments[%d].routerRef.namespace and name are required", i)
		}
		if !dns1123Label.MatchString(rns) || !dns1123Label.MatchString(rname) {
			return fmt.Errorf("spec.attachments[%d].routerRef must be DNS-1123 labels", i)
		}
		rk := rns + "/" + rname
		if _, ok := seenRouter[rk]; ok {
			return fmt.Errorf("spec.attachments: duplicate router %s", rk)
		}
		seenRouter[rk] = struct{}{}
		if addr := strings.TrimSpace(att.Address); addr != "" {
			if err := ipam.ValidateIPv4Address(addr); err != nil {
				return fmt.Errorf("spec.attachments[%d].address: %w", i, err)
			}
			network, err := ipam.ParseIPv4CIDR(obj.Spec.CIDR)
			if err != nil {
				return err
			}
			if !ipam.ContainsIPv4(network, addr) {
				return fmt.Errorf("spec.attachments[%d].address %s is outside %s", i, addr, obj.Spec.CIDR)
			}
		}
		for j, p := range att.Prefixes {
			if err := ipam.ValidateIPv4CIDR(p); err != nil {
				return fmt.Errorf("spec.attachments[%d].prefixes[%d]: %w", i, j, err)
			}
		}
	}
	if err := validateTransitGatewayQoS(obj.Spec.QoS, seenName); err != nil {
		return err
	}
	return nil
}

func (r *TransitGatewayReconciler) fail(ctx context.Context, obj *kmcv1alpha1.TransitGateway, reason, msg string) (ctrl.Result, error) {
	_ = r.patchStatus(ctx, obj, func(o *kmcv1alpha1.TransitGateway) {
		o.Status.Phase = kmcv1alpha1.TransitGatewayPhaseError
		o.Status.ObservedGeneration = o.Generation
		meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
			Type:               kmcv1alpha1.TransitGatewayConditionReady,
			Status:             metav1.ConditionFalse,
			Reason:             reason,
			Message:            msg,
			ObservedGeneration: o.Generation,
		})
	})
	if r.Recorder != nil {
		r.Recorder.Event(obj, corev1.EventTypeWarning, reason, msg)
	}
	return ctrl.Result{}, nil
}

func (r *TransitGatewayReconciler) pending(ctx context.Context, obj *kmcv1alpha1.TransitGateway, reason, msg string) (ctrl.Result, error) {
	_ = r.patchStatus(ctx, obj, func(o *kmcv1alpha1.TransitGateway) {
		o.Status.Phase = kmcv1alpha1.TransitGatewayPhasePending
		o.Status.ObservedGeneration = o.Generation
		meta.SetStatusCondition(&o.Status.Conditions, metav1.Condition{
			Type:               kmcv1alpha1.TransitGatewayConditionReady,
			Status:             metav1.ConditionFalse,
			Reason:             reason,
			Message:            msg,
			ObservedGeneration: o.Generation,
		})
	})
	return ctrl.Result{}, nil
}

func (r *TransitGatewayReconciler) patchStatus(ctx context.Context, obj *kmcv1alpha1.TransitGateway, mutate func(*kmcv1alpha1.TransitGateway)) error {
	latest := &kmcv1alpha1.TransitGateway{}
	if err := r.Get(ctx, client.ObjectKeyFromObject(obj), latest); err != nil {
		return err
	}
	before := latest.DeepCopy()
	mutate(latest)
	return r.Status().Patch(ctx, latest, client.MergeFrom(before))
}

// SetupWithManager registers the controller.
func (r *TransitGatewayReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&kmcv1alpha1.TransitGateway{}).
		Watches(&kmcv1alpha1.Router{}, handler.EnqueueRequestsFromMapFunc(r.mapRouterToTGW)).
		Watches(&kmcv1alpha1.RouterAttachment{}, handler.EnqueueRequestsFromMapFunc(r.mapAttachmentToTGW)).
		Named("transitgateway").
		Complete(r)
}

func (r *TransitGatewayReconciler) mapAttachmentToTGW(ctx context.Context, obj client.Object) []reconcile.Request {
	att, ok := obj.(*kmcv1alpha1.RouterAttachment)
	if !ok {
		return nil
	}
	name := strings.TrimSpace(att.Spec.RouterRef.Name)
	if name == "" {
		return nil
	}
	return r.mapRouterToTGW(ctx, &kmcv1alpha1.Router{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: attachmentRouterNamespace(att)},
	})
}

func (r *TransitGatewayReconciler) mapRouterToTGW(ctx context.Context, obj client.Object) []reconcile.Request {
	rtObj, ok := obj.(*kmcv1alpha1.Router)
	if !ok {
		return nil
	}
	var list kmcv1alpha1.TransitGatewayList
	if err := r.List(ctx, &list); err != nil {
		return nil
	}
	var reqs []reconcile.Request
	for i := range list.Items {
		tgw := &list.Items[i]
		for _, att := range tgw.Spec.Attachments {
			if strings.TrimSpace(att.RouterRef.Name) == rtObj.Name &&
				strings.TrimSpace(att.RouterRef.Namespace) == rtObj.Namespace {
				reqs = append(reqs, reconcile.Request{
					NamespacedName: client.ObjectKey{Name: tgw.Name},
				})
				break
			}
		}
	}
	return reqs
}
