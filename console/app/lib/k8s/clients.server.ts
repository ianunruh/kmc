import * as http from "node:http";
import * as https from "node:https";
import * as k8s from "@kubernetes/client-node";
import { getGlobalDispatcher, type Dispatcher } from "undici";
import type { ClusterId } from "~/lib/types";
import { getActor, type Actor } from "~/lib/auth/actor.server";
import { getAuthMode, isEdgeOidc } from "~/lib/auth/mode.server";
import {
  getClusterIdentity,
  getSettingsClusterId,
  listClusterIds,
  requireClusterIdentity,
  resolveClusterToken,
} from "./cluster-config.server";
import { timedRequest } from "~/performance/performance.server";

export { listClusterIds, getSettingsClusterId };

/** @deprecated Use listClusterIds — kept for gradual call-site updates */
export function getConfiguredContexts(): ClusterId[] {
  return listClusterIds();
}

export interface ClusterClients {
  id: ClusterId;
  kc: k8s.KubeConfig;
  custom: k8s.CustomObjectsApi;
  core: k8s.CoreV1Api;
  storage: k8s.StorageV1Api;
  networking: k8s.NetworkingV1Api;
  rbac: k8s.RbacAuthorizationV1Api;
}

function loadKubeconfigContext(context: ClusterId): k8s.KubeConfig {
  const base = new k8s.KubeConfig();
  base.loadFromDefault();
  const contexts = base.getContexts().map((c) => c.name);
  if (!contexts.includes(context)) {
    throw new Error(
      `Kubernetes context "${context}" not found in kubeconfig. Available: ${contexts.join(", ") || "(none)"}`,
    );
  }

  const kc = new k8s.KubeConfig();
  kc.loadFromDefault();
  kc.setCurrentContext(context);
  return kc;
}

function loadFromPlatformSa(cluster: ClusterId): k8s.KubeConfig {
  const identity = requireClusterIdentity(cluster);
  const token = resolveClusterToken(identity);

  const clusterConfig: k8s.Cluster = {
    name: identity.id,
    server: identity.apiServer,
    caData: identity.caData,
    caFile: identity.caFile,
    skipTLSVerify: false,
  };

  const user: k8s.User = {
    name: `kmc-${identity.id}`,
    token,
  };

  const kc = new k8s.KubeConfig();
  kc.loadFromOptions({
    clusters: [clusterConfig],
    users: [user],
    contexts: [
      {
        name: identity.id,
        cluster: identity.id,
        user: user.name,
      },
    ],
    currentContext: identity.id,
  });
  return kc;
}

/**
 * Fetch / node-fetch collapse repeated headers into a single comma-joined
 * value. The apiserver requires *repeated* Impersonate-Group headers, so the
 * Undici transport below supplies a raw alternating name/value header list.
 *
 * Custom HTTP library used by typed API clients (CustomObjectsApi, etc.).
 */
function nodeHttpLibrary(): ReturnType<typeof k8s.wrapHttpLibrary> {
  return k8s.wrapHttpLibrary({
    async send(request) {
      return timedRequest(
        request.getHttpMethod().toString(),
        request.getUrl(),
        () => sendK8sRequest(request),
        (res) => res.httpStatusCode,
      );
    },
  });
}

async function sendK8sRequest(request: k8s.RequestContext): Promise<k8s.ResponseContext> {
  const url = new URL(request.getUrl());
  const method = request.getHttpMethod();
  const body = request.getBody();
  const outgoing: string[] = [];
  let hasRepeatedHeaders = false;
  for (const [key, value] of Object.entries(request.getHeaders())) {
    if (value == null) continue;
    // Preserve string[] so Undici emits repeated Impersonate-Group headers.
    if (Array.isArray(value)) {
      hasRepeatedHeaders ||= value.length > 1;
      for (const item of value) outgoing.push(key, item);
    } else {
      outgoing.push(key, value);
    }
  }

  const dispatcher = request.getDispatcher() ?? getGlobalDispatcher();
  const requestBody =
    body == null || body === ""
      ? undefined
      : body instanceof URLSearchParams
        ? body.toString()
        : (body as Dispatcher.DispatchOptions["body"]);
  const response = await new Promise<Dispatcher.ResponseData>((resolve, reject) => {
    dispatcher.request(
      {
        origin: url.origin,
        path: `${url.pathname}${url.search}`,
        method,
        headers: outgoing,
        // Undici folds repeated headers into a comma-separated value over HTTP/2.
        // Kubernetes treats that as one group, so keep these requests on HTTP/1.1.
        ...(hasRepeatedHeaders ? { allowH2: false } : {}),
        body: requestBody,
        signal: request.getSignal(),
      },
      (err, data) => {
        if (err) reject(err);
        else resolve(data);
      },
    );
  });

  const buf = Buffer.from(await response.body.arrayBuffer());

  const headers: { [key: string]: string } = {};
  for (const [key, value] of Object.entries(response.headers)) {
    if (value == null) continue;
    headers[key] = Array.isArray(value) ? value.join(", ") : value;
  }

  return new k8s.ResponseContext(
    response.statusCode,
    headers,
    new k8s.SelfDecodingBody(Promise.resolve(buf)),
  );
}

