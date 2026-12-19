// Runs the two demo screens in frames and answers the calls of their guards.
import { INSTALLED_ONLY } from "./policy.mjs";

/** What the screens keep in the browser. Cleared before every start, so a reload begins again. */
const STORED = ["fake.", "board-inbox:", "board-settings-draft:"];
const PATIENCE = 15_000;
const MESSAGE_TIME = 10_000;

function forget() {
  for (const area of ["localStorage", "sessionStorage"]) {
    try {
      const store = window[area];
      for (const key of Object.keys(store)) if (STORED.some((start) => key.startsWith(start))) store.removeItem(key);
    } catch { /* Storage may be blocked; then nothing was kept either. */ }
  }
}

/** True once the guard is in place and the screen has drawn something. */
function loaded(frame) {
  try {
    return frame.contentWindow.__demoGuarded === true && !!frame.contentDocument.querySelector("#root > *");
  } catch {
    return false;
  }
}

/**
 * Starts the demo inside the markup of Demo.astro.
 * @param {HTMLElement} root
 * @returns {{ reset(): void }}
 */
export function mountDemo(root) {
  const status = root.querySelector("[data-status]");
  const views = [...root.querySelectorAll("[data-show]")];
  const panes = Object.fromEntries([...root.querySelectorAll("[data-pane]")].map((box) => [box.dataset.pane, { box, ready: false }]));
  let quiet;
  let inboxRefused = false;

  const show = (view) => {
    root.dataset.view = view;
    for (const button of views) button.setAttribute("aria-pressed", String(button.dataset.show === view));
  };
  const say = (text) => {
    clearTimeout(quiet);
    // A new node, so the same message is announced again.
    status.replaceChildren(text);
    if (text) quiet = setTimeout(() => status.replaceChildren(), MESSAGE_TIME);
  };

  const load = (name, route) => {
    const pane = panes[name];
    const { box } = pane;
    const failed = box.querySelector("[data-failed]");
    clearInterval(pane.watch);
    clearTimeout(pane.limit);
    pane.frame?.remove();
    pane.ready = false;
    failed.hidden = true;
    const address = new URL(box.dataset.src, location.href);
    if (route) address.searchParams.set("route", JSON.stringify(route));
    const frame = document.createElement("iframe");
    frame.title = box.dataset.title;
    frame.src = address.href;
    pane.frame = frame;
    box.append(frame);
    pane.watch = setInterval(() => {
      if (!loaded(frame)) return;
      clearInterval(pane.watch);
      clearTimeout(pane.limit);
      pane.ready = true;
      failed.hidden = true;
    }, 100);
    pane.limit = setTimeout(() => { failed.hidden = false; }, PATIENCE);
  };

  // The guard in each frame looks these up on this page.
  window.__conductorDemo = {
    openBoard(input) {
      const route = input?.route ?? { tab: "overview" };
      const { ready, frame } = panes.board;
      if (ready) frame.contentWindow.__boardFixture.routeTo(route);
      else load("board", route);
      show("board");
      panes.board.frame.focus({ preventScroll: true });
      return { ok: true };
    },
    showSidebar() {
      // The board asks for the sidebar together with every Inbox write, also when that write was just refused.
      if (inboxRefused) return null;
      show("sidebar");
      panes.sidebar.frame.focus({ preventScroll: true });
      return null;
    },
    refused(name) {
      inboxRefused = name === "api.boardInbox";
      queueMicrotask(() => { inboxRefused = false; });
      say(INSTALLED_ONLY);
    },
  };

  const reset = () => {
    for (const { frame } of Object.values(panes)) frame?.remove();
    forget();
    say("");
    show("sidebar");
    load("sidebar");
    load("board");
  };

  for (const button of views) button.addEventListener("click", () => show(button.dataset.show));
  for (const [name, { box }] of Object.entries(panes)) box.querySelector("[data-retry]").addEventListener("click", () => load(name));
  root.querySelector("[data-reset]").addEventListener("click", reset);
  reset();
  return { reset };
}
