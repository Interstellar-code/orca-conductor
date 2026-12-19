import type { APIRoute } from "astro";
import { docsPages } from "../lib/docs";
import { withBase } from "../lib/url";

/** Every page under src/pages/, without the 404 page. The docs pages are added from their files. */
const fixed = Object.keys(import.meta.glob("./**/*.astro"))
  .map((file) => file.replace(/^\.\//, "").replace(/\.astro$/, "").replace(/\/?index$/, ""))
  .filter((name) => name !== "404" && !name.includes("["))
  .map((name) => (name ? `/${name}/` : "/"));

export const GET: APIRoute = async ({ site }) => {
  const paths = [...fixed, ...(await docsPages()).map(({ path }) => path)].sort();
  const urls = paths.map((path) => `  <url><loc>${new URL(withBase(path), site).href}</loc></url>`).join("\n");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