function apiConfiguration(
  kc: k8s.KubeConfig,
): ReturnType<typeof k8s.createConfiguration> {
  const cluster = kc.getCurrentCluster();
  if (!cluster?.server) {
    throw new Error("No active cluster server in kubeconfig");
  }

  return k8s.createConfiguration({
    baseServer: new k8s.ServerConfiguration(cluster.server, {}),
    authMethods: { default: kc },
    httpApi: nodeHttpLibrary(),
  });
}

function makeApiClients(
  kc: k8s.KubeConfig,
): Pick<ClusterClients, "custom" | "core" | "storage" | "networking" | "rbac"> {
  const config = apiConfiguration(kc);
  return {
    custom: new k8s.CustomObjectsApi(config),
    core: new k8s.CoreV1Api(config),
    storage: new k8s.StorageV1Api(config),
    networking: new k8s.NetworkingV1Api(config),
    rbac: new k8s.RbacAuthorizationV1Api(config),
  };
}

/** Clients for a workload (CAPI guest) cluster. No impersonation. */
export interface WorkloadClusterClients {
  kc: k8s.KubeConfig;
  core: k8s.CoreV1Api;
  apps: k8s.AppsV1Api;
  batch: k8s.BatchV1Api;
}

/**
 * Build typed clients from an already-loaded kubeconfig (guest cluster).
 * Does not install Impersonate-* headers — the kubeconfig is the identity.
 */
export function clientsFromKubeConfig(kc: k8s.KubeConfig): WorkloadClusterClients {
  if (!kc.getCurrentContext()) {
    const first = kc.getContexts()[0];
    if (first?.name) kc.setCurrentContext(first.name);
  }
  const config = apiConfiguration(kc);
  return {
    kc,
    core: new k8s.CoreV1Api(config),
    apps: new k8s.AppsV1Api(config),
    batch: new k8s.BatchV1Api(config),
  };
}

/**
 * Inject Impersonate-User / Impersonate-Group on every request.
 *
 * Typed clients use applySecurityAuthentication (not applyToHTTPSOptions).
 * We store Impersonate-Group as string[] on the request header map so our
 * Node HTTP library can emit repeated headers.
 */
function installImpersonation(kc: k8s.KubeConfig, actor: Actor): void {
  const user = kc.getCurrentUser();
  if (user) {
    (user as k8s.User & { impersonateUser?: string }).impersonateUser = actor.user;
  }

  const origSecurity = kc.applySecurityAuthentication.bind(kc);
  kc.applySecurityAuthentication = async (context) => {
    await origSecurity(context);
    context.setHeaderParam("Impersonate-User", actor.user);
    // Bypass setHeaderParam string coercion — keep array for multi headers
    const headers = context.getHeaders() as Record<string, string | string[]>;
    headers["Impersonate-Group"] = [...actor.groups];
  };

  const origHttps = kc.applyToHTTPSOptions.bind(kc);
  kc.applyToHTTPSOptions = async (opts: https.RequestOptions) => {
    await origHttps(opts);
    const headers = (opts.headers ?? {}) as http.OutgoingHttpHeaders;
    headers["Impersonate-User"] = actor.user;
    headers["Impersonate-Group"] = [...actor.groups];
    opts.headers = headers;
  };
}

function platformCredentials(cluster: ClusterId) {
  // Local GitHub development can use impersonation on a kubeconfig context.
  // Edge traffic, including access to application state, needs a registered SA.
  return isEdgeOidc() || getClusterIdentity(cluster)
    ? loadFromPlatformSa(cluster)
    : loadKubeconfigContext(cluster);
}

export function getClusterClients(cluster: ClusterId): ClusterClients {
  const mode = getAuthMode();
  let kc: k8s.KubeConfig;

  if (mode === "impersonate") {
    kc = platformCredentials(cluster);
    const actor = getActor();
    if (!actor) {
      throw new Error(
        `Auth mode is impersonate but no actor is set for cluster "${cluster}". Auth middleware must establish the session actor.`,
      );
    }
    if (actor.groups.filter((g) => g !== "system:authenticated").length === 0) {
      console.warn(
        `[kmc:auth] actor ${actor.user} has no org groups — API calls will likely 403. Check GitHub OAuth org approval and KMC_GITHUB_ORGS. See /me`,
      );
    }
    installImpersonation(kc, actor);
  } else {
    kc = loadKubeconfigContext(cluster);
  }

  const apis = makeApiClients(kc);
  return {
    id: cluster,
    kc,
    ...apis,
  };
}

