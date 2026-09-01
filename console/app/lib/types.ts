export type ClusterId = string;

export interface ClusterInfo {
  id: ClusterId;
  reachable: boolean;
  error?: string;
  /** Round-trip ms for GET /readyz (set even when the probe fails). */
  latencyMs?: number;
}

/** Kubernetes Event (core/v1) projected for detail UIs */
export interface ResourceEvent {
  type: string;
  reason: string;
  message: string;
  source?: string;
  count: number;
  firstTimestamp?: string;
  lastTimestamp?: string;
  involvedKind?: string;
  involvedName?: string;
}

export interface VmSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  status: string;
  ready: boolean;
  running: boolean;
  /** Guest CPU label, e.g. `2c` (from domain or instance type). */
  cpu?: string;
  /** Guest memory, e.g. `4Gi` (from domain or instance type). */
  memory?: string;
  /** Root disk size from the primary dataVolumeTemplate when present. */
  disk?: string;
  /**
   * DataVolume name for the primary root disk (same namespace as the VM).
   * Used to link the list disk column when the size comes from a template.
   */
  diskDataVolume?: string;
  /** Cluster instance type name when the VM references one. */
  instanceType?: string;
  /** Static IP from kmc.ianunruh.com/ipv4 (may include /prefix). */
  allocatedIpv4?: string;
  /** Public floating IPs associated with this VM (from router policy ConfigMaps). */
  floatingIpv4?: string[];
  /** Compact exposure chips for the VM list (hosts / VIP addresses). */
  httpRouteHosts?: string[];
  loadBalancerAddresses?: string[];
  age: string;
  nodeName?: string;
  message?: string;
  /**
   * True when KubeVirt reports RestartRequired (e.g. LiveUpdate applied a change
   * that still needs a guest reboot).
   */
  restartRequired?: boolean;
  restartRequiredMessage?: string;
  /** GitHub login from kmc.ianunruh.com/owner (console-created VMs). */
  owner?: string;
  /** kmc.ianunruh.com/resource (e.g. devbox). */
  resource?: string;
  /** kmc.ianunruh.com/template on Dev Boxes. */
  template?: string;
}

export interface VmCondition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
  lastTransitionTime?: string;
}

export interface VmVolumeInfo {
  name: string;
  kind: string;
  detail?: string;
  diskBus?: string;
  size?: string;
  storageClass?: string;
  /**
   * Target resource name for in-app links (DataVolume name, PVC claim name).
   * Namespace is the VM's namespace unless noted otherwise.
   */
  linkName?: string;
  /** True when this is the boot disk (`root`). */
  isRoot?: boolean;
  /**
   * DataVolume / PVC volume marked hotpluggable (detach via removevolume).
   * Create-time secondaries and hotplugged disks set this.
   */
  hotpluggable?: boolean;
  /** Live hotplug phase from VMI status.volumeStatus when the VM is running. */
  volumePhase?: string;
  /** True when the UI may offer Detach (DataVolume-backed secondary disk). */
  canDetach?: boolean;
}

export interface VmNetworkInfo {
  name: string;
  model?: string;
  /** Interface binding: masquerade, bridge, sriov, … */
  binding?: string;
  multusNetworkName?: string;
  pod?: boolean;
  mac?: string;
  ipAddresses?: string[];
  /** Guest-side NIC name from qemu-guest-agent (e.g. enp1s0). */
  guestInterfaceName?: string;
  /** Link state from VMI status (up/down). */
  linkState?: string;
  /**
   * When the Multus attachment is a kmc-managed VPC NAD, coordinates for the
   * VPC detail page (resolved relative to the VM namespace for bare names).
   */
  vpc?: { cluster: string; namespace: string; name: string };
}

/** Filesystem row from guestosinfo / filesystemlist subresource. */
export interface VmGuestFilesystem {
  mountPoint: string;
  diskName?: string;
  fileSystemType?: string;
  totalBytes?: number;
  usedBytes?: number;
}

/**
 * Guest agent snapshot: VMI status.guestOSInfo + guestosinfo subresource
 * (hostname, timezone, agent version, filesystems) when AgentConnected.
 */
export interface VmGuestAgentInfo {
  /** AgentConnected condition is True. */
  connected: boolean;
  hostname?: string;
  guestAgentVersion?: string;
  timezone?: string;
  osId?: string;
  osPrettyName?: string;
  osName?: string;
  osVersion?: string;
  osVersionId?: string;
  osKernelRelease?: string;
  osKernelVersion?: string;
  /** Guest-reported machine arch, e.g. x86_64. */
  osMachine?: string;
  filesystems?: VmGuestFilesystem[];
}

export interface VmDetail extends VmSummary {
  uid?: string;
  runStrategy?: string;
  instanceType?: string;
  preference?: string;
  machineType?: string;
  architecture?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  conditions: VmCondition[];
  volumes: VmVolumeInfo[];
  networks: VmNetworkInfo[];
  /** Live guest/VMI IPv4 when reported */
  ipv4Address?: string;
  vmiPhase?: string;
  hasVmi: boolean;
  /** QEMU guest agent fields from the live VMI, when present. */
  guestAgent?: VmGuestAgentInfo;
}

/** How createVm obtains the root disk. Default is golden-image clone. */
export type CreateVmDiskSourceMode = "image" | "existingDataVolume";

export interface CreateVmRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  instanceType?: string;
  cpuCores?: number;
  memory?: string;
  preference?: string;
  /** Required when diskSource is "image" (default). */
  diskSize?: string;
  storageClass?: string;
  /** Required when diskSource is "image" (default). */
  image?: {
    kind: "pvc";
    namespace: string;
    name: string;
  };
  /**
   * Default "image". When "existingDataVolume", set existingDataVolumeName
   * and omit clone fields (diskSize / image).
   */
  diskSource?: CreateVmDiskSourceMode;
  /**
   * Name of an existing DataVolume in the same namespace as the VM.
   * Required when diskSource === "existingDataVolume".
   * Volume ref uses this name (may differ from the new VM name).
   */
  existingDataVolumeName?: string;
  /**
   * Multus network attachments in order (first is primary for default route when IPAM applies).
   * Empty / omit → pod network only.
   */
  networks?: Array<{
    multusNetworkName: string;
  }>;
  /**
   * When Multus attachments are present, also attach the pod network (masquerade)
   * as the first interface so KubeVirt port-forward / browser Terminal can reach
   * the guest. Default true when Multus is used; set false to Multus-only.
   * Ignored when networks is empty (pod-only VMs).
   */
  includePodNetwork?: boolean;
  sshPublicKey: string;
  start?: boolean;
  /**
   * When true, cloud-init installs and enables qemu-guest-agent (soft reboot,
   * guest OS info). Requires guest package repos on first boot.
   */
  installGuestAgent?: boolean;
  /**
   * Optional secondary data disks (standalone DataVolumes, scsi bus).
   * Root remains the primary boot disk; these are hotpluggable for later detach.
   */
  extraDisks?: CreateVmExtraDisk[];
  /** Extra labels merged onto the VM and pod template. */
  labels?: Record<string, string>;
  /** Extra annotations merged onto the VM (after IPAM / disk-size / owner). */
  annotations?: Record<string, string>;
  /**
   * Existing Secret in the VM namespace with key `userdata`.
   * Used for composed cloud-init (Dev Boxes) over the 2048-byte inline cap.
   */
  userDataSecretName?: string;
}

/** How a secondary disk obtains its backing DataVolume. */
export type VmDiskSourceMode = "blank" | "existingDataVolume";

