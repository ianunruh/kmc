import { Badge, Box, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import { useMemo, useState } from "react";
import { CopyableValue, ResourceLink, StatusBadge } from "~/ui";
import { detailTabPath, routerPath } from "~/lib/format";
import type {
  RouterBGPNeighborInfo,
  RouterBGPPrefixInfo,
  TransitBGPSpeaker,
} from "~/lib/types";

const HUB_ID = "__hub__";
const NODE_W = 200;
const NODE_H = 56;
const HUB_W = 200;
const HUB_H = 56;
const PAD = 28;

const COLOR_HUB = "var(--mantine-color-pink-text)";
const COLOR_ROUTER = "var(--mantine-color-cyan-text)";
const COLOR_FABRIC = "var(--mantine-color-dimmed)";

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

type MeshSession = {
  id: string;
  a: string;
  b: string;
  aToB?: RouterBGPNeighborInfo;
  bToA?: RouterBGPNeighborInfo;
};

function speakerId(s: TransitBGPSpeaker): string {
  return `att:${s.attachmentName}`;
}

function sessionId(a: string, b: string): string {
  return a < b ? `sess:${a}|${b}` : `sess:${b}|${a}`;
}

function advertisedCidrs(n?: RouterBGPNeighborInfo): {
  cidrs: string[];
  reported: boolean;
} {
  if (!n) return { cidrs: [], reported: false };
  if (n.advertised != null) return { cidrs: n.advertised, reported: true };
  return { cidrs: [], reported: false };
}

function receivedCidrs(
  n: RouterBGPNeighborInfo | undefined,
  locRIB: RouterBGPPrefixInfo[],
): string[] {
  if (!n) return [];
  if (n.received != null && n.received.length > 0) return n.received;
  if (n.received != null && (n.prefixesReceived ?? 0) === 0) return [];
  const addr = n.peerAddress?.trim();
  if (!addr) return n.received ?? [];
  return locRIB.filter((p) => (p.nextHops ?? []).includes(addr)).map((p) => p.cidr);
}

function unionCidrs(lists: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const c of list) {
      if (!c || seen.has(c)) continue;
      seen.add(c);
      out.push(c);
    }
  }
  out.sort();
  return out;
}

function sessionState(s: MeshSession): string {
  const states = [s.aToB?.state, s.bToA?.state]
    .map((x) => x?.trim())
    .filter((x): x is string => Boolean(x));
  if (states.length === 0) return "Idle";
  if (states.every((x) => x === "Established")) return "Established";
  if (states.some((x) => x === "Established")) return "Active";
  return states[0] ?? "Idle";
}

function neighborToward(
  speaker: TransitBGPSpeaker | undefined,
  tgwName: string,
  peerAtt: string,
): RouterBGPNeighborInfo | undefined {
  const want = `tgw:${tgwName}/${peerAtt}`;
  return speaker?.neighbors.find((x) => x.name === want);
}

function buildSessions(tgwName: string, speakers: TransitBGPSpeaker[]): MeshSession[] {
  const byAtt = new Map(speakers.map((s) => [s.attachmentName, s] as const));
  const seen = new Set<string>();
  const out: MeshSession[] = [];
  for (const s of speakers) {
    for (const n of s.neighbors) {
      const wantPrefix = `tgw:${tgwName}/`;
      if (!n.name.startsWith(wantPrefix)) continue;
      const peerAtt = n.name.slice(wantPrefix.length);
      if (!peerAtt || !byAtt.has(peerAtt)) continue;
      const id = sessionId(s.attachmentName, peerAtt);
      if (seen.has(id)) continue;
      seen.add(id);
      const a = s.attachmentName < peerAtt ? s.attachmentName : peerAtt;
      const b = a === s.attachmentName ? peerAtt : s.attachmentName;
      out.push({
        id,
        a,
        b,
        aToB: neighborToward(byAtt.get(a), tgwName, b),
        bToA: neighborToward(byAtt.get(b), tgwName, a),
      });
    }
  }
  out.sort((x, y) => x.id.localeCompare(y.id));
  return out;
}

