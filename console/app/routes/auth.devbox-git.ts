import type { Route } from "./+types/auth.devbox-git";
import { gitCredential } from "~/devboxes/git-broker.server";

// Machine endpoint. No browser session or redirect to OAuth.
export async function action({ request }: Route.ActionArgs) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    if (request.method === "POST" && !request.headers.has("cookie")) {
      const token = await gitCredential(request.headers.get("authorization") ?? "");
      return Response.json({ token }, { headers });
    }
  } catch {
    // Keep authentication failures uniform. Never log credentials or proofs.
  }
  return new Response(null, { status: 403, headers });
}