/** Extra disk requested at VM create time. */
export interface CreateVmExtraDisk {
  /** Volume + disk device name; optional → server assigns disk-N. */
  name?: string;
  /** Default blank. existingDataVolume requires existingDataVolumeName. */
  source?: VmDiskSourceMode;
  /** Required when source is blank (default). */
  size?: string;
  storageClass?: string;
  /** Required when source is existingDataVolume. */
  existingDataVolumeName?: string;
}

/** Attach a secondary disk to a running or stopped VM (persistent). */
export interface AttachVmDiskRequest {
  cluster: ClusterId;
  namespace: string;
  vmName: string;
  /** Optional volume name; server default disk-N. */
  name?: string;
  source: VmDiskSourceMode;
  /** Required when source is blank. */
  size?: string;
  storageClass?: string;
  /** Required when source is existingDataVolume. */
  existingDataVolumeName?: string;
}

export interface AttachVmDiskResult {
  volumeName: string;
  dataVolumeName: string;
  /** True when a new blank DataVolume was created for this attach. */
  createdDataVolume: boolean;
}

/** Detach a secondary disk from a VM. */
export interface DetachVmDiskRequest {
  cluster: ClusterId;
  namespace: string;
  vmName: string;
  /** Volume name on the VM (not necessarily the DataVolume name). */
  volumeName: string;
  /** When true, delete the DataVolume after detach. Default false (keep / retain). */
  deleteDisk?: boolean;
}

export interface DetachVmDiskResult {
  volumeName: string;
  dataVolumeName?: string;
  deletedDataVolume: boolean;
  retainedDataVolume: boolean;
}

/** Resolve create disk mode; default image for routers and legacy callers. */
export function createVmDiskSource(
  input: Pick<CreateVmRequest, "diskSource">,
): CreateVmDiskSourceMode {
  return input.diskSource === "existingDataVolume" ? "existingDataVolume" : "image";
}

/**
 * VM edit surface.
 * - labels: always mutable
 * - spec (runStrategy / size / preference): when stopped, or while running with
 *   LiveUpdate (default on modern KubeVirt). A change that cannot apply live
 *   surfaces as RestartRequired on the VM.
 */
export interface UpdateVmRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  labels: Record<string, string>;
  /** Omitted when the VM is in a state that cannot accept template edits. */
  spec?: {
    runStrategy: string;
    sizeMode: "manual" | "instancetype";
    instanceType?: string;
    /** Empty / omit clears the preference matcher. */
    preference?: string;
    cpuCores?: number;
    memory?: string;
  };
}

export const VM_RUN_STRATEGIES = [
  "Always",
  "RerunOnFailure",
  "Manual",
  "Halted",
  "Once",
] as const;

export type VmRunStrategy = (typeof VM_RUN_STRATEGIES)[number];

export interface NamespaceInfo {
  name: string;
}

// --- Namespaces (projects) — vm-allowed opt-in ---

export interface NamespaceSummary {
  cluster: ClusterId;
  name: string;
  phase: string;
  age: string;
  /** True when stamped app.kubernetes.io/managed-by=kmc */
  managedByKmc: boolean;
}

export interface NamespaceDetail extends NamespaceSummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  /** VirtualMachines in this namespace (same cluster) */
  vmCount: number;
  /**
   * kmc-managed ResourceQuota (`kmc-quota`) when present.
   * Used for capacity visualization + edit form.
   */
  quota: NamespaceQuota | null;
  /** All ResourceQuotas in the namespace (managed + external). */
  quotas: NamespaceQuota[];
}

/**
 * Hard limits for the kmc-managed namespace ResourceQuota.
 * Empty / omitted fields are not set on the quota object.
 */
export interface NamespaceQuotaLimits {
  /** `requests.cpu` — e.g. `16` or `8000m` */
  cpu?: string;
  /** `requests.memory` — e.g. `64Gi` */
  memory?: string;
  /** `requests.storage` — e.g. `500Gi` */
  storage?: string;
  /** `count/virtualmachines.kubevirt.io` */
  vms?: number;
  /** `persistentvolumeclaims` */
  pvcs?: number;
}

export type NamespaceQuotaUnitKind = "cpu" | "memory" | "storage" | "count" | "other";

/** One resource row from a ResourceQuota (hard + used). */
export interface NamespaceQuotaResource {
  /** Kubernetes resource name, e.g. `requests.cpu` */
  name: string;
  /** Human label for UI */
  label: string;
  hard?: string;
  used?: string;
  /**
   * Used / hard as 0–100 when both quantities are parseable.
   * Null when either side is missing or unparseable.
   */
  percent: number | null;
  unitKind: NamespaceQuotaUnitKind;
}

export interface NamespaceQuota {
  name: string;
  managedByKmc: boolean;
  hard: Record<string, string>;
  used: Record<string, string>;
  /** Ordered rows for capacity UI (known resources first). */
  resources: NamespaceQuotaResource[];
  /**
   * Friendly limits extracted from hard (for edit form defaults).
   * Only populated for the managed quota shape we understand.
   */
  limits: NamespaceQuotaLimits;
}

export interface CreateNamespaceRequest {
  cluster: ClusterId;
  name: string;
  /** Optional hard limits applied as ResourceQuota `kmc-quota` on create. */
  quota?: NamespaceQuotaLimits;
}

export interface UpsertNamespaceQuotaRequest {
  cluster: ClusterId;
  name: string;
  quota: NamespaceQuotaLimits;
}

export interface InstanceTypeInfo {
  name: string;
  cpu?: string;
  memory?: string;
  /** common-instancetypes class, e.g. general.purpose, memory.intensive */
  class?: string;
  /** common-instancetypes size label, e.g. medium, xlarge */
  size?: string;
  /** e.g. kubevirt.io when from common-instancetypes */
  vendor?: string;
}

export interface PreferenceInfo {
  name: string;
}

export interface StorageClassInfo {
  name: string;
  isDefault: boolean;
  provisioner?: string;
}

export interface ImageInfo {
  name: string;
  namespace: string;
  capacity?: string;
  storageClass?: string;
  /** VirtualMachineClusterPreference from kmc.ianunruh.com/cluster-preference */
  preference?: string;
}

// --- Golden images (DataVolume + PVC in the image namespace) ---

export interface ImageSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** DV phase when present; otherwise PVC phase (e.g. Bound). */
  phase: string;
  progress?: string;
  /** Requested size from DV/PVC spec. */
  size?: string;
  /** Bound capacity from PVC status when available. */
  capacity?: string;
  storageClass?: string;
  volumeMode?: string;
  /** VirtualMachineClusterPreference from kmc.ianunruh.com/cluster-preference */
  preference?: string;
  sourceKind?: string;
  sourceDetail?: string;
  age: string;
  message?: string;
  /** True when a Bound PVC exists and can be used as a clone source. */
  ready: boolean;
  hasDataVolume: boolean;
  hasPvc: boolean;
}

export interface ImageDetail extends ImageSummary {
  uid?: string;
  accessModes?: string[];
  claimName?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  conditions: VmCondition[];
}

export interface CreateImageRequest {
  cluster: ClusterId;
  name: string;
  url: string;
  size: string;
  storageClass?: string;
  volumeMode?: "Block" | "Filesystem";
  /** Optional VirtualMachineClusterPreference name for Launch VM. */
  preference?: string;
}

export interface NetworkIpPoolInfo {
  id: string;
  cidr: string;
  free: number;
  total: number;
  gateway?: string;
}

export interface NetworkInfo {
  name: string;
  namespace: string;
  /** Present when this Multus NAD is bound to a configured IP pool */
  ipPool?: NetworkIpPoolInfo;
  /** Self-service VPC vs hand-managed Multus NAD */
  kind?: "vpc" | "multus";
  /** VLAN id when this is a kmc VPC */
  vlan?: number;
}

