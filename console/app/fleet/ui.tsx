import type { ReactNode } from "react";
import { IconChevronRight } from "@tabler/icons-react";
import type { Cluster, Reading, Tab, WindowKey } from "./model";
import { summarize } from "./model";

export type Scope = {
  ids: string[];
  clusters: Cluster[];
  stats: ReturnType<typeof summarize>;
  range: WindowKey;
  end: number;
  go: (tab: Tab, patch?: Record<string, string | null>) => void;
};
export const fmt = (n: Reading, digits = 1) =>
  n == null
    ? "—"
    : n.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
export const percent = (v: Reading) => (v == null ? "—" : fmt(100 * v) + "%");
export const count = (c: Cluster, source: string, key: string) =>
  c.sources[source] === "ok" ? (c.counts[key] ?? 0) : null;
export const pair = (a: Reading, b: Reading) =>
  a == null || b == null ? "—" : a + " / " + b;
export const timestamp = (s: number) =>
  new Date(s * 1000).toISOString().slice(11, 16) + " UTC";
export function Panel({
  title,
  actions,
  children,
  footer,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className="fl-panel">
      <div className="fl-head">
        <h3>{title}</h3>
        {actions}
      </div>
      {children}
      {footer && <div className="fl-foot">{footer}</div>}
    </section>
  );
}
export function Stats({
  items,
}: {
  items: [string, ReactNode, ReactNode, (() => void)?][];
}) {
  return (
    <div className="fl-stats">
      {items.map(([label, value, detail, visit]) => {
        const content = (
          <>
            <span>
              {label}
              {visit && <IconChevronRight size={13} />}
            </span>
            <strong>{value}</strong>
            <small>{detail}</small>
          </>
        );
        return visit ? (
          <button key={label} onClick={visit}>
            {content}
          </button>
        ) : (
          <div key={label}>{content}</div>
        );
      })}
    </div>
  );
}
export function Grid({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  if (!rows.length) return <div className="fl-pad fl-muted">No rows in this scope.</div>;
  return (
    <div className="fl-scroll">
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={head[j]} data-label={head[j]}>
                  {v ?? "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Gauge({
  value,
  color = "mint",
  marker,
}: {
  value: Reading;
  color?: string;
  marker?: Reading;
}) {
  if (value == null) return <>—</>;
  return (
    <div
      className="fl-gauge"
      aria-label={
        percent(value) +
        " used" +
        (marker != null ? ", " + percent(marker) + " requested" : "")
      }
    >
      <div>
        <b
          style={{
            width: Math.min(100, 100 * value) + "%",
            background: `var(--${color})`,
          }}
        />
        {marker != null && (
          <i style={{ left: `calc(${Math.min(100, marker * 100)}% - 1px)` }} />
        )}
      </div>
      <span>{percent(value)}</span>
    </div>
  );
}
export function Segment<T extends string>({
  options,
  label,
  selected,
  onChange,
}: {
  options: readonly T[];
  label: string;
  selected: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="fl-segment" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o} aria-pressed={selected === o} onClick={() => onChange(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}
