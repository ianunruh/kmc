import {
  Anchor,
  Button,
  Code,
  Group,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Badge,
} from "@mantine/core";
import {
  IconArrowsRightLeft,
  IconCloudComputing,
  IconPlus,
  IconWorld,
  IconWorldWww,
} from "@tabler/icons-react";
import { useState } from "react";
import { Link, useFetcher, type FetcherWithComponents } from "react-router";
import type { Route } from "./+types/vms.$cluster.$namespace.$name.networking";
import { formText } from "~/lib/form";
import {
  ConfirmActionModal,
  ConfirmDeleteModal,
  CopyButton,
  CopyableValue,
  DetailSection,
  RelativeTime,
  ResourceLink,
  TableValues,
} from "~/ui";
import { StatusBadge } from "~/ui/status-badge";
import { notifyActionError, notifyActionSuccess } from "~/lib/action-feedback";
import { actionFailure } from "~/lib/errors";
import {
  floatingIpCreatePath,
  floatingIpDetailPath,
  floatingIpsListPath,
  httpRouteCreatePath,
  httpRouteHostUrl,
  httpRoutePath,
  httpRoutesListPath,
  loadBalancerCreatePath,
  loadBalancerPath,
  loadBalancersListPath,
  portForwardCreatePath,
  portForwardDetailPath,
  portForwardsListPath,
  vpcPath,
} from "~/lib/format";
import type {
  BackendSummary,
  FloatingIpSummary,
  HttpRouteSummary,
  PortForwardSummary,
  VmNetworkInfo,
} from "~/lib/types";
import { deleteLoadBalancer, listLoadBalancersForVm } from "~/backends/backends.server";
import { deleteHttpRoute, listHttpRoutesForVm } from "~/httproutes/httproutes.server";
import {
  deletePortForward,
  disassociateFloatingIp,
  listFloatingIpsForVm,
  listPortForwardsForVm,
} from "~/vpcs/vpcs.server";
import { getVm } from "~/vms/vms.server";
import { loadDevBoxAccess } from "~/devboxes/access.server";
import { KMC_RESOURCE_DEVBOX } from "~/lib/k8s/constants";
import { addressFromIpv4Annotation } from "~/lib/ipam/cidr";
import { useRefresh } from "~/lib/refresh";
import { useFetcherResult } from "~/lib/use-fetcher-result";
import { vmNetworkAddresses } from "~/vms/vm-addresses";
import {
  useVmDetail,
  vmNetworkPlanes,
  type VmDetailActionResult,
} from "~/vms/vm-detail-shared";

