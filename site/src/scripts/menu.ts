const button = document.querySelector<HTMLButtonElement>(".menu-button");
const menu = document.querySelector<HTMLElement>("#site-menu");

if (button && menu) {
  const show = (open: boolean) => {
    menu.classList.toggle("open", open);
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", () => show(!menu.classList.contains("open")));
  menu.addEventListener("click", (event) => {
    if ((event.target as Element).closest("a")) show(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !menu.classList.contains("open")) return;
    show(false);
    button.focus();
  });
}

const toggle = menu?.querySelector<HTMLButtonElement>('[aria-controls="nav-sections"]');
const list = document.getElementById("nav-sections");
if (toggle && list) {
  toggle.addEventListener("click", () => {
    list.hidden = !list.hidden;
    toggle.setAttribute("aria-expanded", String(!list.hidden));
  });

  const current = list.querySelector<HTMLElement>('[aria-current="page"]');
  if (current && matchMedia("(min-width: 901px) and (min-height: 480px)").matches) {
    current.scrollIntoView({ block: "nearest" });
  }

  const links = Array.from(list.querySelectorAll<HTMLAnchorElement>('a[href^="#"]'));
  if (links.length) {
    const headings = links.map((link) => document.getElementById(link.hash.slice(1))!);
    let active = -1;
    const update = () => {
      let next = headings.length - 1;
      while (next >= 0 && headings[next].getBoundingClientRect().top > innerHeight * 0.25) next--;
      if (next === active) return;
      links[active]?.removeAttribute("aria-current");
      links[next]?.setAttribute("aria-current", "location");
      active = next;
    };
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    update();
  }
}

export {};
