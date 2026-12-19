import { getCollection } from "astro:content";
import { withBase } from "./url";

/** The docs pages in reading order. */
export async function docsPages() {
  const entries = await getCollection("docs");
  return entries
    .sort((a, b) => a.data.order - b.data.order)
    .map((entry) => ({ entry, label: entry.data.title, path: `/docs/${entry.id}/` }));
}

/** Rendered Markdown with the base path in its links, Copy on commands and files, and tables that scroll by themselves. */
export function docsHtml(html: string): string {
  return html
    .replace(/(<a [^>]*href=")(\/[^"]*)"/g, (_, start: string, path: string) => `${start}${withBase(path)}"`)
    .replace(/<pre><code(?: class="language-([\w-]+)")?>([\s\S]*?)\n?<\/code><\/pre>/g, (_, language: string | undefined, code: string) => {
      const copy = language === "sh" || language === "json"
        ? '<button type="button" class="js-only" data-copy><span aria-live="polite">Copy</span><span class="sr-only"> this block</span></button>' : "";
      return `<div class="cd-code${copy ? '" data-code' : ' plain"'}><pre tabindex="0">${code}</pre>${copy}</div>`;
    })
    .replace(/<table>/g, '<div class="table" tabindex="0"><table>')
    .replace(/<\/table>/g, "</table></div>");
}