export async function loader({ params }: Route.LoaderArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    throw new Response("Missing path params", { status: 400 });
  }

  // Parent layout also loads the VM; re-fetch for FIP matching + VPC prefill.
  const vm = await getVm(cluster, namespace, name);
  // Dev Box SSH services have their own resource label and lifecycle. Keep
  // them separate from user-managed load balancers and their delete actions.
  const access =
    vm.resource === KMC_RESOURCE_DEVBOX
      ? await loadDevBoxAccess(cluster, namespace, name)
      : undefined;
  const privateAddrs = (vm.allocatedIpv4 ?? "")
    .split(",")
    .map((p) => addressFromIpv4Annotation(p.trim()) ?? p.trim())
    .filter(Boolean);

  const { vpcPrefill, hasPodNetwork } = vmNetworkPlanes(vm.networks);
  const [floatingIps, portForwards, httpRoutes, loadBalancers] = await Promise.all([
    vpcPrefill
      ? listFloatingIpsForVm(cluster, namespace, name, privateAddrs).catch(() => [])
      : [],
    vpcPrefill
      ? listPortForwardsForVm(cluster, namespace, name, privateAddrs).catch(() => [])
      : [],
    hasPodNetwork ? listHttpRoutesForVm(cluster, namespace, name).catch(() => []) : [],
    hasPodNetwork ? listLoadBalancersForVm(cluster, namespace, name).catch(() => []) : [],
  ]);

  return {
    floatingIps,
    access,
    portForwards,
    httpRoutes,
    loadBalancers,
    hasPodNetwork,
    vpcPrefill,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { cluster, namespace, name } = params;
  if (!cluster || !namespace || !name) {
    return { ok: false, error: "Missing path params" };
  }

  const form = await request.formData();
  const intent = formText(form, "intent");

  try {
    if (intent === "disassociate-fip") {
      const vpcName = formText(form, "vpcName").trim();
      const idOrPublic = formText(form, "idOrPublic").trim();
      if (!vpcName || !idOrPublic) {
        return { ok: false, error: "Missing floating IP identity", intent };
      }
      await disassociateFloatingIp({
        cluster,
        namespace,
        vpcName,
        idOrPublic,
      });
      return { ok: true, intent };
    }
    if (intent === "delete-port-forward") {
      const vpcName = formText(form, "vpcName").trim();
      const id = formText(form, "id").trim();
      if (!vpcName || !id) {
        return { ok: false, error: "Missing port forward identity", intent };
      }
      await deletePortForward({
        cluster,
        namespace,
        vpcName,
        id,
      });
      return { ok: true, intent };
    }
    if (intent === "delete-http-route") {
      const routeName = formText(form, "name").trim();
      if (!routeName) {
        return { ok: false, error: "Missing HTTPRoute name", intent };
      }
      await deleteHttpRoute(cluster, namespace, routeName);
      return { ok: true, intent };
    }
    if (intent === "delete-load-balancer") {
      const lbName = formText(form, "name").trim();
      if (!lbName) {
        return { ok: false, error: "Missing load balancer name", intent };
      }
      await deleteLoadBalancer(cluster, namespace, lbName);
      return { ok: true, intent };
    }
    return { ok: false, error: `Unknown intent: ${intent}`, intent };
  } catch (err) {
    return actionFailure(`vm.${intent}`, err, {
      intent,
      cluster,
      namespace,
      name,
    });
  }
}

function ExposureGuide({
  vpcPrefill,
  hasPodNetwork,
}: ReturnType<typeof vmNetworkPlanes>) {
  const both = vpcPrefill && hasPodNetwork;
  return (
    <DetailSection
      title="How to expose this VM"
      actions={
        (vpcPrefill || hasPodNetwork) && (
          <Badge size="lg" variant="light" color="teal">
            {both ? "Both planes" : vpcPrefill ? "VPC plane only" : "Pod plane only"}
          </Badge>
        )
      }
    >
      <SimpleGrid cols={{ base: 1, sm: both ? 2 : 1 }} spacing="lg">
        {vpcPrefill && (
          <Stack gap={4}>
            {both && (
              <Text size="sm" fw={600}>
                VPC plane
              </Text>
            )}
            <Text size="sm">
              Associate a <strong>floating IP</strong> for a dedicated public address, or
              create a <strong>port forward</strong> to expose a single port.
            </Text>
            <Text size="sm" c="dimmed">
              The VPC router needs an external gateway.
            </Text>
          </Stack>
        )}
        {hasPodNetwork && (
          <Stack gap={4}>
            {both && (
              <Text size="sm" fw={600}>
                Pod plane
              </Text>
            )}
            <Text size="sm">
              Create an <strong>HTTP route</strong> to direct HTTP(S) traffic by host or
              path, or use a <strong>load balancer</strong> for TCP or UDP ports.
            </Text>
            <Text size="sm" c="dimmed">
              The application must listen on the guest’s pod network interface.
            </Text>
          </Stack>
        )}
        {!vpcPrefill && !hasPodNetwork && (
          <Text size="sm">
            No managed VPC or pod network was detected. Attach a VPC or include the pod
            network to expose this VM through the console.
          </Text>
        )}
      </SimpleGrid>
    </DetailSection>
  );
}

