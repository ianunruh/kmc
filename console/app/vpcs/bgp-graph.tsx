import { Badge, Box, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";
import { CopyableValue, StatusBadge } from "~/ui";
import type { RouterBGPNeighborInfo, RouterBGPPrefixInfo } from "~/lib/types";

const LOCAL_ID = "__local__";
const NODE_W = 200;
const NODE_H = 56;
const CENTER_W = 228;
const CENTER_H = 64;
const ROW_GAP = 16;
const COL_GAP = 180;
const PAD_X = 24;
const PAD_Y = 28;
const HEADER_H = 22;

const COLOR_ROUTER = "var(--mantine-color-cyan-text)";
const COLOR_VPC = "var(--mantine-color-teal-text)";
const COLOR_TGW = "var(--mantine-color-pink-text)";
const COLOR_PEER = "var(--mantine-color-blue-text)";

const STATE_STROKE: Record<string, string> = {
  Established: "var(--mantine-color-teal-text)",
  Active: "var(--mantine-color-yellow-text)",
  Connect: "var(--mantine-color-yellow-text)",
  OpenSent: "var(--mantine-color-yellow-text)",
  OpenConfirm: "var(--mantine-color-yellow-text)",
  Idle: "var(--mantine-color-dimmed)",
};

type LayoutNode = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
};

function neighborKind(name: string): "vpc" | "tgw" | "peer" {
  if (name.startsWith("vpc:")) return "vpc";
  if (name.startsWith("tgw:")) return "tgw";
  return "peer";
}

function neighborKindColor(kind: "vpc" | "tgw" | "peer"): string {
  if (kind === "vpc") return COLOR_VPC;
  if (kind === "tgw") return COLOR_TGW;
  return COLOR_PEER;
}

function neighborKindLabel(kind: "vpc" | "tgw" | "peer"): string {
  if (kind === "vpc") return "VPC guest";
  if (kind === "tgw") return "Transit peer";
  return "Peer";
}

function neighborLabel(name: string): string {
  const rest = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
  const slash = rest.lastIndexOf("/");
  if (slash >= 0) return rest.slice(slash + 1) || rest;
  return rest || name;
}

/** Unique graph id: policy name plus peer IP when listen-range expands. */
function sessionId(n: RouterBGPNeighborInfo): string {
  return n.peerAddress ? `${n.name}@${n.peerAddress}` : n.name;
}

function nodeTitle(n: RouterBGPNeighborInfo): string {
  if (neighborKind(n.name) === "vpc" && n.peerAddress) return n.peerAddress;
  return neighborLabel(n.name);
}

function nodeSubtitle(n: RouterBGPNeighborInfo): string {
  const { adv, rcv } = pfxCounts(n);
  const counts = `${rcv}↓ ${adv}↑`;
  if (neighborKind(n.name) === "vpc" && n.peerAddress) {
    return `${neighborLabel(n.name)} · ${counts}`;
  }
  return `${n.peerAddress || "no peer"} · ${counts}`;
}

function layoutColumn(
  ids: string[],
  x: number,
  startY: number,
  w: number,
  h: number,
): Map<string, LayoutNode> {
  const map = new Map<string, LayoutNode>();
  ids.forEach((id, i) => {
    const y = startY + i * (h + ROW_GAP);
    map.set(id, {
      id,
      x,
      y,
      w,
      h,
      cx: x + w / 2,
      cy: y + h / 2,
    });
  });
  return map;
}

