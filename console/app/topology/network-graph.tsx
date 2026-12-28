import { Badge, Box, Group, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import {
  httpRoutesListPath,
  loadBalancersListPath,
  transitGatewayPath,
  vpcPath,
  vmPath,
} from "~/lib/format";
import type { TopologyEdge, TopologyNetworkNode, TopologyVmNode } from "~/lib/types";

const NODE_W = 220;
const NODE_H = 52;
const ROW_GAP = 16;
const COL_GAP = 220;
const PAD_X = 24;
const PAD_Y = 28;
const HEADER_H = 22;

/** Right-column kinds (pod NIC + HTTPRoute + LoadBalancer exposure). */
const RIGHT_COL_KINDS = new Set<TopologyNetworkNode["kind"]>([
  "pod",
  "httproute",
  "loadbalancer",
]);

const KIND_COLORS: Record<TopologyNetworkNode["kind"], string> = {
  vpc: "var(--mantine-color-teal-text)",
  transitgateway: "var(--mantine-color-pink-text)",
  multus: "var(--mantine-color-blue-text)",
  pod: "var(--mantine-color-dimmed)",
  httproute: "var(--mantine-color-grape-text)",
  loadbalancer: "var(--mantine-color-cyan-text)",
};

const KIND_LABELS: Record<TopologyNetworkNode["kind"], string> = {
  vpc: "VPC",
  transitgateway: "Transit Gateway",
  multus: "Multus",
  pod: "Pod",
  httproute: "HTTP Route",
  loadbalancer: "Load Balancer",
};

/** Floating IP (public Multus → private target) edges. */
const FLOATING_EDGE_COLOR = "var(--mantine-color-yellow-text)";
/** Port forward edges (public Multus:port → private). */
const PORTFORWARD_EDGE_COLOR = "var(--mantine-color-orange-text)";
/** HTTPRoute (pod network → VM) edges. */
const HTTP_ROUTE_EDGE_COLOR = "var(--mantine-color-grape-text)";
/** LoadBalancer VIP edges. */
const LOADBALANCER_EDGE_COLOR = "var(--mantine-color-cyan-text)";

const RIGHT_KIND_ORDER: Record<string, number> = {
  pod: 0,
  httproute: 1,
  loadbalancer: 2,
};

const STATUS_STROKE: Record<string, string> = {
  Running: "var(--mantine-color-teal-text)",
  Starting: "var(--mantine-color-yellow-text)",
  Provisioning: "var(--mantine-color-yellow-text)",
  WaitingForVolumeBinding: "var(--mantine-color-yellow-text)",
  Migrating: "var(--mantine-color-cyan-text)",
  Paused: "var(--mantine-color-grape-text)",
  Stopping: "var(--mantine-color-orange-text)",
  Terminating: "var(--mantine-color-orange-text)",
  Stopped: "var(--mantine-color-dimmed)",
  Error: "var(--mantine-color-red-text)",
  CrashLoopBackOff: "var(--mantine-color-red-text)",
};

type LayoutNode = {
  id: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
};

function layoutColumn(ids: string[], x: number, startY: number): Map<string, LayoutNode> {
  const map = new Map<string, LayoutNode>();
  ids.forEach((id, i) => {
    const y = startY + i * (NODE_H + ROW_GAP);
    map.set(id, {
      id,
      x,
      y,
      cx: x + NODE_W / 2,
      cy: y + NODE_H / 2,
    });
  });
  return map;
}

function edgePath(
  from: LayoutNode,
  to: LayoutNode,
  fromRight: boolean,
  /** Vertical bias on control points so parallel edges (e.g. attach + HTTPRoute) fan apart. */
  curveBias = 0,
): string {
  const x1 = fromRight ? from.x + NODE_W : from.x;
  const y1 = from.cy;
  const x2 = fromRight ? to.x : to.x + NODE_W;
  const y2 = to.cy;
  const mid = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${mid} ${y1 + curveBias}, ${mid} ${y2 + curveBias}, ${x2} ${y2}`;
}

function networkHref(n: TopologyNetworkNode): string | null {
  if (n.kind === "pod") return null;
  if (n.kind === "httproute") {
    return httpRoutesListPath({
      cluster: n.cluster,
      namespace: n.namespace,
    });
  }
  if (n.kind === "loadbalancer") {
    return loadBalancersListPath({
      cluster: n.cluster,
      namespace: n.namespace,
    });
  }
  if (n.kind === "transitgateway" && n.exists !== false) {
    return transitGatewayPath({ cluster: n.cluster, name: n.name });
  }
  if (n.kind === "vpc" && n.exists !== false) {
    return vpcPath(n);
  }
  return null;
}

function networkSubtitle(n: TopologyNetworkNode): string {
  const bits: string[] = [];
  if (n.vlan != null) bits.push(`vlan ${n.vlan}`);
  if (n.cidr) bits.push(n.cidr);
  if (n.exists === false) bits.push("missing NAD");
  if (bits.length === 0) {
    if (n.kind === "pod") return "default cluster network";
    if (n.kind === "httproute") return "HTTP(S) exposure";
    if (n.kind === "loadbalancer") return "L4 LoadBalancer VIP";
    if (n.kind === "transitgateway") return "cluster-scoped transit fabric";
    if (n.kind === "multus") return "NetworkAttachmentDefinition";
    return "VPC";
  }
  return bits.join(" · ");
}

export function NetworkGraph({
  networks,
  vms,
  edges,
}: {
  networks: TopologyNetworkNode[];
  vms: TopologyVmNode[];
  edges: TopologyEdge[];
}) {
  const navigate = useNavigate();
  const [hoverId, setHoverId] = useState<string | null>(null);

  const related = useMemo(() => {
    if (!hoverId) return null;
    const networkIds = new Set<string>();
    const vmIds = new Set<string>();
    const edgeIds = new Set<string>();
    for (const e of edges) {
      if (e.networkId === hoverId) {
        edgeIds.add(e.id);
        networkIds.add(e.networkId);
        vmIds.add(e.vmId);
      } else if (e.vmId === hoverId) {
        edgeIds.add(e.id);
        vmIds.add(e.vmId);
        networkIds.add(e.networkId);
      }
    }
    // Hovered node with no edges still stays undimmed.
    if (networkIds.size === 0 && vmIds.size === 0) {
      networkIds.add(hoverId);
      vmIds.add(hoverId);
    }
    return { networkIds, vmIds, edgeIds };
  }, [hoverId, edges]);

  const layout = useMemo(() => {
    // Three columns: networks (left) · VMs (middle) · pod network (right).
    // Right column: pod → HTTP route → load balancer; edges leave the right of each VM.
    // Empty columns collapse so the graph doesn't reserve blank space.
    const leftNets = networks.filter((n) => !RIGHT_COL_KINDS.has(n.kind));
    const rightNets = networks.filter((n) => RIGHT_COL_KINDS.has(n.kind));
    rightNets.sort((a, b) => {
      const ao = RIGHT_KIND_ORDER[a.kind] ?? 9;
      const bo = RIGHT_KIND_ORDER[b.kind] ?? 9;
      if (ao !== bo) return ao - bo;
      return a.name.localeCompare(b.name);
    });
    const leftIds = leftNets.map((n) => n.id);
    const rightIds = rightNets.map((n) => n.id);
    const vmIds = vms.map((v) => v.id);

    const hasLeftCol = leftIds.length > 0;
    const hasVmCol = vmIds.length > 0;
    const hasRightCol = rightIds.length > 0;

    let nextX = PAD_X;
    const leftX = nextX;
    if (hasLeftCol) nextX += NODE_W + COL_GAP;
    const midX = nextX;
    if (hasVmCol) nextX += NODE_W + COL_GAP;
    // Keep a gap between left nets and right column even when VMs are absent
    else if (hasLeftCol && hasRightCol) nextX += NODE_W + COL_GAP;
    const rightX = nextX;

    const startY = PAD_Y + HEADER_H;

    const netLayout = layoutColumn(leftIds, leftX, startY);
    const rightLayout = layoutColumn(rightIds, rightX, startY);
    // Merge right-column positions into netLayout so edge lookup stays simple
    for (const [id, pos] of rightLayout) netLayout.set(id, pos);
    const vmLayout = layoutColumn(vmIds, midX, startY);

    const rows = Math.max(leftIds.length, vmIds.length, rightIds.length, 1);
    const rightmostX = hasRightCol ? rightX : hasVmCol ? midX : leftX;
    const width = rightmostX + NODE_W + PAD_X;
    const height = startY + rows * (NODE_H + ROW_GAP) - ROW_GAP + PAD_Y;
    return {
      netLayout,
      vmLayout,
      width,
      height,
      leftX,
      midX,
      rightX,
      hasLeftCol,
      hasVmCol,
      hasRightCol,
    };
  }, [networks, vms]);

  const networkById = useMemo(
    () => new Map(networks.map((n) => [n.id, n] as const)),
    [networks],
  );
  const vmById = useMemo(() => new Map(vms.map((v) => [v.id, v] as const)), [vms]);

  if (networks.length === 0 && vms.length === 0) {
    return (
      <Box py="xl" ta="center">
        <Text size="sm" c="dimmed">
          No networks or VMs in this scope. Select a cluster and namespace, or create a
          VPC / launch a VM.
        </Text>
      </Box>
    );
  }

  const dimmedNetwork = (id: string) =>
    related != null && !related.networkIds.has(id) ? 0.22 : 1;
  const dimmedVm = (id: string) => (related != null && !related.vmIds.has(id) ? 0.22 : 1);
  const edgeOpacity = (id: string) => {
    if (!related) return 0.8;
    return related.edgeIds.has(id) ? 0.95 : 0.08;
  };

  return (
    <Stack gap="sm">
      <Group gap="md" wrap="wrap">
        <Text size="xs" c="dimmed" tt="uppercase" style={{ letterSpacing: "0.06em" }}>
          Legend
        </Text>
        {(Object.keys(KIND_COLORS) as TopologyNetworkNode["kind"][]).map((kind) => (
          <Group key={kind} gap={6}>
            <Box
              w={10}
              h={10}
              style={{
                borderRadius: 2,
                background: KIND_COLORS[kind],
              }}
            />
            <Text size="xs" c="dimmed">
              {KIND_LABELS[kind]}
            </Text>
          </Group>
        ))}
        <Group gap={6}>
          <Box
            w={16}
            h={0}
            style={{
              borderTop: `2px dashed ${FLOATING_EDGE_COLOR}`,
            }}
          />
          <Text size="xs" c="dimmed">
            Floating IP
          </Text>
        </Group>
        <Group gap={6}>
          <Box
            w={16}
            h={0}
            style={{
              borderTop: `2px dashed ${PORTFORWARD_EDGE_COLOR}`,
            }}
          />
          <Text size="xs" c="dimmed">
            Port forward
          </Text>
        </Group>
        <Group gap={6}>
          <Box
            w={16}
            h={0}
            style={{
              borderTop: `2px dashed ${HTTP_ROUTE_EDGE_COLOR}`,
            }}
          />
          <Text size="xs" c="dimmed">
            HTTP Route
          </Text>
        </Group>
        <Group gap={6}>
          <Box
            w={16}
            h={0}
            style={{
              borderTop: `2px dashed ${LOADBALANCER_EDGE_COLOR}`,
            }}
          />
          <Text size="xs" c="dimmed">
            Load balancer
          </Text>
        </Group>
        <Text size="xs" c="dimmed">
          · VM stroke = status
        </Text>
      </Group>

      <Box
        style={{
          overflow: "auto",
          maxWidth: "100%",
          borderRadius: "var(--mantine-radius-md)",
          border: "1px solid var(--kmc-border)",
          background: "var(--kmc-bg)",
        }}
      >
        <svg
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label="Network topology graph"
          style={{ display: "block", minWidth: layout.width }}
        >
          {layout.hasLeftCol ? (
            <text
              x={layout.leftX}
              y={PAD_Y}
              fill="var(--mantine-color-dimmed)"
              fontSize={11}
              fontFamily="inherit"
              letterSpacing="0.06em"
            >
              NETWORKS
            </text>
          ) : null}
          {layout.hasVmCol ? (
            <text
              x={layout.midX}
              y={PAD_Y}
              fill="var(--mantine-color-dimmed)"
              fontSize={11}
              fontFamily="inherit"
              letterSpacing="0.06em"
            >
              VIRTUAL MACHINES
            </text>
          ) : null}
          {layout.hasRightCol ? (
            <text
              x={layout.rightX}
              y={PAD_Y}
              fill="var(--mantine-color-dimmed)"
              fontSize={11}
              fontFamily="inherit"
              letterSpacing="0.06em"
            >
              POD NETWORK
            </text>
          ) : null}

          {edges.map((e) => {
            const netPos = layout.netLayout.get(e.networkId);
            const vmPos = layout.vmLayout.get(e.vmId);
            if (!netPos || !vmPos) return null;
            const net = networkById.get(e.networkId);
            const isFloating = e.role === "floating";
            const isPortForward = e.role === "portforward";
            const isHttpRoute = e.role === "httproute";
            const isLoadBalancer = e.role === "loadbalancer";
            const fromRightCol = net != null && RIGHT_COL_KINDS.has(net.kind);
            // Fan FIP / PF / HTTPRoute / LB so they don't sit on attachment edges.
            const curveBias = isFloating
              ? -22
              : isPortForward
                ? -36
                : isHttpRoute
                  ? 22
                  : isLoadBalancer
                    ? 40
                    : 0;
            // Left nets → into VM left; right-column nodes leave the VM right edge.
            const d = fromRightCol
              ? edgePath(vmPos, netPos, true, curveBias)
              : edgePath(netPos, vmPos, true, curveBias);
            const stroke = isFloating
              ? FLOATING_EDGE_COLOR
              : isPortForward
                ? PORTFORWARD_EDGE_COLOR
                : isHttpRoute
                  ? HTTP_ROUTE_EDGE_COLOR
                  : isLoadBalancer
                    ? LOADBALANCER_EDGE_COLOR
                    : net
                      ? KIND_COLORS[net.kind]
                      : "var(--mantine-color-dimmed)";
            return (
              <path
                key={e.id}
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={related?.edgeIds.has(e.id) ? 2.25 : 1.5}
                strokeDasharray={
                  isFloating || isPortForward || isHttpRoute || isLoadBalancer
                    ? "5 4"
                    : undefined
                }
                opacity={edgeOpacity(e.id)}
                style={{ transition: "opacity 120ms ease, stroke-width 120ms ease" }}
              >
                {e.label ? <title>{e.label}</title> : null}
              </path>
            );
          })}

          {networks.map((n) => {
            const pos = layout.netLayout.get(n.id);
            if (!pos) return null;
            const href = networkHref(n);
            const color = KIND_COLORS[n.kind];
            const opacity = dimmedNetwork(n.id);
            return (
              <g
                key={n.id}
                opacity={opacity}
                style={{
                  transition: "opacity 120ms ease",
                  cursor: href ? "pointer" : "default",
                }}
                onMouseEnter={() => setHoverId(n.id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => {
                  if (href) void navigate(href);
                }}
                role={href ? "link" : undefined}
                tabIndex={href ? 0 : undefined}
                onKeyDown={(ev) => {
                  if (!href) return;
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    void navigate(href);
                  }
                }}
              >
                <title>
                  {[
                    n.name,
                    n.kind === "transitgateway" ? "cluster-scoped" : n.namespace,
                    n.cluster,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </title>
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={NODE_W}
                  height={NODE_H}
                  rx={6}
                  fill="var(--kmc-panel)"
                  stroke={color}
                  strokeWidth={hoverId === n.id ? 2 : 1.25}
                  strokeDasharray={n.exists === false ? "4 3" : undefined}
                />
                <rect x={pos.x} y={pos.y} width={4} height={NODE_H} rx={2} fill={color} />
                <text
                  x={pos.x + 14}
                  y={pos.y + 20}
                  fill="var(--mantine-color-text)"
                  fontSize={12}
                  fontFamily="inherit"
                  fontWeight={600}
                >
                  {truncate(n.name, 26)}
                </text>
                <text
                  x={pos.x + 14}
                  y={pos.y + 38}
                  fill="var(--mantine-color-dimmed)"
                  fontSize={10}
                  fontFamily="inherit"
                >
                  {truncate(networkSubtitle(n), 30)}
                </text>
              </g>
            );
          })}

          {vms.map((v) => {
            const pos = layout.vmLayout.get(v.id);
            if (!pos) return null;
            const stroke = STATUS_STROKE[v.status] ?? "var(--mantine-color-dimmed)";
            const opacity = dimmedVm(v.id);
            const href = vmPath(v);
            return (
              <g
                key={v.id}
                opacity={opacity}
                style={{ transition: "opacity 120ms ease", cursor: "pointer" }}
                onMouseEnter={() => setHoverId(v.id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => navigate(href)}
                role="link"
                tabIndex={0}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    void navigate(href);
                  }
                }}
              >
                <title>{`${v.name} · ${v.status} · ${v.namespace}/${v.cluster}`}</title>
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={NODE_W}
                  height={NODE_H}
                  rx={6}
                  fill="var(--kmc-panel)"
                  stroke={stroke}
                  strokeWidth={hoverId === v.id ? 2 : 1.25}
                />
                <circle
                  cx={pos.x + 14}
                  cy={pos.y + NODE_H / 2}
                  r={4}
                  fill={v.ready ? "var(--mantine-color-teal-text)" : stroke}
                />
                <text
                  x={pos.x + 26}
                  y={pos.y + 20}
                  fill="var(--mantine-color-text)"
                  fontSize={12}
                  fontFamily="inherit"
                  fontWeight={600}
                >
                  {truncate(v.name, 24)}
                </text>
                <text
                  x={pos.x + 26}
                  y={pos.y + 38}
                  fill={
                    v.floatingIpv4?.length
                      ? FLOATING_EDGE_COLOR
                      : v.httpRouteHosts?.length
                        ? HTTP_ROUTE_EDGE_COLOR
                        : v.loadBalancerAddresses?.length
                          ? LOADBALANCER_EDGE_COLOR
                          : "var(--mantine-color-dimmed)"
                  }
                  fontSize={10}
                  fontFamily="inherit"
                >
                  {v.floatingIpv4?.length
                    ? truncate(`${v.status} · ${v.floatingIpv4.join(", ")}`, 28)
                    : v.httpRouteHosts?.length
                      ? truncate(`${v.status} · ${v.httpRouteHosts.join(", ")}`, 28)
                      : v.loadBalancerAddresses?.length
                        ? truncate(
                            `${v.status} · ${v.loadBalancerAddresses.join(", ")}`,
                            28,
                          )
                        : v.status}
                </text>
              </g>
            );
          })}
        </svg>
      </Box>

      {hoverId && (
        <HoverSummary
          hoverId={hoverId}
          networkById={networkById}
          vmById={vmById}
          edges={edges}
        />
      )}
    </Stack>
  );
}

function HoverSummary({
  hoverId,
  networkById,
  vmById,
  edges,
}: {
  hoverId: string;
  networkById: Map<string, TopologyNetworkNode>;
  vmById: Map<string, TopologyVmNode>;
  edges: TopologyEdge[];
}) {
  const net = networkById.get(hoverId);
  const vm = vmById.get(hoverId);

  if (net) {
    const attachEdges = edges.filter(
      (e) => e.networkId === hoverId && (e.role == null || e.role === "attachment"),
    );
    const floatEdges = edges.filter(
      (e) => e.networkId === hoverId && e.role === "floating",
    );
    const httpRouteEdges = edges.filter(
      (e) => e.networkId === hoverId && e.role === "httproute",
    );
    const lbEdges = edges.filter(
      (e) => e.networkId === hoverId && e.role === "loadbalancer",
    );
    const attached = attachEdges.map((e) => vmById.get(e.vmId)?.name).filter(Boolean);
    const floatLabels = floatEdges
      .map((e) => e.label ?? vmById.get(e.vmId)?.name)
      .filter(Boolean);
    const httpRouteLabels = httpRouteEdges
      .map((e) => e.label ?? vmById.get(e.vmId)?.name)
      .filter(Boolean);
    const lbLabels = lbEdges
      .map((e) => e.label ?? vmById.get(e.vmId)?.name)
      .filter(Boolean);
    const exposureVmNames = [
      ...new Set(
        [...httpRouteEdges, ...lbEdges]
          .map((e) => vmById.get(e.vmId)?.name)
          .filter(Boolean) as string[],
      ),
    ];
    const isExposure = net.kind === "httproute" || net.kind === "loadbalancer";
    return (
      <Group gap="xs" wrap="wrap">
        <Badge
          size="sm"
          variant="light"
          color={
            net.kind === "vpc"
              ? "teal"
              : net.kind === "transitgateway"
                ? "pink"
                : net.kind === "pod"
                  ? "gray"
                  : net.kind === "httproute"
                    ? "grape"
                    : net.kind === "loadbalancer"
                      ? "cyan"
                      : "blue"
          }
        >
          {KIND_LABELS[net.kind]}
        </Badge>
        <Text size="sm" fw={600}>
          {net.name}
        </Text>
        <Text size="xs" c="dimmed">
          {net.kind === "transitgateway"
            ? `cluster-scoped · ${net.cluster}`
            : `${net.namespace} · ${net.cluster}`}
        </Text>
        {isExposure ? (
          <Text size="xs" c="dimmed">
            → {exposureVmNames.length} VM
            {exposureVmNames.length === 1 ? "" : "s"}
            {exposureVmNames.length > 0
              ? `: ${exposureVmNames.slice(0, 8).join(", ")}`
              : ""}
            {exposureVmNames.length > 8 ? "…" : ""}
          </Text>
        ) : net.kind === "transitgateway" ? (
          <Text size="xs" c="dimmed">
            → {attached.length} attachment
            {attached.length === 1 ? "" : "s"}
            {attached.length > 0 ? `: ${attached.slice(0, 8).join(", ")}` : ""}
            {attached.length > 8 ? "…" : ""}
          </Text>
        ) : (
          <Text size="xs" c="dimmed">
            → {attached.length} VM{attached.length === 1 ? "" : "s"}
            {attached.length > 0 ? `: ${attached.slice(0, 8).join(", ")}` : ""}
            {attached.length > 8 ? "…" : ""}
          </Text>
        )}
        {floatLabels.length > 0 ? (
          <Text size="xs" c="yellow">
            FIP → {floatLabels.slice(0, 6).join(", ")}
            {floatLabels.length > 6 ? "…" : ""}
          </Text>
        ) : null}
        {net.kind !== "httproute" && httpRouteLabels.length > 0 ? (
          <Text size="xs" c="grape">
            HTTP Route → {httpRouteLabels.slice(0, 6).join(", ")}
            {httpRouteLabels.length > 6 ? "…" : ""}
          </Text>
        ) : null}
        {net.kind === "httproute" && httpRouteLabels.length > 0 ? (
          <Text size="xs" c="grape">
            {httpRouteLabels.slice(0, 6).join(", ")}
            {httpRouteLabels.length > 6 ? "…" : ""}
          </Text>
        ) : null}
        {net.kind !== "loadbalancer" && lbLabels.length > 0 ? (
          <Text size="xs" c="cyan">
            LB → {lbLabels.slice(0, 6).join(", ")}
            {lbLabels.length > 6 ? "…" : ""}
          </Text>
        ) : null}
        {net.kind === "loadbalancer" && lbLabels.length > 0 ? (
          <Text size="xs" c="cyan">
            {lbLabels.slice(0, 6).join(", ")}
            {lbLabels.length > 6 ? "…" : ""}
          </Text>
        ) : null}
      </Group>
    );
  }

  if (vm) {
    const attachEdges = edges.filter(
      (e) => e.vmId === hoverId && (e.role == null || e.role === "attachment"),
    );
    const floatEdges = edges.filter((e) => e.vmId === hoverId && e.role === "floating");
    const httpRouteEdges = edges.filter(
      (e) => e.vmId === hoverId && e.role === "httproute",
    );
    const lbEdges = edges.filter((e) => e.vmId === hoverId && e.role === "loadbalancer");
    const nets = attachEdges
      .map((e) => networkById.get(e.networkId)?.name)
      .filter(Boolean);
    const floats = vm.floatingIpv4?.length
      ? vm.floatingIpv4
      : floatEdges.map((e) => e.label).filter(Boolean);
    const httpRouteHosts = vm.httpRouteHosts?.length
      ? vm.httpRouteHosts
      : httpRouteEdges.map((e) => e.label).filter(Boolean);
    const lbAddrs = vm.loadBalancerAddresses?.length
      ? vm.loadBalancerAddresses
      : lbEdges.map((e) => e.label).filter(Boolean);
    return (
      <Group gap="xs" wrap="wrap">
        <Badge size="sm" variant="light" color={vm.ready ? "teal" : "gray"}>
          VM
        </Badge>
        <Text size="sm" fw={600}>
          {vm.name}
        </Text>
        <Text size="xs" c="dimmed">
          {vm.status} · {vm.namespace} · {vm.cluster}
        </Text>
        <Text size="xs" c="dimmed">
          {nets.length} network{nets.length === 1 ? "" : "s"}
          {nets.length > 0 ? `: ${nets.join(", ")}` : ""}
        </Text>
        {floats.length > 0 ? (
          <Text size="xs" c="yellow">
            FIP {floats.join(", ")}
          </Text>
        ) : null}
        {httpRouteHosts.length > 0 ? (
          <Text size="xs" c="grape">
            HTTP Route {httpRouteHosts.join(", ")}
          </Text>
        ) : null}
        {lbAddrs.length > 0 ? (
          <Text size="xs" c="cyan">
            LB {lbAddrs.join(", ")}
          </Text>
        ) : null}
      </Group>
    );
  }

  return null;
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}
