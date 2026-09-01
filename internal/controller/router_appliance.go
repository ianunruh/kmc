package controller

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"

	authenticationv1 "k8s.io/api/authentication/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	rt "github.com/ianunruh/kmc/internal/router"
	"github.com/ianunruh/kmc/internal/router/agent"
)

var virtualMachineGVK = schema.GroupVersionKind{
	Group:   "kubevirt.io",
	Version: "v1",
	Kind:    "VirtualMachine",
}

func newVMUnstructured(namespace, name string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetGroupVersionKind(virtualMachineGVK)
	u.SetNamespace(namespace)
	u.SetName(name)
	return u
}

var virtualMachineInstanceGVK = schema.GroupVersionKind{
	Group:   "kubevirt.io",
	Version: "v1",
	Kind:    "VirtualMachineInstance",
}

func newVMIUnstructured(namespace, name string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetGroupVersionKind(virtualMachineInstanceGVK)
	u.SetNamespace(namespace)
	u.SetName(name)
	return u
}

// maybeRecreateAppliance tears down the appliance VM + cloud-init Secret when
// annotation kmc.ianunruh.com/recreate-appliance differs from the last processed
// nonce in status. Returns (requeued, err): requeued means status was updated
// and the caller should requeue so ensure can rebuild with a fresh secret.
func (r *RouterReconciler) maybeRecreateAppliance(ctx context.Context, obj *kmcv1alpha1.Router) (requeue bool, err error) {
	nonce := ""
	if obj.Annotations != nil {
		nonce = strings.TrimSpace(obj.Annotations[kmcv1alpha1.AnnotationRecreateAppliance])
	}
	if nonce == "" || nonce == obj.Status.ApplianceRecreateNonce {
		return false, nil
	}

	// Delete KubeVirt VM (dataVolumeTemplates root DV is GC'd with the VM).
	vm := newVMUnstructured(obj.Namespace, obj.Name)
	if delErr := r.Get(ctx, client.ObjectKey{Namespace: obj.Namespace, Name: obj.Name}, vm); delErr == nil {
		if err := r.Delete(ctx, vm); err != nil && !apierrors.IsNotFound(err) {
			return false, fmt.Errorf("delete VirtualMachine for recreate: %w", err)
		}
	} else if !apierrors.IsNotFound(delErr) {
		return false, delErr
	}

	// Delete cloud-init Secret so ensureCloudInitSecretOnce remints agent token.
	secretName := rt.CloudInitSecretName(obj.Name)
	sec := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: secretName, Namespace: obj.Namespace},
	}
	if err := r.Delete(ctx, sec); err != nil && !apierrors.IsNotFound(err) {
		return false, fmt.Errorf("delete cloud-init Secret for recreate: %w", err)
	}

	if err := r.patchStatus(ctx, obj, func(o *kmcv1alpha1.Router) {
		o.Status.ApplianceRecreateNonce = nonce
		o.Status.VMReady = false
		o.Status.VMMissing = true
		o.Status.VMStatus = "Recreating"
	}); err != nil {
		return false, err
	}
	if r.Recorder != nil {
		r.Recorder.Eventf(obj, corev1.EventTypeNormal, "ApplianceRecreate",
			"tearing down appliance for recreate nonce %s", nonce)
	}
	return true, nil
}

