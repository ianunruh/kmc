import { Button, Group, Stack, Text } from "@mantine/core";
import {
  IconArrowUpRight,
  IconBrandVscode,
  IconCode,
  IconCpu,
  IconDatabase,
  IconDeviceDesktop,
  IconExternalLink,
  IconServer,
  IconTerminal2,
} from "@tabler/icons-react";
import { useId, type ReactNode } from "react";
import { Link } from "react-router";
import { sshConfig } from "~/devboxes/codex";
import { canOpenConsole, vmTabPath, vmTerminalPath } from "~/lib/format";
import type { SeriesPoint, VmMetricsSnapshot } from "~/lib/prometheus/types";
import { formatQuotaQuantity } from "~/namespaces/quantity";
import { CopyableBlock, CopyableValue, CopyButton, DetailSection } from "~/ui";
import { StatusBadge } from "~/ui/status-badge";
import type { VmDnsBinding } from "./dns.server";
import { vmConnectionAddresses } from "./vm-addresses";
import { recoveryActive } from "./recovery";
import { useVmDetail } from "./vm-detail-shared";
import { usageLabels, useVmMetrics } from "./vm-metrics";

function capacity(value: string | undefined) {
  return formatQuotaQuantity(value, "storage", "").replace(/([KMGTPE]i)$/, " $1B");
}

