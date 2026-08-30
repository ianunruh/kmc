# Agent notes

## Deploy

**kcloud-ops is the only deploy target.** Do not treat `kubectl apply -k deploy/controller` as the production path.

Whenever CRDs change in this repo (`api/v1alpha1/` types or `make generate`), copy the generated YAML from `deploy/controller/crds/` into the sibling checkout at `../kcloud-ops/k8s/kmc-controller/base/crds/`. If a new CRD file appears, add it to `../kcloud-ops/k8s/kmc-controller/base/kustomization.yaml` resources as well.

Do this in the same change set as the kmc CRD update. Do not leave the ops copy as a follow-up.
