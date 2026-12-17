import { redirect } from "react-router";
import type { Route } from "./+types/dev-boxes.github";
import { getRequestSession } from "~/lib/auth/middleware.server";
import {
  beginAuthorization,
  finishAuthorization,
  githubAppConfig,
} from "~/devboxes/github-app.server";

export async function loader({ request }: Route.LoaderArgs) {
  const owner = getRequestSession()?.user.githubId;
  const app = githubAppConfig();
  if (!owner || !app) throw new Response("GitHub App unavailable", { status: 403 });
  const params = new URL(request.url).searchParams;
  const back = params.get("back");
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  if (back && !/^\/vms\/[\w.%-]+\/[\w.-]+\/[\w.-]+\/access$/.test(back))
    throw new Response("Invalid Dev Box", { status: 400 });
  try {
    const result = back
      ? beginAuthorization(request, app.client, back)
      : await finishAuthorization(request, owner);
    headers.set("Set-Cookie", result.cookie);
    return redirect(result.url, { headers });
  } catch {
    return new Response(
      "Unable to connect GitHub. Return to the Dev Box and authorize the same GitHub account used for KMC.",
      { status: 403, headers },
    );
  }
}
