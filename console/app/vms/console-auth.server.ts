import type { IncomingMessage } from "node:http";
import { publicUrl, sessionUserPassesOrgFilter } from "~/lib/auth/github.server";
import { toActor } from "~/lib/auth/actor.server";
import { isImpersonateMode } from "~/lib/auth/mode.server";
import { getSession } from "~/lib/auth/session.server";

export async function authorizeUpgrade(req: IncomingMessage): Promise<
  | {
      ok: true;
      actor: ReturnType<typeof toActor> | null;
      githubId?: number;
    }
  | { ok: false; status: number; message: string }
> {
  if (
    req.headers.origin &&
    process.env.KMC_PUBLIC_URL &&
    req.headers.origin !== new URL(publicUrl()).origin
  )
    return { ok: false, status: 403, message: "Invalid console origin" };
  const cookie = req.headers.cookie ?? "";
  const fakeRequest = new Request("http://kmc.local/", {
    headers: cookie ? { cookie } : {},
  });

  let session = null;
  try {
    session = await getSession(fakeRequest);
  } catch {
    session = null;
  }

  if (session?.user && !sessionUserPassesOrgFilter(session.user)) session = null;
  if (isImpersonateMode()) {
    if (!session?.user) {
      return { ok: false, status: 401, message: "Sign in required" };
    }
    return { ok: true, actor: toActor(session.user), githubId: session.user.githubId };
  }

  return { ok: true, actor: null, githubId: session?.user.githubId };
}
