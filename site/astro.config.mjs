import { defineConfig } from "astro/config";

// The address is set at build time; BASE_PATH must start and end with "/":
//   SITE_URL=https://example.com BASE_PATH=/sub/ npm run build
const site = process.env.SITE_URL || "https://conductor.zi0n.space";
const base = process.env.BASE_PATH || "/";

export default defineConfig({
  site,
  base,
  output: "static",
  trailingSlash: "always",
  // Code blocks use the site's own colours; src/lib/docs.ts gives them a Copy button.
  markdown: { syntaxHighlight: false },
  build: {
    format: "directory",
  },
});