export interface ClusterCatalog {
  namespaces: NamespaceInfo[];
  instanceTypes: InstanceTypeInfo[];
  preferences: PreferenceInfo[];
  storageClasses: StorageClassInfo[];
  images: ImageInfo[];
  defaultStorageClass?: string;
  hasInstanceTypes: boolean;
}

export type VmLifecycleIntent =
  "stop" | "start" | "restart" | "softreboot" | "pause" | "unpause" | "delete";

/** Bulk lifecycle intents on the VM list (home action). */
export type VmBulkLifecycleIntent = "bulk-start" | "bulk-stop" | "bulk-delete";

/** One target in a bulk action (namespaced cluster resource). */
export interface BulkResourceTarget {
  cluster: string;
  namespace: string;
  name: string;
}

/** Cluster-scoped resource (namespace list, instance types). */
export interface BulkClusterTarget {
  cluster: string;
  name: string;
}

export type BulkItemStatus = "ok" | "skipped" | "failed";

/** Per-item outcome from a bulk route action. */
export interface BulkItemResult {
  /** Display identity, e.g. cluster/namespace/name or key id. */
  key: string;
  status: BulkItemStatus;
  error?: string;
  retainedDisks?: string[];
}

export interface BulkActionSummary {
  total: number;
  succeeded: number;
  skipped: number;
  failed: number;
}

/** Structured result from a bulk route action (partial success is normal). */
export interface BulkActionResult {
  ok: boolean;
  intent: string;
  summary: BulkActionSummary;
  results: BulkItemResult[];
  retainDisks?: boolean;
  /** Top-level error when the bulk request itself is invalid (empty targets, etc.). */
  error?: string;
}

// --- VM snapshots / restores (snapshot.kubevirt.io/v1beta1) ---

/** KubeVirt VirtualMachineSnapshot projected for list/detail UI. */
export interface VmSnapshotSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** Source VirtualMachine name from spec.source.name */
  vmName: string;
  phase: string;
  readyToUse: boolean;
  /** Online, GuestAgent, NoGuestAgent, QuiesceFailed, … */
  indications: string[];
  age: string;
  error?: string;
  /** VirtualMachineSnapshotContent name when bound */
  contentName?: string;
  /** Present when created by a kmc snapshot schedule CronJob. */
  scheduleName?: string;
  /** `manual` | `scheduled` when labeled by kmc. */
  snapshotKind?: string;
}

export interface CreateVmSnapshotRequest {
  cluster: ClusterId;
  namespace: string;
  vmName: string;
  /** Optional; default `{vm}-{yyyyMMdd-HHmmss}` sanitized to DNS label. */
  name?: string;
  /** Optional failure deadline duration string (e.g. `5m`). */
  failureDeadline?: string;
  /**
   * When set, labels the snapshot as scheduled and stamps schedule identity
   * for retention pruning.
   */
  scheduleName?: string;
}

export interface CreateVmRestoreRequest {
  cluster: ClusterId;
  namespace: string;
  vmName: string;
  snapshotName: string;
  /** Optional; default `restore-{vm}-{yyyyMMdd-HHmmss}`. */
  name?: string;
}

// --- VM snapshot schedules (ConfigMap policy + CronJob) ---

/** Per-VM automated snapshot policy (one schedule per VM in v1). */
export interface VmSnapshotScheduleSummary {
  cluster: ClusterId;
  namespace: string;
  /** ConfigMap name (stable identity). */
  name: string;
  vmName: string;
  enabled: boolean;
  /** Standard 5-field cron (UTC). */
  cron: string;
  /** Keep newest N scheduled snapshots for this schedule. */
  retain: number;
  failureDeadline?: string;
  /** Companion CronJob name. */
  cronJobName: string;
  lastRunAt?: string;
  lastSuccessAt?: string;
  lastSnapshot?: string;
  lastError?: string;
  lastPruned?: string;
}

export interface UpsertVmSnapshotScheduleRequest {
  cluster: ClusterId;
  namespace: string;
  vmName: string;
  /** When false, CronJob is suspended. Default true. */
  enabled?: boolean;
  /** 5-field cron expression (UTC). */
  cron: string;
  /** Keep newest N scheduled snaps (1–30). */
  retain: number;
  /** Optional KubeVirt failureDeadline (e.g. `10m`). */
  failureDeadline?: string;
}

// --- DataVolumes (cdi.kubevirt.io) ---

export interface DataVolumeSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  phase: string;
  progress?: string;
  size?: string;
  storageClass?: string;
  sourceKind: string;
  sourceDetail?: string;
  age: string;
  message?: string;
  ownerKind?: string;
  ownerName?: string;
  /**
   * Former VirtualMachine name when this DV was retained on VM delete
   * (`kmc.ianunruh.com/retained-from-vm` label).
   */
  retainedFromVm?: string;
}

export interface DataVolumeDetail extends DataVolumeSummary {
  uid?: string;
  volumeMode?: string;
  accessModes?: string[];
  claimName?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  conditions: VmCondition[];
  /**
   * VirtualMachines in the same namespace that currently reference this DV
   * (or its backing PVC) as a volume — backref for standalone root disks.
   */
  attachedVms?: string[];
}

export type DataVolumeSourceKind = "blank" | "pvc" | "http";

export interface CreateDataVolumeRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  size: string;
  storageClass?: string;
  volumeMode?: "Block" | "Filesystem";
  /** Extra labels merged onto the DataVolume (e.g. kubevirt.io/vm). */
  labels?: Record<string, string>;
  source: {
    kind: DataVolumeSourceKind;
    /** pvc clone */
    pvcNamespace?: string;
    pvcName?: string;
    /** http import */
    url?: string;
  };
}

// --- Cluster instance types (instancetype.kubevirt.io) ---

export interface ClusterInstanceTypeSummary {
  cluster: ClusterId;
  name: string;
  cpu: number;
  memory: string;
  age: string;
  /** common-instancetypes class, e.g. general.purpose */
  class?: string;
  /** Size label or name suffix, e.g. medium, xlarge */
  size?: string;
  /** e.g. kubevirt.io when from common-instancetypes */
  vendor?: string;
  /** common-instancetypes package version when labeled */
  commonVersion?: string;
  /**
   * Operator / common-instancetypes provided types are treated as built-in:
   * not editable or deletable via kmc.
   */
  builtin: boolean;
}

export interface ClusterInstanceTypeDetail extends ClusterInstanceTypeSummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
}

export interface UpsertClusterInstanceTypeRequest {
  cluster: ClusterId;
  name: string;
  cpu: number;
  memory: string;
}

// --- Backends (kmc-managed Services for pod-network VM exposure) ---

/**
 * How a backend Service selects virt-launcher pods.
 * - single-vm: selector kubevirt.io/vm=<name>
 * - labels: arbitrary pod-template matchLabels
 * - group: kmc stamps backend-group=<id> on member VMs
 */
export type BackendMembership =
  | { mode: "single-vm"; vmName: string }
  | { mode: "labels"; matchLabels: Record<string, string> }
  | { mode: "group"; groupId: string; vmNames: string[] };

export type BackendServiceType = "ClusterIP" | "LoadBalancer";

export type BackendPortProtocol = "TCP" | "UDP";

export type BackendMembershipMode = BackendMembership["mode"];

export interface BackendPort {
  name?: string;
  port: number;
  targetPort: number;
  protocol?: BackendPortProtocol;
}

