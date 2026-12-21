import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRun } from "../src/shared/collab";
import { UITEST_DEFAULTS } from "../src/shared/uitest";
import { createEvidenceStore } from "../src/worker/evidence";
import { createEvidenceApi } from "../src/worker/evidence-api";
import { updateFactorySettings } from "../src/worker/factory-settings";
import { Store } from "../src/worker/store";

export async function seedEvidenceSettings(root: string, scene: string) {
  const result = await updateFactorySettings(root, current => ({ ...current, archive: {
    ...current.archive, keepDays: scene.endsWith("-warning") ? 30 : 90,
    evidence: scene.endsWith("-warning") ? "90" : scene.endsWith("-keep") ? undefined : "30",
  } }));
  if (!result.ok) throw new Error(result.error.message);
}

/** Only sample bytes in a temporary namespace. No Mac application is launched. */
export async function evidenceHost(root: string, scene: string) {
  await mkdir(root, { recursive: true });
  const worktree = await realpath(root);
  const dir = join(worktree, "namespace");
  const opened: string[] = [], revealed: string[] = [];
  const store = new Store(dir);
  await store.load();
  const now = "2026-12-08T17:00:00Z";
  const runId = "R8B9E4100", projectId = "web";
  await store.create({ ...createRun({ id: runId, title: "Appearance", workspaceId: "main", leadAgentId: "lead", mode: "team", now }), projectId });
  const evidence = createEvidenceStore({ root: dir, clock: () => new Date(now), log: console.warn });
  const settings = { ...UITEST_DEFAULTS, evidence: { ...UITEST_DEFAULTS.evidence, recording: true } };
  const attempt = { runId, projectId, taskId: "T3", role: "tester", check: 1, settings, worktree };
  const png = join(worktree, "page.png"), video = join(worktree, "clip.webm");
  await writeFile(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  await writeFile(video, Buffer.from("1a45dfa39f4282847765626d", "hex"));
  for (const [index, label] of ["Settings opens", "Dark theme on", "Label cut off"].entries()) {
    await evidence.add(attempt, { action: "add", file: png, attempt: "own", label, step: index + 1 });
  }
  await evidence.add(attempt, { action: "add", file: video, attempt: "own", label: "Recording", failed: true, seconds: 12 });
  if (scene === "evidence-sent-back") {
    for (const [taskId, check] of [["T3", 2], ["T4", 1]] as const) {
      await evidence.add({ ...attempt, taskId, check }, { action: "add", file: png, attempt: "own", label: "Appearance saved", step: 1 });
    }
  }
  const api = createEvidenceApi(store, async () => [], evidence, {
    open: scene === "ui-check-unavailable" || scene === "evidence-open-unavailable" ? undefined : async path => {
      opened.push(path);
      if (scene === "ui-check-open-fails") throw new Error("No application available.");
    },
    reveal: scene === "evidence-reveal-unavailable" ? undefined : async path => {
      revealed.push(path);
      if (scene === "evidence-export-fails") throw new Error("Finder could not reveal this folder.");
    },
  }).handlers;
  return {
    opened, revealed, folder: join(dir, "evidence", runId),
    request(name: string, input: { runId: string } | { runId: string; id: string }) {
      switch (name) {
        case "api.evidenceCapabilities": return api.evidenceCapabilities();
        case "api.evidenceOpen":
          if (!("id" in input)) throw new Error("Missing evidence ID.");
          return api.evidenceOpen(input);
        case "api.evidenceReveal": return api.evidenceReveal(input);
        default: throw new Error(`Unknown evidence operation: ${name}`);
      }
    },
  };
}
