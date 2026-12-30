import { Badge, Code, Group, SimpleGrid, Stack, Text } from "@mantine/core";
import {
  ClampedText,
  ConditionsSection,
  DetailField,
  DetailSection,
  ResourceLink,
} from "~/ui";
import { instanceTypePath, sizeLabel } from "~/lib/format";
import { useVmDetail, volumeHref } from "~/vms/vm-detail-shared";

export default function VmDetailsTab() {
  const { vm } = useVmDetail();
  const rootVolume =
    vm.volumes.find((v) => v.kind === "DataVolume" && v.linkName) ?? null;
  const rootVolumeHref = rootVolume
    ? volumeHref(vm.cluster, vm.namespace, rootVolume)
    : null;

  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        <DetailSection title="Overview">
          <SimpleGrid cols={2} spacing="sm">
            <DetailField label="Node" value={vm.nodeName} />
            <DetailField label="Run strategy" value={vm.runStrategy} />
            <DetailField label="Size" value={sizeLabel(vm)} />
            <DetailField
              label="Disk"
              value={
                vm.disk && rootVolumeHref ? (
                  <ResourceLink to={rootVolumeHref}>{vm.disk}</ResourceLink>
                ) : (
                  vm.disk
                )
              }
            />
            <DetailField
              label="Instance type"
              value={
                vm.instanceType ? (
                  <ResourceLink
                    to={instanceTypePath({
                      cluster: vm.cluster,
                      name: vm.instanceType,
                    })}
                  >
                    {vm.instanceType}
                  </ResourceLink>
                ) : undefined
              }
            />
            <DetailField label="Architecture" value={vm.architecture} />
          </SimpleGrid>
        </DetailSection>

        <DetailSection title="Guest agent">
          {!vm.hasVmi ? (
            <Text size="sm" c="dimmed">
              No live VMI — guest agent is only available while the VM is running.
            </Text>
          ) : (
            <Stack gap="sm">
              <SimpleGrid cols={2} spacing="sm">
                <DetailField
                  label="Agent"
                  value={
                    <Group gap={6} wrap="nowrap">
                      <Badge
                        size="sm"
                        variant="light"
                        color={vm.guestAgent?.connected ? "teal" : "gray"}
                      >
                        {vm.guestAgent?.connected ? "connected" : "not connected"}
                      </Badge>
                      {vm.guestAgent?.guestAgentVersion ? (
                        <Text size="xs" c="dimmed">
                          v{vm.guestAgent.guestAgentVersion}
                        </Text>
                      ) : null}
                    </Group>
                  }
                />
                <DetailField label="Hostname" value={vm.guestAgent?.hostname} />
                <DetailField
                  label="OS"
                  value={
                    vm.guestAgent?.osPrettyName || vm.guestAgent?.osName || undefined
                  }
                />
                <DetailField label="Version" value={vm.guestAgent?.osVersion} />
                <DetailField
                  label="Kernel"
                  value={
                    vm.guestAgent?.osKernelRelease ? (
                      <Code>{vm.guestAgent.osKernelRelease}</Code>
                    ) : undefined
                  }
                />
                <DetailField
                  label="Arch"
                  value={
                    vm.guestAgent?.osMachine ? (
                      <Code>{vm.guestAgent.osMachine}</Code>
                    ) : undefined
                  }
                />
                <DetailField label="Timezone" value={vm.guestAgent?.timezone} />
                <DetailField
                  label="OS id"
                  value={
                    vm.guestAgent?.osId ? <Code>{vm.guestAgent.osId}</Code> : undefined
                  }
                />
              </SimpleGrid>
              {vm.guestAgent?.osKernelVersion ? (
                <div>
                  <Text size="xs" c="dimmed" mb={2}>
                    Kernel version
                  </Text>
                  <ClampedText size="sm" c="dimmed" lineClamp={2}>
                    {vm.guestAgent.osKernelVersion}
                  </ClampedText>
                </div>
              ) : null}
            </Stack>
          )}
          {vm.hasVmi && !vm.guestAgent?.connected && (
            <Text size="xs" c="dimmed" mt="sm">
              Install and enable qemu-guest-agent in the guest for soft reboot, hostname,
              and richer OS info.
            </Text>
          )}
        </DetailSection>
      </SimpleGrid>

      <ConditionsSection conditions={vm.conditions} />
    </Stack>
  );
}
