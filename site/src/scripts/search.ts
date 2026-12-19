interface Hit { title: string; url: string }
interface PageData { meta: { title?: string }; sub_results: Hit[] }
interface Pagefind {
  init(): Promise<void>;
  debouncedSearch(query: string, options: object, wait: number): Promise<{ results: { data(): Promise<PageData> }[] } | null>;
}

const LIMIT = 6;
const root = document.querySelector<HTMLElement>("[data-search]");

if (root) {
  const input = root.querySelector("input")!;
  const panel = root.querySelector<HTMLElement>(".cd-results")!;
  const list = root.querySelector<HTMLElement>("[role=listbox]")!;
  const status = root.querySelector<HTMLElement>("[role=status]")!;
  let index: Promise<Pagefind> | undefined;
  let active = -1;

  const load = () => {
    index ??= import(/* @vite-ignore */ root.dataset.index!).then(async (module: Pagefind) => {
      await module.init();
      return module;
    });
    // A failed download may work on the next key press.
    index.catch(() => { index = undefined; });
    return index;
  };
  const show = (open: boolean) => {
    panel.hidden = !open;
    input.setAttribute("aria-expanded", String(open && list.childElementCount > 0));
  };
  const choose = (next: number) => {
    active = next;
    [...list.children].forEach((option, at) => option.setAttribute("aria-selected", String(at === active)));
    const option = list.children[active];
    if (option) {
      input.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  const render = (hits: (Hit & { page: string })[], message: string) => {
    list.replaceChildren(...hits.map(({ title, url, page }, at) => {
      const link = document.createElement("a");
      link.id = `search-${at}`;
      link.href = url;
      link.tabIndex = -1;
      link.setAttribute("role", "option");
      const where = document.createElement("small");
      where.textContent = page;
      link.append(title, where);
      return link;
    }));
    status.textContent = message;
    choose(-1);
    show(true);
  };
  const clear = () => {
    input.value = "";
    list.replaceChildren();
    status.textContent = "";
    choose(-1);
    show(false);
  };

  const search = async () => {
    const query = input.value.trim();
    if (!query) return clear();
    let pages: PageData[];
    try {
      const found = await (await load()).debouncedSearch(query, {}, 150);
      if (!found) return; // a later key press took over
      pages = await Promise.all(found.results.slice(0, LIMIT).map((result) => result.data()));
    } catch {
      if (input.value.trim() === query) render([], "Search could not be loaded.");
      return;
    }
    if (input.value.trim() !== query) return;
    const words = query.toLowerCase().split(/\s+/);
    const named = (hit: Hit) => words.every((word) => hit.title.toLowerCase().includes(word));
    const hits = pages.flatMap((page) => page.sub_results.map((hit) => ({
      title: hit.title, url: hit.url, page: hit.url.includes("#") ? page.meta.title ?? "" : "Page",
    })));
    // Sections and pages with the words in their title come first. Other hits count once per page, so that six hits
    // from one long page cannot push the other pages out of the list.
    const seen = new Set<string>();
    const ordered = [...hits.filter(named), ...hits.filter((hit) => !named(hit))].filter((hit) => {
      const key = hit.url.split("#")[0];
      if (named(hit)) {
        seen.add(key);
        return true;
      }
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, LIMIT);
    render(ordered, ordered.length ? "" : "Nothing found.");
  };

  input.addEventListener("input", () => void search());
  input.addEventListener("focus", () => { if (input.value.trim() && (list.childElementCount || status.textContent)) show(true); });
  input.addEventListener("keydown", (event) => {
    const count = panel.hidden ? 0 : list.childElementCount;
    if (event.key === "Escape" && (input.value || !panel.hidden)) {
      event.preventDefault();
      clear();
    } else if (event.key === "ArrowDown" && count) {
      event.preventDefault();
      choose((active + 1) % count);
    } else if (event.key === "ArrowUp" && count) {
      event.preventDefault();
      choose(active <= 0 ? count - 1 : active - 1);
    } else if (event.key === "Enter" && count) {
      event.preventDefault();
      (list.children[Math.max(active, 0)] as HTMLAnchorElement).click();
    }
  });
  // A result on the open page only moves the page, so the list has to go away by itself.
  list.addEventListener("click", () => setTimeout(clear));
  document.addEventListener("click", (event) => { if (!root.contains(event.target as Node)) show(false); });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.target as Element).matches("input, textarea, select, [contenteditable]")) return;
    const menuButton = document.querySelector<HTMLButtonElement>(".menu-button[aria-expanded=false]");
    if (menuButton?.offsetParent) menuButton.click();
    event.preventDefault();
    input.focus();
  });
}

export {};
