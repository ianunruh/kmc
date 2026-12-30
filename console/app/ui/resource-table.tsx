import { Table } from "@mantine/core";
import { IconInbox } from "@tabler/icons-react";
import { Fragment, type ReactNode } from "react";

/** Allow line breaks between addresses or port mappings, never inside one. */
export function TableValues({ values }: { values: string[] }) {
  if (!values.length) return <>—</>;
  return (
    <span className="kmc-table-values">
      {values.map((value, i) => (
        <Fragment key={i}>
          {i > 0 && ", "}
          <span className="kmc-table-value">{value}</span>
        </Fragment>
      ))}
    </span>
  );
}

export function EmptyResources({ children }: { children: ReactNode }) {
  return (
    <div className="kmc-empty">
      <IconInbox size={28} stroke={1.5} />
      {children}
    </div>
  );
}

/** Default min width so multi-column tables scroll horizontally on small screens. */
const DEFAULT_MIN_WIDTH = 720;

export function ResourceTable({
  headers,
  children,
  emptyMessage = "No resources found.",
  isEmpty,
  minWidth = DEFAULT_MIN_WIDTH,
}: {
  headers: ReactNode[];
  children: ReactNode;
  emptyMessage?: string;
  isEmpty?: boolean;
  /** Table min-width (px or CSS length); enables horizontal scroll below this width. */
  minWidth?: number | string;
}) {
  if (isEmpty) {
    return <EmptyResources>{emptyMessage}</EmptyResources>;
  }

  return (
    <Table.ScrollContainer className="kmc-table-scroll" minWidth={minWidth} type="native">
      <Table
        className="kmc-table"
        highlightOnHover
        verticalSpacing={10}
        horizontalSpacing="md"
        withRowBorders
      >
        <Table.Thead>
          <Table.Tr>
            {headers.map((header, i) => (
              <Table.Th key={i}>{header}</Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>{children}</Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

export { Table };
