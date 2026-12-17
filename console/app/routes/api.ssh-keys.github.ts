import { data } from "react-router";
import { getRequestSession } from "~/lib/auth/middleware.server";
import { githubPublicKeys } from "~/launch/launch.server";

export async function loader() {
  const user = getRequestSession()?.user;
  const headers = { "Cache-Control": "private, no-store" };
  if (!user?.githubId)
    return data(
      { error: "Sign in again to choose a GitHub key." },
      { headers, status: 401 },
    );
  try {
    const keys = await githubPublicKeys(user);
    return data(
      {
        login: user.githubLogin,
        keys: keys.map(({ type, fingerprint }) => ({ type, fingerprint })),
      },
      { headers },
    );
  } catch {
    return data(
      { error: "GitHub keys are unavailable. Try again or use a public key file." },
      { headers, status: 502 },
    );
  }
}
