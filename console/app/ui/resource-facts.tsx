import type { ReactNode } from "react";
import { ResourceLink } from "./resource-link";
import { PageHeaderFact } from "./page-header";
import { RelativeTime } from "./relative-time";

export function ResourceFacts({
  resource: { cluster, namespace, age },
  listPath,
  linkNamespace = true,
  children,
}: {
  resource: { cluster: string; namespace?: string; age: string };
  listPath: (filters: { cluster: string; namespace?: string }) => string;
  linkNamespace?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      <PageHeaderFact label="Cluster">
        <ResourceLink to={listPath({ cluster })}>{cluster}</ResourceLink>
      </PageHeaderFact>
      {namespace && (
        <PageHeaderFact label="Namespace">
          {linkNamespace ? (
            <ResourceLink to={listPath({ cluster, namespace })}>{namespace}</ResourceLink>
          ) : (
            namespace
          )}
        </PageHeaderFact>
      )}
      {children}
      <PageHeaderFact label="Age">
        <RelativeTime value={age} age />
      </PageHeaderFact>
    </>
  );
}
