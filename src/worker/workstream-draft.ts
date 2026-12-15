import { z } from "zod";
import { digestBrief } from "../shared/approvals";
import { MAX_FLOW_BYTES } from "../shared/workstream-flow";
import { workstreamDraftRequest, workstreamDraftSchema } from "../shared/workstream-draft";
import type { OrcaAdapter } from "./adapter";
import { factoryRoot } from "./factory-root";

const checkpoint = z.strictObject({
  frame: z.string().min(1), draft: workstreamDraftSchema.nullable(), discardedSession: z.uuid().optional(),
});
const moved = "This draft is open in another Board tab. Reopen Workstreams to recover the latest edits.";

export function registerWorkstreamDrafts(adapter: OrcaAdapter, fromBoard: (panel: unknown) => boolean) {
  const { storage, panels } = adapter.orca;
  const running = new Map<string, Promise<unknown>>();
  return panels.handle("api.workstreamDraft", async (input, context) => {
    const panel = context?.panel as { id?: unknown } | undefined;
    const frame = panel?.id;
    if (!fromBoard(panel) || typeof frame !== "string" || !frame) throw new Error("Open the Workstreams editor to recover a draft.");
    const request = workstreamDraftRequest.parse(input);
    const { projectId } = request;
    if (request.action === "store" && Buffer.byteLength(JSON.stringify(request.draft.flow)) > MAX_FLOW_BYTES) {
      throw new Error("The unsaved draft is too large to back up.");
    }
    // Queue before resolving the root, so a slow checkpoint cannot complete after Discard.
    const next = (running.get(projectId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const project = await factoryRoot(adapter, { projectId });
      if (!project.ok) throw new Error(project.error.message);
      const key = `workstreams.draft.${digestBrief([projectId, project.root]).slice(7)}`;
      const stored = await storage.get(key);
      const parsed = stored == null ? null : checkpoint.safeParse(stored);
      if (parsed && !parsed.success) throw new Error("The saved draft cannot be read.");
      const current = parsed?.data;
      const draft = current?.draft ?? null;
      if (request.action === "read") {
        // Recovery transfers write ownership to the frame that actually received the latest checkpoint.
        if (current && current.frame !== frame) await storage.set(key, { ...current, frame });
        return draft;
      }
      if (current && current.frame !== frame) throw new Error(moved);
      if (request.action === "discard") {
        if (draft?.sessionId === request.sessionId) {
          // Keep the frame binding after discard so a late store cannot resurrect the draft.
          await storage.set(key, { frame, draft: null, discardedSession: request.sessionId });
        }
      } else {
        if (current?.discardedSession === request.draft.sessionId) throw new Error("This draft was discarded. Open a new draft to edit it again.");
        if (draft && (draft.sessionId !== request.draft.sessionId || draft.id !== request.draft.id ||
            draft.baseDigest !== request.draft.baseDigest || draft.originalName !== request.draft.originalName)) {
          throw new Error("Another draft is backed up for this project. Reopen Workstreams to recover it.");
        }
        await storage.set(key, { frame, draft: request.draft });
      }
      return null;
    });
    running.set(projectId, next);
    try { return await next; }
    finally { if (running.get(projectId) === next) running.delete(projectId); }
  });
}
