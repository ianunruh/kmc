import { Link } from "react-router";

export function Brand({ onClick }: { onClick?: () => void }) {
  return (
    <Link
      className="kmc-brand"
      to="/"
      onClick={onClick}
      title="Kcloud Management Console"
      aria-label="kmc · Kcloud Management Console"
    >
      <img width="30" height="30" src="/favicon.svg" alt="" />
      <span>kmc</span>
    </Link>
  );
}
