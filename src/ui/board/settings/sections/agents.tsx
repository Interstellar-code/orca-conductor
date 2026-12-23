import { useContext, useEffect, useState } from "react";
import type { FactorySettings } from "../../../../shared/factory-settings";
import { settingsPathEntry } from "../../../../shared/board-settings";
import { resolvePoint } from "../../../../shared/jev";
import type { LimitAgent } from "../../../../shared/limits";
import type { SettingsDraft, SettingsPath } from "../../../../shared/settings-review";
import { t } from "../../../i18n";
import { Icon, Segmented, useNow } from "../../../kit";
import { modelLabel } from "../../../limits/model";
import { call } from "../../../orca";
import { thresholdText } from "../../jev/model";
import { useJev } from "../../jev/use-jev";
import { BoardLimitsContext } from "../../use-limits";
import { FieldError, Unsaved } from "../controls";
import { ReadError, useSettingsRead } from "../read";
import { AGENT_MARKS, AgentTable, agentModels, type ModelLists } from "./agents/agent-table";
import { ChainList } from "./agents/chain-list";
import { PhrasesSheet } from "./agents/phrases-sheet";
import type { SettingsSectionProps } from "./index";
import "./agents/agents.css";

const agentIds = Object.keys(AGENT_MARKS) as LimitAgent[];
const empty: string[] = [];
const defaults = { on: true, models: empty, defaultEffort: null, limitPhrases: empty, atOnce: null };
const policyPath = ["onLimit", "policy"];
const policies = ["switch", "wait-or-switch", "ask"] as const;

function agentsDraft(settings: FactorySettings, draft: SettingsDraft): SettingsDraft {
  const saved = (path: SettingsPath): unknown => path[0] === "fallbacks" ? settings.fallbacks[path[1]!]
    : path[0] === "agents" ? settings.agents[path[1]!]?.[path[2] as keyof typeof defaults] : settings.onLimit.policy;
  const defaultValue = (path: SettingsPath) => path[0] === "agents" ? defaults[path[2] as keyof typeof defaults] : undefined;
  return {
    ...draft,
    read: (path) => path[2] === "atOnce" ? draft.read(path) : draft.read(path) ?? defaultValue(path),
    change(path, next) {
      const current = saved(path);
      let value = next;
      if (Array.isArray(next)) {
        const initial = current ?? defaultValue(path);
        if (Array.isArray(initial) && initial.length === next.length && initial.every((item, index) => path[2] === "models" ? next.includes(item) : next[index] === item)) value = initial;
      }
      if (current === undefined && Object.is(value, defaultValue(path))) draft.remove(path);
      else draft.change(path, value);
    },
  };
}

function useAgentModels(): ModelLists {
  const [models, setModels] = useState<ModelLists>(() => new Map());
  useEffect(() => {
    let mounted = true;
    for (const agent of agentIds) {
      void call("agentModels", { agent, wait: true }, 70_000).then((value) => value, () => null).then((value) => {
        if (mounted) setModels((previous) => new Map(previous).set(agent, value));
      });
    }
    return () => { mounted = false; };
  }, []);
  return models;
}

