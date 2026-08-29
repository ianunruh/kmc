package controller

import (
	"context"
	"strings"

	"sigs.k8s.io/controller-runtime/pkg/client"

	kmcv1alpha1 "github.com/ianunruh/kmc/api/v1alpha1"
)

// usedVLANsInPool returns VLAN ids consumed from poolName: pool excludes,
// VPC.status.vlan, and TransitGateway.status.vlan.
func usedVLANsInPool(ctx context.Context, c client.Client, poolName string) (map[int32]struct{}, error) {
	return usedVLANsInPoolExcept(ctx, c, poolName, "", "", "")
}

// usedVLANsInPoolExcept is usedVLANsInPool minus a VPC (ns/name) and/or TGW name
// so a resource can re-allocate its own id.
func usedVLANsInPoolExcept(
	ctx context.Context,
	c client.Client,
	poolName, skipVPCNamespace, skipVPCName, skipTGW string,
) (map[int32]struct{}, error) {
	poolName = strings.TrimSpace(poolName)
	used := make(map[int32]struct{})

	var pool kmcv1alpha1.VLANPool
	if err := c.Get(ctx, client.ObjectKey{Name: poolName}, &pool); err != nil {
		return nil, err
	}
	for _, ex := range pool.Spec.Exclude {
		used[ex] = struct{}{}
	}

	var vpcs kmcv1alpha1.VPCList
	if err := c.List(ctx, &vpcs); err != nil {
		return nil, err
	}
	for i := range vpcs.Items {
		v := &vpcs.Items[i]
		if skipVPCName != "" && v.Name == skipVPCName && v.Namespace == skipVPCNamespace {
			continue
		}
		if strings.TrimSpace(v.Spec.VLANPoolRef.Name) != poolName {
			continue
		}
		if v.Status.VLAN != 0 {
			used[v.Status.VLAN] = struct{}{}
		}
	}

	var tgws kmcv1alpha1.TransitGatewayList
	if err := c.List(ctx, &tgws); err != nil {
		return nil, err
	}
	for i := range tgws.Items {
		t := &tgws.Items[i]
		if skipTGW != "" && t.Name == skipTGW {
			continue
		}
		if strings.TrimSpace(t.Spec.VLANPoolRef.Name) != poolName {
			continue
		}
		if t.Status.VLAN != 0 {
			used[t.Status.VLAN] = struct{}{}
		}
	}
	return used, nil
}
