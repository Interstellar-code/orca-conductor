import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

async function check() {
  console.log(`Node ${process.version}`);
  if (!existsSync("node_modules") && spawnSync("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], { stdio: "inherit" }).status !== 0) return 2;
  const { startVitest } = await import("vitest/node");
  const ctx = await startVitest("test", ["tests/acceptance/m7/m7.test.mjs"], { config: false, watch: false, retry: 0, reporters: ["verbose"] });
  try {
    const modules = ctx.state.getTestModules();
    const tests = modules.flatMap(m => [...m.children.allTests()]);
    const failed = tests.filter(t => t.result().state === "failed");
    const skipped = tests.filter(t => !["passed", "failed"].includes(t.result().state));
    console.log(`M7: ${tests.length} collected, ${failed.length} failed, ${skipped.length} skipped, retries disabled`);
    if (modules.length !== 1 || tests.length !== 11 || skipped.length || ctx.state.getUnhandledErrors().length || modules[0].errors().length) return 2;
    if (failed.some(t => !t.result().errors?.length || t.result().errors.some(e => e.name !== "AssertionError"))) return 2;
    return failed.length ? 1 : process.exitCode ? 2 : 0;
  } finally {
    await ctx.close();
  }
}
try { process.exitCode = await check(); }
catch (error) { console.error(error); process.exitCode = 2; }
