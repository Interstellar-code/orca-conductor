import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "vitest";

const require = createRequire(import.meta.url);

test("the layered canvas stylesheet matches the pinned React Flow stylesheet", () => {
  const upstream = readFileSync(require.resolve("@xyflow/react/dist/style.css"), "utf8");
  const vendored = readFileSync(new URL("../src/ui/board/workstreams/xyflow-layer.css", import.meta.url), "utf8");
  expect(vendored).toBe(`@layer xyflow {\n${upstream}}\n`);
});
