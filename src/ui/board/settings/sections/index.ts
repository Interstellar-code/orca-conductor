import { createElement, type ComponentType } from "react";
import { SETTINGS_TITLES } from "../../../../shared/board-settings";
import type { FactorySettings, ResolvedDecisionPoint } from "../../../../shared/factory-settings";
import type { SettingsDraft } from "../../../../shared/settings-review";
import type { BoardGo } from "../../tabs";
import { Automations } from "./automations";
import { Agents } from "./agents";
import { Archive } from "./archive";
import { Capacity } from "./capacity";
import { Commands } from "./commands";
import type { BoardRoute, CommandsView } from "../../../../shared/board-views";
import { Decisions } from "./decisions";
import { Gates } from "./gates";
import { Intake } from "./intake";
import { Notifications } from "./notifications";
import { Skills } from "./skills";
import { UiTesting } from "./uitest";

export interface SettingsSectionProps {
  projectId: string;
  settings: FactorySettings;
  decisions: readonly ResolvedDecisionPoint[];
  go: BoardGo;
  hasWorkstreams: boolean;
  draft: SettingsDraft;
  disabled: boolean;
  route?: BoardRoute;
  readOnly?: boolean;
  refreshSettings?(): void;
  commandCache?: { current: Extract<CommandsView, { ok: true }> | null };
}

export interface SettingsSection {
  id: string;
  title: string;
  group: "factory" | "agents-tools" | "safety";
  Component: ComponentType<SettingsSectionProps>;
}

export const SETTINGS_GROUPS = [
  { id: "factory", title: "Factory" },
  { id: "agents-tools", title: "Agents and tools" },
  { id: "safety", title: "Safety" },
] as const;

// One file per section: adding a section is one new file plus one entry here.
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "automations", title: SETTINGS_TITLES.automations!, group: "factory", Component: Automations },
  { id: "intake", title: SETTINGS_TITLES.intake!, group: "factory", Component: Intake },
  { id: "archive", title: SETTINGS_TITLES.archive!, group: "factory", Component: Archive },
  { id: "capacity", title: SETTINGS_TITLES.capacity!, group: "factory", Component: Capacity },
  { id: "notifications", title: SETTINGS_TITLES.notifications!, group: "factory", Component: props => createElement(Notifications, { ...props, hasQuietHours: isRegistered("automations") }) },
  { id: "agents", title: SETTINGS_TITLES.agents!, group: "agents-tools", Component: Agents },
  { id: "skills", title: SETTINGS_TITLES.skills!, group: "agents-tools", Component: Skills },
  { id: "commands", title: SETTINGS_TITLES.commands!, group: "agents-tools", Component: Commands },
  { id: "uitest", title: SETTINGS_TITLES.uitest!, group: "agents-tools", Component: UiTesting },
  { id: "gates", title: SETTINGS_TITLES.gates!, group: "safety", Component: Gates },
  { id: "decisions", title: SETTINGS_TITLES.decisions!, group: "safety", Component: Decisions },
];

export function isRegistered(id: string): boolean {
  return SETTINGS_SECTIONS.some(section => section.id === id);
}
