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
  function boardFrame(panel: unknown): string {
    if (!fromBoard(panel) || !panel || typeof panel !== "object" || !("id" in panel) || typeof panel.id !== "string" || !panel.id) {
      throw new Error("Open the Workstreams editor to recover a draft.");
    }
    return panel.id;
  }

  async function serialize<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    // Queue before resolving the root, so a slow checkpoint cannot complete after Discard.
    const next = (running.get(projectId) ?? Promise.resolve()).catch(() => undefined).then(operation);
    running.set(projectId, next);
    try { return await next; }
    finally { if (running.get(projectId) === next) running.delete(projectId); }
  }

  async function readCheckpoint(projectId: string, root: string) {
    const key = `workstreams.draft.${digestBrief([projectId, root]).slice(7)}`;
    const stored = await storage.get(key);
    const parsed = stored == null ? null : checkpoint.safeParse(stored);
    return { key, current: parsed?.data, damaged: parsed?.success === false };
  }

  const registration = panels.handle("api.workstreamDraft", async (input, context) => {
    const frame = boardFrame(context?.panel);
    const request = workstreamDraftRequest.parse(input);
    const { projectId } = request;
    if (request.action === "store" && Buffer.byteLength(JSON.stringify(request.draft.flow)) > MAX_FLOW_BYTES) {
      throw new Error("The unsaved draft is too large to back up.");
    }
    return serialize(projectId, async () => {
      const project = await factoryRoot(adapter, { projectId });
      if (!project.ok) throw new Error(project.error.message);
      const { key, current, damaged } = await readCheckpoint(projectId, project.root);
      const draft = current?.draft ?? null;
      if (request.action === "read") {
        if (damaged) throw new Error("The draft backup could not be recovered.");
        // Recovery transfers write ownership to the frame that actually received the latest checkpoint.
        if (current && current.frame !== frame) await storage.set(key, { ...current, frame });
        return draft;
      }
      if (current && current.frame !== frame) {
        // A stale frame can leave locally without touching the current checkpoint.
        if (request.action === "discard") return null;
        throw new Error(moved);
      }
      if (request.action === "discard") {
        if (damaged || draft?.sessionId === request.sessionId) {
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
  });
  return {
    dispose: () => registration.dispose(),
    assertProposalOwner(projectId: string, root: string, panel: unknown) {
      const frame = boardFrame(panel);
      return serialize(projectId, async () => {
        const { current } = await readCheckpoint(projectId, root);
        if (current && current.frame !== frame) throw new Error(moved);
      });
    },
  };
}
