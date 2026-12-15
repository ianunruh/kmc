import {
  Alert,
  Anchor,
  Badge,
  Button,
  Code,
  Group,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { useState } from "react";
import { Link, useFetcher, useRouteLoaderData } from "react-router";
import type { loader as detailLoader } from "./routers.$cluster.$namespace.$name";
import {
  ConfirmActionModal,
  CopyableValue,
  DetailField,
  DetailSection,
  StatusBadge,
} from "~/ui";
import { notifyActionError, notifyActionSuccess } from "~/lib/action-feedback";
import { detailTabPath, routerPath } from "~/lib/format";
import { useRefresh } from "~/lib/refresh";
import { useFetcherResult } from "~/lib/use-fetcher-result";

const LAYOUT_ID = "routes/routers.$cluster.$namespace.$name";

export default function RouterTailscaleTab() {
  const { router } = useRouteLoaderData(LAYOUT_ID) as Awaited<
    ReturnType<typeof detailLoader>
  >;
  const fetcher = useFetcher<{ ok?: boolean; error?: string; intent?: string }>();
  const { refreshNow } = useRefresh();
  const [tsSecretName, setTsSecretName] = useState(
    router.tailscale?.secretName?.trim() || "kmc-tailscale-auth",
  );
  const [tsSecretKey, setTsSecretKey] = useState(
    router.tailscale?.secretKey?.trim() || "TS_AUTHKEY",
  );
  const [tsHostname, setTsHostname] = useState(router.tailscale?.hostname ?? "");
  const [tsExtraRoutes, setTsExtraRoutes] = useState(
    (router.tailscale?.extraRoutes ?? []).join("\n"),
  );
  const [tsDisableOpen, setTsDisableOpen] = useState(false);

  const busy = fetcher.state !== "idle";

  useFetcherResult(fetcher, (data) => {
    if (data.error) {
      notifyActionError("Action failed", data.error);
      return;
    }
    if (data.ok) {
      notifyActionSuccess(
        "Done",
        data.intent === "set-tailscale"
          ? "Tailscale subnet router enabled"
          : data.intent === "clear-tailscale"
            ? "Tailscale subnet router disabled"
            : "Action completed",
      );
      setTsDisableOpen(false);
      refreshNow();
    }
  });

  return (
    <Stack gap="md">
      <DetailSection title="Tailscale subnet router">
        {router.tailscale?.enabled ? (
          <Stack gap="sm">
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <DetailField
                label="Backend"
                value={
                  router.tailscale.backendState ? (
                    <Group gap={6}>
                      <StatusBadge status={router.tailscale.backendState} />
                      {router.tailscale.online ? (
                        <Badge size="sm" variant="light" color="teal">
                          Online
                        </Badge>
                      ) : (
                        <Badge size="sm" variant="light" color="gray">
                          Offline
                        </Badge>
                      )}
                    </Group>
                  ) : (
                    "waiting for agent"
                  )
                }
              />
              <DetailField
                label="Tailnet IPv4"
                value={
                  router.tailscale.tailnetIPv4 ? (
                    <CopyableValue value={router.tailscale.tailnetIPv4} />
                  ) : (
                    "—"
                  )
                }
              />
              <DetailField
                label="MagicDNS"
                value={
                  router.tailscale.dnsName ? (
                    <CopyableValue value={router.tailscale.dnsName} />
                  ) : (
                    "—"
                  )
                }
              />
              <DetailField
                label="Auth Secret"
                value={
                  router.tailscale.secretName ? (
                    <Code>
                      {router.tailscale.secretName}
                      {router.tailscale.secretKey
                        ? ` / ${router.tailscale.secretKey}`
                        : ""}
                    </Code>
                  ) : (
                    "—"
                  )
                }
              />
            </SimpleGrid>
            {router.tailscale.hostname ? (
              <DetailField
                label="Hostname"
                value={<Code>{router.tailscale.hostname}</Code>}
              />
            ) : null}
            <DetailField
              label="Advertised routes"
              value={
                (router.tailscale.advertisedRoutes ?? []).length > 0 ? (
                  <Group gap={6} wrap="wrap">
                    {(router.tailscale.advertisedRoutes ?? []).map((cidr) => (
                      <Code key={cidr}>{cidr}</Code>
                    ))}
                  </Group>
                ) : (
                  "—"
                )
              }
            />
            {(router.tailscale.approvedRoutes ?? []).length > 0 ? (
              <DetailField
                label="Approved routes"
                value={
                  <Group gap={6} wrap="wrap">
                    {(router.tailscale.approvedRoutes ?? []).map((cidr) => (
                      <Code key={cidr}>{cidr}</Code>
                    ))}
                  </Group>
                }
              />
            ) : null}
            {router.tailscale.needsApproval ? (
              <Alert color="yellow" variant="light" title="Waiting for route approval">
                New subnet routes must be approved in the Tailscale admin console (or
                auto-approved via ACL <Code>autoApprovers</Code> for a tagged auth key).
              </Alert>
            ) : null}
            {router.tailscale.lastError ? (
              <Alert color="red" variant="light" title="Tailscale error">
                <Code block>{router.tailscale.lastError}</Code>
              </Alert>
            ) : null}
            <Group>
              <Button
                size="xs"
                color="red"
                variant="light"
                disabled={busy || router.vmMissing}
                onClick={() => setTsDisableOpen(true)}
              >
                Disable Tailscale
              </Button>
            </Group>
          </Stack>
        ) : !router.hasExternal ? (
          <Text size="sm" c="dimmed">
            Enable an external gateway on Overview first. The appliance has no default
            route on the pod NIC, so <Code>tailscaled</Code> cannot reach the Tailscale
            control plane.
          </Text>
        ) : router.vmMissing ? (
          <Text size="sm" c="dimmed">
            Recreate the appliance VM on the{" "}
            <Anchor
              component={Link}
              to={detailTabPath(routerPath(router), "appliance")}
              size="sm"
            >
              Appliance
            </Anchor>{" "}
            tab first.
          </Text>
        ) : (
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              Advertise attached VPC CIDRs to your tailnet. Create a tagged reusable auth
              key Secret in this namespace, then enable. The agent installs Tailscale if
              needed, joins, and programs <Code>tailscale0</Code> forwarding. DHCP/NAT
              keep working independently.
            </Text>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <TextInput
                label="Auth key Secret"
                description="Namespaced Secret the agent can GET"
                value={tsSecretName}
                onChange={(e) => setTsSecretName(e.currentTarget.value)}
              />
              <TextInput
                label="Secret key"
                value={tsSecretKey}
                onChange={(e) => setTsSecretKey(e.currentTarget.value)}
              />
            </SimpleGrid>
            <TextInput
              label="Hostname (optional)"
              placeholder={`kmc-${router.namespace}-${router.name}`}
              value={tsHostname}
              onChange={(e) => setTsHostname(e.currentTarget.value)}
            />
            <Textarea
              label="Extra routes (optional)"
              description="One IPv4 CIDR per line, in addition to attached VPC CIDRs"
              minRows={2}
              value={tsExtraRoutes}
              onChange={(e) => setTsExtraRoutes(e.currentTarget.value)}
            />
            <Button
              size="xs"
              loading={busy && fetcher.formData?.get("intent") === "set-tailscale"}
              disabled={busy || !tsSecretName.trim()}
              onClick={() => {
                const fd = new FormData();
                fd.set("intent", "set-tailscale");
                fd.set("secretName", tsSecretName.trim());
                fd.set("secretKey", tsSecretKey.trim() || "TS_AUTHKEY");
                if (tsHostname.trim()) fd.set("hostname", tsHostname.trim());
                if (tsExtraRoutes.trim()) fd.set("extraRoutes", tsExtraRoutes);
                void fetcher.submit(fd, {
                  method: "post",
                  action: routerPath(router),
                });
              }}
            >
              Enable Tailscale
            </Button>
          </Stack>
        )}
      </DetailSection>

      <ConfirmActionModal
        opened={tsDisableOpen}
        onClose={() => setTsDisableOpen(false)}
        title="Disable Tailscale"
        confirmLabel="Disable"
        confirmColor="red"
        loading={busy}
        message={
          <>
            The agent will stop advertising subnet routes and run{" "}
            <Code>tailscale down</Code>. The node stays in the tailnet until you remove it
            from the admin console. DHCP and SNAT are unchanged.
          </>
        }
        onConfirm={() => {
          const fd = new FormData();
          fd.set("intent", "clear-tailscale");
          void fetcher.submit(fd, {
            method: "post",
            action: routerPath(router),
          });
          setTsDisableOpen(false);
        }}
      />
    </Stack>
  );
}
