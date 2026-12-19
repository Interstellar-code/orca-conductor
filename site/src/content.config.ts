import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

/** One Markdown file per reading page: its head in the front matter, longer prose in the body. */
const pages = defineCollection({
  loader: glob({ pattern: "*.md", base: "./src/content/pages" }),
  schema: z.object({
    title: z.string(),
    crumb: z.string(),
    description: z.string(),
    lead: z.string(),
  }),
});

/** The detailed Docs section, one Markdown file per page. */
const docs = defineCollection({
  loader: glob({ pattern: "*.md", base: "./src/content/docs" }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    lead: z.string(),
    order: z.number(),
  }),
});

export const collections = { pages, docs };
