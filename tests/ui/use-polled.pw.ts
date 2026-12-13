import { expect, test } from "@playwright/test";
import { build } from "esbuild";

// A real React consumer whose reader changes without changing the polling key.
const consumer = `
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { usePolled } from "./src/ui/panel/use-polled";
window.orca = { plugin: { on: () => ({ dispose() {} }) } };
function Consumer() {
  const [label, setLabel] = useState("Original");
  const { value } = usePolled("same-key", async () => label, 15_000);
  return <><button onClick={() => setLabel("Updated")}>Change input</button><output>{value}</output></>;
}
createRoot(document.body).render(<Consumer />);
`;

test("the next scheduled poll uses the new reader without restarting the interval", async ({ page }) => {
  const { outputFiles } = await build({
    stdin: { contents: consumer, loader: "tsx", resolveDir: process.cwd() },
    bundle: true, jsx: "automatic", write: false,
  });
  await page.clock.install();
  await page.addScriptTag({ content: outputFiles[0].text });
  const result = page.getByRole("status");
  await expect(result).toHaveText("Original");
  await page.clock.runFor(10_000);
  await page.getByRole("button", { name: "Change input" }).click();
  await expect(result).toHaveText("Original");
  await page.clock.runFor(5_000);
  await expect(result).toHaveText("Updated");
});
