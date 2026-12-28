import { createRequestListener } from "@remix-run/node-fetch-server";

export function createConsoleListener(
  handleRequest: (request: Request) => Promise<Response>,
  publicUrl?: string,
) {
  // TLS terminates at the gateway. Give React Router the configured public origin
  // for its action checks, without trusting client-supplied forwarding headers.
  const url = publicUrl ? new URL(publicUrl) : undefined;
  if (url && url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("KMC_PUBLIC_URL must use HTTP or HTTPS");
  }
  return createRequestListener(
    async (request) => {
      const response = await handleRequest(request);
      // React Router sanitizes an origin rejection to "Unexpected Server Error"
      // before it reaches any route. Keep the rejection and explain it as plain text.
      if (
        response.status === 400 &&
        request.method !== "GET" &&
        request.method !== "HEAD"
      ) {
        const origin = request.headers.get("Origin");
        if (origin && URL.parse(origin)?.origin !== new URL(request.url).origin) {
          await response.body?.cancel();
          return new Response(
            "The browser origin does not match the console URL. Open the console at its configured public URL and try again.",
            { status: 400, statusText: "Bad Request" },
          );
        }
      }
      return response;
    },
    { host: url?.host, protocol: url?.protocol },
  );
}
