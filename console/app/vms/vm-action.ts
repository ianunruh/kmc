import { data, isRouteErrorResponse, type ClientActionFunctionArgs } from "react-router";
import { sessionError } from "~/lib/auth/session-error";
import { formText } from "~/lib/form";
import { describeRouteError } from "~/lib/route-error";
import type { BulkActionResult } from "~/lib/types";
import { intentSuccessLabel, type VmDetailActionResult } from "./vm-detail-shared";

export function vmActionLabel(intent?: string) {
  const label = intentSuccessLabel(intent).replace(/^bulk-/, "bulk ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

// A rejected POST can fail before the route action runs. Return a fetcher
// result so the user keeps the current page, including any VM selection.
export async function vmClientAction({
  request,
  serverAction,
}: Pick<ClientActionFunctionArgs, "request" | "serverAction">) {
  const submission = request.clone();
  try {
    return await serverAction<VmDetailActionResult | BulkActionResult>();
  } catch (error) {
    if (request.signal.aborted || error instanceof Response || sessionError(error))
      throw error;
    const form = await submission.formData();
    const { title, message } = describeRouteError(error);
    const http = isRouteErrorResponse(error);
    return data(
      {
        ok: false,
        intent: formText(form, "intent"),
        error: http
          ? `${title}. ${message}`
          : `${message} Check the VM status before retrying.`,
      },
      { status: http ? error.status : 500 },
    );
  }
}
