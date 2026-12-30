import {
  Button,
  Code,
  Group,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from "@mantine/core";
import { IconPlus } from "@tabler/icons-react";
import { useState } from "react";
import { useFetcher } from "react-router";
import { notifyActionError, notifyActionSuccess } from "~/lib/action-feedback";
import { useFetcherResult } from "~/lib/use-fetcher-result";
import { ConfirmActionModal, CopyableValue, DetailSection, ResourceTable } from "~/ui";
import { StatusBadge } from "~/ui/status-badge";
import type { loadVmDns } from "./dns.server";
import type { VmDetailActionResult } from "./vm-detail-shared";

type Dns = NonNullable<Awaited<ReturnType<typeof loadVmDns>>>;
type Binding = NonNullable<Dns["bindings"]>[number];

export function VmDnsSection({ dns }: { dns: Dns }) {
  const [editing, setEditing] = useState<Binding | "new" | null>(null);
  const [removing, setRemoving] = useState<Binding | null>(null);
  const fetcher = useFetcher<VmDetailActionResult>();
  const busy = fetcher.state !== "idle";
  useFetcherResult(fetcher, (data) => {
    if (data.error) {
      notifyActionError("DNS change failed", data.error);
    } else if (data.ok) {
      setEditing(null);
      setRemoving(null);
      notifyActionSuccess(
        "DNS names",
        data.intent === "remove-dns" ? "Binding removed" : "Binding saved",
      );
    }
  });

  if (!dns.bindings) {
    return (
      <DetailSection title="DNS names">
        <Text size="sm" c="orange">
          {dns.error}
        </Text>
      </DetailSection>
    );
  }
  const { bindings, targets, zones, vmUid } = dns;
  const current = editing === "new" ? null : editing;
  const selected = current
    ? targets.find(
        ({ ref }) => ref.kind === current.target.kind && ref.name === current.target.name,
      )
    : targets.length === 1
      ? targets[0]
      : undefined;
  return (
    <DetailSection
      title="DNS names"
      actions={
        <Button
          size="xs"
          variant="light"
          color="teal"
          leftSection={<IconPlus size={14} />}
          disabled={busy || !targets.length}
          onClick={() => setEditing("new")}
        >
          Bind name
        </Button>
      }
    >
      <Stack gap="sm">
        {bindings.length > 0 && (
          <ResourceTable
            compact
            minWidth={560}
            headers={["Hostname", "Target", "Status", ""]}
          >
            {bindings.map((binding) => (
              <Table.Tr key={binding.uid}>
                <Table.Td>
                  <CopyableValue value={binding.hostname} />
                </Table.Td>
                <Table.Td>
                  {binding.status?.address ? (
                    <CopyableValue value={binding.status.address} />
                  ) : (
                    <Code>{binding.target.name}</Code>
                  )}
                  <Text size="xs" c="dimmed">
                    {binding.target.kind === "FloatingIP"
                      ? "Floating IP"
                      : "Allocated IPv4"}
                  </Text>
                </Table.Td>
                <Table.Td>
                  <StatusBadge status={binding.status?.phase ?? "Pending"} />
                  {binding.status?.message && (
                    <Text size="xs" c="dimmed" maw={300}>
                      {binding.status.message}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <Group gap="xs" justify="flex-end">
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      disabled={busy || !targets.length}
                      onClick={() => setEditing(binding)}
                    >
                      Change target
                    </Button>
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="red"
                      disabled={busy}
                      onClick={() => setRemoving(binding)}
                    >
                      Remove
                    </Button>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </ResourceTable>
        )}
        {!targets.length ? (
          <Text size="sm" c="dimmed">
            Binding a name requires a KMC IPv4 allocation or an associated floating IP.
          </Text>
        ) : (
          !bindings.length && (
            <Text size="sm" c="dimmed">
              Point a hostname under {zones.join(" or ")} to an address on this VM.
            </Text>
          )
        )}
      </Stack>
      <Modal
        opened={!!editing}
        onClose={() => setEditing(null)}
        title={current ? "Change DNS target" : "Bind DNS name"}
        centered
      >
        <fetcher.Form method="post" key={current?.uid ?? "new"}>
          <input
            type="hidden"
            name="intent"
            value={current ? "change-dns" : "bind-dns"}
          />
          <input type="hidden" name="vmUid" value={vmUid} />
          {current && <input type="hidden" name="bindingUid" value={current.uid} />}
          <Stack gap="md">
            <TextInput
              name="hostname"
              label="Hostname"
              placeholder={`web.${zones[0]}`}
              description={`Use an available hostname under ${zones.join(" or ")}.`}
              defaultValue={current?.hostname}
              readOnly={!!current}
              required
              maxLength={254}
              autoCapitalize="none"
              spellCheck={false}
            />
            <Select
              name="target"
              label="IPv4 address"
              placeholder="Choose an address"
              required
              data={targets.map(({ value, label }) => ({ value, label }))}
              defaultValue={selected?.value}
              allowDeselect={false}
            />
            <Text size="sm" c="dimmed">
              Anyone can look up a private IP published in public DNS. Connecting still
              requires a route to the address.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" disabled={busy} onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="submit" color="teal" loading={busy}>
                {current ? "Save target" : "Bind name"}
              </Button>
            </Group>
          </Stack>
        </fetcher.Form>
      </Modal>
      <ConfirmActionModal
        opened={!!removing}
        onClose={() => setRemoving(null)}
        title="Remove DNS name"
        confirmColor="red"
        confirmLabel="Remove"
        loading={busy}
        message={
          <>
            Remove <Code>{removing?.hostname}</Code> from DNS? The VM keeps its address.
            Cached answers may persist briefly.
          </>
        }
        onConfirm={() => {
          if (!removing) return;
          void fetcher.submit(
            {
              intent: "remove-dns",
              hostname: removing.hostname,
              bindingUid: removing.uid,
              vmUid,
            },
            { method: "post" },
          );
        }}
      />
    </DetailSection>
  );
}
