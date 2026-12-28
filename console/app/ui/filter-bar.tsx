import { Select } from "@mantine/core";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { ALL_CLUSTERS, patchSearchParams } from "~/lib/search-params";

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="kmc-filters">{children}</div>;
}

export function ClusterFilter({ ids, value }: { ids: string[]; value: string | null }) {
  const [params, setParams] = useSearchParams();
  return (
    <Select
      aria-label="Cluster"
      clearable={value !== null}
      clearButtonProps={{ "aria-label": "Show all clusters" }}
      data={[{ value: ALL_CLUSTERS, label: "All clusters" }, ...ids]}
      value={value ?? ALL_CLUSTERS}
      onChange={(cluster) =>
        setParams(patchSearchParams(params, { cluster: cluster ?? ALL_CLUSTERS }), {
          replace: true,
        })
      }
      w={180}
    />
  );
}