function speakerStroke(s: TransitBGPSpeaker): string {
  if (s.missing) return "var(--mantine-color-red-text)";
  if (!s.hasBGP) return "var(--mantine-color-dimmed)";
  const states = s.neighbors.map((n) => n.state ?? "");
  if (states.length > 0 && states.every((x) => x === "Established")) {
    return STATE_STROKE.Established;
  }
  if (states.some((x) => x === "Established")) return STATE_STROKE.Active;
  if (states.length > 0)
    return STATE_STROKE[states[0] ?? ""] ?? "var(--mantine-color-yellow-text)";
  return "var(--mantine-color-yellow-text)";
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function controlPoint(
  a: LayoutNode,
  b: LayoutNode,
  hub: LayoutNode,
): { x: number; y: number } {
  const mx = (a.cx + b.cx) / 2;
  const my = (a.cy + b.cy) / 2;
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  let px = -dy;
  let py = dx;
  const plen = Math.hypot(px, py) || 1;
  px /= plen;
  py /= plen;
  const hx = mx - hub.cx;
  const hy = my - hub.cy;
  if (px * hx + py * hy < 0) {
    px = -px;
    py = -py;
  }
  const bow = Math.min(80, Math.max(28, Math.hypot(dx, dy) * 0.22));
  return { x: mx + px * bow, y: my + py * bow };
}

function layoutSpeakers(speakers: TransitBGPSpeaker[]): {
  nodes: Map<string, LayoutNode>;
  width: number;
  height: number;
} {
  const n = Math.max(speakers.length, 1);
  const radius = Math.max(160, (n * (NODE_H + 12)) / Math.PI + 90);
  const width = 2 * (radius + NODE_W / 2) + 2 * PAD;
  const height = 2 * (radius + NODE_H / 2) + 2 * PAD;
  const cx = width / 2;
  const cy = height / 2;
  const nodes = new Map<string, LayoutNode>();
  nodes.set(HUB_ID, {
    id: HUB_ID,
    x: cx - HUB_W / 2,
    y: cy - HUB_H / 2,
    w: HUB_W,
    h: HUB_H,
    cx,
    cy,
  });
  speakers.forEach((s, i) => {
    const angle = (2 * Math.PI * i) / n - Math.PI / 2;
    const px = cx + radius * Math.cos(angle);
    const py = cy + radius * Math.sin(angle);
    nodes.set(speakerId(s), {
      id: speakerId(s),
      x: px - NODE_W / 2,
      y: py - NODE_H / 2,
      w: NODE_W,
      h: NODE_H,
      cx: px,
      cy: py,
    });
  });
  return { nodes, width, height };
}

export function TransitBGPGraph({
  tgwName,
  cidr,
  speakers,
}: {
  tgwName: string;
  cidr?: string;
  speakers: TransitBGPSpeaker[];
}) {
  const [selectedId, setSelectedId] = useState(HUB_ID);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const speakerByAtt = useMemo(
    () => new Map(speakers.map((s) => [s.attachmentName, s] as const)),
    [speakers],
  );
  const sessions = useMemo(() => buildSessions(tgwName, speakers), [tgwName, speakers]);
  const layout = useMemo(() => layoutSpeakers(speakers), [speakers]);

  const selectedSpeaker = selectedId.startsWith("att:")
    ? speakers.find((s) => speakerId(s) === selectedId)
    : undefined;
  const selectedSession = selectedId.startsWith("sess:")
    ? sessions.find((s) => s.id === selectedId)
    : undefined;

  const lit = (id: string) => {
    if (selectedId === HUB_ID) {
      return hoverId == null || hoverId === HUB_ID || hoverId === id;
    }
    if (selectedSession) {
      const attA = `att:${selectedSession.a}`;
      const attB = `att:${selectedSession.b}`;
      return id === selectedSession.id || id === attA || id === attB || hoverId === id;
    }
    if (selectedSpeaker) {
      const sid = speakerId(selectedSpeaker);
      const related = sessions.some(
        (s) =>
          (s.a === selectedSpeaker.attachmentName ||
            s.b === selectedSpeaker.attachmentName) &&
          s.id === id,
      );
      return id === sid || id === HUB_ID || related || hoverId === id;
    }
    return hoverId === id;
  };

  return (
    <Stack gap="sm">
      <Group gap="md" wrap="wrap">
        <Text size="xs" c="dimmed" tt="uppercase" style={{ letterSpacing: "0.06em" }}>
          Legend
        </Text>
        <Group gap={6}>
          <Box w={10} h={10} style={{ borderRadius: 2, background: COLOR_HUB }} />
          <Text size="xs" c="dimmed">
            Transit gateway
          </Text>
        </Group>
        <Group gap={6}>
          <Box w={10} h={10} style={{ borderRadius: 2, background: COLOR_ROUTER }} />
          <Text size="xs" c="dimmed">
            Router
          </Text>
        </Group>
        <Group gap={6}>
          <Box w={16} h={0} style={{ borderTop: `2px dashed ${COLOR_FABRIC}` }} />
          <Text size="xs" c="dimmed">
            Attachment
          </Text>
        </Group>
        <Group gap={6}>
          <Box
            w={16}
            h={0}
            style={{ borderTop: `2px solid ${STATE_STROKE.Established}` }}
          />
          <Text size="xs" c="dimmed">
            eBGP session
          </Text>
        </Group>
        <Text size="xs" c="dimmed">
          · click a router or session for prefixes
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
          aria-label="Transit gateway BGP mesh"
          style={{ display: "block", minWidth: layout.width }}
        >
          {speakers.map((s) => {
            const pos = layout.nodes.get(speakerId(s));
            const hub = layout.nodes.get(HUB_ID);
            if (!pos || !hub) return null;
            return (
              <line
                key={`fab-${s.attachmentName}`}
                x1={hub.cx}
                y1={hub.cy}
                x2={pos.cx}
                y2={pos.cy}
                stroke={COLOR_FABRIC}
                strokeWidth={1}
                strokeDasharray="4 4"
                opacity={lit(speakerId(s)) || lit(HUB_ID) ? 0.8 : 0.12}
                style={{ transition: "opacity 120ms ease" }}
              />
            );
          })}

          {sessions.map((sess) => {
            const a = layout.nodes.get(`att:${sess.a}`);
            const b = layout.nodes.get(`att:${sess.b}`);
            const hub = layout.nodes.get(HUB_ID);
            if (!a || !b || !hub) return null;
            const cp = controlPoint(a, b, hub);
            const d = `M ${a.cx} ${a.cy} Q ${cp.x} ${cp.y} ${b.cx} ${b.cy}`;
            const selected = selectedId === sess.id;
            const hovered = hoverId === sess.id;
            const stroke =
              STATE_STROKE[sessionState(sess)] ?? "var(--mantine-color-dimmed)";
            return (
              <g key={sess.id}>
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                  style={{ cursor: "pointer" }}
                  onMouseEnter={() => setHoverId(sess.id)}
                  onMouseLeave={() => setHoverId(null)}
                  onClick={() => setSelectedId(sess.id)}
                />
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={selected || hovered ? 2.5 : 1.75}
                  opacity={lit(sess.id) ? 0.95 : 0.16}
                  pointerEvents="none"
                  style={{ transition: "opacity 120ms ease, stroke-width 120ms ease" }}
                />
              </g>
            );
          })}

          {speakers.map((s) => {
            const id = speakerId(s);
            const pos = layout.nodes.get(id);
            if (!pos) return null;
            const selected = selectedId === id;
            const hovered = hoverId === id;
            const color = s.hasBGP ? COLOR_ROUTER : "var(--mantine-color-dimmed)";
            const subtitle = s.missing
              ? "router missing"
              : s.hasBGP
                ? [s.asn != null ? `AS ${s.asn}` : null, s.address || null]
                    .filter(Boolean)
                    .join(" · ")
                : "BGP off";
            return (
              <g
                key={id}
                opacity={lit(id) ? 1 : 0.22}
                style={{ transition: "opacity 120ms ease", cursor: "pointer" }}
                onMouseEnter={() => setHoverId(id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => setSelectedId(id)}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`Router ${s.name || s.attachmentName}`}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    setSelectedId(id);
                  }
                }}
              >
                <title>
                  {[
                    s.name || s.attachmentName,
                    s.address,
                    s.asn != null ? `AS ${s.asn}` : null,
                  ]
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
                  stroke={speakerStroke(s)}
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
                  {truncate(s.name || s.attachmentName, 22)}
                </text>
                <text
                  x={pos.x + 14}
                  y={pos.y + 40}
                  fill="var(--mantine-color-dimmed)"
                  fontSize={10}
                  fontFamily="inherit"
                >
                  {truncate(subtitle || s.attachmentName, 28)}
                </text>
              </g>
            );
          })}

          {(() => {
            const pos = layout.nodes.get(HUB_ID);
            if (!pos) return null;
            const selected = selectedId === HUB_ID;
            const hovered = hoverId === HUB_ID;
            return (
              <g
                opacity={1}
                style={{ transition: "opacity 120ms ease", cursor: "pointer" }}
                onMouseEnter={() => setHoverId(HUB_ID)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => setSelectedId(HUB_ID)}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`Transit gateway ${tgwName}`}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    setSelectedId(HUB_ID);
                  }
                }}
              >
                <title>{[tgwName, cidr].filter(Boolean).join(" · ")}</title>
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={pos.w}
                  height={pos.h}
                  rx={6}
                  fill="var(--kmc-panel)"
                  stroke={COLOR_HUB}
                  strokeWidth={hovered || selected ? 2 : 1.25}
                />
                <rect
                  x={pos.x}
                  y={pos.y}
                  width={4}
                  height={pos.h}
                  rx={2}
                  fill={COLOR_HUB}
                />
                <text
                  x={pos.x + 14}
                  y={pos.y + 22}
                  fill="var(--mantine-color-text)"
                  fontSize={12}
                  fontFamily="inherit"
                  fontWeight={600}
                >
                  {truncate(tgwName, 22)}
                </text>
                <text
                  x={pos.x + 14}
                  y={pos.y + 40}
                  fill="var(--mantine-color-dimmed)"
                  fontSize={10}
                  fontFamily="inherit"
                >
                  {truncate(cidr || "transit fabric", 28)}
                </text>
              </g>
            );
          })()}
        </svg>
      </Box>

      {selectedSession ? (
        <SessionPrefixPanel session={selectedSession} speakerByAtt={speakerByAtt} />
      ) : selectedSpeaker ? (
        <SpeakerPrefixPanel speaker={selectedSpeaker} />
      ) : (
        <HubSummary tgwName={tgwName} speakers={speakers} sessions={sessions} />
      )}
    </Stack>
  );
}