/**
 * Clients for the settings cluster **without** user impersonation.
 *
 * Used for app-level stores (SSH keys) in `kmc-system`. In impersonate mode the
 * platform SA talks as itself; ownership is enforced in app code. In kubeconfig
 * mode this is the operator's local context for the settings cluster.
 */
export function getSettingsClusterClients(): ClusterClients {
  const cluster = getSettingsClusterId();
  const mode = getAuthMode();
  let kc: k8s.KubeConfig;

  if (mode === "impersonate") {
    kc = platformCredentials(cluster);
    // Deliberately no installImpersonation — platform SA must write kmc-system.
  } else {
    kc = loadKubeconfigContext(cluster);
  }

  const apis = makeApiClients(kc);
  return {
    id: cluster,
    kc,
    ...apis,
  };
}

export type K8sRequestInit = Pick<RequestInit, "method" | "headers" | "signal"> & {
  body?: string | Uint8Array | null;
  /** Optional pool for a batch of requests with the same kubeconfig. */
  agent?: http.Agent;
};

/**
 * Authenticated request against the current kubeconfig cluster.
 *
 * Uses Node's http(s) stack + applyToHTTPSOptions so cluster CA certs and
 * repeated Impersonate-Group headers work.
 */
export async function k8sFetch(
  kc: k8s.KubeConfig,
  path: string,
  init: K8sRequestInit = {},
  timeoutMs?: number,
): Promise<Response> {
  const cluster = kc.getCurrentCluster();
  if (!cluster?.server) {
    throw new Error("No cluster server configured in kubeconfig");
  }

  const base = cluster.server.endsWith("/") ? cluster.server : `${cluster.server}/`;
  const url = new URL(path.replace(/^\//, ""), base);

  const opts: https.RequestOptions = {
    method: (init.method ?? "GET").toUpperCase(),
    headers: {},
    signal: init.signal ?? undefined,
  };
  await kc.applyToHTTPSOptions(opts);
  // Leave the configured proxy and its TLS behavior intact.
  if (init.agent && !cluster.proxyUrl) opts.agent = init.agent;

  // Start from applyToHTTPSOptions headers (may include string[] for groups)
  const headerObject: http.OutgoingHttpHeaders = {
    ...(opts.headers as http.OutgoingHttpHeaders),
  };

  if (init.headers) {
    new Headers(init.headers).forEach((value, key) => {
      // Don't clobber multi-value Impersonate-Group with a single set
      if (key.toLowerCase() === "impersonate-group") return;
      headerObject[key] = value;
    });
  }
  if (init.body && !headerObject["Content-Type"] && !headerObject["content-type"]) {
    headerObject["Content-Type"] = "application/json";
  }
  opts.headers = headerObject;

  const { body } = init;

  const transport = url.protocol === "https:" ? https : http;

  return timedRequest(
    String(opts.method ?? "GET"),
    url,
    () =>
      new Promise<Response>((resolve, reject) => {
        const req = transport.request(url, opts, (res) => {
          const chunks: Buffer[] = [];
          res.on("error", reject);
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const buf = Buffer.concat(chunks);
            const responseHeaders = new Headers();
            for (const [key, value] of Object.entries(res.headers)) {
              if (value == null) continue;
              if (Array.isArray(value)) {
                for (const v of value) responseHeaders.append(key, v);
              } else {
                responseHeaders.set(key, value);
              }
            }
            resolve(
              new Response(buf, {
                status: res.statusCode ?? 0,
                statusText: res.statusMessage,
                headers: responseHeaders,
              }),
            );
          });
        });

        req.on("error", (err) => {
          const cause =
            err instanceof Error && "cause" in err
              ? (err as Error & { cause?: unknown }).cause
              : undefined;
          const detail =
            cause instanceof Error
              ? cause.message
              : err instanceof Error
                ? err.message
                : String(err);
          reject(new Error(`Kubernetes request failed: ${detail}`, { cause: err }));
        });

        if (timeoutMs != null && timeoutMs > 0) {
          req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`Kubernetes request timed out after ${timeoutMs}ms`));
          });
        }

        if (body != null) {
          req.write(body);
        }
        req.end();
      }),
    (res) => res.status,
  );
}

export function httpErrorMessage(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      message?: string;
      reason?: string;
    };
    if (parsed.message) return parsed.message;
    if (parsed.reason) return parsed.reason;
  } catch {
    // ignore
  }
  return body || `HTTP ${status}`;
}

export type ReadyzProbe = {
  ok: boolean;
  latencyMs: number;
  status?: number;
  error?: string;
};

/** Timed GET /readyz against the cluster apiserver. */
export async function probeReadyz(kc: k8s.KubeConfig): Promise<ReadyzProbe> {
  const started = performance.now();
  try {
    const res = await k8sFetch(kc, "/readyz");
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    if (res.ok) {
      return { ok: true, latencyMs, status: res.status };
    }
    const body = (await res.text()).trim();
    return {
      ok: false,
      latencyMs,
      status: res.status,
      error: httpErrorMessage(res.status, body),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