// ensureRouterAppliance creates/updates the KubeVirt VM + cloud-init secret.
// Requires ClusterPodCIDRs / ClusterServiceCIDRs on the reconciler.
func (r *RouterReconciler) ensureRouterAppliance(
	ctx context.Context,
	obj *kmcv1alpha1.Router,
	ifaces []resolvedInterface,
	ext *resolvedExternal,
	transits []resolvedTransit,
) (vmReady bool, vmStatus string, vmMissing bool, err error) {
	if len(r.ClusterPodCIDRs) == 0 && len(r.ClusterServiceCIDRs) == 0 {
		return false, "", false, fmt.Errorf("cluster pod/service CIDRs not configured (set --cluster-pod-cidrs / --cluster-service-cidrs)")
	}

	// Cloud-init is first-boot only. Reminting a TokenRequest + rewriting the
	// Secret every reconcile owns the Secret and requeues the Router forever.
	// Recreate (annotation) deletes the Secret so this path mints a new one.
	secretName := rt.CloudInitSecretName(obj.Name)
	if err := r.ensureCloudInitSecretOnce(ctx, obj, secretName, ifaces, ext, transits); err != nil {
		return false, "", false, err
	}

	vm := newVMUnstructured(obj.Namespace, obj.Name)
	err = r.Get(ctx, client.ObjectKey{Namespace: obj.Namespace, Name: obj.Name}, vm)
	if apierrors.IsNotFound(err) {
		body, buildErr := r.buildRouterVM(obj, ifaces, ext, transits, secretName)
		if buildErr != nil {
			return false, "", true, buildErr
		}
		if err := controllerutil.SetControllerReference(obj, body, r.Scheme); err != nil {
			return false, "", true, err
		}
		if err := r.Create(ctx, body); err != nil {
			return false, "", true, fmt.Errorf("create VirtualMachine: %w", err)
		}
		return false, "Created", false, nil
	}
	if err != nil {
		return false, "", false, err
	}

	// q35 reserves PCIe hotplug ports from the NIC count at domain define.
	// Patching Multus NICs onto the VM before the VMI is Running folds them
	// into that first define (cold-plug) and burns the reserved ports.
	running, runErr := r.routerVMIIsRunning(ctx, obj)
	if runErr != nil {
		return false, vmPrintableStatus(vm), false, runErr
	}
	if running {
		if err := r.syncRouterVMNetworks(ctx, vm, obj, ifaces, ext, transits); err != nil {
			return false, vmPrintableStatus(vm), false, err
		}
	}

	ready := vmIsReady(vm)
	return ready, vmPrintableStatus(vm), false, nil
}

func collectMACs(ifaces []resolvedInterface, ext *resolvedExternal, transits []resolvedTransit) []string {
	var macs []string
	for _, iface := range ifaces {
		if iface.MAC != "" {
			macs = append(macs, iface.MAC)
		}
	}
	if ext != nil && ext.MAC != "" {
		macs = append(macs, ext.MAC)
	}
	for _, t := range transits {
		if t.MAC != "" {
			macs = append(macs, t.MAC)
		}
	}
	return macs
}

func (r *RouterReconciler) mintRouterAgentToken(ctx context.Context, obj *kmcv1alpha1.Router) (string, error) {
	saName := rt.ServiceAccountName(obj.Name)
	tr := &authenticationv1.TokenRequest{
		Spec: authenticationv1.TokenRequestSpec{
			ExpirationSeconds: ptr.To[int64](60 * 60 * 24 * 365),
		},
	}
	sa := &corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: saName, Namespace: obj.Namespace}}
	if err := r.Client.SubResource("token").Create(ctx, sa, tr); err != nil {
		// Fallback for fake clients / environments without TokenRequest subresource:
		// return empty and let cloud-init use projected SA token if available later.
		// For production this must succeed.
		return "", fmt.Errorf("TokenRequest for %s/%s: %w", obj.Namespace, saName, err)
	}
	if tr.Status.Token == "" {
		return "", fmt.Errorf("TokenRequest returned empty token")
	}
	return tr.Status.Token, nil
}

func (r *RouterReconciler) loadClusterCAData() (string, error) {
	if r.ClusterCAData != "" {
		return r.ClusterCAData, nil
	}
	path := "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"
	b, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("read cluster CA: %w", err)
	}
	return base64.StdEncoding.EncodeToString(b), nil
}

func inClusterAPIServerURL() string {
	host := os.Getenv("KUBERNETES_SERVICE_HOST")
	port := os.Getenv("KUBERNETES_SERVICE_PORT")
	if host == "" {
		return "https://kubernetes.default.svc"
	}
	if port == "" {
		port = "443"
	}
	// IPv6 hosts need brackets
	if strings.Contains(host, ":") && !strings.HasPrefix(host, "[") {
		host = "[" + host + "]"
	}
	return fmt.Sprintf("https://%s:%s", host, port)
}

