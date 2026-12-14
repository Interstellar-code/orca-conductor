export function FlowIcon({ name }: { name: "github" | "manual" | "you" | "conductor" | "automation" | "gate" }) {
  const paths = {
    github: <><path d="M8 1.5a6.5 6.5 0 0 0-2.05 12.67c.32.06.44-.14.44-.31v-1.11c-1.8.39-2.18-.77-2.18-.77-.29-.75-.72-.95-.72-.95-.59-.4.04-.4.04-.4.65.05 1 .67 1 .67.58.99 1.51.7 1.88.54.06-.42.23-.7.42-.86-1.44-.16-2.96-.72-2.96-3.21 0-.71.25-1.29.67-1.74-.07-.16-.29-.82.06-1.71 0 0 .55-.18 1.79.66a6.2 6.2 0 0 1 3.26 0c1.24-.84 1.78-.66 1.78-.66.36.89.14 1.55.07 1.71.42.45.67 1.03.67 1.74 0 2.5-1.52 3.05-2.97 3.21.23.2.44.59.44 1.19v1.79c0 .17.12.37.45.31A6.5 6.5 0 0 0 8 1.5Z" fill="currentColor" stroke="none" /></>,
    manual: <><path d="M8 3v10M3 8h10" /></>,
    you: <><circle cx="8" cy="5" r="2.5" /><path d="M3 14c0-3 2-4.5 5-4.5s5 1.5 5 4.5" /></>,
    conductor: <><circle cx="8" cy="8" r="2" /><path d="M8 1v3M8 12v3M1 8h3M12 8h3M3 3l2 2M11 11l2 2M13 3l-2 2M5 11l-2 2" /></>,
    automation: <><circle cx="8" cy="8" r="5.5" /><path d="M8 4.5V8l2.5 1.5" /></>,
    gate: <><path d="M5 8V4a1 1 0 0 1 2 0v3-4a1 1 0 0 1 2 0v4-3a1 1 0 0 1 2 0v4-2a1 1 0 0 1 2 0v4c0 3-2 4.5-5 4.5-2 0-3-.8-4-2.5L2.5 9.5a1 1 0 0 1 1.5-1Z" /></>,
  };
  return <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
