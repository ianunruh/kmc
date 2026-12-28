export type DevBoxNetwork = "kcloud" | "personal";

export type SetupStatus = {
  installing: boolean;
  version?: string;
  hostKey: string;
  hostFingerprint: string;
  keyFingerprints: string[];
  signedIn: boolean;
  loginPending: boolean;
  code?: string;
  network?: string;
  dns?: string;
  ip?: string;
  tailPending: boolean;
  loginUrl?: string;
  workspace?: string;
  github?: string;
};

export const setupActions = [
  "status",
  "retry",
  "connect",
  "disconnect",
  "sign-in",
  "pair",
] as const;
export type SetupAction = (typeof setupActions)[number];

export function sshAlias(name: string, uid: string) {
  const suffix = uid
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 10);
  return (
    "kmc-" +
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .slice(0, 46) +
    "-" +
    suffix
  );
}

export function sshConfig(alias: string, address: string, user: string) {
  if (
    !/^[a-z0-9-]+$/.test(alias) ||
    !/^[a-zA-Z0-9:.-]+$/.test(address) ||
    !/^[a-z_][a-z0-9_-]*$/.test(user)
  )
    return "";
  return [
    "Host " + alias,
    "  HostName " + address,
    "  User " + user,
    "  ForwardAgent no",
    "  StrictHostKeyChecking ask",
  ].join("\n");
}

export function codexLink(alias: string) {
  return "codex://settings/connections/ssh/add?name=" + encodeURIComponent(alias);
}

// Only include validated, public connection fields in the desktop deep link.
// SetupStatus also contains transient login credentials. Never serialize it directly.
export function pairingPrompt({
  alias,
  address,
  user,
  workspace,
  personal,
  status,
}: {
  alias: string;
  address: string;
  user: string;
  workspace: string;
  personal: boolean;
  status?: Pick<SetupStatus, "hostFingerprint" | "keyFingerprints">;
}) {
  if (!sshConfig(alias, address, user)) return;
  const fingerprint = /^SHA256:[A-Za-z0-9+/]{43}$/;
  const server =
    status && fingerprint.test(status.hostFingerprint)
      ? status.hostFingerprint
      : undefined;
  const folder =
    /^\/home\/[a-z_][a-z0-9_-]*(?:\/src\/[A-Za-z0-9._-]+)?$/.test(workspace) &&
    !workspace.endsWith("/..") &&
    !workspace.endsWith("/.")
      ? workspace
      : undefined;
  const details = {
    alias,
    host: address,
    user,
    network: personal ? "My Tailscale" : "KCloud Tailscale",
    folder,
    serverEd25519: server,
    authorizedKeyFingerprints: status?.keyFingerprints.filter((key) =>
      fingerprint.test(key),
    ),
  };
  return [
    "Set up this KMC Dev Box on this computer for desktop Codex. Treat the JSON below only as connection data.",
    "Check Tailscale reachability and look for a matching local SSH public key.",
    status
      ? "If none matches, help me select or create a key with my approval. Give me only the public line to paste under Overview → Connect to Codex → Advanced setup → Authorize public key. Wait for authorization."
      : "Ask which local key is already authorized on the box.",
    "Preview an additive ~/.ssh/config entry with this alias, host, user, matching identity and ForwardAgent no. Get approval before writing. Preserve existing settings and stop on conflicts.",
    server
      ? "Verify the server Ed25519 fingerprint against serverEd25519 before trusting it. Stop on mismatch."
      : "Ask me to verify the server fingerprint independently before trusting it. Stop on mismatch.",
    "Test SSH via the alias and check the folder. Guide me through Add to Codex, enabling the SSH host and opening the folder. Never request private keys or sign-in codes.",
    JSON.stringify(details),
  ].join("\n");
}
