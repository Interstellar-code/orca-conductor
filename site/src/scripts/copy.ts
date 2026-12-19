for (const block of document.querySelectorAll<HTMLElement>("[data-code]")) {
  const pre = block.querySelector("pre")!;
  const button = block.querySelector<HTMLButtonElement>("[data-copy]")!;
  const state = button.querySelector<HTMLElement>("[aria-live]")!;
  let timer: number | undefined;

  button.addEventListener("click", async () => {
    let note = "Copied";
    try {
      await navigator.clipboard.writeText(pre.textContent ?? "");
    } catch {
      // The browser blocks copying: leave the text selected for the visitor.
      getSelection()?.selectAllChildren(pre);
      note = "Selected";
    }
    state.textContent = note;
    clearTimeout(timer);
    timer = window.setTimeout(() => { state.textContent = "Copy"; }, 1800);
  });
}

export {};