export function Agents({ projectId, settings, decisions, draft, disabled, go, readOnly }: SettingsSectionProps) {
  const agentDraft = agentsDraft(settings, draft);
  const limitsRead = useContext(BoardLimitsContext)?.value;
  const limits = limitsRead?.kind === "ready" ? limitsRead.limits : null;
  const now = useNow();
  const modelLists = useAgentModels();
  const teams = useSettingsRead(projectId, () => call("boardTeams", { projectId }));
  const chains = useSettingsRead(projectId, () => call("fallbackChains", { projectId }));
  const capacityRead = useSettingsRead(projectId, () => call("capacity", { projectId }));
  const capacity = !capacityRead.error && !Array.isArray(capacityRead.value) ? capacityRead.value : null;
  const items = capacity?.inFlight.max;
  const roles = new Map<string, number>();
  if (!teams.error) for (const file of teams.value?.files ?? []) {
    for (const { agent } of file.team?.roles ?? []) roles.set(agent, (roles.get(agent) ?? 0) + 1);
  }
  const agents = agentIds.map((id) => ({ id, label: t(`skills.agents.${id}`) }));
  const effectiveAgents: FactorySettings["agents"] = Object.fromEntries(agents.map(({ id }) => [id, {
    ...(settings.agents[id] ?? defaults), on: Boolean(agentDraft.read(["agents", id, "on"])),
  }]));
  const enabledModels: { key: string; label: string }[] = [];
  const modelKeys: string[] = [];
  for (const { id } of agents) {
    const selected = agentDraft.read(["agents", id, "models"]) as string[];
    const list = modelLists.get(id);
    for (const model of agentModels(id, list, settings.agents[id]?.models ?? empty, selected)) {
      const key = `${id}:${model.id}`;
      modelKeys.push(key);
      if (effectiveAgents[id]?.on && (!selected.length || selected.includes(model.id))) {
        enabledModels.push({ key, label: modelLabel(key) });
      }
    }
  }
  const usageError = !!chains.error || chains.value?.ok === false;
  const usedBy = !usageError && chains.value?.ok ? new Map(chains.value.rows.map(({ key, usedBy }) => [key, usedBy])) : null;
  const policy = (agentDraft.read(policyPath) ?? settings.onLimit.policy) as FactorySettings["onLimit"]["policy"];
  const title = t("board.settings.agents.title");
  const stuck = decisions.find(({ id }) => id === "stuck");
  const { live } = useJev(projectId, readOnly ? null : settings);
  const rule = live && stuck ? resolvePoint("stuck", settings) : null;
  const stuckPath = ["decisions", "stuck", "fallback"];
  return <section className="bs-agents" aria-label={title}>
    <header className="bs-section-head" data-icon="agents"><span aria-hidden="true"><Icon name="users" /></span>
      <div><h3>{title}</h3><p>{t("board.settings.agents.description")}</p></div>
    </header>
    <AgentTable agents={agents} settings={settings} draft={agentDraft} disabled={disabled} models={modelLists} limits={limits} roles={roles} now={now} />
    {capacity && typeof items === "number" && <p className="bs-note-box">
      {t("board.settings.agents.capacityNote", { items, total: capacity.agents.reduce((total, agent) => total + (agent.on ? agent.max ?? 0 : 0), 0) })}
      {" "}<button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "capacity" })}>{t("board.settings.agents.capacityLink")}</button>
    </p>}
    {teams.error && <ReadError retry={teams.retry}>{t("board.settings.agents.rolesUnknown")}</ReadError>}
    <ChainList settings={settings} draft={agentDraft} disabled={disabled} enabledModels={enabledModels} effectiveAgents={effectiveAgents}
      modelKeys={modelKeys} limits={limits} now={now} usedBy={usedBy} usageError={usageError} />
    <div className="bs-note-box bs-agents-policy">
      <div><b id="agents-limit-policy">{t("board.settings.agents.policy")}</b><small>{t(`board.settings.agents.policyHint.${policy}`)}</small>
        <Unsaved draft={agentDraft} path={policyPath} saved={settings.onLimit.policy} />
        <FieldError draft={agentDraft} path={policyPath} />
      </div>
      <div role="group" aria-labelledby="agents-limit-policy">
        <Segmented value={policy} options={policies.map((value) => ({ value, label: t(`board.settings.agents.policyChoice.${value}`, { minutes: settings.onLimit.waitMaxMinutes }) }))}
          disabled={disabled} onChange={(value) => agentDraft.change(policyPath, value)} />
      </div>
      <PhrasesSheet agents={agents} settings={settings} draft={agentDraft} disabled={disabled} builtin={limitsRead?.builtin} />
    </div>
    {stuck && <div className="bs-note row wrap">
      <small>{rule?.mode === "decide"
        ? t("board.settings.decisions.agents", { threshold: thresholdText(rule.threshold) })
        : t("board.settings.agents.policyRule", { point: stuck.name, value: settingsPathEntry(stuckPath)!.valueText(stuck.fallback === "hold" ? "hold" : "escalate", stuckPath) })}</small>
      <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "decisions" })}>{t("board.settings.agents.decisionsLink")}</button>
    </div>}
  </section>;
}