function HubSummary({
  tgwName,
  speakers,
  sessions,
}: {
  tgwName: string;
  speakers: TransitBGPSpeaker[];
  sessions: MeshSession[];
}) {
  const bgpCapable = speakers.filter((s) => s.hasBGP).length;
  const established = sessions.filter((s) => sessionState(s) === "Established").length;
  return (
    <Stack gap="xs">
      <Group gap="sm" wrap="wrap">
        <Badge size="sm" variant="light" color="pink">
          Fabric
        </Badge>
        <Text size="sm" fw={600}>
          {tgwName}
        </Text>
        <Text size="xs" c="dimmed">
          {bgpCapable}/{speakers.length} BGP routers · {established}/{sessions.length}{" "}
          sessions up · click a router or eBGP edge
        </Text>
      </Group>
    </Stack>
  );
}

function SpeakerPrefixPanel({ speaker }: { speaker: TransitBGPSpeaker }) {
  const advertised = unionCidrs(speaker.neighbors.map((n) => advertisedCidrs(n).cidrs));
  const received = unionCidrs(
    speaker.neighbors.map((n) => receivedCidrs(n, speaker.prefixes)),
  );
  const prefixByCidr = new Map(speaker.prefixes.map((p) => [p.cidr, p] as const));
  const href =
    speaker.name && speaker.namespace ? detailTabPath(routerPath(speaker), "bgp") : null;

  return (
    <Stack gap="sm">
      <Group gap="sm" wrap="wrap">
        <Badge size="sm" variant="light" color={speaker.hasBGP ? "cyan" : "gray"}>
          Router
        </Badge>
        {href ? (
          <ResourceLink to={href}>{speaker.name}</ResourceLink>
        ) : (
          <Text size="sm" fw={600}>
            {speaker.name || speaker.attachmentName}
          </Text>
        )}
        <Text size="xs" c="dimmed">
          {speaker.attachmentName}
          {speaker.namespace ? ` · ${speaker.namespace}` : ""}
        </Text>
        {speaker.address ? <CopyableValue value={speaker.address} size="sm" /> : null}
        {speaker.asn != null ? (
          <Text size="xs" c="dimmed">
            AS {speaker.asn}
          </Text>
        ) : null}
        {speaker.summary ? (
          <Text size="xs" c="dimmed">
            {speaker.summary}
          </Text>
        ) : null}
        {speaker.missing ? <StatusBadge status="Error" /> : null}
      </Group>
      {speaker.lastError ? (
        <Text size="sm" c="red">
          {speaker.lastError}
        </Text>
      ) : null}
      {!speaker.hasBGP ? (
        <Text size="sm" c="dimmed">
          This router has no spec.bgp.asn, so it is not in the eBGP mesh.
        </Text>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <PrefixColumn
            title="Advertised to mesh"
            cidrs={advertised}
            prefixByCidr={prefixByCidr}
            empty="None advertised to other attachments."
          />
          <PrefixColumn
            title="Received from mesh"
            cidrs={received}
            prefixByCidr={prefixByCidr}
            empty="None received from other attachments."
          />
        </SimpleGrid>
      )}
    </Stack>
  );
}

