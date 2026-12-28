import { Link } from "react-router";
import { CONSOLE_NAME } from "~/lib/brand";

export function Brand({ onClick }: { onClick?: () => void }) {
  return (
    <Link
      className="kmc-brand"
      to="/"
      onClick={onClick}
      title={CONSOLE_NAME}
      aria-label={CONSOLE_NAME}
    >
      <img width="30" height="30" src="/favicon.svg" alt="" />
      <span>{CONSOLE_NAME}</span>
    </Link>
  );
}
