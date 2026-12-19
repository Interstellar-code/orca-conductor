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

export {};