// ensureCloudInitSecretOnce creates the cloud-init Secret if missing. Existing
// Secrets are left alone so reconcile does not thrash on TokenRequest/Secret
// updates (and so long-lived agent tokens stay valid until appliance recreate).
func (r *RouterReconciler) ensureCloudInitSecretOnce(
	ctx context.Context,
	obj *kmcv1alpha1.Router,
	secretName string,
	ifaces []resolvedInterface,
	ext *resolvedExternal,
	transits []resolvedTransit,
) error {
	sec := &corev1.Secret{}
	err := r.Get(ctx, client.ObjectKey{Namespace: obj.Namespace, Name: secretName}, sec)
	if err == nil {
		return nil
	}
	if !apierrors.IsNotFound(err) {
		return err
	}

	token, err := r.mintRouterAgentToken(ctx, obj)
	if err != nil {
		return err
	}
	apiServer := r.APIServerURL
	if apiServer == "" {
		apiServer = inClusterAPIServerURL()
	}
	caData, err := r.loadClusterCAData()
	if err != nil {
		return err
	}

	userData := buildRouterCloudInit(routerCloudInitInput{
		SSHPublicKeys:   obj.Spec.Appliance.SSHPublicKeys,
		KnownMultusMACs: collectMACs(ifaces, ext, transits),
		PodCIDRs:        r.ClusterPodCIDRs,
		ServiceCIDRs:    r.ClusterServiceCIDRs,
		Namespace:       obj.Namespace,
		PolicyConfigMap: rt.ConfigMapName(obj.Name),
		APIServer:       apiServer,
		CAData:          caData,
		AgentToken:      token,
		AgentScript:     agent.Script,
	})

	sec = &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:      secretName,
			Namespace: obj.Namespace,
			Labels:    routerApplianceLabels(obj.Name),
		},
		Type: corev1.SecretTypeOpaque,
		Data: map[string][]byte{
			"userdata": []byte(userData),
		},
	}
	if err := controllerutil.SetControllerReference(obj, sec, r.Scheme); err != nil {
		return err
	}
	if err := r.Create(ctx, sec); err != nil && !apierrors.IsAlreadyExists(err) {
		return err
	}
	return nil
}

func (r *RouterReconciler) buildRouterVM(
	obj *kmcv1alpha1.Router,
	ifaces []resolvedInterface,
	ext *resolvedExternal,
	transits []resolvedTransit,
	secretName string,
) (*unstructured.Unstructured, error) {
	app := obj.Spec.Appliance
	runStrategy := strings.TrimSpace(app.RunStrategy)
	if runStrategy == "" {
		runStrategy = "Always"
	}

	// Pod masquerade only at define time. KubeVirt q35 reserves PCIe hotplug
	// ports from the NIC count at domain define; VPC / external / transit
	// Multus NICs are attached later by syncRouterVMNetworks once the VMI is
	// Running so they hotplug onto those reserved ports.
	networks := []interface{}{
		map[string]interface{}{
			"name": "pod",
			"pod":  map[string]interface{}{},
		},
	}
	interfaces := []interface{}{
		map[string]interface{}{
			"name":       "pod",
			"masquerade": map[string]interface{}{},
		},
	}

	// Domain resources
	domain := map[string]interface{}{
		"devices": map[string]interface{}{
			"disks": []interface{}{
				map[string]interface{}{
					"name": "root",
					"disk": map[string]interface{}{"bus": "virtio"},
				},
				map[string]interface{}{
					"name": "cloudinit",
					"disk": map[string]interface{}{"bus": "virtio"},
				},
			},
			"interfaces": interfaces,
		},
	}
	if strings.TrimSpace(app.InstanceType) == "" {
		domain["cpu"] = map[string]interface{}{"cores": int64(*app.CPUCores)}
		domain["resources"] = map[string]interface{}{
			"requests": map[string]interface{}{
				"memory": app.Memory,
			},
		}
	}

	// IPAM annotations for Multus allocations (console parity).
	ann := map[string]string{}
	var ipv4Parts []string
	for _, iface := range ifaces {
		ipv4Parts = append(ipv4Parts, fmt.Sprintf("%s/%d", iface.Gateway, iface.Prefix))
	}
	if ext != nil {
		ipv4Parts = append(ipv4Parts, ext.PrimaryCIDR)
	}
	for _, t := range transits {
		ipv4Parts = append(ipv4Parts, t.PrimaryCIDR)
	}
	if len(ipv4Parts) > 0 {
		ann["kmc.ianunruh.com/ipv4"] = strings.Join(ipv4Parts, ",")
	}

	dvName := obj.Name + "-root"
	imageNS := app.Image.Namespace
	imageName := app.Image.Name

	// Match console ensureRootDataVolumeFromImage: Block volumeMode is required
	// for CSI clones from golden-image PVCs on ceph-block-* (source is Block).
	// Omitting volumeMode defaults to Filesystem → IncompatibleVolumeModes and
	// a stuck CloneInProgress DV.
	storage := map[string]interface{}{
		"accessModes": []interface{}{"ReadWriteOnce"},
		"volumeMode":  "Block",
		"resources": map[string]interface{}{
			"requests": map[string]interface{}{
				"storage": app.DiskSize,
			},
		},
	}
	if sc := strings.TrimSpace(app.StorageClass); sc != "" {
		storage["storageClassName"] = sc
	}
	dvTemplate := map[string]interface{}{
		"metadata": map[string]interface{}{
			"name": dvName,
		},
		"spec": map[string]interface{}{
			"storage": storage,
			"source": map[string]interface{}{
				"pvc": map[string]interface{}{
					"namespace": imageNS,
					"name":      imageName,
				},
			},
		},
	}

	spec := map[string]interface{}{
		"runStrategy":         runStrategy,
		"dataVolumeTemplates": []interface{}{dvTemplate},
		"template": map[string]interface{}{
			"metadata": map[string]interface{}{
				"labels":      stringMapForUnstructured(routerApplianceLabels(obj.Name)),
				"annotations": stringMapForUnstructured(ann),
			},
			"spec": map[string]interface{}{
				"domain":   domain,
				"networks": networks,
				"volumes": []interface{}{
					map[string]interface{}{
						"name": "root",
						"dataVolume": map[string]interface{}{
							"name": dvName,
						},
					},
					map[string]interface{}{
						"name": "cloudinit",
						"cloudInitNoCloud": map[string]interface{}{
							"secretRef": map[string]interface{}{
								"name": secretName,
							},
						},
					},
				},
			},
		},
	}

	if it := strings.TrimSpace(app.InstanceType); it != "" {
		spec["instancetype"] = map[string]interface{}{
			"kind": "virtualmachineclusterinstancetype",
			"name": it,
		}
	}

	u := newVMUnstructured(obj.Namespace, obj.Name)
	u.SetLabels(routerApplianceLabels(obj.Name))
	u.SetAnnotations(ann)
	u.Object["spec"] = spec
	return u, nil
}

