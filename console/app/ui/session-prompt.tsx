import { Button, Stack, Text, Title } from "@mantine/core";
import { IconLogin, IconRefresh } from "@tabler/icons-react";
import { Link, useLocation } from "react-router";
import { SESSION_ENDED, type SessionMessage } from "~/lib/auth/session-error";
import { useSignIn } from "~/lib/auth/sign-in";
import { pageTitle } from "~/lib/brand";
import { Brand } from "~/shell/brand";
import { ConsolePaper } from "./console-paper";

export function SessionPrompt({
  title,
  fullPage = false,
}: {
  title: SessionMessage;
  fullPage?: boolean;
}) {
  const { pathname, search } = useLocation();
  const ended = title === SESSION_ENDED;

  const { signIn, signingIn, waiting } = useSignIn(async () => {
    // Consume Envoy's redirect to / so the next GET starts SSO on this page.
    // Never replay a form submission or accept a return URL from the query.
    const response = await fetch("/logout", {
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    window.location.replace(
      response?.type === "opaqueredirect"
        ? window.location.href.split("#")[0]
        : "/logout",
    );
  });

  return (
    <Stack w="100%" maw={430} mx="auto" gap="lg">
      {fullPage && <title>{pageTitle(title)}</title>}
      {fullPage && <Brand />}
      <ConsolePaper p="xl">
        <Stack gap="md">
          <Title order={fullPage ? 1 : 2} size="h2" style={{ textWrap: "balance" }}>
            {title}
          </Title>
          <Text size="sm" c="dimmed">
            {waiting
              ? "Sign-in is in progress in another tab. This page will reconnect when it finishes."
              : ended
                ? "Your sign-in can expire even while the console is open. Sign in again to return to this page."
                : "Your session may have expired, or the sign-in service may be temporarily unavailable."}
          </Text>
          {!ended && !waiting && (
            <Button
              component={Link}
              reloadDocument
              to={{ pathname, search }}
              leftSection={<IconRefresh size={16} />}
              fullWidth
            >
              Try again
            </Button>
          )}
          <Button
            component="a"
            href="/logout"
            variant={ended ? "filled" : "default"}
            leftSection={<IconLogin size={18} />}
            fullWidth
            loading={signingIn}
            onClick={signIn}
          >
            {waiting ? "Sign in here instead" : "Sign in again"}
          </Button>
        </Stack>
      </ConsolePaper>
    </Stack>
  );
}