export default function VmNetworkingTab({ loaderData }: Route.ComponentProps) {
  const { vm } = useVmDetail();
  const { networks, unassigned } = vmNetworkAddresses(vm);
  const {
    floatingIps,
    access,
    portForwards,
    httpRoutes,
    loadBalancers,
    hasPodNetwork,
    vpcPrefill,
  } = loaderData;
  const fetcher = useFetcher<VmDetailActionResult>();
  const { refreshNow } = useRefresh();
  useFetcherResult(fetcher, (data) => {
    if (data.error) {
      notifyActionError("Action failed", data.error, {
        intent: data.intent,
        cluster: vm.cluster,
        namespace: vm.namespace,
        name: vm.name,
      });
      return;
    }
    if (data.ok && data.intent === "disassociate-fip") {
      notifyActionSuccess(
        "Done",
        "Floating IP disassociated — public address is held (not released)",
      );
      refreshNow();
    }
    if (data.ok && data.intent === "delete-port-forward") {
      notifyActionSuccess("Done", "Port forward deleted");
      refreshNow();
    }
    if (data.ok && data.intent === "delete-http-route") {
      notifyActionSuccess("Done", "HTTPRoute deleted");
      refreshNow();
    }
    if (data.ok && data.intent === "delete-load-balancer") {
      notifyActionSuccess("Done", "Load balancer deleted");
      refreshNow();
    }
  });

  return (
    <Stack gap="md">
      <DetailSection title="Networks">
        {networks.length === 0 ? (
          <Text size="sm" c="dimmed">
            This VM uses the default pod network.
          </Text>
        ) : (
          <Table.ScrollContainer
            className="kmc-table-scroll"
            minWidth={560}
            type="native"
          >
            <Table className="kmc-table" verticalSpacing="xs" withRowBorders>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>Guest NIC</Table.Th>
                  <Table.Th>Attachment</Table.Th>
                  <Table.Th>Binding</Table.Th>
                  <Table.Th>MAC</Table.Th>
                  <Table.Th>IPs</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {networks.map((net) => (
                  <Table.Tr key={net.name}>
                    <Table.Td>
                      {net.name}
                      {net.linkState ? (
                        <Text size="xs" c="dimmed">
                          {net.linkState}
                        </Text>
                      ) : null}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        {net.guestInterfaceName ?? "—"}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      {net.multusNetworkName ? (
                        net.vpc ? (
                          <Group gap={4} wrap="nowrap">
                            <Text size="sm" component="span">
                              VPC ·
                            </Text>
                            <ResourceLink to={vpcPath(net.vpc)}>
                              {net.multusNetworkName}
                            </ResourceLink>
                          </Group>
                        ) : (
                          <span className="kmc-table-value">
                            multus:{net.multusNetworkName}
                          </span>
                        )
                      ) : net.pod ? (
                        "Pod network"
                      ) : (
                        "—"
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        {net.binding ?? "—"}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      {net.mac ? (
                        <CopyableValue value={net.mac} size="xs" />
                      ) : (
                        <Text size="sm" c="dimmed">
                          —
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      {net.ipAddresses?.length || net.allocatedIpv4 ? (
                        <Stack gap={2}>
                          {net.ipAddresses?.map((ip) => (
                            <CopyableValue key={ip} value={ip} size="xs" />
                          ))}
                          {net.allocatedIpv4 && (
                            <Group gap={4} wrap="nowrap">
                              <CopyableValue value={net.allocatedIpv4} size="xs" />
                              <Badge size="xs" variant="light" color="gray">
                                Allocated
                              </Badge>
                            </Group>
                          )}
                        </Stack>
                      ) : (
                        <Text size="sm" c="dimmed">
                          —
                        </Text>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
        {unassigned.length > 0 && (
          <Group gap="xs" mt="sm">
            <Text size="sm" c="dimmed">
              Allocated IPv4 without a matching interface
            </Text>
            {unassigned.map((ip) => (
              <CopyableValue key={ip} value={ip} />
            ))}
          </Group>
        )}
        {access?.sshService && (
          <Stack gap={4} mt="md">
            <Group gap="sm">
              <Text size="sm" fw={600}>
                KCloud Tailscale SSH
              </Text>
              {access.accessIpv4 ? (
                <CopyableValue
                  value={access.accessIpv4}
                  label="Copy SSH service address"
                />
              ) : (
                <Badge color="gray">Pending</Badge>
              )}
            </Group>
            <Text size="sm" c="dimmed">
              The private load balancer <Code>{access.sshService}</Code> forwards TCP port
              22 to this Dev Box. Its address belongs to the service.
            </Text>
          </Stack>
        )}
      </DetailSection>

      <ExposureGuide vpcPrefill={vpcPrefill} hasPodNetwork={hasPodNetwork} />

      {vpcPrefill && (
        <VpcExposureSections
          vpcPrefill={vpcPrefill}
          floatingIps={floatingIps}
          portForwards={portForwards}
          fetcher={fetcher}
        />
      )}
      {hasPodNetwork && (
        <PodExposureSections
          httpRoutes={httpRoutes}
          loadBalancers={loadBalancers}
          fetcher={fetcher}
        />
      )}
    </Stack>
  );
}

function VpcExposureSections({
  vpcPrefill,
  floatingIps,
  portForwards,
  fetcher,
}: {
  vpcPrefill: NonNullable<VmNetworkInfo["vpc"]>;
  floatingIps: FloatingIpSummary[];
  portForwards: PortForwardSummary[];
  fetcher: FetcherWithComponents<VmDetailActionResult>;
}) {
  const { vm } = useVmDetail();
  const [disassociateTarget, setDisassociateTarget] = useState<FloatingIpSummary | null>(
    null,
  );
  const [deletePfTarget, setDeletePfTarget] = useState<PortForwardSummary | null>(null);
  const busy = fetcher.state !== "idle";

  return (
    <>
      <DetailSection
        title="Floating IPs"
        actions={
          <Group gap="xs">
            <Button
              component={Link}
              to={floatingIpsListPath({
                cluster: vm.cluster,
                namespace: vm.namespace,
              })}
              size="xs"
              variant="subtle"
              leftSection={<IconWorldWww size={14} />}
            >
              All floating IPs
            </Button>
            <Group gap="xs">
              <Button
                component={Link}
                to={floatingIpCreatePath({
                  cluster: vpcPrefill.cluster,
                  namespace: vpcPrefill.namespace,
                  vpc: vpcPrefill.name,
                  mode: "reserve",
                })}
                size="xs"
                variant="default"
                leftSection={<IconPlus size={14} />}
              >
                Reserve
              </Button>
              <Button
                component={Link}
                to={floatingIpCreatePath({
                  cluster: vpcPrefill.cluster,
                  namespace: vpcPrefill.namespace,
                  vpc: vpcPrefill.name,
                  targetVm: vm.name,
                  mode: "associate",
                })}
                size="xs"
                variant="light"
                color="teal"
                leftSection={<IconPlus size={14} />}
              >
                Associate
              </Button>
            </Group>
          </Group>
        }
      >
        {floatingIps.length === 0 ? (
          <Text size="sm" c="dimmed">
            No floating IPs associated with this VM.
          </Text>
        ) : (
          <Table.ScrollContainer
            className="kmc-table-scroll"
            minWidth={480}
            type="native"
          >
            <Table className="kmc-table" verticalSpacing="xs" withRowBorders>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Public</Table.Th>
                  <Table.Th>Private</Table.Th>
                  <Table.Th>VPC</Table.Th>
                  <Table.Th>Agent</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {floatingIps.map((f) => (
                  <Table.Tr key={`${f.vpcName}/${f.id}`}>
                    <Table.Td>
                      <Group gap={4} wrap="nowrap">
                        <ResourceLink to={floatingIpDetailPath(f)}>
                          <Code>
                            {f.public}/{f.prefix}
                          </Code>
                        </ResourceLink>
                        <CopyButton value={f.public} size="xs" />
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      {f.private ? (
                        <CopyableValue value={f.private} />
                      ) : (
                        <Text size="sm" c="dimmed">
                          —
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <ResourceLink
                        to={vpcPath({
                          cluster: f.cluster,
                          namespace: f.namespace,
                          name: f.vpcName,
                        })}
                      >
                        {f.vpcName}
                      </ResourceLink>
                    </Table.Td>
                    <Table.Td>
                      {f.agentStatus ? <StatusBadge status={f.agentStatus} /> : "—"}
                    </Table.Td>
                    <Table.Td>
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="orange"
                        disabled={busy}
                        onClick={() => setDisassociateTarget(f)}
                      >
                        Disassociate
                      </Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </DetailSection>

      <DetailSection
        title="Port Forwards"
        actions={
          <Group gap="xs">
            <Button
              component={Link}
              to={portForwardsListPath({
                cluster: vm.cluster,
                namespace: vm.namespace,
              })}
              size="xs"
              variant="subtle"
              leftSection={<IconArrowsRightLeft size={14} />}
            >
              All port forwards
            </Button>
            <Button
              component={Link}
              to={portForwardCreatePath({
                cluster: vpcPrefill.cluster,
                namespace: vpcPrefill.namespace,
                vpc: vpcPrefill.name,
                targetVm: vm.name,
              })}
              size="xs"
              variant="light"
              color="teal"
              leftSection={<IconPlus size={14} />}
            >
              Create
            </Button>
          </Group>
        }
      >
        {portForwards.length === 0 ? (
          <Text size="sm" c="dimmed">
            No port forwards targeting this VM.
          </Text>
        ) : (
          <Table.ScrollContainer
            className="kmc-table-scroll"
            minWidth={520}
            type="native"
          >
            <Table className="kmc-table" verticalSpacing="xs" withRowBorders>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Public</Table.Th>
                  <Table.Th>Protocol</Table.Th>
                  <Table.Th>Private</Table.Th>
                  <Table.Th>VPC</Table.Th>
                  <Table.Th>Agent</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {portForwards.map((pf) => (
                  <Table.Tr key={`${pf.vpcName}/${pf.id}`}>
                    <Table.Td>
                      <Group gap={4} wrap="nowrap">
                        <ResourceLink to={portForwardDetailPath(pf)}>
                          <Code>
                            {pf.public}:{pf.publicPort}
                          </Code>
                        </ResourceLink>
                        <CopyButton value={`${pf.public}:${pf.publicPort}`} size="xs" />
                      </Group>
                    </Table.Td>
                    <Table.Td>
                      <Badge size="sm" variant="light" color="blue">
                        {pf.protocol.toUpperCase()}
                      </Badge>
                    </Table.Td>
                    <Table.Td>
                      <CopyableValue
                        value={`${pf.private}:${pf.privatePort}`}
                        display={`${pf.private}:${pf.privatePort}`}
                      />
                    </Table.Td>
                    <Table.Td>
                      <ResourceLink
                        to={vpcPath({
                          cluster: pf.cluster,
                          namespace: pf.namespace,
                          name: pf.vpcName,
                        })}
                      >
                        {pf.vpcName}
                      </ResourceLink>
                    </Table.Td>
                    <Table.Td>
                      {pf.agentStatus ? <StatusBadge status={pf.agentStatus} /> : "—"}
                    </Table.Td>
                    <Table.Td>
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="red"
                        disabled={busy}
                        onClick={() => setDeletePfTarget(pf)}
                      >
                        Delete
                      </Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </DetailSection>

      <ConfirmActionModal
        opened={disassociateTarget != null}
        onClose={() => setDisassociateTarget(null)}
        title="Disassociate floating IP"
        confirmLabel="Disassociate"
        confirmColor="orange"
        loading={busy}
        onConfirm={() => {
          if (!disassociateTarget) return;
          void fetcher.submit(
            {
              intent: "disassociate-fip",
              vpcName: disassociateTarget.vpcName,
              idOrPublic: disassociateTarget.id,
            },
            { method: "post" },
          );
          setDisassociateTarget(null);
        }}
        message={
          disassociateTarget ? (
            <>
              Unmap{" "}
              <Code>
                {disassociateTarget.public} → {disassociateTarget.private}
              </Code>{" "}
              on VPC <Code>{disassociateTarget.vpcName}</Code>? The public address stays
              reserved (held) until released from the floating IPs list or VPC page.
            </>
          ) : (
            ""
          )
        }
      />

      <ConfirmActionModal
        opened={deletePfTarget != null}
        onClose={() => setDeletePfTarget(null)}
        title="Delete port forward"
        confirmLabel="Delete"
        confirmColor="red"
        loading={busy}
        onConfirm={() => {
          if (!deletePfTarget) return;
          void fetcher.submit(
            {
              intent: "delete-port-forward",
              vpcName: deletePfTarget.vpcName,
              id: deletePfTarget.id,
            },
            { method: "post" },
          );
          setDeletePfTarget(null);
        }}
        message={
          deletePfTarget ? (
            <>
              Remove{" "}
              <Code>
                {deletePfTarget.protocol.toUpperCase()} {deletePfTarget.public}:
                {deletePfTarget.publicPort} → {deletePfTarget.private}:
                {deletePfTarget.privatePort}
              </Code>
              ?
            </>
          ) : (
            ""
          )
        }
      />
    </>
  );
}

function PodExposureSections({
  httpRoutes,
  loadBalancers,
  fetcher,
}: {
  httpRoutes: HttpRouteSummary[];
  loadBalancers: BackendSummary[];
  fetcher: FetcherWithComponents<VmDetailActionResult>;
}) {
  const { vm } = useVmDetail();
  const [deleteRouteTarget, setDeleteRouteTarget] = useState<HttpRouteSummary | null>(
    null,
  );
  const [deleteLbTarget, setDeleteLbTarget] = useState<BackendSummary | null>(null);
  const busy = fetcher.state !== "idle";

  return (
    <>
      <DetailSection
        title="HTTP Routes"
        actions={
          <Group gap="xs">
            <Button
              component={Link}
              to={httpRoutesListPath({
                cluster: vm.cluster,
                namespace: vm.namespace,
              })}
              size="xs"
              variant="subtle"
              leftSection={<IconWorld size={14} />}
            >
              All HTTP routes
            </Button>
            <Button
              component={Link}
              to={httpRouteCreatePath({
                cluster: vm.cluster,
                namespace: vm.namespace,
                vmName: vm.name,
              })}
              size="xs"
              variant="light"
              color="teal"
              leftSection={<IconPlus size={14} />}
            >
              Create
            </Button>
          </Group>
        }
      >
        {httpRoutes.length === 0 ? (
          <Text size="sm" c="dimmed">
            No HTTP routes point to this VM.
          </Text>
        ) : (
          <Table.ScrollContainer
            className="kmc-table-scroll"
            minWidth={480}
            type="native"
          >
            <Table className="kmc-table" verticalSpacing="xs" withRowBorders>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>Hosts</Table.Th>
                  <Table.Th>Endpoints</Table.Th>
                  <Table.Th>Age</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {httpRoutes.map((route) => (
                  <Table.Tr key={route.name}>
                    <Table.Td>
                      <ResourceLink to={httpRoutePath(route)}>{route.name}</ResourceLink>
                      {route.address ? (
                        <CopyableValue value={route.address} size="xs" />
                      ) : null}
                    </Table.Td>
                    <Table.Td>
                      {route.hosts.length === 0 ? (
                        <Text size="sm" c="dimmed">
                          —
                        </Text>
                      ) : (
                        <Group gap="xs" wrap="wrap">
                          {route.hosts.map((host) => {
                            const https = route.httpsHosts.includes(host);
                            const url = httpRouteHostUrl(host, route.httpsHosts);
                            return (
                              <Group key={host} gap={2} wrap="nowrap">
                                <Anchor
                                  className="kmc-table-value"
                                  href={url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  size="sm"
                                >
                                  {host}
                                  {https ? (
                                    <Text component="span" size="xs" c="dimmed" ml={4}>
                                      (HTTPS)
                                    </Text>
                                  ) : null}
                                </Anchor>
                                <CopyButton value={url} label="Copy URL" size="xs" />
                              </Group>
                            );
                          })}
                        </Group>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text
                        size="sm"
                        c={
                          route.endpointsTotal != null &&
                          (route.endpointsReady ?? 0) === 0
                            ? "orange"
                            : "dimmed"
                        }
                      >
                        {route.endpointsTotal != null
                          ? `${route.endpointsReady ?? 0}/${route.endpointsTotal}`
                          : "—"}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        <RelativeTime value={route.age} age />
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="red"
                        disabled={busy}
                        onClick={() => setDeleteRouteTarget(route)}
                      >
                        Delete
                      </Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </DetailSection>

      <DetailSection
        title="Load Balancers"
        actions={
          <Group gap="xs">
            <Button
              component={Link}
              to={loadBalancersListPath({
                cluster: vm.cluster,
                namespace: vm.namespace,
              })}
              size="xs"
              variant="subtle"
              leftSection={<IconCloudComputing size={14} />}
            >
              All load balancers
            </Button>
            <Button
              component={Link}
              to={loadBalancerCreatePath({
                cluster: vm.cluster,
                namespace: vm.namespace,
                vmName: vm.name,
              })}
              size="xs"
              variant="light"
              color="teal"
              leftSection={<IconPlus size={14} />}
            >
              Create
            </Button>
          </Group>
        }
      >
        {loadBalancers.length === 0 ? (
          <Text size="sm" c="dimmed">
            No user-managed load balancers select this VM.
          </Text>
        ) : (
          <Table.ScrollContainer
            className="kmc-table-scroll"
            minWidth={480}
            type="native"
          >
            <Table className="kmc-table" verticalSpacing="xs" withRowBorders>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>External</Table.Th>
                  <Table.Th>Ports</Table.Th>
                  <Table.Th>Endpoints</Table.Th>
                  <Table.Th>Age</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {loadBalancers.map((lb) => (
                  <Table.Tr key={lb.name}>
                    <Table.Td>
                      <ResourceLink to={loadBalancerPath(lb)}>{lb.name}</ResourceLink>
                    </Table.Td>
                    <Table.Td>
                      {lb.externalAddress ? (
                        <CopyableValue value={lb.externalAddress} />
                      ) : (
                        <Badge size="sm" variant="light" color="yellow">
                          Pending
                        </Badge>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        <TableValues
                          values={lb.ports.map(
                            (p) => `${p.port}→${p.targetPort}/${p.protocol ?? "TCP"}`,
                          )}
                        />
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text
                        size="sm"
                        c={
                          lb.endpointsTotal != null && (lb.endpointsReady ?? 0) === 0
                            ? "orange"
                            : "dimmed"
                        }
                      >
                        {lb.endpointsTotal != null
                          ? `${lb.endpointsReady ?? 0}/${lb.endpointsTotal}`
                          : "—"}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" c="dimmed">
                        <RelativeTime value={lb.age} age />
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="red"
                        disabled={busy}
                        onClick={() => setDeleteLbTarget(lb)}
                      >
                        Delete
                      </Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </DetailSection>

      <ConfirmDeleteModal
        opened={deleteRouteTarget != null}
        resourceName={deleteRouteTarget?.name ?? null}
        identity={
          deleteRouteTarget
            ? `${deleteRouteTarget.cluster}/${deleteRouteTarget.namespace}/${deleteRouteTarget.name}`
            : null
        }
        title="Delete HTTP Route"
        confirmLabel="Delete HTTP Route"
        warning="Also deletes the companion ClusterIP Service when kmc owns it. VirtualMachines are not deleted."
        loading={busy}
        onClose={() => setDeleteRouteTarget(null)}
        onConfirm={() => {
          if (!deleteRouteTarget) return;
          void fetcher.submit(
            {
              intent: "delete-http-route",
              name: deleteRouteTarget.name,
            },
            { method: "post" },
          );
          setDeleteRouteTarget(null);
        }}
      />

      <ConfirmDeleteModal
        opened={deleteLbTarget != null}
        resourceName={deleteLbTarget?.name ?? null}
        identity={
          deleteLbTarget
            ? `${deleteLbTarget.cluster}/${deleteLbTarget.namespace}/${deleteLbTarget.name}`
            : null
        }
        title="Delete load balancer"
        confirmLabel="Delete"
        warning="Deletes the LoadBalancer Service. Group membership labels are cleared. VirtualMachines are not deleted."
        loading={busy}
        onClose={() => setDeleteLbTarget(null)}
        onConfirm={() => {
          if (!deleteLbTarget) return;
          void fetcher.submit(
            {
              intent: "delete-load-balancer",
              name: deleteLbTarget.name,
            },
            { method: "post" },
          );
          setDeleteLbTarget(null);
        }}
      />
    </>
  );
}