func (r *RouterReconciler) syncRouterVMNetworks(
	ctx context.Context,
	vm *unstructured.Unstructured,
	obj *kmcv1alpha1.Router,
	ifaces []resolvedInterface,
	ext *resolvedExternal,
	transits []resolvedTransit,
) error {
	// Desired Multus network names.
	desired := map[string]string{} // netName -> multus NAD
	desiredMAC := map[string]string{}
	for _, iface := range ifaces {
		netName := iface.kubevirtIfaceName(obj.Namespace)
		desired[netName] = iface.multusNetworkName(obj.Namespace)
		desiredMAC[netName] = iface.MAC
	}
	for _, t := range transits {
		netName := transitIfaceName(t.Gateway)
		desired[netName] = t.Network
		desiredMAC[netName] = t.MAC
	}
	if ext != nil {
		desired["external"] = ext.MultusNetwork
		desiredMAC["external"] = ext.MAC
	}

	networks, _, _ := unstructured.NestedSlice(vm.Object, "spec", "template", "spec", "networks")
	interfaces, _, _ := unstructured.NestedSlice(vm.Object, "spec", "template", "spec", "domain", "devices", "interfaces")

	// Index existing multus nets (skip pod).
	existingNets := map[string]map[string]interface{}{}
	var podNet map[string]interface{}
	for _, n := range networks {
		m, ok := n.(map[string]interface{})
		if !ok {
			continue
		}
		name, _ := m["name"].(string)
		if _, hasPod := m["pod"]; hasPod {
			podNet = m
			continue
		}
		existingNets[name] = m
	}
	existingIfaces := map[string]map[string]interface{}{}
	var podIface map[string]interface{}
	for _, n := range interfaces {
		m, ok := n.(map[string]interface{})
		if !ok {
			continue
		}
		name, _ := m["name"].(string)
		if name == "pod" {
			podIface = m
			continue
		}
		existingIfaces[name] = m
	}

	newNetworks := []interface{}{}
	if podNet != nil {
		newNetworks = append(newNetworks, podNet)
	} else {
		newNetworks = append(newNetworks, map[string]interface{}{
			"name": "pod",
			"pod":  map[string]interface{}{},
		})
	}
	newIfaces := []interface{}{}
	if podIface != nil {
		newIfaces = append(newIfaces, podIface)
	} else {
		newIfaces = append(newIfaces, map[string]interface{}{
			"name":       "pod",
			"masquerade": map[string]interface{}{},
		})
	}

	// Keep/add desired in sorted order (map range is non-deterministic).
	desiredNames := make([]string, 0, len(desired))
	for netName := range desired {
		desiredNames = append(desiredNames, netName)
	}
	sort.Strings(desiredNames)
	for _, netName := range desiredNames {
		multus := desired[netName]
		if existing, ok := existingNets[netName]; ok {
			newNetworks = append(newNetworks, existing)
		} else {
			newNetworks = append(newNetworks, map[string]interface{}{
				"name": netName,
				"multus": map[string]interface{}{
					"networkName": multus,
				},
			})
		}
		if existing, ok := existingIfaces[netName]; ok {
			// Ensure MAC
			if mac := desiredMAC[netName]; mac != "" {
				existing["macAddress"] = mac
			}
			// Clear absent state if re-attaching
			delete(existing, "state")
			newIfaces = append(newIfaces, existing)
		} else {
			newIfaces = append(newIfaces, map[string]interface{}{
				"name":       netName,
				"bridge":     map[string]interface{}{},
				"macAddress": desiredMAC[netName],
			})
		}
	}

	// Mark removed Multus interfaces as absent (hot-unplug).
	removedNames := make([]string, 0)
	for name := range existingIfaces {
		if _, keep := desired[name]; !keep {
			removedNames = append(removedNames, name)
		}
	}
	sort.Strings(removedNames)
	for _, name := range removedNames {
		existing := existingIfaces[name]
		cp := map[string]interface{}{}
		for k, v := range existing {
			cp[k] = v
		}
		cp["state"] = "absent"
		newIfaces = append(newIfaces, cp)
		if net, ok := existingNets[name]; ok {
			newNetworks = append(newNetworks, net)
		}
	}

	before := vm.DeepCopy()
	_ = unstructured.SetNestedSlice(vm.Object, newNetworks, "spec", "template", "spec", "networks")
	_ = unstructured.SetNestedSlice(vm.Object, newIfaces, "spec", "template", "spec", "domain", "devices", "interfaces")

	// Refresh IPAM annotation
	ann := vm.GetAnnotations()
	if ann == nil {
		ann = map[string]string{}
	}
	var ipv4Parts []string
	for _, iface := range ifaces {
		ipv4Parts = append(ipv4Parts, fmt.Sprintf("%s/%d", iface.Gateway, iface.Prefix))
	}
	if ext != nil {
		ipv4Parts = append(ipv4Parts, ext.PrimaryCIDR)
	}
	for _, t := range transits {
		ipv4Parts = append(ipv4Parts, t.PrimaryCIDR)
	}
	if len(ipv4Parts) > 0 {
		ann["kmc.ianunruh.com/ipv4"] = strings.Join(ipv4Parts, ",")
	}
	vm.SetAnnotations(ann)
	// Also template annotations
	_ = unstructured.SetNestedStringMap(vm.Object, ann, "spec", "template", "metadata", "annotations")

	// Skip no-op patches so we do not thrash the VM resourceVersion each reconcile.
	if vmSpecEqual(before, vm) {
		return nil
	}
	return r.Patch(ctx, vm, client.MergeFrom(before))
}

