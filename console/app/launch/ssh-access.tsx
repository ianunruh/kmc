import {
  Alert,
  Anchor,
  Button,
  Group,
  Input,
  Radio,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { IconBrandGithub, IconKey, IconRefresh } from "@tabler/icons-react";
import { useId, useState } from "react";
import { Link, useFetcher, useLocation } from "react-router";
import { PublicKeyInput } from "~/ssh-keys/public-key-input";
import type { loader } from "~/routes/api.ssh-keys.github";
import type { LaunchContext } from "./launch.server";

type Mode = "github" | "saved" | "paste" | "later";
type Access = LaunchContext["access"];

export function useLaunchKey(account: Access, allowLater = false) {
  const { saved, verified } = account;
  const [choice, setChoice] = useState<Mode>();
  const [savedId, setSavedId] = useState(saved[0]?.id ?? "");
  const [fingerprint, setFingerprint] = useState("");
  const [paste, setPaste] = useState("");
  const github = useFetcher<typeof loader>();
  const keys =
    github.data && "keys" in github.data && github.data.login === account.login
      ? github.data.keys
      : undefined;
  const selected = keys?.find((k) => k.fingerprint === fingerprint);
  const stored = saved.find((k) => k.id === savedId);
  const mode =
    choice && (choice !== "later" || allowLater)
      ? choice
      : saved.length
        ? "saved"
        : allowLater
          ? "later"
          : verified
            ? "github"
            : "paste";
  const fields: Record<string, string> = { sshKeyMode: mode };
  let label = "";
  if (mode === "later") label = "Pair after creation";
  if (mode === "paste") {
    fields.sshPublicKey = paste.trim();
    if (/^(?:ssh-|ecdsa-|sk-)[\w@.-]+\s+[A-Za-z0-9+/]+=*(?:\s|$)/.test(paste.trim()))
      label = "Public key";
  }
  if (mode === "saved" && stored) {
    fields.savedSshKeyId = stored.id;
    label = stored.name;
  }
  if (mode === "github" && selected && github.state === "idle") {
    fields.githubFingerprint = selected.fingerprint;
    label = "GitHub · " + selected.fingerprint.slice(7, 18) + "…";
  }
  function loadKeys() {
    setFingerprint("");
    void github.load("/api/ssh-keys/github");
  }
  return {
    mode,
    fields,
    label,
    account,
    allowLater,
    github,
    keys,
    stored,
    paste,
    setPaste,
    fingerprint,
    setFingerprint,
    setSavedId,
    loadKeys,
    choose: (m: Mode) => {
      setChoice(m);
      if (m === "github" && verified && !github.data && github.state === "idle")
        loadKeys();
    },
  };
}
export type LaunchKey = ReturnType<typeof useLaunchKey>;

export function GithubSignIn({ canSignIn }: { canSignIn: boolean }) {
  const location = useLocation();
  return canSignIn ? (
    <Button
      component="a"
      variant="light"
      size="xs"
      leftSection={<IconBrandGithub size={16} />}
      href={
        "/auth/github?returnTo=" + encodeURIComponent(location.pathname + location.search)
      }
    >
      Sign in with GitHub
    </Button>
  ) : (
    <Text size="sm" c="dimmed">
      GitHub sign-in is unavailable on this console.
    </Text>
  );
}

export function SshAccess({ access }: { access: LaunchKey }) {
  const { account, mode, github, keys, stored } = access;
  const savedKeyId = useId();
  const loading = github.state !== "idle";
  const methods: Array<{ id: Mode; title: string }> = [
    { id: "github", title: "GitHub" },
    ...(account.saved.length ? [{ id: "saved" as const, title: "Saved keys" }] : []),
    { id: "paste", title: "Upload or paste" },
    ...(access.allowLater ? [{ id: "later" as const, title: "Pair later" }] : []),
  ];
  return (
    <Stack gap="sm">
      <div role="group" aria-label="SSH key source" className="launch-methods">
        {methods.map(({ id, title }) => (
          <Button
            type="button"
            size="sm"
            key={id}
            variant={mode === id ? "light" : "default"}
            aria-pressed={mode === id}
            onClick={() => access.choose(id)}
            leftSection={
              id === "github" ? (
                <IconBrandGithub size={16} />
              ) : id === "saved" ? (
                <IconKey size={16} />
              ) : undefined
            }
          >
            {title}
          </Button>
        ))}
      </div>
      {account.savedUnavailable && (
        <Alert color="yellow">
          Saved keys are unavailable. You can still use a public key from this computer or
          GitHub.
        </Alert>
      )}
      {mode === "later" && (
        <Text size="sm" c="dimmed">
          After creation, open <strong>Overview → Set up on this computer</strong>.
          Desktop Codex can help create a key and add the SSH connection.
        </Text>
      )}
      {mode === "saved" && (
        <>
          <div>
            <Group justify="space-between" align="baseline" gap="xs">
              <Input.Label htmlFor={savedKeyId} required>
                Saved public key
              </Input.Label>
              <Anchor component={Link} to="/ssh-keys" target="_blank" size="xs">
                Manage
              </Anchor>
            </Group>
            <Select
              id={savedKeyId}
              allowDeselect={false}
              required
              data={account.saved.map((k) => ({ value: k.id, label: k.name }))}
              value={stored?.id ?? null}
              onChange={(id) => access.setSavedId(id ?? "")}
            />
          </div>
          {stored && (
            <Text ff="monospace" size="xs" className="launch-wrap">
              {stored.fingerprint}
            </Text>
          )}
        </>
      )}
      {mode === "paste" && (
        <PublicKeyInput
          label="SSH public key"
          required
          description="Choose the .pub file from this computer or paste its single line."
          value={access.paste}
          onChange={access.setPaste}
        />
      )}
      {mode === "github" &&
        (account.verified ? (
          <>
            <Group justify="space-between" gap="xs">
              <Text size="sm">
                Public keys for <strong>@{account.login}</strong>
              </Text>
              <Button
                type="button"
                variant="subtle"
                size="xs"
                loading={loading}
                leftSection={
                  github.data ? <IconRefresh size={14} /> : <IconBrandGithub size={16} />
                }
                onClick={access.loadKeys}
              >
                {github.data ? "Refresh keys" : "Load GitHub keys"}
              </Button>
            </Group>
            {github.data && "error" in github.data && (
              <Alert color="yellow">{github.data.error}</Alert>
            )}
            {keys?.length === 0 && (
              <Alert color="blue">
                No supported public keys found. Upload a .pub file here or{" "}
                <Anchor
                  href="https://github.com/settings/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  size="sm"
                >
                  add one on GitHub
                </Anchor>{" "}
                and refresh.
              </Alert>
            )}
            {!!keys?.length && (
              <Radio.Group
                label="Choose the key for this computer"
                required
                value={access.fingerprint}
                onChange={access.setFingerprint}
              >
                <Stack gap="xs" mt={6}>
                  {keys.map((key) => (
                    <Radio
                      key={key.fingerprint}
                      value={key.fingerprint}
                      disabled={loading}
                      label={key.type}
                      description={
                        <Text span ff="monospace" size="xs" className="launch-wrap">
                          {key.fingerprint}
                        </Text>
                      }
                    />
                  ))}
                </Stack>
              </Radio.Group>
            )}
          </>
        ) : (
          <Group>
            <Text size="sm">
              Sign in to choose a public SSH key from your GitHub account.
            </Text>
            <GithubSignIn canSignIn={account.canSignIn} />
          </Group>
        ))}
    </Stack>
  );
}
