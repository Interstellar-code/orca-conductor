import root from "../../package.json";

export type IconName = "start" | "install" | "demo" | "workstreams" | "teams" | "gates" | "repo" | "commands" | "questions" | "docs";
export interface MenuEntry { label: string; path: string; icon: IconName }
export interface MenuGroup { label: string; entries: MenuEntry[] }

const repository = "https://github.com/Interstellar-code/orca-conductor";

const menu: MenuGroup[] = [
  { label: "Get started", entries: [
    { label: "Start", path: "/", icon: "start" },
    { label: "Install", path: "/install/", icon: "install" },
    { label: "Demo", path: "/demo/", icon: "demo" },
  ] },
  { label: "How it works", entries: [
    { label: "Workstreams", path: "/workstreams/", icon: "workstreams" },
    { label: "Teams", path: "/teams/", icon: "teams" },
    { label: "Gates and limits", path: "/gates/", icon: "gates" },
  ] },
  { label: "Reference", entries: [
    { label: "Your repo", path: "/repo/", icon: "repo" },
    { label: "Commands", path: "/commands/", icon: "commands" },
    { label: "Questions", path: "/questions/", icon: "questions" },
    { label: "Docs", path: "/docs/", icon: "docs" },
  ] },
];

/** The site's name, links, menu and version. Colours, type and spacing are in src/styles/tokens.css. */
export const SITE = {
  name: "Conductor",
  tagline: "A software factory inside Orca",
  version: root.version,
  links: {
    repository,
    licence: `${repository}/blob/main/LICENSE`,
    changelog: `${repository}/blob/main/CHANGELOG.md`,
    issues: `${repository}/issues`,
  },
  menu,
};
