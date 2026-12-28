import { useState } from "react";
import { Alert, Anchor, Button, Stack, Text, Title } from "@mantine/core";
import { IconBrandGithub } from "@tabler/icons-react";
import { Link, redirect, useNavigation } from "react-router";
import type { Route } from "./+types/login";
import { pageTitle } from "~/lib/brand";
import { allowedGithubOrgs } from "~/lib/auth/github.server";
import { isImpersonateMode } from "~/lib/auth/mode.server";
import { safeReturnTo } from "~/lib/auth/paths.server";
import { getSession } from "~/lib/auth/session.server";
import { Brand } from "~/shell/brand";
import { ConsolePaper } from "~/ui";
import { tracedLoader } from "~/lib/request-traces.server";

export function meta(_args: Route.MetaArgs) {
  return [{ title: pageTitle("Sign in") }];
}

export const loader = tracedLoader(async ({ request }: Route.LoaderArgs) => {
  const session = await getSession(request).catch(() => null);
  if (session?.user) {
    throw redirect("/");
  }
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  const returnTo = safeReturnTo(url.searchParams.get("returnTo"));
  const allowedOrgs = allowedGithubOrgs();
  return {
    error,
    returnTo,
    impersonateMode: isImpersonateMode(),
    organizations: new Intl.ListFormat("en", { type: "disjunction" }).format(allowedOrgs),
  };
});

export default function LoginPage({ loaderData }: Route.ComponentProps) {
  const { error, returnTo, impersonateMode, organizations } = loaderData;
  const href = `/auth/github?returnTo=${encodeURIComponent(returnTo)}`;
  const navigation = useNavigation();
  const [clicked, setClicked] = useState(false);

  // Cover click → /auth/github hop and in-app transitions
  const signingIn = clicked || navigation.state !== "idle";

  return (
    <Stack w="100%" maw={430} mx="auto" gap="lg">
      <Brand />
      <ConsolePaper p="xl">
        <Stack gap="md">
          <Title order={1} size="h2">
            Sign in
          </Title>
          <Text size="sm" c="dimmed">
            {organizations
              ? `Use a GitHub account that belongs to ${organizations}.`
              : "Manage your dev boxes, virtual machines, and networks in one place."}
          </Text>

          {!impersonateMode && (
            <Alert color="yellow" title="Local kubeconfig mode">
              Cluster requests use your local kubeconfig. Sign in to{" "}
              <Anchor component={Link} to="/me">
                preview your GitHub identity
              </Anchor>
              .
            </Alert>
          )}

          {error && !signingIn && (
            <Alert color="red" title="Sign-in failed">
              {error}
            </Alert>
          )}

          <Button
            component="a"
            href={href}
            leftSection={<IconBrandGithub size={18} />}
            fullWidth
            loading={signingIn}
            disabled={signingIn}
            onClick={() => setClicked(true)}
          >
            {signingIn ? "Redirecting to GitHub…" : "Sign in with GitHub"}
          </Button>
        </Stack>
      </ConsolePaper>
    </Stack>
  );
}