func stringMapForUnstructured(in map[string]string) map[string]interface{} {
	out := make(map[string]interface{}, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func vmSpecEqual(a, b *unstructured.Unstructured) bool {
	if a == nil || b == nil {
		return a == b
	}
	// Compare spec + annotations only (status/RV noise ignored).
	type snap struct {
		Ann  map[string]string `json:"a"`
		Spec interface{}       `json:"s"`
	}
	as := snap{Ann: a.GetAnnotations(), Spec: a.Object["spec"]}
	bs := snap{Ann: b.GetAnnotations(), Spec: b.Object["spec"]}
	aj, _ := json.Marshal(as)
	bj, _ := json.Marshal(bs)
	return string(aj) == string(bj)
}

// multusIfaceName builds a DNS1123-ish interface name from a VPC name.
func multusIfaceName(vpc string) string {
	vpc = strings.ToLower(strings.TrimSpace(vpc))
	// KubeVirt interface names: alphanumeric
	vpc = strings.ReplaceAll(vpc, "-", "")
	if len(vpc) > 20 {
		vpc = vpc[:20]
	}
	if vpc == "" {
		vpc = "vpc"
	}
	return "m" + vpc
}

func (iface resolvedInterface) multusNetworkName(routerNS string) string {
	if iface.Namespace != "" && iface.Namespace != routerNS {
		return iface.Namespace + "/" + iface.VPC
	}
	return iface.VPC
}

func (iface resolvedInterface) kubevirtIfaceName(routerNS string) string {
	if iface.Namespace != "" && iface.Namespace != routerNS {
		return multusIfaceName(iface.Namespace + iface.VPC)
	}
	return multusIfaceName(iface.VPC)
}

func transitIfaceName(tgw string) string {
	return multusIfaceName("tgw" + tgw)
}

func (r *RouterReconciler) deleteRouterAppliance(ctx context.Context, obj *kmcv1alpha1.Router) error {
	vm := newVMUnstructured(obj.Namespace, obj.Name)
	if err := r.Delete(ctx, vm); err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	sec := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
		Name:      rt.CloudInitSecretName(obj.Name),
		Namespace: obj.Namespace,
	}}
	if err := r.Delete(ctx, sec); err != nil && !apierrors.IsNotFound(err) {
		return err
	}
	return nil
}