export interface CreateBackendRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  membership: BackendMembership;
  ports: BackendPort[];
  /** Default ClusterIP; use LoadBalancer for L4 VIP backends. */
  serviceType?: BackendServiceType;
  /**
   * Extra labels merged onto the Service (e.g. HTTPRoute name linkage when
   * created as a companion to an HTTPRoute).
   */
  extraLabels?: Record<string, string>;
  /** Extra Service annotations (e.g. MetalLB address pool). */
  extraAnnotations?: Record<string, string>;
}

/** Patch an existing kmc backend Service (ports and/or membership). */
export interface UpdateBackendRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  membership?: BackendMembership;
  ports?: BackendPort[];
}

export interface BackendMatchedVm {
  name: string;
  status: string;
  ready: boolean;
  podNetwork: boolean;
}

export interface BackendSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  serviceType: string;
  /** LoadBalancer only; kmc defaults new LBs to Local. */
  externalTrafficPolicy?: string;
  membership: BackendMembership | { mode: "unknown" };
  /** Single-vm convenience (undefined for other modes). */
  vmName?: string;
  ports: BackendPort[];
  selector: Record<string, string>;
  age: string;
  /** First loadBalancer ingress host/IP when present */
  externalAddress?: string;
  endpointsReady?: number;
  endpointsTotal?: number;
}

// --- HTTPRoutes (gateway.networking.k8s.io) bound to VMs ---

export type HttpRoutePathType = "PathPrefix" | "Exact" | "RegularExpression";

export interface HttpRouteParentRef {
  name: string;
  namespace?: string;
  sectionName?: string;
  kind?: string;
}

/** Cluster Gateway picker option (Envoy Gateway / Gateway API). */
export interface GatewayOption {
  cluster: ClusterId;
  namespace: string;
  name: string;
  gatewayClassName?: string;
  listeners: Array<{
    name: string;
    protocol: string;
    port: number;
    hostname?: string;
  }>;
  addresses: string[];
}

export interface HttpRouteSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  hosts: string[];
  /**
   * Hosts that should open as https, based on the parent Gateway listener
   * protocol (HTTPS/TLS). HTTPRoute itself has no Ingress-style TLS block.
   */
  httpsHosts: string[];
  parentRefs: HttpRouteParentRef[];
  /** First parent Gateway Accepted=True when status is present. */
  accepted?: boolean;
  /** single-vm | labels | group (from target-kind label) */
  membershipMode?: BackendMembershipMode | "unknown";
  /** Target VM name when membership is single-vm */
  vmName?: string;
  /** Companion Service name (same as HTTPRoute in v1) */
  serviceName?: string;
  age: string;
  /** First address from the parent Gateway status, when resolved */
  address?: string;
  /** Companion Service endpoint readiness when loaded */
  endpointsReady?: number;
  endpointsTotal?: number;
}

export interface HttpRouteRuleMatch {
  path: string;
  pathType: string;
  serviceName: string;
  servicePort: number | string;
}

export interface HttpRouteRuleInfo {
  matches: HttpRouteRuleMatch[];
}

/** Companion backend Service details (membership + selector) on HTTPRoute detail. */
export interface HttpRouteBackendInfo {
  /** Service exists in the cluster */
  exists: boolean;
  serviceType?: string;
  membership: BackendMembership | { mode: "unknown" };
  selector: Record<string, string>;
  /** VMs whose pod-template labels match the Service selector */
  matchedVms?: BackendMatchedVm[];
}

export interface HttpRouteDetail extends HttpRouteSummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  rules: HttpRouteRuleInfo[];
  servicePorts?: Array<{
    name?: string;
    port: number;
    targetPort: number | string;
    protocol?: string;
  }>;
  /** Endpoint readiness for the companion Service (when available) */
  endpointsReady?: number;
  endpointsTotal?: number;
  /** Parsed from companion Service labels + spec.selector */
  backend?: HttpRouteBackendInfo;
  /** single-vm binding only */
  vm?: { name: string; exists: boolean; podNetwork: boolean };
}

export interface CreateHttpRouteRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /**
   * Backend membership for a new companion Service.
   * Omit (or leave unused) when `existingServiceName` is set.
   */
  membership?: BackendMembership;
  host: string;
  path?: string;
  pathType?: HttpRoutePathType;
  servicePort?: number;
  targetPort?: number;
  /** Parent Gateway (required for the route to attach). */
  gatewayName: string;
  gatewayNamespace?: string;
  /** Optional Gateway listener name (parentRef.sectionName). */
  sectionName?: string;
  /**
   * Expose an existing Service instead of creating a companion backend.
   * When set, membership/targetPort are not used for create.
   */
  existingServiceName?: string;
  /** Extra labels merged onto the HTTPRoute (e.g. Dev Box IDE). */
  extraLabels?: Record<string, string>;
}

/** Patch host/path/parent and optionally companion Service ports. */
export interface UpdateHttpRouteRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  host?: string;
  path?: string;
  pathType?: HttpRoutePathType;
  servicePort?: number;
  targetPort?: number;
  gatewayName?: string;
  gatewayNamespace?: string | null;
  sectionName?: string | null;
  membership?: BackendMembership;
}

// --- VPCs (kmc.ianunruh.com VPC CR; controller owns Multus NAD + VLAN) ---

export interface VpcSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  vlan: number;
  vlanPoolId?: string;
  bridge?: string;
  /** Present when private IPAM is enabled on the VPC */
  cidr?: string;
  gateway?: string;
  dns?: string[];
  description?: string;
  owner?: string;
  age: string;
}

export interface VpcAttachedVm {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /**
   * Static IPv4 from kmc.ianunruh.com/ipv4 for this VPC attachment
   * (may include /prefix). Multi-attach VMs pick the address in the VPC CIDR.
   */
  allocatedIpv4?: string;
  /** True when this VM is the shared router for the VPC. */
  isRouter?: boolean;
}

/** One IPAddress CR allocated from a VPC pool. */
export interface VpcIpAddress {
  cluster: ClusterId;
  namespace: string;
  /** IPAddress object name (dots → dashes). */
  name: string;
  address: string;
  prefixLength?: number;
  /** Pending, Bound, or Released. */
  phase: string;
  claimKind?: string;
  claimName?: string;
  claimNamespace?: string;
  mac?: string;
  hostname?: string;
  /** ISO creation timestamp. */
  age: string;
}

/**
 * Agent status from Router.status.agent (projected from the policy ConfigMap).
 * `Stale` may be reported by the controller when heartbeat is too old.
 */
export type RouterAgentStatus = "Ready" | "Error" | "Unknown" | "Pending" | "Stale";

/**
 * Floating IP lifecycle:
 * - `associated` — public IP mapped to a private target (DNAT/SNAT active)
 * - `held` — public IP reserved for this VPC but not mapped (kept out of the pool)
 */
export type FloatingIpState = "associated" | "held";

/** 1:1 floating public IP mapped through a router external gateway (or held unmapped). */
export interface FloatingIpAssociation {
  id: string;
  /** Public / float address (no prefix). */
  public: string;
  /** Prefix length on the public Multus NIC (e.g. 27). */
  prefix: number;
  /** Private VPC target address (no prefix). Absent when held. */
  private?: string;
  /** Optional target VM name (same namespace). */
  targetVm?: string;
  state: FloatingIpState;
}

/** TCP/UDP only — port forwards are per-protocol DNAT rules (not full 1:1 FIP). */
export type PortForwardProtocol = "tcp" | "udp";

/**
 * Port-level DNAT through a router external gateway.
 * Maps publicIP:publicPort → privateIP:privatePort without claiming a full FIP for the VM.
 */
