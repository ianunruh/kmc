import { Code, SimpleGrid, Stack } from "@mantine/core";
import { useRouteLoaderData } from "react-router";
import { CopyableValue, DetailField, DetailSection } from "~/ui";
import type { loader as detailLoader } from "./object-storage.$cluster.$namespace.$name";

const LAYOUT_ID = "routes/object-storage.$cluster.$namespace.$name";

export default function ObjectStorageOverviewTab() {
  const data = useRouteLoaderData(LAYOUT_ID) as Awaited<ReturnType<typeof detailLoader>>;
  const { bucket, externalEndpoint } = data;

  return (
    <Stack gap="md">
      <DetailSection title="Overview">
        <SimpleGrid cols={{ base: 2, md: 3 }} spacing="sm">
          <DetailField
            label="Bucket name"
            value={
              bucket.bucketName ? (
                <Code style={{ fontSize: 12 }}>{bucket.bucketName}</Code>
              ) : undefined
            }
          />
          <DetailField
            label="External endpoint"
            value={
              externalEndpoint ? <CopyableValue value={externalEndpoint} /> : undefined
            }
          />
          <DetailField
            label="Requested bucket"
            value={
              bucket.requestedBucketName ? (
                <Code style={{ fontSize: 12 }}>{bucket.requestedBucketName}</Code>
              ) : undefined
            }
          />
          <DetailField
            label="Generate prefix"
            value={
              bucket.generateBucketName ? (
                <Code style={{ fontSize: 12 }}>{bucket.generateBucketName}</Code>
              ) : undefined
            }
          />
          <DetailField label="Storage class" value={bucket.storageClass} />
          <DetailField
            label="ObjectBucket"
            value={
              bucket.objectBucketName ? (
                <Code style={{ fontSize: 12 }}>{bucket.objectBucketName}</Code>
              ) : undefined
            }
          />
          <DetailField
            label="Ownership"
            value={bucket.managedByKmc ? "kmc" : "external"}
          />
          <DetailField
            label="UID"
            value={bucket.uid ? <Code>{bucket.uid}</Code> : undefined}
          />
        </SimpleGrid>
      </DetailSection>
    </Stack>
  );
}
