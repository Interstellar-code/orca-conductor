import { useId } from "react";
import { t } from "../../i18n";
import { Field } from "../../kit";
import { call } from "../../orca";
import { usePolled } from "../../panel/use-polled";
import { Select, useAgentSuggestions, useModelChoices } from "../controls";
import { usesModel, type RoleDraft } from "../draft";
import { skillAgentName } from "../validate";

type Fallback = NonNullable<RoleDraft["fallback"]>;
const keyOf = ({ agent, model }: Fallback) => `${agent}:${model}`;

function Choices({ agent, role, off }: { agent: string; role: RoleDraft; off: boolean }) {
  const { choices } = useModelChoices(agent);
  const saved = role.fallback?.agent === agent ? role.fallback : undefined;
  const models = choices?.models.filter(({ id }) => !usesModel(role, { agent, model: id })) ?? [];
  if (!models.length && !saved) return null;
  const text = (model: string) => off ? t("editor.role.fallback.off", { model }) : model;
  return <optgroup label={skillAgentName(agent)}>
    {models.map(({ id, label }) => <option key={id} value={keyOf({ agent, model: id })} title={id}>{text(label)}</option>)}
    {saved && !models.some(({ id }) => id === saved.model) && <option value={keyOf(saved)} title={saved.model} disabled={usesModel(role, saved)}>{text(saved.model)}</option>}
  </optgroup>;
}

export function RoleFallback({ role, projectId, onChange }: { role: RoleDraft; projectId?: string; onChange(value: Fallback | undefined): void }) {
  const id = useId();
  const agents = new Set(useAgentSuggestions());
  if (role.agent.trim()) agents.add(role.agent.trim());
  if (role.fallback) agents.add(role.fallback.agent);
  const { value, error } = usePolled(projectId ?? "", () => call("factorySettings", projectId ? { projectId } : {}), 30_000);
  const view = !error && value?.ok ? value : null;
  const strategy = view?.memberLimitStrategy;
  const hint = strategy === "replace" ? t("editor.role.fallback.replace", { agent: role.agent.trim(), model: role.model?.trim() || "default" })
    : strategy === "lead-reassign" ? t("editor.role.fallback.reassign")
    : error || value ? t("editor.role.fallback.unknown") : t("editor.role.fallback.loading");
  const own = !!role.fallback && usesModel(role, role.fallback);
  const label = t("editor.role.fallback.label");
  return <Field label={label} hint={<span id={id}>{own ? t("editor.role.fallback.own") : hint}</span>}>
    <Select label={label} describedBy={id} invalid={own} value={role.fallback ? keyOf(role.fallback) : ""} onChange={(key) => {
      if (!key) return onChange(undefined);
      const split = key.indexOf(":");
      const fallback = { agent: key.slice(0, split), model: key.slice(split + 1) };
      if (!usesModel(role, fallback)) onChange(fallback);
    }}>
      <option value="">{t("editor.role.fallback.chain")}</option>
      {[...agents].map((agent) => <Choices key={agent} agent={agent} role={role} off={view?.settings.agents[agent]?.on === false} />)}
    </Select>
  </Field>;
}