function edgePath(from: LayoutNode, to: LayoutNode, fromRight: boolean): string {
  const x1 = fromRight ? from.x + from.w : from.x;
  const y1 = from.cy;
  const x2 = fromRight ? to.x : to.x + to.w;
  const y2 = to.cy;
  const mid = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function pfxCounts(n: RouterBGPNeighborInfo): { adv: number; rcv: number } {
  const rcv = n.prefixesReceived ?? (n.received != null ? n.received.length : 0);
  const adv = n.prefixesAdvertised ?? (n.advertised != null ? n.advertised.length : 0);
  return { adv, rcv };
}

function receivedCidrs(
  n: RouterBGPNeighborInfo,
  locRIB: RouterBGPPrefixInfo[],
): string[] {
  if (n.received != null && n.received.length > 0) return n.received;
  if (n.received != null && (n.prefixesReceived ?? 0) === 0) return [];
  const addr = n.peerAddress?.trim();
  if (!addr) return n.received ?? [];
  return locRIB.filter((p) => (p.nextHops ?? []).includes(addr)).map((p) => p.cidr);
}

function advertisedCidrs(n: RouterBGPNeighborInfo): {
  cidrs: string[];
  reported: boolean;
} {
  if (n.advertised != null) return { cidrs: n.advertised, reported: true };
  return { cidrs: [], reported: false };
}

export function BGPNeighborGraph({
  routerName,
  asn,
  routerId,
  neighbors,
  prefixes,
}: {
  routerName: string;
  asn?: number;
  routerId?: string;
  neighbors: RouterBGPNeighborInfo[];
  prefixes: RouterBGPPrefixInfo[];
}) {
  const [selectedId, setSelectedId] = useState(LOCAL_ID);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const vpcNeighbors = useMemo(
    () =>
      neighbors
        .filter((n) => neighborKind(n.name) === "vpc")
        .slice()
        .sort((a, b) => sessionId(a).localeCompare(sessionId(b))),
    [neighbors],
  );
  const tgwNeighbors = useMemo(
    () =>
      neighbors
        .filter((n) => neighborKind(n.name) !== "vpc")
        .slice()
        .sort((a, b) => sessionId(a).localeCompare(sessionId(b))),
    [neighbors],
  );

  const neighborById = useMemo(
    () => new Map(neighbors.map((n) => [sessionId(n), n] as const)),
    [neighbors],
  );
  const prefixByCidr = useMemo(
    () => new Map(prefixes.map((p) => [p.cidr, p] as const)),
    [prefixes],
  );

  const layout = useMemo(() => {
    const leftIds = vpcNeighbors.map(sessionId);
    const rightIds = tgwNeighbors.map(sessionId);
    const hasLeft = leftIds.length > 0;
    const hasRight = rightIds.length > 0;
    const startY = PAD_Y + HEADER_H;

    let nextX = PAD_X;
    const leftX = nextX;
    if (hasLeft) nextX += NODE_W + COL_GAP;
    const midX = nextX;
    nextX += CENTER_W;
    if (hasRight) nextX += COL_GAP;
    const rightX = nextX;

    const leftRows = Math.max(leftIds.length, 1);
    const rightRows = Math.max(rightIds.length, 1);
    const rows = Math.max(leftRows, rightRows, 1);
    const colHeight = rows * (NODE_H + ROW_GAP) - ROW_GAP;
    const centerY = startY + Math.max(0, (colHeight - CENTER_H) / 2);

    const nodes = new Map<string, LayoutNode>();
    for (const [id, pos] of layoutColumn(leftIds, leftX, startY, NODE_W, NODE_H)) {
      nodes.set(id, pos);
    }
    for (const [id, pos] of layoutColumn(rightIds, rightX, startY, NODE_W, NODE_H)) {
      nodes.set(id, pos);
    }
    nodes.set(LOCAL_ID, {
      id: LOCAL_ID,
      x: midX,
      y: centerY,
      w: CENTER_W,
      h: CENTER_H,
      cx: midX + CENTER_W / 2,
      cy: centerY + CENTER_H / 2,
    });

    const rightmostX = hasRight ? rightX + NODE_W : midX + CENTER_W;
    const width = rightmostX + PAD_X;
    const height = startY + colHeight + PAD_Y;
    return { nodes, width, height, leftX, midX, rightX, hasLeft, hasRight };
  }, [vpcNeighbors, tgwNeighbors]);

  const selectedNeighbor =
    selectedId === LOCAL_ID ? undefined : neighborById.get(selectedId);

  return (
    <Stack gap="sm">
      <Group gap="md" wrap="wrap">
        <Text size="xs" c="dimmed" tt="uppercase" style={{ letterSpacing: "0.06em" }}>
          Legend
        </Text>
        <Group gap={6}>
          <Box w={10} h={10} style={{ borderRadius: 2, background: COLOR_ROUTER }} />
          <Text size="xs" c="dimmed">
            This router
          </Text>
        </Group>
        <Group gap={6}>
          <Box w={10} h={10} style={{ borderRadius: 2, background: COLOR_VPC }} />
          <Text size="xs" c="dimmed">
            VPC guest
          </Text>
        </Group>
        <Group gap={6}>
          <Box w={10} h={10} style={{ borderRadius: 2, background: COLOR_TGW }} />
          <Text size="xs" c="dimmed">
            Transit peer
          </Text>
        </Group>
        <Text size="xs" c="dimmed">
          · stroke = session state · click a node for prefixes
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
          aria-label="BGP neighbor graph"
          style={{ display: "block", minWidth: layout.width }}
        >
          {layout.hasLeft ? (
            <text
              x={layout.leftX}
              y={PAD_Y}
              fill="var(--mantine-color-dimmed)"
              fontSize={11}
              fontFamily="inherit"
              letterSpacing="0.06em"
            >
              VPC
            </text>
          ) : null}
          <text
            x={layout.midX}
            y={PAD_Y}
            fill="var(--mantine-color-dimmed)"
            fontSize={11}
            fontFamily="inherit"
            letterSpacing="0.06em"
          >
            ROUTER
          </text>
          {layout.hasRight ? (
            <text
              x={layout.rightX}
              y={PAD_Y}
              fill="var(--mantine-color-dimmed)"
              fontSize={11}
              fontFamily="inherit"
              letterSpacing="0.06em"
            >
              TRANSIT
            </text>
          ) : null}

          {neighbors.map((n) => {
            const id = sessionId(n);
            const pos = layout.nodes.get(id);
            const local = layout.nodes.get(LOCAL_ID);
            if (!pos || !local) return null;
            const fromLeft = neighborKind(n.name) === "vpc";
            const d = fromLeft ? edgePath(pos, local, true) : edgePath(local, pos, true);
            const lit =
              selectedId === LOCAL_ID ||
              selectedId === id ||
              hoverId === id ||
              hoverId === LOCAL_ID;
            const selected = selectedId === id;
            const stroke = STATE_STROKE[n.state ?? ""] ?? "var(--mantine-color-dimmed)";
            return (
              <path
                key={`e-${id}`}
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={selected ? 2.25 : 1.5}
                opacity={lit ? 0.95 : 0.18}
                style={{ transition: "opacity 120ms ease, stroke-width 120ms ease" }}
              />
            );
          })}

          {neighbors.map((n) => {
            const id = sessionId(n);
            const pos = layout.nodes.get(id);
            if (!pos) return null;
            const kind = neighborKind(n.name);
            const color = neighborKindColor(kind);
            const selected = selectedId === id;
            const hovered = hoverId === id;
            const lit =
              selectedId === LOCAL_ID || selected || hovered || hoverId === LOCAL_ID;
            return (
              <g
                key={id}
                opacity={lit ? 1 : 0.22}
                style={{ transition: "opacity 120ms ease", cursor: "pointer" }}
                onMouseEnter={() => setHoverId(id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => setSelectedId(id)}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`BGP neighbor ${n.name}${n.peerAddress ? ` ${n.peerAddress}` : ""}`}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    setSelectedId(id);
                  }
                }}
              >
                <title>
                  {[n.name, n.peerAddress, n.state].filter(Boolean).join(" · ")}
                </title>
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={pos.w}
                  height={pos.h}
                  rx={6}
                  fill="var(--kmc-panel)"
                  stroke={STATE_STROKE[n.state ?? ""] ?? color}
                  strokeWidth={hovered || selected ? 2 : 1.25}
                />
                <rect x={pos.x} y={pos.y} width={4} height={pos.h} rx={2} fill={color} />
                <text
                  x={pos.x + 14}
                  y={pos.y + 22}
                  fill="var(--mantine-color-text)"
                  fontSize={12}
                  fontFamily="inherit"
                  fontWeight={600}
                >
                  {truncate(nodeTitle(n), 22)}
                </text>
                <text
                  x={pos.x + 14}
                  y={pos.y + 40}
                  fill="var(--mantine-color-dimmed)"
                  fontSize={10}
                  fontFamily="inherit"
                >
                  {truncate(nodeSubtitle(n), 28)}
                </text>
              </g>
            );
          })}

          {(() => {
            const pos = layout.nodes.get(LOCAL_ID);
            if (!pos) return null;
            const selected = selectedId === LOCAL_ID;
            const hovered = hoverId === LOCAL_ID;
            const subtitle = [asn != null ? `AS ${asn}` : null, routerId || null]
              .filter(Boolean)
              .join(" · ");
            return (
              <g
                opacity={1}
                style={{ transition: "opacity 120ms ease", cursor: "pointer" }}
                onMouseEnter={() => setHoverId(LOCAL_ID)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => setSelectedId(LOCAL_ID)}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`Router ${routerName}`}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    setSelectedId(LOCAL_ID);
                  }
                }}
              >
                <title>
                  {[routerName, asn != null ? `AS ${asn}` : null, routerId]
                    .filter(Boolean)
                    .join(" · ")}
                </title>
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={pos.w}
                  height={pos.h}
                  rx={6}
                  fill="var(--kmc-panel)"
                  stroke={COLOR_ROUTER}
                  strokeWidth={hovered || selected ? 2 : 1.25}
                />
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={4}
                  height={pos.h}
                  rx={2}
                  fill={COLOR_ROUTER}
                />
                <text
                  x={pos.x + 14}
                  y={pos.y + 24}
                  fill="var(--mantine-color-text)"
                  fontSize={13}
                  fontFamily="inherit"
                  fontWeight={600}
                >
                  {truncate(routerName, 24)}
                </text>
                <text
                  x={pos.x + 14}
                  y={pos.y + 44}
                  fill="var(--mantine-color-dimmed)"
                  fontSize={10}
                  fontFamily="inherit"
                >
                  {truncate(subtitle || "local speaker", 30)}
                </text>
              </g>
            );
          })()}
        </svg>
      </Box>

      {selectedNeighbor ? (
        <NeighborPrefixPanel
          neighbor={selectedNeighbor}
          prefixes={prefixes}
          prefixByCidr={prefixByCidr}
        />
      ) : (
        <LocalPrefixPanel neighbors={neighbors} prefixes={prefixes} />
      )}
    </Stack>
  );
}

