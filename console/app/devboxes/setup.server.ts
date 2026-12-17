import ssh2 from "ssh2";
import { isIP } from "node:net";
import { getConsoleSshUser } from "~/vms/console-ssh-key.server";
import { openPortForward } from "~/vms/ssh-console-ws.server";
import { fingerprintPublicKey } from "~/ssh-keys/ssh-keys.server";
import { publicKeyLine } from "~/ssh-keys/public-key.server";
import { boxKeyForSession, type Box } from "./identity.server";
import { setupActions, type SetupAction, type SetupStatus } from "./codex";

export function parseStatus(output: string, serverKey: string): SetupStatus {
  const raw = JSON.parse(output) as Record<string, unknown>;
  const field = (name: string, pattern: RegExp) => {
    const value = raw[name];
    return typeof value === "string" && pattern.test(value) ? value : undefined;
  };
  const hostKey = publicKeyLine("ssh-ed25519 " + serverKey);
  if (raw.hostKey !== serverKey) throw new Error("SSH host key mismatch");
  return {
    hostKey,
    hostFingerprint: fingerprintPublicKey(hostKey),
    keyFingerprints: Array.isArray(raw.keys)
      ? raw.keys
          .filter(
            (k): k is string => typeof k === "string" && /^[A-Za-z0-9+/]+=*$/.test(k),
          )
          .map((k) => fingerprintPublicKey("key " + k))
      : [],
    installing: raw.installing === true,
    signedIn: raw.signedIn === true,
    loginPending: raw.loginPending === true,
    tailPending: raw.tailPending === true,
    version: field("version", /^codex(?:-cli)? [0-9][a-zA-Z0-9.+-]{0,50}$/),
    network: field(
      "network",
      /^(Running|NeedsLogin|NeedsMachineAuth|Stopped|Starting|Installing|NoState)$/,
    ),
    code: field("code", /^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
    dns: field("dns", /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.ts\.net$/),
    ip: Array.isArray(raw.ips)
      ? raw.ips.find(
          (ip): ip is string =>
            typeof ip === "string" &&
            isIP(ip) === 4 &&
            ip.startsWith("100.") &&
            Number(ip.split(".")[1]) >= 64 &&
            Number(ip.split(".")[1]) < 128,
        )
      : undefined,
    loginUrl: field(
      "loginUrl",
      /^https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9_-]{1,200}$/,
    ),
    github: field("github", /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/),
    workspace: field("workspace", /^\/home\/[a-z0-9_-]+\/src\/[A-Za-z0-9._-]+$/),
  };
}

async function guestRequest(
  box: Box,
  owner: number,
  action: SetupAction | "checkout" | "prepare-git",
  input = "",
) {
  if (
    (action !== "checkout" &&
      action !== "prepare-git" &&
      !setupActions.includes(action)) ||
    !box.uid
  )
    throw new Error("Invalid operation");
  const key = await boxKeyForSession(box, owner, box.uid);
  if (!key) throw new Error("Missing Dev Box management key");
  const tunnel = await openPortForward(box.cluster, box.namespace, box.name);
  const client = new ssh2.Client();
  let hostKey = "";
  try {
    const output = await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error("Guest setup unavailable"));
      const timer = setTimeout(fail, action === "checkout" ? 200000 : 30000);
      client.on("error", fail).once("close", () => {
        clearTimeout(timer);
        fail();
      });
      client.once("ready", () => {
        client.exec("sudo -n /usr/local/sbin/kmc-setup " + action, (err, channel) => {
          if (err) return fail();
          let data = "";
          channel
            .on("error", fail)
            .on("data", (part: Buffer) => {
              data += part.toString("utf8");
              if (data.length > 65536) fail();
            })
            .on("close", (code: number) => {
              clearTimeout(timer);
              if (code === 0) resolve(data);
              else fail();
            });
          channel.stderr.resume();
          channel.end(input);
        });
      });
      client.connect({
        sock: tunnel.sock,
        username: getConsoleSshUser(),
        privateKey: key.privateKeyPem,
        readyTimeout: 12000,
        algorithms: { serverHostKey: ["ssh-ed25519"] },
        // Obtain the host key through the actor-authorized KubeVirt tunnel.
        hostVerifier: (value: Buffer, verify: (accepted: boolean) => void) => {
          hostKey = value.toString("base64");
          key.hostVerifier(value, verify);
        },
      });
    });
    return { output, hostKey };
  } finally {
    client.end();
    tunnel.sock.destroy();
    tunnel.ws.close();
  }
}

export async function prepareGit(box: Box, owner: number) {
  const { output } = await guestRequest(box, owner, "prepare-git");
  const { gitPublicKey } = JSON.parse(output);
  if (typeof gitPublicKey !== "string" || gitPublicKey.length > 256)
    throw new Error("No credential key");
  return gitPublicKey;
}

export async function setupOperation(
  box: Box,
  owner: number,
  action: SetupAction | "checkout",
  input = "",
) {
  const { output, hostKey } = await guestRequest(box, owner, action, input);
  return parseStatus(output, hostKey);
}
