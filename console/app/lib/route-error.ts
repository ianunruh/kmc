import { isRouteErrorResponse } from "react-router";

// Responses are intended for the browser. Only render message fields, never
// arbitrary objects, debug metadata, or a gateway's HTML error document.
function responseMessage(value: unknown): string | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    if (text && !text.startsWith("<")) return text;
  }
  if (value && typeof value === "object") {
    if ("message" in value && typeof value.message === "string") {
      return responseMessage(value.message);
    }
    if ("error" in value && typeof value.error === "string") {
      return responseMessage(value.error);
    }
  }
}

export function describeRouteError(error: unknown) {
  if (isRouteErrorResponse(error)) {
    const title = `${error.status} ${error.statusText || (error.status === 404 ? "Not found" : "Request failed")}`;
    const message =
      !("internal" in error && error.internal) && responseMessage(error.data);
    return {
      title,
      message:
        message ||
        (error.status === 404
          ? "The requested page or resource could not be found."
          : "The console could not complete the request."),
    };
  }
  return {
    title: "Something went wrong",
    message:
      error instanceof Error &&
      error.message &&
      error.message !== "Unexpected Server Error"
        ? error.message
        : "The console encountered an unexpected error. Check the server logs for this path.",
  };
}
