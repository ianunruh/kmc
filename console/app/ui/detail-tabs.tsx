import { NavLink } from "react-router";

export type DetailTabItem = {
  label: string;
  to: string;
  /** Match path exactly (use for the overview index). */
  end?: boolean;
};

/** URL-driven tab strip shared by resource detail layouts. */
export function DetailTabs({ items }: { items: DetailTabItem[] }) {
  return (
    <nav className="kmc-detail-tabs" aria-label="Resource details">
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end}>
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
