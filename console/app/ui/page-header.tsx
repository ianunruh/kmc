import { Group, Stack, Text, Title } from "@mantine/core";
import type { ReactNode } from "react";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <Group className="kmc-page-header" justify="space-between" align="center" gap="sm">
      <Stack gap={5} className="kmc-page-heading">
        <Title order={2}>{title}</Title>
        {description != null && (
          <Text size="sm" c="dimmed">
            {description}
          </Text>
        )}
      </Stack>
      {actions != null && <Group gap="sm">{actions}</Group>}
    </Group>
  );
}
