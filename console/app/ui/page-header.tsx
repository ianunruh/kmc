import { ScopedLink as Link } from "~/shell/scope";
import { Anchor, Group, Stack, Text, Title } from "@mantine/core";
import { IconArrowLeft } from "@tabler/icons-react";
import type { ReactNode } from "react";

export function PageHeader({
  back,
  title,
  status,
  description,
  facts,
  actions,
}: {
  back?: { label: string; to: string };
  title: string;
  /** Resource status and phase. Descriptive fields belong in facts. */
  status?: ReactNode;
  description?: ReactNode;
  facts?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <Group className="kmc-page-header" justify="space-between" gap="sm">
      <Stack
        gap={back ? "xs" : 5}
        className="kmc-page-heading"
        flex={facts ? "1 1 100%" : undefined}
      >
        {back && (
          <Anchor component={Link} to={back.to} size="sm" c="dimmed" w="fit-content">
            <Group component="span" gap={4}>
              <IconArrowLeft size={14} aria-hidden />
              {back.label}
            </Group>
          </Anchor>
        )}
        <Group gap="sm">
          <Title order={2}>{title}</Title>
          {status}
        </Group>
        {description != null && (
          <Text size="sm" c="dimmed">
            {description}
          </Text>
        )}
      </Stack>
      {facts && <dl className="kmc-page-facts">{facts}</dl>}
      {actions && <Group gap={facts ? "xs" : "sm"}>{actions}</Group>}
    </Group>
  );
}

export function PageHeaderFact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children ?? "—"}</dd>
    </div>
  );
}
