export interface NightStep {
  time: string;
  title: string;
  text: string;
  /** States of the five stages: plan approval, build, tests, QA, release gate. */
  stages: [string, string, string, string, string];
  clock: string;
  /** Decisions waiting for the owner. */
  waiting: number;
  /** The step needs the owner. */
  you: boolean;
}

/** The example night on Start. Its times are made up. */
export const NIGHT_STEPS: NightStep[] = [
  { time: "21:40", title: "You approve the plan", text: "Build cannot start before this. Your approval covers this exact version of the plan.", stages: ["Approved", "Waiting", "Waiting", "Waiting", "Waiting"], clock: "21:40, you approve", waiting: 0, you: true },
  { time: "21:41", title: "Build starts", text: "The team opens its task board. Each builder takes a task and claims the files it needs.", stages: ["Approved", "Working", "Waiting", "Waiting", "Waiting"], clock: "21:41, build starts", waiting: 0, you: false },
  { time: "23:52", title: "The tests fail", text: "The item goes back to Build for a second round. Two rounds is the default limit.", stages: ["Approved", "Second round", "Failed", "Waiting", "Waiting"], clock: "23:52, tests fail", waiting: 0, you: false },
  { time: "00:47", title: "Tests pass, QA starts", text: "A team that did not write the change tries it and keeps the evidence.", stages: ["Approved", "Done", "Passed", "Working", "Waiting"], clock: "00:47, tests pass", waiting: 0, you: false },
  { time: "01:35", title: "Held at the Release gate", text: "QA is finished and the factory stops here. The card waits in Approvals.", stages: ["Approved", "Done", "Passed", "Evidence saved", "Held for you"], clock: "01:35, held for you", waiting: 1, you: true },
  { time: "07:10", title: "You decide", text: "Read the evidence, then approve the item or send it back with a note.", stages: ["Approved", "Done", "Passed", "Evidence saved", "Held for you"], clock: "07:10, you decide", waiting: 1, you: true },
];

export const LAST_STEP = NIGHT_STEPS.length - 1;

export function stageTone(step: number, stage: number): "" | "working" | "waiting" | "held" {
  const state = NIGHT_STEPS[step].stages[stage];
  if (state === "Waiting") return "waiting";
  if (state === "Working" || state === "Second round") return "working";
  return state === "Held for you" || (step === 0 && stage === 0) ? "held" : "";
}

export const waitingText = (count: number) => (count > 0 ? "It has been in Approvals since 01:35." : "The factory carries on by itself.");

/**
 * Class of a chart part. The letter says what it is, the number at which step it belongs:
 * s = bar, t = its text (both stay once reached), l = the line of the current time.
 */
export function chartClass(part: string, step: number): string {
  if (part === "clock") return NIGHT_STEPS[step].you ? "clock you" : "clock";
  const at = Number(part.slice(1));
  if (part[0] === "l") return step === at ? "lit" : "gone";
  if (part[0] === "s") return step >= at ? "lit" : "dim";
  return step >= at ? "txt" : "gone";
}
