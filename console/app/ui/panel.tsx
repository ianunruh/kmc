import type { ReactNode } from "react";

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