export interface PortForwardAssociation {
  id: string;
  /** Public address hosting the listen port (no prefix). */
  public: string;
  publicPort: number;
  /** Private VPC target address (no prefix). */
  private: string;
  privatePort: number;
  protocol: PortForwardProtocol;
  /** Optional target VM name (same namespace). */
  targetVm?: string;
  /** VPC that owns the private address. */
  vpc?: string;
}

export interface VpcDetail extends VpcSummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  /** status.conditions from the VPC CR. */
  conditions: VmCondition[];
  attachedVms: VpcAttachedVm[];
  attachedCount: number;
  ipPool?: NetworkIpPoolInfo;
  /**
   * Shared router attached to this VPC (OpenStack-style; may serve other VPCs too).
   */
  router?: RouterSummary;
  /**
   * Floating IP associations from the router policy ConfigMap for this VPC.
   */
  floatingIps: FloatingIpAssociation[];
  /** Port forwards from the shared router policy that target this VPC. */
  portForwards: PortForwardAssociation[];
}

/** DHCP lease published to the router agent (static dhcp-host). */
export interface RouterLease {
  vpc: string;
  mac: string;
  /** IPv4 without prefix. */
  ip: string;
  hostname: string;
  /** Workload VM name when known. */
  vm?: string;
}

/** One VPC (subnet) interface on a shared router. */
export interface RouterInterfaceInfo {
  vpc: string;
  /** VPC namespace when attached cross-namespace; omit means the router's. */
  namespace?: string;
  cidr: string;
  gateway: string;
  mac?: string;
  domain?: string;
  dhcpEnabled?: boolean;
  leaseCount?: number;
}

/** Other attachment on the same TransitGateway, with last ICMP probe. */
export interface RouterTransitPeerInfo {
  /** Spec attachment name of the peer. */
  name: string;
  routerNamespace?: string;
  routerName?: string;
  /** Transit IPv4 of the peer (no prefix). */
  address?: string;
  /** ICMP round-trip average in milliseconds. */
  rttMs?: number;
  /** Packet loss percent 0–100. */
  loss?: number;
  reachable?: boolean;
  /** RFC3339 timestamp of the last probe. */
  checkedAt?: string;
}

/** Observed TransitGateway NIC on a router appliance. */
export interface RouterTransitInfo {
  /** TransitGateway object name (cluster-scoped). */
  gateway: string;
  network?: string;
  /** Assigned address/prefix on the transit CIDR (e.g. 10.70.0.1/24). */
  address?: string;
  mac?: string;
  peers?: RouterTransitPeerInfo[];
}

/** One FRR session as reported by the agent. Listen-range (VPC) policy
 *  neighbors expand to one entry per speaker IP. */
export interface RouterBGPNeighborInfo {
  name: string;
  state?: string;
  peerAddress?: string;
  prefixesReceived?: number;
  prefixesAdvertised?: number;
  /** Adj-RIB-Out CIDRs when the agent reports them. */
  advertised?: string[];
  /** Accepted received CIDRs when the agent reports them. */
  received?: string[];
}

/** One learned BGP prefix. */
export interface RouterBGPPrefixInfo {
  cidr: string;
  nextHops?: string[];
  path?: string;
}

/** BGP ToR/PE programmed on the appliance (FRR is an implementation detail). */
export interface RouterBGPInfo {
  /** spec.bgp is set. */
  enabled: boolean;
  asn?: number;
  routerId?: string;
  bfd?: boolean;
  importPrefixes?: string[];
  maxPrefix?: number;
  summary?: string;
  neighbors?: RouterBGPNeighborInfo[];
  prefixes?: RouterBGPPrefixInfo[];
  lastError?: string;
}

/** Tailscale subnet router programmed on the appliance. */
export interface RouterTailscaleInfo {
  /** spec.tailscale is set. */
  enabled: boolean;
  secretName?: string;
  secretKey?: string;
  hostname?: string;
  extraRoutes?: string[];
  advertiseVpcCIDRs?: boolean;
  backendState?: string;
  tailnetIPv4?: string;
  dnsName?: string;
  advertisedRoutes?: string[];
  approvedRoutes?: string[];
  online?: boolean;
  needsApproval?: boolean;
  lastError?: string;
}

/** Optional public Multus external gateway (Phase 2+). */
export interface RouterExternalInfo {
  multusNetwork: string;
  primaryCidr?: string;
  gateway?: string;
  snat?: boolean;
}

/** VPC attached to a router (list/summary). */
export interface RouterVpcRef {
  name: string;
  /** VPC namespace when attached cross-namespace; omit means the router's. */
  namespace?: string;
}

export interface RouterSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** VPC names this router attaches to. */
  vpcNames: string[];
  /** Attached VPCs with namespace (needed for cross-namespace links). */
  vpcs: RouterVpcRef[];
  /** TransitGateway names this router is attached to. */
  transitGateways: string[];
  /** True when an external (public) Multus gateway is configured. */
  hasExternal: boolean;
  /** True when spec.tailscale is set (subnet router). */
  hasTailscale: boolean;
  /** True when spec.bgp is set. */
  hasBGP: boolean;
  agentStatus?: RouterAgentStatus;
  agentHeartbeatAt?: string;
  age: string;
}

export interface RouterDetail extends RouterSummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  policyConfigMap: string;
  interfaces: RouterInterfaceInfo[];
  external?: RouterExternalInfo;
  tailscale?: RouterTailscaleInfo;
  bgp?: RouterBGPInfo;
  transit: RouterTransitInfo[];
  leases: RouterLease[];
  floatingIps: FloatingIpAssociation[];
  /** Port-level DNAT rules (share public IPs; alternative to full FIPs). */
  portForwards: PortForwardAssociation[];
  agentObservedGeneration?: string;
  agentLastError?: string;
  agentAppliedAt?: string;
  agentVersion?: string;
  /** Router appliance VM name (same namespace). */
  vmName: string;
  vmStatus?: string;
  vmReady?: boolean;
  /** True when the policy ConfigMap exists but the appliance VirtualMachine does not. */
  vmMissing?: boolean;
  /**
   * KubeVirt VirtualMachine condition RestartRequired=True (e.g. Multus NIC
   * staged but not live — common with RWO disks / no LiveUpdate migration).
   */
  vmRestartRequired?: boolean;
  /** Message from the RestartRequired condition when present. */
  vmRestartRequiredMessage?: string;
  /** status.conditions from the Router CR. */
  conditions: VmCondition[];
  /** Desired appliance image/size from the Router CR (for rebuild form defaults). */
  appliance?: {
    imageNamespace: string;
    imageName: string;
    diskSize: string;
    storageClass?: string;
    instanceType?: string;
    cpuCores?: number;
    memory?: string;
  };
}

// --- TransitGateway (kmc.ianunruh.com cluster-scoped hub) ---

export interface TransitGatewayAttachmentInfo {
  name: string;
  routerNamespace: string;
  routerName: string;
  /** Assigned or requested transit IPv4 (no prefix). */
  address?: string;
  prefixLength?: number;
  /** Multus NAD name in the router namespace. */
  network?: string;
  /** Advertised CIDRs (VPC CIDRs + spec.prefixes). */
  prefixes: string[];
  ready: boolean;
  message?: string;
}

export interface TransitGatewayQoSPathInfo {
  attachments: string[];
  delay: string;
  jitter?: string;
}

/** spec.bgp on the TransitGateway (eBGP mesh among attachments). */
export interface TransitGatewayBGPInfo {
  enabled: boolean;
  /** Re-advertise Router.spec.bgp.import to other attachments. */
  exportLearned: boolean;
}