function SessionPrefixPanel({
  session,
  speakerByAtt,
}: {
  session: MeshSession;
  speakerByAtt: Map<string, TransitBGPSpeaker>;
}) {
  const a = speakerByAtt.get(session.a);
  const b = speakerByAtt.get(session.b);
  return (
    <Stack gap="sm">
      <Group gap="sm" wrap="wrap">
        <Badge size="sm" variant="light" color="teal">
          eBGP
        </Badge>
        <Text size="sm" fw={600}>
          {a?.name || session.a} ↔ {b?.name || session.b}
        </Text>
        <StatusBadge status={sessionState(session)} />
      </Group>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
        <DirectionPrefixes
          from={a}
          to={b}
          fromAtt={session.a}
          toAtt={session.b}
          neighbor={session.aToB}
        />
        <DirectionPrefixes
          from={b}
          to={a}
          fromAtt={session.b}
          toAtt={session.a}
          neighbor={session.bToA}
        />
      </SimpleGrid>
    </Stack>
  );
}

function DirectionPrefixes({
  from,
  to,
  fromAtt,
  toAtt,
  neighbor,
}: {
  from?: TransitBGPSpeaker;
  to?: TransitBGPSpeaker;
  fromAtt: string;
  toAtt: string;
  neighbor?: RouterBGPNeighborInfo;
}) {
  const advertised = advertisedCidrs(neighbor);
  const received = receivedCidrs(neighbor, from?.prefixes ?? []);
  const prefixByCidr = new Map((from?.prefixes ?? []).map((p) => [p.cidr, p] as const));
  return (
    <Stack gap="xs">
      <Group gap="xs" wrap="wrap">
        <Text size="sm" fw={600}>
          {from?.name || fromAtt} → {to?.name || toAtt}
        </Text>
        {neighbor?.peerAddress ? (
          <CopyableValue value={neighbor.peerAddress} size="sm" />
        ) : null}
        <StatusBadge status={neighbor?.state || "Idle"} />
      </Group>
      <PrefixColumn
        title="Advertised"
        cidrs={advertised.cidrs}
        prefixByCidr={prefixByCidr}
        empty={
          !from?.hasBGP
            ? "Router is not BGP-capable."
            : !neighbor
              ? "No compiled session toward this peer."
              : advertised.reported
                ? "None advertised on this session."
                : "Waiting for the agent to report Adj-RIB-Out."
        }
      />
      <PrefixColumn
        title="Received"
        cidrs={received}
        prefixByCidr={prefixByCidr}
        empty="None received on this session."
      />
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
        <Stack gap={6} mah={240} style={{ overflow: "auto" }}>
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
