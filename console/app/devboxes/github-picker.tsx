import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Group,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { useFetcher, useLocation } from "react-router";
import { useFetcherResult } from "~/lib/use-fetcher-result";
import { useEffect, useState } from "react";
import type { SetupStatus } from "./codex";

type Selection = { id: number; name: string; write: boolean };
export type PickerResult = {
  options?: Selection[];
  active?: { repo: string; write: boolean } | null;
  error?: string;
  checkedOut?: SetupStatus;
};

export function GitHubPicker({
  uid,
  slug,
  connected,
  ready,
  onReady,
}: {
  onReady: () => void;
  uid: string;
  slug: string;
  connected: boolean;
  ready: boolean;
}) {
  const { pathname } = useLocation();
  const accounts = useFetcher<PickerResult>();
  const repos = useFetcher<PickerResult>();
  const checkout = useFetcher<PickerResult>();
  const [active, setActive] = useState<PickerResult["active"]>();
  const [org, setOrg] = useState("");
  const [repository, setRepository] = useState("");
  const [write, setWrite] = useState(false);
  const { submit } = checkout;
  useEffect(() => {
    void submit(
      { uid, intent: "git-status" },
      { method: "post", defaultShouldRevalidate: false },
    );
  }, [submit, uid]);
  useFetcherResult(checkout, (result) => {
    if (result.active !== undefined) setActive(result.active);
    if (result.checkedOut) onReady();
    if (result.active === null) {
      setRepository("");
      setOrg("");
      setWrite(false);
    }
  });
  const selected = repos.data?.options?.find((item) => String(item.id) === repository);
  const busy = checkout.state !== "idle";
  const error = checkout.data?.error || repos.data?.error || accounts.data?.error;

  const options = (rows?: Selection[]) =>
    rows?.map((r) => ({ label: r.name, value: String(r.id) })) ?? [];
  const opts = { method: "post", defaultShouldRevalidate: false } as const;
  return (
    <Stack gap="xs">
      <Text fw={600} size="sm">
        GitHub repository
      </Text>
      {error && <Alert color="red">{error}</Alert>}
      {active === undefined && checkout.data?.error && (
        <Group>
          <Button
            size="xs"
            variant="light"
            loading={busy}
            onClick={() => void submit({ uid, intent: "git-status" }, opts)}
          >
            Retry GitHub access
          </Button>
        </Group>
      )}
      {active === null && !ready && (
        <Text size="xs" c="dimmed">
          Start the box and finish installation to select a repository.
        </Text>
      )}
      {active && (
        <>
          <Text size="sm">
            {active.repo} · {active.write ? "Read and push" : "Read only"}
          </Text>
          <Text size="xs" c="dimmed">
            Git requests access automatically. Disconnecting stops new credentials and
            keeps local files. Issued tokens can work for up to one hour.
          </Text>
          <Group>
            <Button
              size="xs"
              color="red"
              variant="subtle"
              loading={busy}
              onClick={() => void checkout.submit({ uid, intent: "git-revoke" }, opts)}
            >
              Disconnect repository
            </Button>
          </Group>
        </>
      )}
      {active === null && ready && (
        <>
          <Group gap="xs">
            {connected && (
              <Button
                size="xs"
                variant="light"
                loading={accounts.state !== "idle"}
                disabled={busy}
                onClick={() => {
                  setOrg("");
                  setRepository("");
                  setWrite(false);
                  void accounts.submit({ uid, intent: "installations" }, opts);
                }}
              >
                Choose repository
              </Button>
            )}
            <Button
              component="a"
              href={"/dev-boxes/github?back=" + encodeURIComponent(pathname)}
              size="xs"
              variant={connected ? "subtle" : "light"}
            >
              {connected ? "Reconnect GitHub" : "Connect GitHub"}
            </Button>
            <Anchor
              size="xs"
              target="_blank"
              rel="noopener noreferrer"
              href={"https://github.com/apps/" + slug + "/installations/new"}
            >
              Install GitHub App
            </Anchor>
          </Group>
          {accounts.data?.options &&
            (accounts.data.options.length ? (
              <Select
                label="GitHub account"
                disabled={busy}
                data={options(accounts.data.options)}
                value={org || null}
                onChange={(v) => {
                  setOrg(v ?? "");
                  setRepository("");
                  setWrite(false);
                  if (v)
                    void repos.submit(
                      { uid, intent: "repositories", installation: v },
                      opts,
                    );
                }}
              />
            ) : (
              <Text size="sm">
                Install the GitHub App on a repository or request approval from its owner.
              </Text>
            ))}
          {org && (
            <Select
              label="Repository"
              searchable
              disabled={busy || repos.state !== "idle"}
              data={options(repos.data?.options)}
              value={repository || null}
              nothingFoundMessage="No accessible repositories"
              onChange={(v) => {
                setRepository(v ?? "");
                setWrite(false);
              }}
            />
          )}
          {selected && (
            <>
              {selected.write && (
                <Checkbox
                  label="Allow push as the GitHub App"
                  checked={write}
                  disabled={busy}
                  onChange={(e) => setWrite(e.currentTarget.checked)}
                />
              )}
              <Text size="xs" c="dimmed">
                Git requests short-lived credentials when needed, including after a
                reboot. Code on this box can use the selected access until you disconnect.
                Local changes are preserved.
              </Text>
              <Group>
                <Button
                  size="xs"
                  loading={busy}
                  onClick={() =>
                    void checkout.submit(
                      {
                        uid,
                        intent: "checkout",
                        installation: org,
                        repository,
                        write: String(write),
                      },
                      opts,
                    )
                  }
                >
                  Connect repository
                </Button>
              </Group>
            </>
          )}
        </>
      )}
      {checkout.data?.checkedOut?.workspace && (
        <Alert color="teal">Ready in {checkout.data.checkedOut.workspace}</Alert>
      )}
    </Stack>
  );
}
