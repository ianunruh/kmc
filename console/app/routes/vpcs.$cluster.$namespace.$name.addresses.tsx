import { Badge, Code, Group, Text } from "@mantine/core";
import { useRouteLoaderData } from "react-router";
import type { Route } from "./+types/vpcs.$cluster.$namespace.$name.addresses";
import type { loader as detailLoader } from "./vpcs.$cluster.$namespace.$name";
import {
  CopyableValue,
  DetailSection,
  ResourceLink,
  ResourceTable,
  StatusBadge,
  Table,
} from "~/ui";
import { formatAge, routerPath, vmPath } from "~/lib/format";
import type { VpcIpAddress } from "~/lib/types";
import { listVpcIpAddresses } from "~/vpcs/vpcs.server";
import { tracedLoader } from "~/lib/request-traces.server";

const LAYOUT_ID = "routes/vpcs.$cluster.$namespace.$name";

export const loader = tracedLoader(async ({ params }: Route.LoaderArgs) => {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }
  const addresses = await listVpcIpAddresses(cluster, namespace, name);
  return { addresses };
});

function claimKindLabel(kind: string): string {
  if (kind === "VirtualMachine") return "VM";
  if (kind === "FloatingIP") return "Floating IP";
  return kind;
}

function claimHref(ip: VpcIpAddress): string | undefined {
  const name = ip.claimName;
  if (!name || !ip.claimKind) return undefined;
  const namespace = ip.claimNamespace || ip.namespace;
  if (ip.claimKind === "VirtualMachine") {
    return vmPath({ cluster: ip.cluster, namespace, name });
  }
  if (ip.claimKind === "Router") {
    return routerPath({ cluster: ip.cluster, namespace, name });
  }
  return undefined;
}

export default function VpcAddressesTab({ loaderData }: Route.ComponentProps) {
  const { vpc } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;
  const { addresses } = loaderData;
  const allocated = addresses.length;
  const free = vpc.ipPool?.free;
  const title =
    free != null
      ? `IP addresses (${allocated} allocated · ${free} free)`
      : `IP addresses (${allocated})`;

  return (
    <DetailSection title={title}>
      {!vpc.cidr && addresses.length === 0 ? (
        <Text size="sm" c="dimmed">
          Pure L2 — no private CIDR. IPAddress claims are not allocated for this VPC.
        </Text>
      ) : addresses.length === 0 ? (
        <Text size="sm" c="dimmed">
          No addresses allocated yet. Attach a VM or router to claim IPs from this CIDR.
        </Text>
      ) : (
        <ResourceTable
          isEmpty={false}
          minWidth={880}
          headers={["Address", "Phase", "Claimed by", "MAC", "Hostname", "Age"]}
        >
          {addresses.map((ip) => {
            const href = claimHref(ip);
            const cidrHost =
              ip.prefixLength != null ? `${ip.address}/${ip.prefixLength}` : ip.address;
            return (
              <Table.Tr key={ip.name || ip.address}>
                <Table.Td>
                  <CopyableValue value={ip.address} display={cidrHost} />
                </Table.Td>
                <Table.Td>
                  <StatusBadge status={ip.phase} />
                </Table.Td>
                <Table.Td>
                  {ip.claimName ? (
                    <Group gap={6} wrap="nowrap">
                      {ip.claimKind ? (
                        <Badge size="sm" variant="light" color="gray">
                          {claimKindLabel(ip.claimKind)}
                        </Badge>
                      ) : null}
                      {href ? (
                        <ResourceLink to={href}>{ip.claimName}</ResourceLink>
                      ) : (
                        <Text size="sm">{ip.claimName}</Text>
                      )}
                    </Group>
                  ) : (
                    <Text size="sm" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  {ip.mac ? (
                    <Text size="xs" ff="monospace" c="dimmed">
                      {ip.mac}
                    </Text>
                  ) : (
                    <Text size="sm" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  {ip.hostname ? (
                    <Code>{ip.hostname}</Code>
                  ) : (
                    <Text size="sm" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Text size="sm" c="dimmed">
                    {formatAge(ip.age)}
                  </Text>
                </Table.Td>
              </Table.Tr>
            );
          })}
        </ResourceTable>
      )}
    </DetailSection>
  );
}