function NeighborPrefixPanel({
  neighbor,
  prefixes,
  prefixByCidr,
}: {
  neighbor: RouterBGPNeighborInfo;
  prefixes: RouterBGPPrefixInfo[];
  prefixByCidr: Map<string, RouterBGPPrefixInfo>;
}) {
  const kind = neighborKind(neighbor.name);
  const advertised = advertisedCidrs(neighbor);
  const received = receivedCidrs(neighbor, prefixes);

  return (
    <Stack gap="sm">
      <Group gap="sm" wrap="wrap">
        <Badge
          size="sm"
          variant="light"
          color={kind === "vpc" ? "teal" : kind === "tgw" ? "pink" : "blue"}
        >
          {neighborKindLabel(kind)}
        </Badge>
        {neighbor.peerAddress ? (
          <CopyableValue value={neighbor.peerAddress} size="sm" />
        ) : (
          <Text size="sm" fw={600}>
            {neighborLabel(neighbor.name)}
          </Text>
        )}
        <Text size="xs" c="dimmed">
          {neighbor.name}
        </Text>
        <StatusBadge status={neighbor.state || "Idle"} />
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <PrefixColumn
          title="Advertised"
          cidrs={advertised.cidrs}
          prefixByCidr={prefixByCidr}
          empty={
            advertised.reported
              ? kind === "vpc"
                ? "Import-only (VPC listen-range does not export)."
                : "None advertised to this neighbor."
              : "Waiting for the agent to report Adj-RIB-Out."
          }
        />
        <PrefixColumn
          title="Received"
          cidrs={received}
          prefixByCidr={prefixByCidr}
          empty="None received from this neighbor."
        />
      </SimpleGrid>
    </Stack>
  );
}

