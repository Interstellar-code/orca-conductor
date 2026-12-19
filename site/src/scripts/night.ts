import { chartClass, LAST_STEP, NIGHT_STEPS, stageTone, waitingText } from "../data/night";

const PACE = 1600;
const all = <T extends Element>(selector: string) => [...document.querySelectorAll<T>(selector)];
const plays = all<HTMLButtonElement>("[data-play]");
const times = all<HTMLButtonElement>("[data-times] button");
let timer: number | undefined;

function setText(selector: string, text: string) {
  for (const element of all(selector)) if (element.textContent !== text) element.textContent = text;
}

function show(step: number) {
  const now = NIGHT_STEPS[step];
  for (const part of all<SVGElement>("[data-night]")) part.setAttribute("class", chartClass(part.dataset.night!, step));
  setText("[data-night=clock]", now.clock);
  setText("[data-night-title]", now.title);
  setText("[data-night-text]", now.text);
  times.forEach((button, at) => {
    button.setAttribute("aria-pressed", String(at === step));
    button.classList.toggle("past", at < step);
  });
  all("[data-stage]").forEach((card, stage) => {
    card.className = `cd-stage ${stageTone(step, stage)}`.trim();
    card.querySelector("strong")!.textContent = now.stages[stage];
  });
  document.querySelector("[data-decision]")!.classList.toggle("yours", now.waiting > 0);
  setText("[data-count]", String(now.waiting));
  setText("[data-label]", `${now.waiting === 1 ? "decision" : "decisions"} waiting for you`);
  setText("[data-text]", waitingText(now.waiting));
}

function stop() {
  clearInterval(timer);
  timer = undefined;
  for (const button of plays) button.textContent = "Play the night";
}

function play() {
  if (timer !== undefined) return stop();
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return show(LAST_STEP);
  let step = 0;
  show(step);
  for (const button of plays) button.textContent = "Stop";
  timer = window.setInterval(() => {
    step += 1;
    show(step);
    if (step === LAST_STEP) stop();
  }, PACE);
}

for (const button of plays) button.addEventListener("click", play);
times.forEach((button, step) => button.addEventListener("click", () => {
  stop();
  show(step);
}));
