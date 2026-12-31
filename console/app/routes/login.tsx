import { Alert, Anchor, Button, Stack, Text, Title } from "@mantine/core";
import { IconBrandGithub } from "@tabler/icons-react";
import { Link, redirect, useNavigation } from "react-router";
import type { Route } from "./+types/login";
import { pageTitle } from "~/lib/brand";
import { allowedGithubOrgs } from "~/lib/auth/github.server";
import { getRequestSession } from "~/lib/auth/middleware.server";
import { isEdgeOidc, isImpersonateMode } from "~/lib/auth/mode.server";
import { safeReturnTo } from "~/lib/auth/paths.server";
import { useSignIn } from "~/lib/auth/sign-in";
import { Brand } from "~/shell/brand";
import { ConsolePaper } from "~/ui";

export function meta(_args: Route.MetaArgs) {
  return [{ title: pageTitle("Sign in") }];
}

export function loader({ request }: Route.LoaderArgs) {
  if (isEdgeOidc()) throw redirect("/");
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  const returnTo = safeReturnTo(url.searchParams.get("returnTo"));
  if (getRequestSession()?.user) throw redirect(returnTo);
  const allowedOrgs = allowedGithubOrgs();
  return {
    error,
    returnTo,
    impersonateMode: isImpersonateMode(),
    organizations: new Intl.ListFormat("en", { type: "disjunction" }).format(allowedOrgs),
  };
}

export default function LoginPage({ loaderData }: Route.ComponentProps) {
  const { error, returnTo, impersonateMode, organizations } = loaderData;
  const href = `/auth/github?returnTo=${encodeURIComponent(returnTo)}`;
  const navigation = useNavigation();
  const {
    signIn,
    signingIn: clicked,
    waiting,
  } = useSignIn(() => window.location.assign(href));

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
            {waiting
              ? "Sign-in is in progress in another tab. This page will reconnect when it finishes."
              : organizations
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
            onClick={signIn}
          >
            {signingIn
              ? "Redirecting to GitHub…"
              : waiting
                ? "Sign in here instead"
                : "Sign in with GitHub"}
          </Button>
        </Stack>
      </ConsolePaper>
    </Stack>
  );
}
