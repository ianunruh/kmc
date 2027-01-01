import { ScopedLink as Link } from "~/shell/scope";
import { BRAND_NAME, CONSOLE_NAME } from "~/lib/brand";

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
      <span>{BRAND_NAME}</span>
      <span className="kmc-brand-product">Console</span>
    </Link>
  );
}