/** One attached router as seen from the TransitGateway BGP tab. */
export interface TransitBGPSpeaker {
  attachmentName: string;
  cluster: ClusterId;
  namespace: string;
  name: string;
  address?: string;
  ready: boolean;
  hasBGP: boolean;
  /** Router CR was missing or unreadable. */
  missing?: boolean;
  asn?: number;
  routerId?: string;
  summary?: string;
  lastError?: string;
  /** eBGP sessions toward other attachments on this gateway. */
  neighbors: RouterBGPNeighborInfo[];
  prefixes: RouterBGPPrefixInfo[];
}

export interface TransitGatewaySummary {
  cluster: ClusterId;
  name: string;
  phase: string;
  cidr: string;
  vlan?: number;
  vlanPool?: string;
  /** Default one-way delay from spec.qos (e.g. 50ms). */
  qosDelay?: string;
  /** Optional jitter from spec.qos. */
  qosJitter?: string;
  /** Pairwise delays from spec.qos.paths. */
  qosPaths?: TransitGatewayQoSPathInfo[];
  /** spec.bgp when set. */
  bgp?: TransitGatewayBGPInfo;
  attachmentCount: number;
  readyCount: number;
  /** ISO creation timestamp. */
  age: string;
}

export interface TransitGatewayDetail extends TransitGatewaySummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  /** Pinned VLAN from spec when set. */
  specVlan?: number;
  bridge?: string;
  /** Multus NAD name cloned into attachment namespaces (tgw-<name>). */
  network?: string;
  attachments: TransitGatewayAttachmentInfo[];
  conditions: VmCondition[];
  /** Ready condition message when not ready. */
  message?: string;
}

/**
 * Create a shared router attached to at least one VPC (DHCP/DNS on each).
 * Optional external Multus enables SNAT + floating IPs.
 */
export interface CreateRouterRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** VPC NAD names in the same namespace (v1 create requires ≥1). */
  vpcNames: string[];
  /** Optional public Multus for external gateway (SNAT + floating IPs). */
  externalMultusNetwork?: string;
  sshPublicKey: string;
  instanceType?: string;
  cpuCores?: number;
  memory?: string;
  diskSize: string;
  storageClass?: string;
  image: {
    kind: "pvc";
    namespace: string;
    name: string;
  };
  start?: boolean;
}

export interface SetRouterExternalGatewayRequest {
  cluster: ClusterId;
  namespace: string;
  routerName: string;
  publicMultusNetwork: string;
  sshPublicKey: string;
}

export interface SetRouterTailscaleRequest {
  cluster: ClusterId;
  namespace: string;
  routerName: string;
  secretName: string;
  secretKey: string;
  hostname?: string;
  extraRoutes?: string[];
}

/** Attach a free VPC to an existing router via Multus hotplug (no VM recreate). */
export interface AttachRouterVpcRequest {
  cluster: ClusterId;
  namespace: string;
  routerName: string;
  vpcName: string;
}

/** Detach a VPC from a multi-VPC router via Multus hot-unplug (no VM recreate). */
export interface DetachRouterVpcRequest {
  cluster: ClusterId;
  namespace: string;
  routerName: string;
  vpcName: string;
  /** Drop leases and hold FIPs for this VPC when guests still reference it. */
  force?: boolean;
}

/** Associate a floating public IP to a private VPC address via a router external gateway. */
export interface AssociateFloatingIpRequest {
  cluster: ClusterId;
  namespace: string;
  vpcName: string;
  /** Private target IPv4 (no prefix). Defaults from targetVm IPAM when omitted. */
  privateIpv4?: string;
  /** Target VM name (same namespace); used to resolve private IP when not set. */
  targetVm?: string;
  /** Optional specific public address; otherwise allocate from the public pool. */
  publicIpv4?: string;
}

/**
 * Reserve (hold) a public Multus address for a VPC without mapping a private target.
 * Address leaves the free pool; associate later from held list.
 */
export interface ReserveFloatingIpRequest {
  cluster: ClusterId;
  namespace: string;
  vpcName: string;
  /** Optional specific public address; otherwise allocate from the public pool. */
  publicIpv4?: string;
}

export interface DisassociateFloatingIpRequest {
  cluster: ClusterId;
  namespace: string;
  vpcName: string;
  /** Floating IP id or public address. */
  idOrPublic: string;
}

/** Release a held (or associated) floating IP back to the public pool. */
export interface ReleaseFloatingIpRequest {
  cluster: ClusterId;
  namespace: string;
  vpcName: string;
  /** Floating IP id or public address. */
  idOrPublic: string;
}

/** Create a port forward (publicIP:port → privateIP:port) on a router with external gateway. */
export interface CreatePortForwardRequest {
  cluster: ClusterId;
  namespace: string;
  vpcName: string;
  protocol: PortForwardProtocol;
  publicPort: number;
  privatePort: number;
  /** Private target IPv4 (no prefix). Defaults from targetVm IPAM when omitted. */
  privateIpv4?: string;
  /** Target VM name (same namespace); used to resolve private IP when not set. */
  targetVm?: string;
  /**
   * Public listen address. Empty uses the router external primary IP.
   * May be a held floating IP (or allocate via allocatePublic).
   */
  publicIpv4?: string;
  /** When true and publicIpv4 is empty, allocate a new public IP (held FIP) for this mapping. */
  allocatePublic?: boolean;
}

export interface DeletePortForwardRequest {
  cluster: ClusterId;
  namespace: string;
  vpcName: string;
  /** Port forward id. */
  id: string;
}

/** Row for the top-level floating IP list (and embed on VPC/VM detail). */
export interface FloatingIpSummary {
  cluster: ClusterId;
  namespace: string;
  vpcName: string;
  /**
   * FloatingIP CR object name (DNS-1123; often public address with dots → dashes).
   * Used for detail routes and release/disassociate.
   */
  id: string;
  public: string;
  prefix: number;
  /** Private target when associated; omitted when held. */
  private?: string;
  targetVm?: string;
  state: FloatingIpState;
  /** Shared router that owns this floating IP (policy + appliance). */
  routerName?: string;
  agentStatus?: RouterAgentStatus;
  agentHeartbeatAt?: string;
  policyConfigMap?: string;
}

/** FloatingIP CR detail (overview / events / YAML). */
export interface FloatingIpDetail extends FloatingIpSummary {
  /** Same as `id` — CR metadata.name. */
  name: string;
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  /** creationTimestamp ISO (for age / created display). */
  age: string;
  /** status.phase: Pending, Held, Associated, Error. */
  phase?: string;
  /** True when a Router has projected this mapping into policy. */
  programmed?: boolean;
  observedGeneration?: number;
  poolRef?: { kind: string; name: string };
  conditions: VmCondition[];
}

/** VPC that can accept floating IP associations (router with external gateway). */
export interface FloatingIpEligibleVpc {
  cluster: ClusterId;
  namespace: string;
  name: string;
  cidr?: string;
  routerName?: string;
  publicNetwork?: string;
  agentStatus?: RouterAgentStatus;
  floatingCount: number;
  /** Held public addresses available to re-associate without allocating. */
  heldPublicIps: string[];
  /** Non-router attached VMs with private addresses. */
  targetVms: Array<{
    name: string;
    allocatedIpv4?: string;
  }>;
}

/** Row for the top-level port forward list (and embed on router/VM detail). */
export interface PortForwardSummary {
  cluster: ClusterId;
  namespace: string;
  vpcName: string;
  /** PortForward CR object name. */
  id: string;
  public: string;
  publicPort: number;
  private: string;
  privatePort: number;
  protocol: PortForwardProtocol;
  targetVm?: string;
  routerName?: string;
  agentStatus?: RouterAgentStatus;
  agentHeartbeatAt?: string;
  policyConfigMap?: string;
}