function LocalPrefixPanel({
  neighbors,
  prefixes,
}: {
  neighbors: RouterBGPNeighborInfo[];
  prefixes: RouterBGPPrefixInfo[];
}) {
  const hopOwner = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of neighbors) {
      if (n.peerAddress) map.set(n.peerAddress, nodeTitle(n));
    }
    return map;
  }, [neighbors]);

  return (
    <Stack gap="xs">
      <Group gap="sm">
        <Badge size="sm" variant="light" color="cyan">
          Loc-RIB
        </Badge>
        <Text size="sm" fw={600}>
          Learned prefixes
        </Text>
        <Text size="xs" c="dimmed">
          {prefixes.length} prefix{prefixes.length === 1 ? "" : "es"} · click a neighbor
          for advertised / received
        </Text>
      </Group>
      {prefixes.length === 0 ? (
        <Text size="sm" c="dimmed">
          No learned prefixes yet.
        </Text>
      ) : (
        <Stack gap={6} mah={280} style={{ overflow: "auto" }}>
          {prefixes.map((p) => {
            const from = (p.nextHops ?? []).map((h) => hopOwner.get(h) ?? h).join(", ");
            return (
              <Group key={p.cidr} gap="sm" justify="space-between" wrap="nowrap">
                <CopyableValue value={p.cidr} size="sm" />
                <Text size="sm" c="dimmed" truncate>
                  {from || "—"}
                  {p.path ? `  AS ${p.path}` : ""}
                </Text>
              </Group>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}

function PrefixColumn({
  title,
  cidrs,
  prefixByCidr,
  empty,
}: {
  title: string;
  cidrs: string[];
  prefixByCidr: Map<string, RouterBGPPrefixInfo>;
  empty: string;
}) {
  return (
    <Stack gap={6}>
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {title} · {cidrs.length}
      </Text>
      {cidrs.length === 0 ? (
        <Text size="sm" c="dimmed">
          {empty}
        </Text>
      ) : (
        <Stack gap={6} mah={280} style={{ overflow: "auto" }}>
          {cidrs.map((cidr) => {
            const info = prefixByCidr.get(cidr);
            return (
              <Group key={cidr} gap="sm" justify="space-between" wrap="nowrap">
                <CopyableValue value={cidr} size="sm" />
                {info?.path ? (
                  <Text size="sm" c="dimmed">
                    AS {info.path}
                  </Text>
                ) : null}
              </Group>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}
