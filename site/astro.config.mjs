import { defineConfig } from "astro/config";

// The address is set at build time; BASE_PATH must start and end with "/":
//   SITE_URL=https://example.com BASE_PATH=/ npm run build
const site = process.env.SITE_URL || "https://interstellar-code.github.io";
const base = process.env.BASE_PATH || "/orca-conductor/";

export default defineConfig({
  site,
  base,
  output: "static",
  trailingSlash: "always",
  build: {
    format: "directory",
  },
});