function MachineSummary() {
  const { vm } = useVmDetail();
  const cpu = vm.cpu?.replace(/^(\d+)c$/, (_, n) => `${n} vCPU${n === "1" ? "" : "s"}`);
  const size = [cpu, capacity(vm.memory)].filter(Boolean).join(" · ");
  const disk = vm.volumes.find((v) => v.isRoot)?.size ?? vm.disk;
  const os = vm.guestAgent?.osPrettyName || vm.guestAgent?.osName;
  const facts = [
    { icon: IconCpu, label: "Compute", value: size || vm.instanceType },
    { icon: IconDatabase, label: "Boot disk", value: capacity(disk) },
    {
      icon: IconDeviceDesktop,
      label: os ? "Guest OS" : "Architecture",
      value: os || vm.architecture,
    },
    {
      icon: IconServer,
      label: vm.nodeName ? "Node" : "Run strategy",
      value: vm.nodeName || vm.runStrategy,
    },
  ].filter((fact) => fact.value);
  if (!facts.length) return null;
  return (
    <dl className="kmc-panel vm-summary" aria-label="Machine configuration">
      {facts.map(({ icon: Icon, label, value }) => (
        <div key={label}>
          <dt>
            <Icon size={16} aria-hidden />
            {label}
          </dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Sparkline({ points, data }: { points: SeriesPoint[]; data: VmMetricsSnapshot }) {
  const gradient = useId();
  if (points.length < 2) return null;
  const values = points.map((p) => p.v);
  const high = Math.max(...values);
  // Leave quiet periods quiet, even when the whole hour barely varies.
  const low = Math.min(...values);
  const span = Math.max(high - low, high * 0.1) || 1;
  const floor = Math.max(0, (high + low - span) / 2);
  let line = "";
  let fill = "";
  let startX = 0;
  let x = 0;
  let y = 0;
  for (const [index, point] of points.entries()) {
    const previous = points[index - 1];
    const gap = !previous || point.t - previous.t > data.stepSec;
    if (gap && previous) fill += `L${x},40H${startX}Z`;
    x = +(((point.t - data.start) / (data.end - data.start)) * 144).toFixed(1);
    y = +(35 - ((point.v - floor) / span) * 31).toFixed(1);
    if (gap) startX = x;
    const segment = `${gap ? "M" : "L"}${x},${y}`;
    line += segment;
    fill += segment;
  }
  return (
    <svg
      className="vm-sparkline"
      aria-hidden="true"
      viewBox="0 0 144 40"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gradient} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".22" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${fill}L${x},40H${startX}Z`} fill={`url(#${gradient})`} />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={x} cy={y} r="2.5" fill="currentColor" />
    </svg>
  );
}

function Usage({ data }: { data: VmMetricsSnapshot }) {
  const { vm } = useVmDetail();
  const readings = usageLabels(data.current);
  return (
    <div className="vm-usage">
      {(["cpu", "memory"] as const).map((key) => {
        const value = readings[key];
        if (!value) return null;
        const series = data.charts[key][0];
        const label =
          key === "cpu"
            ? "CPU usage"
            : series?.id === "resident"
              ? "Resident memory"
              : "Memory usage";
        return (
          <Link
            key={key}
            className="vm-reading"
            data-series={key}
            to={vmTabPath(vm, "metrics")}
            aria-label={`${label} ${value}. View metrics`}
            title={`${label} · Last hour · View metrics`}
          >
            <div>
              <Text size="sm" c="dimmed" fw={500}>
                {label}
              </Text>
              <strong>{value}</strong>
            </div>
            {series && <Sparkline points={series.points} data={data} />}
            <IconArrowUpRight size={15} aria-hidden />
          </Link>
        );
      })}
    </div>
  );
}

function Endpoint({
  label,
  address,
  user,
  dns,
  pod,
}: {
  label: string;
  address: string;
  user: string;
  dns?: VmDnsBinding;
  pod?: boolean;
}) {
  const { vm } = useVmDetail();
  const sshPrefix = `ssh ${user}@`;
  return (
    <div className="vm-endpoint">
      <Text size="xs" fw={500} c="dimmed">
        {label}
        {dns?.address && ` · ${dns.address}`}
      </Text>
      <Group wrap="nowrap" gap={6}>
        <Text
          ff="monospace"
          fw={600}
          size="lg"
          className={dns ? "vm-hostname" : undefined}
        >
          {address}
        </Text>
        <CopyButton
          value={address}
          label={dns ? `Copy hostname ${address}` : `Copy ${label} address`}
        />
      </Group>
      {pod ? (
        <Group gap="xs">
          <Text size="sm" c="dimmed">
            Internal to the cluster
          </Text>
          {canOpenConsole(vm) && vm.status !== "Paused" && (
            <Button
              component={Link}
              to={vmTerminalPath(vm)}
              size="compact-sm"
              variant="light"
              leftSection={<IconTerminal2 size={15} />}
            >
              Open SSH terminal
            </Button>
          )}
        </Group>
      ) : dns && !dns.configured ? (
        <Group>
          <StatusBadge status={dns.status} />
        </Group>
      ) : (
        <div className="vm-command">
          <IconTerminal2 size={16} aria-hidden />
          <code>
            {sshPrefix}
            <wbr />
            {address}
          </code>
          <CopyButton
            value={sshPrefix + address}
            label={`Copy SSH command for ${dns ? address : label}`}
          />
        </div>
      )}
    </div>
  );
}

type ConnectionProps = {
  user: string;
  address?: string;
  bindings: VmDnsBinding[];
  workspace: string;
  personal: boolean;
  devBox: boolean;
  alias: string;
  browserIde: boolean;
  ideUrl?: string;
  tailscaleSetup?: ReactNode;
};

function ConnectionDetails({
  user,
  address,
  bindings,
  workspace,
  personal,
  devBox,
  alias,
  browserIde,
  ideUrl,
  tailscaleSetup,
}: ConnectionProps) {
  const { vm } = useVmDetail();
  const stopped = vm.status === "Stopped";
  const endpoints = vmConnectionAddresses(
    vm,
    address,
    bindings.some((b) => b.configured),
  );
  const config = !devBox && address && sshConfig(alias, address, user);
  const remote = `vscode-remote/ssh-remote+${user}@${address}${workspace.startsWith("/") ? workspace : "/" + workspace}`;
  return (
    <DetailSection
      title="Connection Details"
      actions={
        bindings.length > 0 && (
          <Button
            component={Link}
            to={vmTabPath(vm, "networking") + "#dns-names"}
            size="compact-xs"
            variant="subtle"
            rightSection={<IconArrowUpRight size={14} />}
          >
            Manage DNS
          </Button>
        )
      }
    >
      <Stack gap="sm">
        {stopped && (
          <Text size="sm" c="dimmed">
            {recoveryActive(vm.annotations)
              ? "SSH is unavailable during offline recovery."
              : "Use Power → Start to connect."}
          </Text>
        )}
        {vm.status === "Paused" && (
          <Text size="sm" c="dimmed">
            Use Power → Unpause to resume SSH access.
          </Text>
        )}
        <div className="vm-endpoints">
          {address && (
            <Endpoint
              label={personal ? "My Tailscale" : "KCloud Tailscale · SSH service"}
              address={address}
              user={user}
            />
          )}
          {bindings.map((binding) => (
            <Endpoint
              key={binding.uid}
              label={
                binding.target.kind === "FloatingIP"
                  ? "DNS · Floating IP"
                  : "DNS · Allocated IPv4"
              }
              address={binding.hostname}
              dns={binding}
              user={user}
            />
          ))}
          {endpoints.map((endpoint) => (
            <Endpoint key={endpoint.address} {...endpoint} user={user} />
          ))}
        </div>
        {!stopped &&
          !bindings.length &&
          !endpoints.length &&
          !address &&
          !tailscaleSetup &&
          (!devBox || personal) && (
            <Text size="sm" c="dimmed">
              No address reported
            </Text>
          )}
        {tailscaleSetup}
        {!stopped && devBox && !personal && !address && (
          <Text size="sm" c="dimmed">
            Waiting for a KCloud Tailscale SSH address.
          </Text>
        )}
        {address && (
          <div className="vm-editors">
            <Text size="xs" c="dimmed">
              {personal ? "Join your tailnet" : "Connect to KCloud Tailscale"} to open{" "}
              <code>{workspace}</code>
            </Text>
            <Group gap="xs">
              <Button
                component="a"
                href={"vscode://" + remote}
                variant="default"
                size="xs"
                leftSection={<IconBrandVscode size={15} />}
              >
                VS Code
              </Button>
              <Button
                component="a"
                href={"cursor://" + remote}
                variant="default"
                size="xs"
                leftSection={<IconCode size={15} />}
              >
                Cursor
              </Button>
            </Group>
          </div>
        )}
        {browserIde &&
          (ideUrl ? (
            <Group gap="sm">
              <Button
                component="a"
                href={ideUrl}
                target="_blank"
                rel="noopener noreferrer"
                variant="light"
                size="xs"
                leftSection={<IconExternalLink size={15} />}
              >
                Browser IDE
              </Button>
              <CopyableValue value={ideUrl} label="Copy Browser IDE URL" />
              <Text size="xs" c="dimmed">
                Sign in with your KCloud account.
              </Text>
            </Group>
          ) : (
            <Text size="sm" c="dimmed">
              Browser IDE isn’t published on this cluster.
            </Text>
          ))}
        {config && (
          <details className="vm-disclosure">
            <summary>SSH config for KCloud Tailscale</summary>
            <CopyableBlock value={config} label="Copy SSH config" />
          </details>
        )}
      </Stack>
    </DetailSection>
  );
}

export function VmOverview(props: ConnectionProps) {
  const { data } = useVmMetrics("summary");
  return (
    <div className="vm-overview">
      <MachineSummary />
      <div className="vm-glance">
        <ConnectionDetails {...props} />
        {data && !data.empty && <Usage data={data} />}
      </div>
    </div>
  );
}
