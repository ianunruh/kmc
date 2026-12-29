import { isEdgeOidc } from "~/lib/auth/mode.server";
import { getRequestSession } from "~/lib/auth/middleware.server";
import type { SessionUser } from "~/lib/auth/types";
import { formText } from "~/lib/form";
import { listClusters } from "~/lib/k8s/cluster-health.server";
import { listSshKeysOrEmpty, fingerprintPublicKey } from "~/ssh-keys/ssh-keys.server";
import { publicKeyLine } from "~/ssh-keys/public-key.server";
import { suggestDevBoxName } from "~/devboxes/names";

export async function loadLaunchContext(request: Request) {
  const [clusters, access] = await Promise.all([listClusters(), loadSshAccess()]);
  const query = new URL(request.url).searchParams;
  return {
    clusters,
    placement: {
      cluster: query.get("cluster")?.trim() ?? "",
      namespace: query.get("namespace")?.trim() ?? "",
    },
    suggestedName: suggestDevBoxName(),
    access,
  };
}

export async function loadSshAccess() {
  const user = getRequestSession()?.user;
  const saved = await listSshKeysOrEmpty(user);
  return {
    saved: saved.keys.map(({ id, name, fingerprint }) => ({ id, name, fingerprint })),
    savedUnavailable: Boolean(saved.error),
    login: user?.githubLogin ?? null,
    verified: Boolean(user?.githubId),
    canSignIn: Boolean(
      !isEdgeOidc() &&
      process.env.KMC_GITHUB_CLIENT_ID &&
      process.env.KMC_GITHUB_CLIENT_SECRET &&
      (process.env.KMC_SESSION_SECRET?.trim().length ?? 0) >= 32,
    ),
  };
}

export type LaunchContext = Awaited<ReturnType<typeof loadLaunchContext>>;

async function githubPublic<T>(path: string): Promise<T> {
  const response = await fetch("https://api.github.com/users/" + path, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "kmc-console" },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("GitHub keys unavailable");
  return response.json() as Promise<T>;
}

// Only offer keys belonging to the signed-in GitHub account. The username is
// mutable, so check the numeric identity as well. No user or App token needed.
export async function githubPublicKeys(user: SessionUser) {
  if (!user.githubId || !/^[a-zA-Z0-9_-]+$/.test(user.githubLogin))
    throw new Error("Sign in again");
  const login = user.githubLogin;
  const [account, keys] = await Promise.all([
    githubPublic<{ id: number }>(login),
    githubPublic<Array<{ key: string }>>(login + "/keys?per_page=100"),
  ]);
  if (account.id !== user.githubId) throw new Error("GitHub account changed");
  const result = [];
  for (const { key } of keys) {
    try {
      const publicKey = publicKeyLine(key);
      result.push({
        publicKey,
        type: publicKey.split(" ")[0]!,
        fingerprint: fingerprintPublicKey(publicKey),
      });
    } catch {
      // A retired key type should not prevent use of the other keys.
    }
  }
  return result;
}

export async function resolveLaunchKey(
  form: FormData,
  allowLater: boolean,
  user = getRequestSession()?.user,
) {
  const mode = formText(form, "sshKeyMode", "paste");
  if (mode === "later" && allowLater) return { key: "" };
  let key = "";
  if (mode === "saved") {
    if (!user) return { error: "Sign in to use a saved key." };
    const { keys, error } = await listSshKeysOrEmpty(user);
    if (error)
      return {
        error: "Saved keys are unavailable. Choose GitHub or upload a public key.",
      };
    const id = formText(form, "savedSshKeyId");
    key = keys.find((row) => row.id === id)?.publicKey ?? "";
    if (!key) return { error: "Choose an existing saved key." };
  } else if (mode === "github") {
    if (!user?.githubId) return { error: "Sign in to choose a GitHub key." };
    const fingerprint = formText(form, "githubFingerprint");
    if (!fingerprint) return { error: "Choose a GitHub key." };
    try {
      const current = await githubPublicKeys(user);
      key = current.find((row) => row.fingerprint === fingerprint)?.publicKey ?? "";
    } catch {
      return { error: "Could not verify this GitHub key. Retry or upload a public key." };
    }
    if (!key)
      return {
        error:
          "This key is no longer on your GitHub account. Refresh the list and choose another.",
      };
  } else if (mode === "paste") {
    key = formText(form, "sshPublicKey").trim();
  } else return { error: "Choose an SSH access method." };
  if (!key) return { error: "Choose an SSH public key." };
  try {
    return { key: publicKeyLine(key) };
  } catch {
    return { error: "Choose a valid OpenSSH public key from a .pub file." };
  }
}
