import { data } from "react-router";
import { publicUrl } from "~/lib/auth/github.server";
import { getRequestSession } from "~/lib/auth/middleware.server";
import { isImpersonateMode } from "~/lib/auth/mode.server";
import { formText } from "~/lib/form";
import { resolveLaunchKey } from "~/launch/launch.server";
import {
  beginRecovery,
  cancelRecovery,
  finishInterrupted,
  recoveryApi,
  RecoveryError,
  type Target,
} from "./recovery.server";

export function recentLogin() {
  const session = getRequestSession();
  if (
    session?.user.githubId &&
    session.issuedAt &&
    Date.now() / 1000 - session.issuedAt < 900
  )
    return session.user;
}

type Result = { error: string } | { id: string; uid: string; password?: string };

export async function recoverRequest(request: Request, params: Omit<Target, "uid">) {
  const respond = (result: Result) =>
    data(result, { headers: { "Cache-Control": "private, no-store" } });
  const user = recentLogin();
  if (
    !user ||
    !isImpersonateMode() ||
    request.method !== "POST" ||
    request.headers.get("Origin") !== new URL(publicUrl()).origin
  )
    return respond({ error: "Sign in again to recover this VM." });
  try {
    const form = await request.formData();
    const uid = formText(form, "uid");
    const intent = formText(form, "intent");
    const allowed = [
      "uid",
      "intent",
      ...(intent === "add-key"
        ? ["sshKeyMode", "savedSshKeyId", "githubFingerprint", "sshPublicKey"]
        : intent === "finish" || intent === "cancel"
          ? ["id"]
          : []),
    ];
    if (
      !uid ||
      !["reset-root", "add-key", "finish", "cancel"].includes(intent) ||
      Array.from(form.keys()).some(
        (k) => !allowed.includes(k) || form.getAll(k).length !== 1,
      )
    )
      return respond({ error: "Invalid recovery request." });
    const api = recoveryApi({ ...params, uid });
    const actor = user.githubLogin;
    if (intent === "finish" || intent === "cancel") {
      const id = formText(form, "id");
      if (intent === "cancel") await cancelRecovery(api, actor, id);
      else await finishInterrupted(api, actor, id);
      return respond({ id, uid });
    }
    if (intent === "add-key") {
      const result = await resolveLaunchKey(form, false, user);
      if (!result.key)
        return respond({ error: result.error || "Choose a valid SSH key." });
      return respond(await beginRecovery(api, actor, "add-key", result.key));
    }
    return respond(await beginRecovery(api, actor, "reset-root"));
  } catch (err) {
    return respond({
      error:
        err instanceof RecoveryError
          ? err.message
          : "Could not confirm recovery. Refresh to check the VM before retrying.",
    });
  }
}
