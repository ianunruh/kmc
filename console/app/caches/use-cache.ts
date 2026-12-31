import { useRouteLoaderData } from "react-router";
import type { loader } from "~/routes/caches.$cluster.$namespace.$name";

export function useCache() {
  const cache = useRouteLoaderData<typeof loader>(
    "routes/caches.$cluster.$namespace.$name",
  );
  if (!cache) throw new Error("Missing cache details.");
  return cache;
}
