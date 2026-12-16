import type { CSSProperties } from "react";
import type { FactorySettings } from "../../../../../shared/factory-settings";
import type { LimitAgent } from "../../../../../shared/limits";
import type { SettingsDraft } from "../../../../../shared/settings-review";
import { EFFORTS } from "../../../../../shared/team";
import type { LimitView } from "../../../../../shared/views";
import type { ModelChoices } from "../../../../../worker/model-choices";
import { t } from "../../../../i18n";
import { Badge, Chip } from "../../../../kit";
import { modelLabel, modelNow } from "../../../../limits/model";
import { FieldError, SelectField, Stepper, Switch, Unsaved } from "../../controls";

export const AGENT_MARKS: Record<LimitAgent, { letter: string; tone: string }> = {
  claude: { letter: "C", tone: "var(--c-contexts)" },
  codex: { letter: "X", tone: "var(--info)" },
  gemini: { letter: "G", tone: "var(--ok)" },
  opencode: { letter: "O", tone: "var(--warn)" },
  omp: { letter: "M", tone: "var(--c-brief)" },
};

export type ModelLists = ReadonlyMap<LimitAgent, ModelChoices | null>;

function offered(list: ModelChoices | null | undefined) {
  return list && list.source !== "builtin" && list.models.length ? list.models : null;
}

export function agentModels(agent: LimitAgent, list: ModelChoices | null | undefined, saved: readonly string[], selected: readonly string[]) {
  const models = new Map(offered(list)?.map(({ id, label }) => [id, label]));
  for (const id of [...saved, ...selected]) if (!models.has(id)) models.set(id, agent === "claude" ? modelLabel(id) : id);
  return [...models].map(([id, label]) => ({ id, label }));
}

interface AgentTableProps {
  agents: readonly { id: LimitAgent; label: string }[];
  settings: FactorySettings;
  draft: SettingsDraft;
  disabled: boolean;
  models: ModelLists;
  limits: readonly LimitView[] | null;
  roles: ReadonlyMap<string, number> | null;
  now: number;
}

export function AgentTable({ agents, settings, draft, disabled, models, limits, roles, now }: AgentTableProps) {
  return <table className="bs-table bs-agents-table">
    <thead><tr>{["agent", "models", "effort", "atOnce", "on"].map((id) => <th key={id} scope="col">{t(`board.settings.agents.${id}`)}</th>)}</tr></thead>
    <tbody>{agents.map(({ id, label }) => {
      const saved = settings.agents[id];
      const onPath = ["agents", id, "on"];
      const modelPath = ["agents", id, "models"];
      const effortPath = ["agents", id, "defaultEffort"];
      const capPath = ["agents", id, "atOnce"];
      const noCap = draft.read(capPath) == null;
      const capDraft = { ...draft, read: () => draft.read(capPath) ?? 6 };
      const on = draft.read(onPath) === true;
      const selected = draft.read(modelPath) as readonly string[];
      const modelList = models.get(id);
      const available = offered(modelList);
      const choices = agentModels(id, modelList, saved?.models ?? [], selected);
      const enabled = selected.length ? selected : choices.map(({ id }) => id);
      const efforts = new Set(available?.flatMap(({ efforts }) => efforts ?? []));
      const knownEfforts = EFFORTS.filter((effort) => efforts.has(effort));
      const defaultEffort = t("board.settings.agents.default");
      const count = roles?.get(id) ?? 0;
      const { letter, tone } = AGENT_MARKS[id];
      const listed = models.has(id);
      return <tr key={id}>
        <th scope="row">
          <div className="row bs-agent-identity">
            <span className="bs-agent-tile" aria-hidden="true" style={{ "--bs-agent": tone } as CSSProperties}>{letter}</span>
            <div className="grow"><b>{label}</b><small>{t(`board.settings.agents.sub.${id}`)}</small></div>
          </div>
          {limits?.filter((limit) => limit.agent === id && (limit.active || (limit.resetsAt !== null && Date.parse(limit.resetsAt) <= now))).map((limit) => {
            const status = modelNow(limit.key, {}, [limit], now);
            const model = limit.model === null ? "Default model" : id === "claude" ? modelLabel(limit.key) : limit.model;
            const text = `${model} ${status.text}`;
            return <Badge key={limit.key} tone="var(--c-limit-ink)"><span className="ellipsis" title={text}>{text}</span></Badge>;
          })}
          {!on && count > 0 && <small className="bs-warning">{t(count === 1 ? "board.settings.agents.roleUses" : "board.settings.agents.rolesUse", { agent: label, count })}</small>}
        </th>
        <td>
          <div className="row wrap bs-agent-models">{choices.map((choice) => {
            const pressed = enabled.includes(choice.id);
            return <Chip key={choice.id} on={pressed} pressed={pressed} title={choice.label} disabled={disabled || (pressed && enabled.length === 1)} onClick={() => {
              const next = pressed ? enabled.filter((model) => model !== choice.id) : [...enabled, choice.id];
              draft.change(modelPath, !saved?.models.length && !!available && next.length === choices.length ? [] : next);
            }}><span className="ellipsis">{choice.label}</span></Chip>;
          })}</div>
          {!listed ? <small>{t("board.settings.agents.modelsLoading", { agent: label })}</small>
            : !available && <small>{t("board.settings.agents.modelsUnlisted", { agent: label })}</small>}
          <Unsaved draft={draft} path={modelPath} saved={saved?.models ?? (selected.length ? undefined : selected)} />
          <FieldError draft={draft} path={modelPath} />
        </td>
        <td><SelectField draft={draft} path={effortPath} label={t("board.settings.agents.effortFor", { agent: label })} saved={saved?.defaultEffort ?? null} disabled={disabled} choices={[
          { value: null, label: defaultEffort }, ...knownEfforts.map((value) => ({ value, label: value })),
        ]} />
          <Unsaved draft={draft} path={effortPath} saved={saved?.defaultEffort ?? null} />
          <FieldError draft={draft} path={effortPath} />
        </td>
        <td className={on ? undefined : "muted"}>
          <div className="row wrap bs-agent-cap">
            <Stepper draft={capDraft} path={capPath} label={t("board.settings.agents.atOnceFor", { agent: label })} saved={saved?.atOnce} disabled={disabled} min={0} max={6} step={1} unit="" />
            <Chip on={noCap} pressed={noCap} disabled={disabled} onClick={() => draft.change(capPath, null)}>{t("board.settings.agents.noCap")}</Chip>
          </div>
          <Unsaved draft={draft} path={capPath} saved={saved?.atOnce} />
          <FieldError draft={draft} path={capPath} />
        </td>
        <td><Switch draft={draft} path={onPath} label={t("board.settings.agents.onFor", { agent: label })} saved={saved?.on ?? true} disabled={disabled} />
          <Unsaved draft={draft} path={onPath} saved={saved?.on ?? true} />
          <FieldError draft={draft} path={onPath} />
        </td>
      </tr>;
    })}</tbody>
  </table>;
}
