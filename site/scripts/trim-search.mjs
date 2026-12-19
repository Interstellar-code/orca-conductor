// Deletes Pagefind's ready-made interface files; the site has its own search box.
import { readdir, rm } from "node:fs/promises";

const folder = new URL("../dist/pagefind/", import.meta.url);
const unused = /^pagefind-(ui|modular-ui|component-ui)/;
for (const name of await readdir(folder)) {
  if (unused.test(name)) await rm(new URL(name, folder), { recursive: true });
}
