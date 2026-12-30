import { SimpleGrid } from "@mantine/core";
import { useRouteLoaderData } from "react-router";
import { DetailField, DetailSection, ResourceLink } from "~/ui";
import { vmsListPath } from "~/lib/format";
import type { loader as detailLoader } from "./instancetypes.$cluster.$name";

const LAYOUT_ID = "routes/instancetypes.$cluster.$name";

export default function InstanceTypeOverviewTab() {
  const data = useRouteLoaderData(LAYOUT_ID) as Awaited<ReturnType<typeof detailLoader>>;
  const { it } = data;

  return (
    <DetailSection title="Overview">
      <SimpleGrid cols={2} spacing="sm">
        <DetailField label="Size" value={it.size || "—"} />
        <DetailField label="CPU" value={it.cpu ? `${it.cpu} cores` : "—"} />
        <DetailField label="Memory" value={it.memory || "—"} />
        <DetailField label="Vendor" value={it.vendor || "—"} />
        {it.commonVersion && (
          <DetailField label="common-instancetypes" value={it.commonVersion} />
        )}
        <DetailField
          label="VMs using type"
          value={
            <ResourceLink
              to={vmsListPath({
                cluster: it.cluster,
                instancetype: it.name,
              })}
            >
              View VMs
            </ResourceLink>
          }
        />
      </SimpleGrid>
    </DetailSection>
  );
}
