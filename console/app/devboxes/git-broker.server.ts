import {
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { ApiException, type V1Secret } from "@kubernetes/client-node";
import { runWithActor, toActor } from "~/lib/auth/actor.server";
import { publicUrl, sessionUserPassesOrgFilter } from "~/lib/auth/github.server";
import { isEdgeOidc } from "~/lib/auth/mode.server";
import { oidcConfig } from "~/lib/auth/oidc.server";
import type { SessionUser } from "~/lib/auth/types";
import { getSettingsClusterClients } from "~/lib/k8s/clients.server";
import { KMC_LABEL_RESOURCE } from "~/lib/k8s/constants";
import { boxKeyForSession, boxSecretName, type Box } from "./identity.server";
import { installationToken, type RepoGrant } from "./github-app.server";

const namespace = "kmc-system";
const grantName = (box: Box) => boxSecretName(box).replace("kmc-box-", "kmc-git-");
type Grant = {
  box: Box;
  owner: SessionUser;
  selection: RepoGrant;
  publicKey: string;
  id: string;
};

// Authenticate the opaque lookup handle before doing any cluster I/O.
// Rotation of the KMC session secret also invalidates old handles.
function handleTag(id: string) {
  const secret = process.env.KMC_SESSION_SECRET?.trim();
  if (!secret || secret.length < 32) throw new Error("Missing session secret");
  return createHmac("sha256", secret)
    .update("git/v1/" + id)
    .digest("hex");
}

function parsePublicKey(key: string) {
  const publicKey = createPublicKey({
    key: Buffer.from(key, "base64"),
    type: "spki",
    format: "der",
  });
  if (publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    throw new Error("Invalid credential key");
  return publicKey;
}

function decode(secret: V1Secret) {
  if (!secret.data?.grant || secret.metadata?.deletionTimestamp)
    throw new Error("No grant");
  return JSON.parse(Buffer.from(secret.data.grant, "base64").toString()) as Grant;
}

export async function registerGitGrant(
  box: Box,
  owner: SessionUser,
  selection: RepoGrant,
  publicKey: string,
) {
  parsePublicKey(publicKey);
  const url = new URL("/auth/devbox-git", publicUrl());
  if (url.protocol !== "https:") throw new Error("Git credentials require HTTPS");
  const name = grantName(box);
  const id = name + "." + randomBytes(16).toString("hex");
  const handle = id + "." + handleTag(id);
  const grant: Grant = { box, owner, selection, publicKey, id };
  // One active checkout per box. Never overwrite another request's grant.
  const created = await getSettingsClusterClients().core.createNamespacedSecret({
    namespace,
    body: {
      metadata: { namespace, name, labels: { [KMC_LABEL_RESOURCE]: "devbox-git" } },
      stringData: { grant: JSON.stringify(grant) },
    },
  });
  return {
    uid: created.metadata?.uid,
    config: {
      repo: selection.repo,
      endpoint: url.href,
      handle,
    },
  };
}

export async function describeGitGrant(box: Box, owner: number) {
  try {
    const grant = decode(
      await getSettingsClusterClients().core.readNamespacedSecret({
        namespace,
        name: grantName(box),
      }),
    );
    if (grant.owner.githubId !== owner || grant.box.uid !== box.uid)
      throw new Error("Invalid owner");
    const { repo, write } = grant.selection;
    return { repo, write };
  } catch (error) {
    if (error instanceof ApiException && error.code === 404) return null;
    throw error;
  }
}

export async function revokeGitGrant(box: Box, uid?: string) {
  try {
    await getSettingsClusterClients().core.deleteNamespacedSecret({
      namespace,
      name: grantName(box),
      body: uid ? { preconditions: { uid } } : undefined,
    });
  } catch (error) {
    if (!(error instanceof ApiException && error.code === 404)) throw error;
  }
}

export function parseProof(header: string) {
  const match =
    /^KMC (kmc-git-[a-f0-9]{40})\.([a-f0-9]{32})\.([a-f0-9]{64})\.(\d{19})\.([a-f0-9]{136,144})$/.exec(
      header,
    );
  if (!match) throw new Error("Invalid request");
  const [, name, random, tag, stamp, signature] = match;
  const id = name + "." + random;
  if (
    !timingSafeEqual(Buffer.from(tag), Buffer.from(handleTag(id))) ||
    Math.abs(Number(stamp) / 1e6 - Date.now()) > 60000
  )
    throw new Error("Expired request");
  return { name, id, stamp, signature };
}

export function verifyProof(secret: V1Secret, proof: ReturnType<typeof parseProof>) {
  const grant = decode(secret);
  const last = Buffer.from(secret.data?.stamp ?? "", "base64").toString();
  const path = "https://github.com/" + grant.selection.repo + ".git";
  const message = Buffer.from([proof.id, proof.stamp, path].join("\n"));
  if (
    grant.id !== proof.id ||
    grantName(grant.box) !== proof.name ||
    last >= proof.stamp ||
    !verify(
      "sha256",
      message,
      parsePublicKey(grant.publicKey),
      Buffer.from(proof.signature, "hex"),
    )
  )
    throw new Error("Invalid credential proof");
  return grant;
}

export async function gitCredential(header: string) {
  const proof = parseProof(header);
  const core = getSettingsClusterClients().core;
  const secret = await core.readNamespacedSecret({ namespace, name: proof.name });
  const { box, owner, selection } = verifyProof(secret, proof);
  if (!owner.githubId) throw new Error("Access denied");
  if (isEdgeOidc()) {
    // Pre-cutover grants may carry additional GitHub teams. Apply the current
    // projection even to these stored identities before impersonating anyone.
    const { groups } = oidcConfig();
    owner.teams = owner.teams.filter((team) => groups.has(team.org + ":" + team.slug));
    if (!owner.teams.length) throw new Error("Access denied");
  } else if (!sessionUserPassesOrgFilter(owner)) throw new Error("Access denied");
  // Only the protected grant supplies the principal and target of this read.
  const key = await runWithActor(toActor(owner), () =>
    boxKeyForSession(box, owner.githubId, box.uid),
  );
  if (!key) throw new Error("Missing box");
  const token = await installationToken(selection, owner);
  // The resourceVersion check makes each signature single use across replicas
  // and rejects concurrent revocation or replacement before returning a token.
  secret.stringData = { stamp: proof.stamp };
  await core.replaceNamespacedSecret({
    namespace,
    name: proof.name,
    body: secret,
  });
  return token;
}