/** PortForward CR detail (overview / events / YAML). */
export interface PortForwardDetail extends PortForwardSummary {
  /** Same as `id` — CR metadata.name. */
  name: string;
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  /** creationTimestamp ISO (for age / created display). */
  age: string;
  /** status.phase: Pending, Ready, Error. */
  phase?: string;
  /** True when a Router has projected this rule into policy. */
  programmed?: boolean;
  observedGeneration?: number;
  conditions: VmCondition[];
}

/**
 * VPC that can accept port forwards (same prereqs as floating IPs:
 * shared router with external gateway).
 */
export interface PortForwardEligibleVpc {
  cluster: ClusterId;
  namespace: string;
  name: string;
  cidr?: string;
  routerName?: string;
  publicNetwork?: string;
  /** Router external primary IPv4 (default public listen address). */
  externalPrimaryIpv4?: string;
  agentStatus?: RouterAgentStatus;
  portForwardCount: number;
  /**
   * Public addresses usable for port forwards: router primary + held FIPs +
   * publics already hosting other port forwards on this router.
   * Full 1:1 associated FIPs are excluded.
   */
  publicIpv4Options: string[];
  /** Non-router attached VMs with private addresses. */
  targetVms: Array<{
    name: string;
    allocatedIpv4?: string;
  }>;
}

export interface CreateVpcRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  description?: string;
  /** When set, enables private IPAM (IPAddress claims) for this VPC */
  cidr?: string;
  gateway?: string;
  dns?: string[];
  /** Prefer a specific VLANPool CR name; default = first pool */
  vlanPoolId?: string;
}

/**
 * Mutable VPC fields (name, namespace, VLAN, bridge are immutable).
 * IPAM: set cidr to enable; omit/empty cidr to disable and clear gateway/dns.
 */
export interface UpdateVpcRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  description?: string;
  cidr?: string;
  gateway?: string;
  dns?: string[];
}

// --- Databases (CloudNativePG Cluster) ---

/**
 * Short status for badges (derived from Ready condition / phase).
 * Raw CNPG phase stays on `phase` for detail.
 */
export type DatabaseStatus =
  "Ready" | "Provisioning" | "NotReady" | "Failed" | "Unknown" | string;

/** Create-form size tiers → fixed CPU/memory/storage (see databases/options.ts). */
export type DatabaseSizePreset = "small" | "medium" | "large";

export interface DatabaseSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** Derived short status for list badges. */
  status: DatabaseStatus;
  /** Raw CNPG `status.phase` (e.g. "Cluster in healthy state"). */
  phase: string;
  instances: number;
  readyInstances: number;
  /** Postgres version from image tag or majorVersion (e.g. `17.5`). */
  postgresVersion?: string;
  imageName?: string;
  storageSize?: string;
  storageClass?: string;
  currentPrimary?: string;
  age: string;
  /** True when stamped with kmc ownership labels. */
  managedByKmc: boolean;
}

/**
 * Connection material from a CNPG-managed Secret (`<cluster>-app` or
 * `<cluster>-superuser`). Passwords are only loaded on detail (not list).
 */
export interface DatabaseRoleCredentials {
  role: "app" | "superuser";
  secretName: string;
  host?: string;
  /** In-cluster FQDN (`host.namespace.svc`) when constructible. */
  hostFqdn?: string;
  port?: string;
  database?: string;
  username?: string;
  password?: string;
  /** Short-host URI from the secret (`uri` key). */
  uri?: string;
  /** FQDN URI from the secret (`fqdn-uri` key). */
  fqdnUri?: string;
  /**
   * Secret missing / unreadable. Credentials fields stay empty so the UI
   * can still show service DNS.
   */
  error?: string;
}

export interface DatabaseDetail extends DatabaseSummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  conditions: VmCondition[];
  /** CNPG write service name (typically `<name>-rw`). */
  writeService?: string;
  /** CNPG read service name (typically `<name>-r`). */
  readService?: string;
  /** Convention `<name>-ro` when multi-instance. */
  readOnlyService?: string;
  targetPrimary?: string;
  enableSuperuserAccess?: boolean;
  /** Bootstrap database name when initdb was used. */
  databaseName?: string;
  /** Bootstrap owner role when initdb was used. */
  owner?: string;
  cpuRequest?: string;
  memoryRequest?: string;
  cpuLimit?: string;
  memoryLimit?: string;
  /** Instance pod names from status.instanceNames. */
  instanceNames?: string[];
  /** Healthy instance names from status.instancesStatus.healthy. */
  healthyInstances?: string[];
  /** Size preset from `kmc.ianunruh.com/size` when present. */
  sizePreset?: DatabaseSizePreset;
  /** Application user credentials (`<name>-app` Secret). */
  appCredentials?: DatabaseRoleCredentials;
  /**
   * Superuser credentials when `enableSuperuserAccess` is true
   * (`<name>-superuser` Secret).
   */
  superuserCredentials?: DatabaseRoleCredentials;
}

export interface CreateDatabaseRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** Size tier (resources + default storage). */
  size: DatabaseSizePreset;
  /** Desired instances: 1 (dev) or 3 (HA). */
  instances: number;
  /** Postgres major version key from the allowlist (e.g. `17`). */
  postgresVersion: string;
  storageClass?: string;
  /** Override storage size from the size preset (e.g. `50Gi`). */
  storageSize?: string;
}

// --- Object Storage (ObjectBucketClaim / Ceph RGW) ---

/**
 * Short status for badges (from OBC `status.phase`).
 * Common values: Bound, Pending, Released, Failed.
 */
export type ObjectBucketStatus =
  "Bound" | "Pending" | "Released" | "Failed" | "Unknown" | string;

export interface ObjectBucketSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** Derived short status for list badges (usually same as phase). */
  status: ObjectBucketStatus;
  /** Raw OBC `status.phase`. */
  phase: string;
  /**
   * Effective bucket name when known: status/spec `bucketName`, else the
   * generate prefix while provisioning.
   */
  bucketName?: string;
  storageClass?: string;
  /** Bound ObjectBucket name (`obc-<ns>-<claim>`). */
  objectBucketName?: string;
  age: string;
  /** True when stamped with kmc ownership labels. */
  managedByKmc: boolean;
}

/**
 * Connection material from the OBC ConfigMap + Secret (same name as claim).
 * Secrets only on detail, not list.
 */
export interface ObjectBucketCredentials {
  secretName: string;
  configMapName: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucketHost?: string;
  bucketPort?: string;
  bucketName?: string;
  bucketRegion?: string;
  bucketSubRegion?: string;
  /** Constructed endpoint (`http(s)://host:port`). */
  endpoint?: string;
  /**
   * ConfigMap/Secret missing or unreadable. Fields stay empty so the UI can
   * still show claim metadata.
   */
  error?: string;
}

export interface ObjectBucketDetail extends ObjectBucketSummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  /** Exact bucket name from spec when set (not generate). */
  requestedBucketName?: string;
  /** generateBucketName prefix from spec when set. */
  generateBucketName?: string;
  credentials?: ObjectBucketCredentials;
}

export interface CreateObjectBucketRequest {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** Object-bucket StorageClass (e.g. ceph-object-hdd). */
  storageClass: string;
  /**
   * Exact S3 bucket name. When omitted, the provisioner generates a unique
   * name from the claim name (`generateBucketName`).
   */
  bucketName?: string;
}

// --- Cluster API (CAPI + CAPK / KubeVirt) ---

