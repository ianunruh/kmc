import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { IconAlertCircle, IconRefresh } from "@tabler/icons-react";
import { Link, useLocation } from "react-router";
import { sessionError } from "~/lib/auth/session-error";
import { describeRouteError } from "~/lib/route-error";
import { SessionPrompt } from "./session-prompt";

export function RouteError({ error }: { error: unknown }) {
  const { pathname, search, hash } = useLocation();
  const prompt = sessionError(error);
  if (prompt) return <SessionPrompt title={prompt} />;
  const { title, message } = describeRouteError(error);
  return (
    <Stack gap="sm" maw="42rem" mx="auto" my="lg" style={{ overflowWrap: "anywhere" }}>
      <Alert color="red" title={title} icon={<IconAlertCircle size={18} />}>
        <Text size="sm" style={{ whiteSpace: "pre-wrap" }}>
          {message}
        </Text>
        <Text size="xs" ff="monospace" c="dimmed" mt="xs">
          {pathname}
        </Text>
        {import.meta.env?.DEV && error instanceof Error && error.stack && (
          <pre style={{ overflow: "auto" }}>{error.stack}</pre>
        )}
      </Alert>
      <Group gap="xs">
        <Button
          component={Link}
          reloadDocument
          to={{ pathname, search, hash }}
          leftSection={<IconRefresh size={16} />}
        >
          Reload page
        </Button>
        <Button component={Link} to="/" variant="default">
          Console home
        </Button>
      </Group>
    </Stack>
  );
}
