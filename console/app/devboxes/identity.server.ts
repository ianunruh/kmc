import { createHash } from "node:crypto";
import type { HostVerifier } from "ssh2";
import type { V1Secret } from "@kubernetes/client-node";
import { getClusterClients, getSettingsClusterClients } from "~/lib/k8s/clients.server";
import {
  KMC_ANN_CODEX,
  KMC_LABEL_RESOURCE,
  KMC_RESOURCE_DEVBOX,
} from "~/lib/k8s/constants";
import type { PlatformConsoleKeyPair } from "~/vms/console-ssh-key.server";

export type Box = { cluster: string; namespace: string; name: string; uid: string };
const namespace = "kmc-system";

// The settings cluster is outside the user's namespace. Never authorize by
// owner annotation, or follow a secret name supplied by a VM or the browser.
export function boxSecretName(box: Box) {
  const hash = createHash("sha256")
    .update(JSON.stringify([box.cluster, box.namespace, box.name, box.uid]))
    .digest("hex");
  return "kmc-box-" + hash.slice(0, 40);
}

export async function saveBoxKey(box: Box, owner: number, pair: PlatformConsoleKeyPair) {
  await getSettingsClusterClients().core.createNamespacedSecret({
    namespace,
    body: {
      metadata: {
        namespace,
        name: boxSecretName(box),
        labels: { [KMC_LABEL_RESOURCE]: "devbox-ssh-key" },
      },
      immutable: true,
      stringData: {
        owner: String(owner),
        uid: box.uid,
        privateKey: pair.privateKeyPem,
        publicKey: pair.publicKeyOpenSsh,
      },
    },
  });
}

export async function forgetBoxKey(box: Box) {
  await getSettingsClusterClients().core.deleteNamespacedSecret({
    namespace,
    name: boxSecretName(box),
  });
}

export function readBoxKey(
  secret: V1Secret,
  uid: string,
  owner: number | undefined,
): PlatformConsoleKeyPair {
  const read = (key: string) =>
    Buffer.from(secret.data?.[key] ?? "", "base64").toString("utf8");
  if (
    !owner ||
    !uid ||
    read("owner") !== String(owner) ||
    read("uid") !== uid ||
    !read("privateKey") ||
    !read("publicKey")
  ) {
    throw new Error("This Dev Box belongs to another account or needs a fresh sign-in.");
  }
  return { privateKeyPem: read("privateKey"), publicKeyOpenSsh: read("publicKey") };
}

export async function boxKeyForSession(
  target: Omit<Box, "uid">,
  owner?: number,
  expectedUid?: string,
) {
  const { cluster, namespace: ns, name } = target;
  const vm = (await getClusterClients(cluster).custom.getNamespacedCustomObject({
    group: "kubevirt.io",
    version: "v1",
    plural: "virtualmachines",
    namespace: ns,
    name,
  })) as {
    metadata?: {
      uid?: string;
      deletionTimestamp?: string;
      labels?: Record<string, string>;
      annotations?: Record<string, string>;
    };
  };
  const meta = vm.metadata;
  const uid = meta?.uid;
  if (!meta?.annotations?.[KMC_ANN_CODEX]) return null;
  if (
    !uid ||
    meta.deletionTimestamp ||
    !owner ||
    (expectedUid !== undefined && expectedUid !== uid) ||
    meta.labels?.[KMC_LABEL_RESOURCE] !== KMC_RESOURCE_DEVBOX
  ) {
    throw new Error("Dev Box setup unavailable.");
  }
  const core = getSettingsClusterClients().core;
  const secretName = boxSecretName({ ...target, uid });
  const secret = await core.readNamespacedSecret({ namespace, name: secretName });
  const pair = readBoxKey(secret, uid, owner);
  // Pin the first Ed25519 key observed via the KubeVirt port forward.
  // The Secret data stays immutable. resourceVersion protects the first pin.
  const pin = "kmc.ianunruh.com/ssh-host-key";
  const hostVerifier: HostVerifier = (raw, verify) => {
    const meta = secret.metadata;
    if (!meta?.resourceVersion) return verify(false);
    const key = raw.toString("base64");
    const expected = meta.annotations?.[pin];
    if (expected) return verify(expected === key);
    meta.annotations = { ...meta.annotations, [pin]: key };
    void core.replaceNamespacedSecret({ namespace, name: secretName, body: secret }).then(
      () => verify(true),
      () => verify(false),
    );
  };
  return { ...pair, uid, hostVerifier };
}
