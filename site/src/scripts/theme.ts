const root = document.documentElement;

for (const button of document.querySelectorAll("[data-theme-toggle]")) {
  button.addEventListener("click", () => {
    const theme = root.dataset.theme === "light" ? "dark" : "light";
    root.dataset.theme = theme;
    try {
      localStorage.setItem("conductor-theme", theme);
    } catch {
      // Storage is blocked: the choice lasts for this page only.
    }
  });
}

export {};
