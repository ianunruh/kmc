import { Checkbox, Table, type CheckboxProps } from "@mantine/core";
import { IconInbox } from "@tabler/icons-react";
import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  useId,
  type ReactNode,
} from "react";

/** Let lists wrap between individual addresses or port mappings. */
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

// Use the same cells at every width so controls keep their state on resize.
function labelRows(children: ReactNode, headers: ReactNode[], primary: number) {
  const columns = headers.map((header, index) => {
    const label = typeof header === "string" ? header : undefined;
    let column;
    if (index < primary) column = "select";
    else if (index === primary) column = "primary";
    else if (label === "") column = "actions";
    else if (index === primary + 1 && (label === "Status" || label === "Phase"))
      column = "status";
    return { "data-label": label, "data-column": column };
  });

  return Children.map(children, (row) => {
    if (!isValidElement<{ children: ReactNode }>(row) || row.type !== Table.Tr)
      return row;
    // Drop omitted conditional cells before pairing them with the visible headers.
    const cells = Children.toArray(row.props.children).map((cell, i) =>
      isValidElement(cell) ? cloneElement(cell, columns[i]) : cell,
    );
    return cloneElement(row, {}, cells);
  });
}

export function ResourceTable({
  headers,
  children,
  emptyMessage = "No resources found.",
  isEmpty,
  minWidth = 720,
  compact = false,
}: {
  headers: ReactNode[];
  children: ReactNode;
  emptyMessage?: string;
  isEmpty?: boolean;
  /** Minimum width for the desktop column layout. */
  minWidth?: number | string;
  compact?: boolean;
}) {
  const fallbackId = useId();
  if (isEmpty) {
    return <EmptyResources>{emptyMessage}</EmptyResources>;
  }

  const first = headers[0];
  const selectAll = isValidElement<CheckboxProps>(first) && first.type === Checkbox;
  const selectId = selectAll ? (first.props.id ?? fallbackId) : undefined;
  return (
    <Table.ScrollContainer className="kmc-table-scroll" minWidth={minWidth} type="native">
      <Table
        className="kmc-table"
        highlightOnHover={!compact}
        verticalSpacing={compact ? "xs" : 10}
        horizontalSpacing="md"
        withRowBorders
      >
        <Table.Thead>
          <Table.Tr>
            {headers.map((header, i) => (
              <Table.Th key={i} scope="col">
                {i === 0 && selectAll ? (
                  <>
                    {cloneElement(first, { id: selectId })}
                    <label className="kmc-select-all" htmlFor={selectId}>
                      Select all
                    </label>
                  </>
                ) : (
                  header
                )}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>{labelRows(children, headers, selectAll ? 1 : 0)}</Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

export { Table };
