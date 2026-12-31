import { Stack, Text } from "@mantine/core";
import type { Route } from "./+types/caches.$cluster.$namespace.$name.yaml";
import { getCacheYaml } from "~/caches/caches.server";
import { YamlPanel } from "~/ui";

export async function loader({ params }: Route.LoaderArgs) {
  return getCacheYaml(params);
}
export default function CacheYaml({ loaderData }: Route.ComponentProps) {
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        Selected fields only. Inline configuration, annotations and container arguments
        are omitted to protect credentials.
      </Text>
      <YamlPanel yaml={loaderData} />
    </Stack>
  );
}
