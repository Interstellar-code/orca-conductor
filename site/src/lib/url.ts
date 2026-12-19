/**
 * Adds the configured base path (BASE_PATH, exposed by Astro as BASE_URL) to an internal path.
 *
 *   withBase("/")             -> "/"            or "/sub/"
 *   withBase("/install/")     -> "/install/"    or "/sub/install/"
 *   withBase("/#night")       -> "/#night"      or "/sub/#night"
 *
 * External URLs (http:, https:, mailto:) and pure fragments ("#x") are returned unchanged.
 */
export function withBase(path: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("#")) return path;
  const base = import.meta.env.BASE_URL.replace(/\/+$/, "");
  const clean = path.startsWith("/") ? path : `/${path}`;
  return `${base}${clean}`;
}
