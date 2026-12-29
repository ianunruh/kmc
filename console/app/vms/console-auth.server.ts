import type { IncomingMessage } from "node:http";
import type WebSocket from "ws";
import type { Duplex } from "node:stream";
import { publicUrl, sessionUserPassesOrgFilter } from "~/lib/auth/github.server";
import { toActor } from "~/lib/auth/actor.server";
import { isEdgeOidc, isImpersonateMode } from "~/lib/auth/mode.server";
import { getSession, type SessionData } from "~/lib/auth/session.server";
import { onLogout, revoked } from "~/lib/auth/revocation.server";

// Guard the transport before any asynchronous Kubernetes dial. Destroying it
// also runs the terminal's existing close handlers, including upstream cleanup.
function guardLifetime(socket: Duplex, request: Request, session: SessionData) {
  let client: WebSocket | undefined;
  const close = () => {
    if (socket.destroyed) return;
    if (!client) {
      socket.destroy();
      return;
    }
    client.removeAllListeners("message");
    client.close(1008, "Console authorization expired");
    // A peer may ignore the close frame. Bound upstream cleanup too.
    setTimeout(() => socket.destroy(), 1000).unref();
  };
  const deadline = Math.min(session.exp * 1000 - Date.now(), 30 * 60_000);
  if (deadline <= 0 || !session.binding || revoked(session.binding)) {
    close();
    return undefined;
  }
  const unsubscribe = onLogout(session.binding, close);
  const timeout = setTimeout(close, deadline).unref();
  const check = setInterval(async () => {
    const current = await getSession(request).catch(() => null);
    if (
      current?.binding !== session.binding ||
      (!isEdgeOidc() && current && !sessionUserPassesOrgFilter(current.user))
    )
      close();
  }, 60_000).unref();
  socket.once("close", () => {
    unsubscribe();
    clearInterval(check);
    clearTimeout(timeout);
  });
  return (ws: WebSocket) => {
    client = ws;
  };
}

export async function authorizeUpgrade(
  req: IncomingMessage,
  socket: Duplex,
): Promise<
  | {
      ok: true;
      actor: ReturnType<typeof toActor> | null;
      githubId?: number;
      connected?: (ws: WebSocket) => void;
    }
  | { ok: false; status: number; message: string }
> {
  const edge = isEdgeOidc();
  const strict = edge || process.env.NODE_ENV === "production";
  if (
    (strict && !process.env.KMC_PUBLIC_URL) ||
    ((strict || (req.headers.origin && process.env.KMC_PUBLIC_URL)) &&
      req.headers.origin !== new URL(publicUrl()).origin)
  )
    return { ok: false, status: 403, message: "Invalid console origin" };

  const headers = new Headers();
  if (edge && req.headers.authorization)
    headers.set("authorization", req.headers.authorization);
  if (!edge && req.headers.cookie) headers.set("cookie", req.headers.cookie);
  const request = new Request("http://kmc.local/", { headers });
  let session = await getSession(request).catch(() => null);
  if (!edge && session && !sessionUserPassesOrgFilter(session.user)) session = null;
  if (!isImpersonateMode())
    return { ok: true, actor: null, githubId: session?.user.githubId };
  if (!session || socket.destroyed)
    return { ok: false, status: 401, message: "Sign in required" };
  const connected = guardLifetime(socket, request, session);
  if (!connected) return { ok: false, status: 401, message: "Sign in required" };
  return {
    ok: true,
    connected,
    actor: toActor(session.user),
    githubId: session.user.githubId,
  };
}