func vmPrintableStatus(vm *unstructured.Unstructured) string {
	if vm == nil {
		return ""
	}
	s, _, _ := unstructured.NestedString(vm.Object, "status", "printableStatus")
	return s
}

func vmIsReady(vm *unstructured.Unstructured) bool {
	if vm == nil {
		return false
	}
	ready, found, _ := unstructured.NestedBool(vm.Object, "status", "ready")
	return found && ready
}

func vmiIsRunning(vmi *unstructured.Unstructured) bool {
	if vmi == nil {
		return false
	}
	phase, _, _ := unstructured.NestedString(vmi.Object, "status", "phase")
	return phase == "Running"
}

func (r *RouterReconciler) routerVMIIsRunning(ctx context.Context, obj *kmcv1alpha1.Router) (bool, error) {
	vmi := newVMIUnstructured(obj.Namespace, obj.Name)
	err := r.Get(ctx, client.ObjectKey{Namespace: obj.Namespace, Name: obj.Name}, vmi)
	if apierrors.IsNotFound(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return vmiIsRunning(vmi), nil
}

// --- cloud-init ---

type routerCloudInitInput struct {
	SSHPublicKeys   []string
	KnownMultusMACs []string
	PodCIDRs        []string
	ServiceCIDRs    []string
	Namespace       string
	PolicyConfigMap string
	APIServer       string
	CAData          string // base64
	AgentToken      string
	AgentScript     string
}

func buildRouterCloudInit(in routerCloudInitInput) string {
	knownMacs := make([]string, 0, len(in.KnownMultusMACs))
	for _, m := range in.KnownMultusMACs {
		if t := strings.TrimSpace(strings.ToLower(m)); t != "" {
			knownMacs = append(knownMacs, t)
		}
	}
	clusterCIDRs := append([]string{}, in.PodCIDRs...)
	clusterCIDRs = append(clusterCIDRs, in.ServiceCIDRs...)

	setupScript := strings.Join([]string{
		"#!/bin/bash",
		"set -euo pipefail",
		fmt.Sprintf(`KNOWN_MACS="%s"`, strings.Join(knownMacs, " ")),
		fmt.Sprintf(`CLUSTER_CIDRS="%s"`, strings.Join(clusterCIDRs, " ")),
		`is_known_mac() {`,
		`  local iface="$1" mac`,
		`  [[ -f "/sys/class/net/${iface}/address" ]] || return 1`,
		`  mac=$(tr "[:upper:]" "[:lower:]" < "/sys/class/net/${iface}/address")`,
		`  for m in $KNOWN_MACS; do [[ "$mac" == "$m" ]] && return 0; done`,
		`  return 1`,
		`}`,
		`# Prefer the KubeVirt masquerade NIC (DHCP 10.0.2.0/24). Wait for it: a`,
		`# hotplugged VPC whose MAC is missing from KNOWN_MACS sorts as enp11s0`,
		`# before enp1s0 and must not win isolation or cluster routes.`,
		`POD_IF=""`,
		`for i in $(seq 1 60); do`,
		`  for path in /sys/class/net/*; do`,
		`    iface=$(basename "$path")`,
		`    [[ "$iface" == "lo" || "$iface" == "tailscale0" ]] && continue`,
		`    if ip -4 -o addr show dev "$iface" 2>/dev/null | grep -q " inet 10.0.2."; then`,
		`      POD_IF="$iface"`,
		`      break 2`,
		`    fi`,
		`  done`,
		`  sleep 1`,
		`done`,
		`if [[ -z "$POD_IF" ]]; then`,
		`  for path in /sys/class/net/*; do`,
		`    iface=$(basename "$path")`,
		`    [[ "$iface" == "lo" || "$iface" == "tailscale0" ]] && continue`,
		`    if is_known_mac "$iface"; then continue; fi`,
		`    POD_IF="$iface"`,
		`    break`,
		`  done`,
		`fi`,
		`if [[ -z "$POD_IF" ]]; then`,
		`  for path in /sys/class/net/en*; do`,
		`    [[ -e "$path" ]] || continue`,
		`    iface=$(basename "$path")`,
		`    if is_known_mac "$iface"; then continue; fi`,
		`    POD_IF="$iface"`,
		`    break`,
		`  done`,
		`fi`,
		`if [[ -z "$POD_IF" ]]; then`,
		`  echo "kmc-router: pod NIC not found" >&2`,
		`  exit 1`,
		`fi`,
		`sysctl -w net.ipv4.ip_forward=1 >/dev/null`,
		`sysctl -w net.ipv4.conf.all.rp_filter=2 >/dev/null || true`,
		`sysctl -w "net.ipv4.conf.${POD_IF}.rp_filter=2" >/dev/null || true`,
		`for i in $(seq 1 60); do`,
		`  if ip -4 -o addr show dev "$POD_IF" | grep -q "inet "; then break; fi`,
		`  command -v dhclient >/dev/null 2>&1 && dhclient -1 "$POD_IF" 2>/dev/null || true`,
		`  sleep 2`,
		`done`,
		`POD_GW=$(ip -4 route show dev "$POD_IF" 2>/dev/null | awk '/^default/ {print $3; exit}')`,
		`if [[ -z "${POD_GW:-}" ]]; then POD_GW=10.0.2.1; fi`,
		`for cidr in $CLUSTER_CIDRS; do`,
		`  ip route replace "$cidr" via "$POD_GW" dev "$POD_IF" || true`,
		`done`,
		`ip route del default dev "$POD_IF" 2>/dev/null || true`,
		`# Isolate masquerade only. Never DROP a Multus VPC/transit/external NIC.`,
		`if ! is_known_mac "$POD_IF"; then`,
		`  iptables -C FORWARD -i "$POD_IF" -j DROP 2>/dev/null || iptables -I FORWARD 1 -i "$POD_IF" -j DROP`,
		`  iptables -C FORWARD -o "$POD_IF" -j DROP 2>/dev/null || iptables -I FORWARD 1 -o "$POD_IF" -j DROP`,
		`fi`,
		`for path in /sys/class/net/*; do`,
		`  iface=$(basename "$path")`,
		`  if is_known_mac "$iface"; then`,
		`    iptables -D FORWARD -i "$iface" -j DROP 2>/dev/null || true`,
		`    iptables -D FORWARD -o "$iface" -j DROP 2>/dev/null || true`,
		`  fi`,
		`done`,
		`mkdir -p /var/lib/kmc/dnsmasq.d /etc/dnsmasq.d`,
		`systemctl disable --now systemd-resolved 2>/dev/null || true`,
		`rm -f /etc/resolv.conf`,
		`echo 'nameserver 1.1.1.1' > /etc/resolv.conf`,
		`systemctl enable dnsmasq 2>/dev/null || true`,
		`systemctl restart dnsmasq 2>/dev/null || systemctl start dnsmasq 2>/dev/null || true`,
	}, "\n")

	caB64 := strings.ReplaceAll(in.CAData, " ", "")
	caB64 = strings.ReplaceAll(caB64, "\n", "")

	kubeconfig := strings.Join([]string{
		"apiVersion: v1",
		"kind: Config",
		"clusters:",
		"- cluster:",
		"    certificate-authority: /etc/kmc/ca.crt",
		fmt.Sprintf("    server: %s", strings.TrimRight(in.APIServer, "/")),
		"  name: cluster",
		"contexts:",
		"- context:",
		"    cluster: cluster",
		fmt.Sprintf("    namespace: %s", in.Namespace),
		"    user: agent",
		"  name: agent",
		"current-context: agent",
		"users:",
		"- name: agent",
		"  user:",
		fmt.Sprintf("    token: %s", strings.TrimSpace(in.AgentToken)),
	}, "\n")

	envFile := strings.Join([]string{
		fmt.Sprintf("KMC_NAMESPACE=%s", in.Namespace),
		fmt.Sprintf("KMC_POLICY_CM=%s", in.PolicyConfigMap),
		fmt.Sprintf("KMC_APISERVER=%s", strings.TrimRight(in.APIServer, "/")),
		"KUBECONFIG=/etc/kmc/kubeconfig",
		"KMC_CA_FILE=/etc/kmc/ca.crt",
		"KMC_AGENT_PATH=/usr/local/sbin/kmc-router-agent",
		"KMC_ENV_FILE=/etc/kmc/router-agent.env",
		"KMC_POLICY_KEY=policy.json",
		"KMC_AGENT_KEY=agent.py",
		"KMC_HEARTBEAT_SECONDS=30",
		"KMC_RESYNC_SECONDS=300",
	}, "\n")

	keys := make([]string, 0, len(in.SSHPublicKeys))
	for _, k := range in.SSHPublicKeys {
		if t := strings.TrimSpace(k); t != "" {
			keys = append(keys, t)
		}
	}

	script := in.AgentScript
	if !strings.HasSuffix(script, "\n") {
		script += "\n"
	}

	var b strings.Builder
	b.WriteString("#cloud-config\n")
	b.WriteString("users:\n  - default\n")
	b.WriteString("ssh_authorized_keys:\n")
	for _, k := range keys {
		b.WriteString("  - ")
		b.WriteString(k)
		b.WriteByte('\n')
	}
	b.WriteString("package_update: true\n")
	b.WriteString("packages:\n")
	for _, p := range []string{"qemu-guest-agent", "python3", "iptables", "dnsmasq", "iputils-arping", "iputils-ping", "traceroute", "iproute2", "curl", "frr", "frr-pythontools"} {
		b.WriteString("  - ")
		b.WriteString(p)
		b.WriteByte('\n')
	}
	b.WriteString("write_files:\n")
	b.WriteString("  - path: /etc/sysctl.d/99-kmc-router.conf\n")
	b.WriteString("    content: |\n")
	b.WriteString("      net.ipv4.ip_forward=1\n")
	b.WriteString("      net.ipv4.conf.all.rp_filter=2\n")
	writeFileLiteral(&b, "/etc/kmc/ca.crt.b64", caB64)
	writeFileLiteral(&b, "/etc/kmc/kubeconfig", kubeconfig)
	writeFileLiteral(&b, "/etc/kmc/router-agent.env", envFile)
	writeFileLiteral(&b, "/usr/local/sbin/kmc-router-agent", script)
	writeFileLiteral(&b, "/var/lib/cloud/scripts/per-boot/kmc-router-setup.sh", setupScript)
	b.WriteString("runcmd:\n")
	b.WriteString("  - [ bash, -c, \"base64 -d /etc/kmc/ca.crt.b64 > /etc/kmc/ca.crt\" ]\n")
	b.WriteString("  - [ chmod, \"+x\", /usr/local/sbin/kmc-router-agent ]\n")
	b.WriteString("  - [ chmod, \"+x\", /var/lib/cloud/scripts/per-boot/kmc-router-setup.sh ]\n")
	b.WriteString("  - [ /var/lib/cloud/scripts/per-boot/kmc-router-setup.sh ]\n")
	b.WriteString("  - [ bash, -c, \"systemctl enable --now qemu-guest-agent 2>/dev/null || true\" ]\n")
	// systemd unit for agent
	b.WriteString("  - [ bash, -c, \"cat >/etc/systemd/system/kmc-router-agent.service <<'UNIT'\\n[Unit]\\nDescription=kmc router agent\\nAfter=network-online.target\\nWants=network-online.target\\n[Service]\\nEnvironmentFile=/etc/kmc/router-agent.env\\nExecStart=/usr/bin/python3 /usr/local/sbin/kmc-router-agent\\nRestart=always\\nRestartSec=5\\n[Install]\\nWantedBy=multi-user.target\\nUNIT\\nsystemctl daemon-reload\\nsystemctl enable --now kmc-router-agent\" ]\n")
	return b.String()
}

func writeFileLiteral(b *strings.Builder, path, content string) {
	perm := "0644"
	if strings.HasSuffix(path, "kmc-router-agent") || strings.HasSuffix(path, ".sh") {
		perm = "0755"
	}
	b.WriteString("  - path: ")
	b.WriteString(path)
	b.WriteString("\n    permissions: \"")
	b.WriteString(perm)
	b.WriteString("\"\n    content: |\n")
	for _, line := range strings.Split(content, "\n") {
		b.WriteString("      ")
		b.WriteString(line)
		b.WriteByte('\n')
	}
}