/** Derived short status for CAPI Cluster list badges. */
export type KubeClusterStatus =
  | "Ready"
  | "Provisioning"
  | "NotReady"
  | "Paused"
  | "Deleting"
  | "Failed"
  | "Unknown"
  | string;

export interface KubeClusterReplicaCounts {
  desired: number;
  replicas: number;
  ready: number;
  available: number;
  upToDate: number;
}

export interface KubeClusterSummary {
  cluster: ClusterId;
  namespace: string;
  name: string;
  /** Derived short status for list badges. */
  status: KubeClusterStatus;
  /** Raw CAPI `status.phase` (Pending, Provisioning, Provisioned, …). */
  phase: string;
  version?: string;
  controlPlaneReady: boolean;
  infrastructureReady: boolean;
  controlPlane: KubeClusterReplicaCounts;
  workers: KubeClusterReplicaCounts;
  /** `host:port` when a control plane endpoint is set. */
  endpoint?: string;
  paused: boolean;
  age: string;
}

export interface KubeClusterMachine {
  cluster: ClusterId;
  namespace: string;
  name: string;
  role: "control-plane" | "worker";
  /** MachineDeployment name for workers. */
  deploymentName?: string;
  phase: string;
  version?: string;
  ready: boolean;
  nodeName?: string;
  /** Internal IP from Machine / KubevirtMachine status.addresses. */
  internalIp?: string;
  /** KubeVirt VirtualMachine backing this machine (same cluster). */
  vmName?: string;
  vmNamespace?: string;
  vmStatus?: string;
  /** Guest size from the KubevirtMachine VM template, e.g. `2c / 6Gi`. */
  size?: string;
  message?: string;
  age: string;
}

export interface KubeClusterMachineDeployment {
  name: string;
  phase: string;
  version?: string;
  replicas: KubeClusterReplicaCounts;
  age: string;
}

export interface KubeClusterControlPlane {
  kind: string;
  name: string;
  version?: string;
  initialized?: boolean;
  replicas: KubeClusterReplicaCounts;
}

export interface KubeClusterInfrastructure {
  kind: string;
  name: string;
  ready: boolean;
  /** CAPK control plane Service type (ClusterIP / NodePort / LoadBalancer). */
  controlPlaneServiceType?: string;
  /** Hostname annotation on the CAPK control plane Service template. */
  controlPlaneHostname?: string;
  /** CAPK `{cluster}-lb` Service ClusterIP / EXTERNAL-IP when present. */
  loadBalancerIp?: string;
}

export interface KubeClusterNetwork {
  podCidrs: string[];
  serviceCidrs: string[];
  serviceDomain?: string;
  /**
   * Multus networks on the machine VM templates (typically a kmc VPC).
   */
  attachments: Array<{
    name: string;
    namespace: string;
    /** True when this NAD is a kmc-managed VPC in the console. */
    vpc?: boolean;
  }>;
}

export interface KubeClusterDetail extends KubeClusterSummary {
  uid?: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  conditions: VmCondition[];
  clusterClass?: string;
  failureMessage?: string;
  controlPlaneRef?: KubeClusterControlPlane;
  infrastructure?: KubeClusterInfrastructure;
  network?: KubeClusterNetwork;
  machineDeployments: KubeClusterMachineDeployment[];
  machines: KubeClusterMachine[];
}

/** Why live guest-cluster data could not be loaded. */
export type WorkloadClusterConnectErrorKind =
  "forbidden" | "not-found" | "unreachable" | "invalid";

export interface WorkloadClusterConnectError {
  kind: WorkloadClusterConnectErrorKind;
  message: string;
}

/** Live Node from the guest apiserver (joined to a CAPI Machine in the UI). */
export interface WorkloadClusterNode {
  name: string;
  ready: boolean;
  unschedulable: boolean;
  status: string;
  roles: string[];
  kubeletVersion?: string;
  osImage?: string;
  internalIp?: string;
  /** Formatted allocatable / capacity, e.g. `3500m / 4`. */
  cpu?: string;
  /** Formatted allocatable / capacity, e.g. `6.5Gi / 8Gi`. */
  memory?: string;
  podsAllocatable?: string;
  age: string;
  message?: string;
}

export type WorkloadKind = "Deployment" | "StatefulSet" | "DaemonSet" | "Job" | "CronJob";

export interface WorkloadClusterWorkload {
  kind: WorkloadKind;
  namespace: string;
  name: string;
  ready: boolean;
  status: string;
  readyReplicas: number;
  desiredReplicas: number;
  /** Cron expression for CronJobs. */
  schedule?: string;
  age: string;
  message?: string;
}

export interface WorkloadPodPhaseCounts {
  running: number;
  pending: number;
  succeeded: number;
  failed: number;
  unknown: number;
  total: number;
}

export interface WorkloadProblemPod {
  namespace: string;
  name: string;
  phase: string;
  nodeName?: string;
  reason?: string;
  message?: string;
  age: string;
}

export interface WorkloadClusterNodesResult {
  error?: WorkloadClusterConnectError;
  server?: string;
  version?: string;
  nodes: WorkloadClusterNode[];
}

export interface WorkloadClusterWorkloadsResult {
  error?: WorkloadClusterConnectError;
  server?: string;
  version?: string;
  workloads: WorkloadClusterWorkload[];
  pods: WorkloadPodPhaseCounts;
  problemPods: WorkloadProblemPod[];
}

// --- Network topology (VPCs / Multus NADs ↔ VMs) ---

export type TopologyNetworkKind =
  "vpc" | "multus" | "pod" | "httproute" | "loadbalancer" | "transitgateway";

export interface TopologyNetworkNode {
  /**
   * Stable id: `cluster/namespace/name`, `…/__pod__`, `…/__httproute__`,
   * `…/__loadbalancer__`, or `cluster/__tgw__/name` (cluster-scoped TGW hub).
   * Distinct from VM ids (`vm:cluster/namespace/name`).
   */
  id: string;
  kind: TopologyNetworkKind;
  cluster: ClusterId;
  /**
   * Tenant namespace. Empty for cluster-scoped TransitGateway hubs
   * (`kind === "transitgateway"`).
   */
  namespace: string;
  name: string;
  vlan?: number;
  cidr?: string;
  /** True when a Multus NAD was found for this node (false for orphaned refs). */
  exists?: boolean;
}

export interface TopologyVmNode {
  /** Stable id: `vm:cluster/namespace/name` (prefixed to avoid NAD collisions). */
  id: string;
  cluster: ClusterId;
  namespace: string;
  name: string;
  status: string;
  ready: boolean;
  /** Public floating IPs associated with this VM (from router policy). */
  floatingIpv4?: string[];
  /** HTTPRoute hostnames bound to this VM (kmc-managed HTTPRoute via pod network). */
  httpRouteHosts?: string[];
  /** LoadBalancer VIPs / names exposing this VM on the pod network. */
  loadBalancerAddresses?: string[];
}

export interface TopologyEdge {
  id: string;
  networkId: string;
  vmId: string;
  /** Interface name on the VM template (e.g. default, net1). */
  interfaceName?: string;
  /**
   * `attachment` (default): Multus/pod NIC on the VM.
   * `floating`: 1:1 public→private DNAT via a router external gateway.
   * `httproute`: HTTP(S) exposure via HTTPRoute on the pod network.
   * `loadbalancer`: L4 Service type LoadBalancer on the pod network.
   */
  role?: "attachment" | "floating" | "portforward" | "httproute" | "loadbalancer";
  /** Optional display label (e.g. floating public address, HTTPRoute host, VIP). */
  label?: string;
}

export interface NetworkTopology {
  networks: TopologyNetworkNode[];
  vms: TopologyVmNode[];
  edges: TopologyEdge[];
}
