package controller

import (
	"fmt"
	"regexp"
	"strings"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
	"github.com/ianunruh/kmc/internal/ipam"
	rt "github.com/ianunruh/kmc/internal/router"
)

var dns1123Label = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?$`)

func validateRouterSpec(obj *kmcv1alpha1.Router) error {
	if obj == nil {
		return fmt.Errorf("router is nil")
	}
	name := strings.TrimSpace(obj.Name)
	if name == "" || len(name) > 63 || !dns1123Label.MatchString(name) {
		return fmt.Errorf("metadata.name must be a DNS-1123 label (≤63 chars)")
	}
	if obj.Spec.External != nil && strings.TrimSpace(obj.Spec.External.MultusNetwork) != "" {
		if addr := strings.TrimSpace(obj.Spec.External.Address); addr != "" {
			if err := ipam.ValidateIPv4Address(addr); err != nil {
				return fmt.Errorf("spec.external.address: %w", err)
			}
		}
	}
	if err := validateRouterTailscaleSpec(obj); err != nil {
		return err
	}
	if err := validateRouterBGPSpec(obj); err != nil {
		return err
	}

	app := obj.Spec.Appliance
	if strings.TrimSpace(app.Image.Name) == "" || strings.TrimSpace(app.Image.Namespace) == "" {
		return fmt.Errorf("spec.appliance.image.namespace and name are required")
	}
	if strings.TrimSpace(app.DiskSize) == "" {
		return fmt.Errorf("spec.appliance.diskSize is required")
	}
	if len(app.SSHPublicKeys) == 0 {
		return fmt.Errorf("spec.appliance.sshPublicKeys requires at least one key")
	}
	hasKey := false
	for _, k := range app.SSHPublicKeys {
		if strings.TrimSpace(k) != "" {
			hasKey = true
			break
		}
	}
	if !hasKey {
		return fmt.Errorf("spec.appliance.sshPublicKeys requires at least one key")
	}
	if strings.TrimSpace(app.InstanceType) == "" {
		if app.CPUCores == nil || *app.CPUCores < 1 {
			return fmt.Errorf("spec.appliance: provide instanceType or cpuCores")
		}
		if strings.TrimSpace(app.Memory) == "" {
			return fmt.Errorf("spec.appliance: provide instanceType or memory")
		}
	}
	return nil
}

func validateRouterTailscaleSpec(obj *kmcv1alpha1.Router) error {
	ts := obj.Spec.Tailscale
	if ts == nil {
		return nil
	}
	if obj.Spec.External == nil || strings.TrimSpace(obj.Spec.External.MultusNetwork) == "" {
		return fmt.Errorf("spec.tailscale requires spec.external (appliance has no default route without an external gateway)")
	}
	if strings.TrimSpace(ts.AuthKeySecretRef.Name) == "" {
		return fmt.Errorf("spec.tailscale.authKeySecretRef.name is required")
	}
	if strings.TrimSpace(ts.AuthKeySecretRef.Key) == "" {
		return fmt.Errorf("spec.tailscale.authKeySecretRef.key is required")
	}
	if host := strings.TrimSpace(ts.Hostname); host != "" {
		if len(host) > 63 || !dns1123Label.MatchString(host) {
			return fmt.Errorf("spec.tailscale.hostname must be a DNS-1123 label (≤63 chars)")
		}
	}
	if _, err := rt.CollectTailscaleRoutes(nil, ts.ExtraRoutes, false); err != nil {
		return fmt.Errorf("spec.tailscale.extraRoutes: %w", err)
	}
	return nil
}

func validateRouterBGPSpec(obj *kmcv1alpha1.Router) error {
	bgp := obj.Spec.BGP
	if bgp == nil {
		return nil
	}
	if !rt.IsPrivateASN(bgp.ASN) {
		return fmt.Errorf("spec.bgp.asn must be a 16-bit private ASN (%d–%d)", kmcv1alpha1.BGPASNMin, kmcv1alpha1.BGPASNMax)
	}
	if id := strings.TrimSpace(bgp.RouterID); id != "" {
		if err := ipam.ValidateIPv4Address(id); err != nil {
			return fmt.Errorf("spec.bgp.routerId: %w", err)
		}
	}
	if _, err := rt.CollectBGPImportPrefixes(bgp.Import.Prefixes); err != nil {
		return fmt.Errorf("spec.bgp.import.prefixes: %w", err)
	}
	if bgp.Import.MaxPrefix < 0 {
		return fmt.Errorf("spec.bgp.import.maxPrefix must be >= 0")
	}
	return nil
}

func routerManagedLabels(routerName string) map[string]string {
	return map[string]string{
		kmcv1alpha1.LabelManagedBy: kmcv1alpha1.ManagedByKMC,
		kmcv1alpha1.LabelResource:  kmcv1alpha1.ResourceRouterPolicy,
		kmcv1alpha1.LabelRouter:    strings.TrimSpace(routerName),
		kmcv1alpha1.LabelRole:      kmcv1alpha1.RoleRouter,
	}
}

func routerApplianceLabels(routerName string) map[string]string {
	return map[string]string{
		kmcv1alpha1.LabelManagedBy: kmcv1alpha1.ManagedByKMC,
		kmcv1alpha1.LabelRole:      kmcv1alpha1.RoleRouter,
		kmcv1alpha1.LabelRouter:    strings.TrimSpace(routerName),
	}
}

// policyConfigMapName is an alias for package-local use.
func policyConfigMapName(routerName string) string {
	return rt.ConfigMapName(routerName)
}

func vpcKey(namespace, name string) string {
	return strings.TrimSpace(namespace) + "/" + strings.TrimSpace(name)
}

func routerOwnerAnnotation(obj *kmcv1alpha1.Router) string {
	return obj.Namespace + "/" + obj.Name
}

func routerOwnsAnnotation(ann, routerNS, routerName string) bool {
	existing := strings.TrimSpace(ann)
	if existing == "" {
		return false
	}
	if existing == routerName {
		return true
	}
	return existing == routerNS+"/"+routerName
}
