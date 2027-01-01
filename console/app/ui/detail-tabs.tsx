import { NavLink } from "react-router";
import { useContext } from "react";
import { ScopeContext, scopedHref } from "~/shell/scope";

export type DetailTabItem = {
  label: string;
  to: string;
  /** Match path exactly (use for the overview index). */
  end?: boolean;
};

/** URL-driven tab strip shared by resource detail layouts. */
export function DetailTabs({ items }: { items: DetailTabItem[] }) {
  const scope = useContext(ScopeContext);
  return (
    <nav className="kmc-detail-tabs" aria-label="Resource details">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={scope ? scopedHref(item.to, scope) : item.to}
          end={item.end}
        >
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
