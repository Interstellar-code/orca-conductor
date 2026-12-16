import type { ComponentType } from "react";
import type { FactorySettings, ResolvedDecisionPoint } from "../../../../shared/factory-settings";
import type { SettingsDraft } from "../../../../shared/settings-review";
import type { BoardGo } from "../../tabs";
import { Automations } from "./automations";
import { Archive } from "./archive";
import { Decisions } from "./decisions";
import { Gates } from "./gates";
import { Intake } from "./intake";

export interface SettingsSectionProps {
  projectId: string;
  settings: FactorySettings;
  decisions: readonly ResolvedDecisionPoint[];
  go: BoardGo;
  hasWorkstreams: boolean;
  draft: SettingsDraft;
  disabled: boolean;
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
  { id: "automations", title: "Automations", group: "factory", Component: Automations },
  { id: "intake", title: "Intake", group: "factory", Component: Intake },
  { id: "archive", title: "Archive", group: "factory", Component: Archive },
  { id: "gates", title: "Gates and guardrails", group: "safety", Component: Gates },
  { id: "decisions", title: "Decisions", group: "safety", Component: Decisions },
];
