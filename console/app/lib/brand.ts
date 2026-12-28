export const BRAND_NAME = "KCloud";
export const CONSOLE_NAME = `${BRAND_NAME} Console`;

export function pageTitle(page: string): string {
  return `${page} · ${BRAND_NAME}`;
}
