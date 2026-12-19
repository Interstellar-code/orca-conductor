// Built into both demo screens, between the fake Orca and the screen's own code, so it also holds for early requests
// and for a screen opened by its own address.
import { decide, INSTALLED_ONLY } from "./policy.mjs";

const SAID = {
  "Approval saved.": "Sample approved. Nothing was saved.",
  "Sent back with your note.": "Sample sent back. Nothing was saved.",
};

/** The sample answer without its claim that something was saved. */
export function reworded(answer) {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return answer;
  const next = { ...answer };
  if (Object.hasOwn(SAID, next.message)) next.message = SAID[next.message];
  if (next.last && Object.hasOwn(SAID, next.last.message)) next.last = { ...next.last, message: SAID[next.last.message] };
  return next;
}

/** Answers the two requests behind "Edit" and "Preview save impact", which the sample data of the demo lacks. */
export function workstreamSamples(orca, { fakeWorkstreamEdit, editDigest }) {
  const samples = new Map();
  const read = (name, input) => orca.plugin.request(name, input);
  const load = async (projectId) => {
    const project = (await read("api.boardProjects", {})).find((entry) => entry.projectId === projectId);
    const view = await read("api.flows", { projectId });
    if (!project || !view.ok) throw new Error("The sample data has no workstreams for this project.");
    return fakeWorkstreamEdit("edit-clean", project, view.flows, await read("api.teamFiles", { root: view.root }));
  };
  return async (name, input) => {
    if (!samples.has(input.projectId)) samples.set(input.projectId, load(input.projectId));
    const sample = await samples.get(input.projectId);
    // The page's drawings carry other digests than this sample, which would call them outdated.
    const known = name === "api.workstreamImpact" && input.baseDigest !== null;
    return sample.request(name, known ? { ...input, baseDigest: editDigest } : input);
  };
}

/** The demo page around this frame, or null when the screen was opened by its own address. */
function demoPage() {
  try {
    return window.parent === window ? null : window.parent.__conductorDemo ?? null;
  } catch {
    return null;
  }
}

/** A copy of the fake `window.orca` that passes on only what the policy allows. */
export function guarded(orca, screen, { page = demoPage, samples } = {}) {
  const refuse = (name) => {
    page()?.refused(name);
    throw new Error(INSTALLED_ONLY);
  };
  const answer = (name, input, options) => {
    const decision = decide(screen, name, input);
    if (decision === "open-board" && page()) return page().openBoard(input);
    if (decision === "show-sidebar" && page()) return page().showSidebar();
    if (decision !== "allow") return refuse(name);
    if (samples && (name === "api.workstreamEditContext" || name === "api.workstreamImpact")) return samples(name, input);
    return orca.plugin.request(name, input, options).then(reworded);
  };
  // The executor runs at once, so the page hears of a refusal before the screen sends its next request.
  const later = (run) => new Promise((resolve) => resolve(run()));
  const { document: file } = orca;
  return Object.freeze({
    api: orca.api,
    locale: orca.locale,
    host: { call: (name) => later(() => refuse(name)), has: () => false },
    on: (event, handler) => orca.on(event, handler),
    plugin: {
      on: (event, handler) => orca.plugin.on(event, handler),
      request: (name, input, options) => later(() => answer(name, input, options)),
    },
    ...(orca.shell && { shell: { openExternal: () => later(() => refuse("shell.openExternal")) } }),
    ...(file && { document: {
      get: () => file.get(),
      onDidChange: (handler) => file.onDidChange(handler),
      applyEdit: () => later(() => refuse("document.applyEdit")),
    } }),
  });
}

/** Replaces `window.orca`. `edit` is the board's workstream sample. */
export function install(screen, edit) {
  const { orca } = window;
  if (!orca) throw new Error("The sample data did not load.");
  window.orca = guarded(orca, screen, { samples: edit && workstreamSamples(orca, edit) });
  window.__demoGuarded = true;
}
