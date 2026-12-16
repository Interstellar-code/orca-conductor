import { useState } from "react";
import { SETTINGS_TITLES } from "../../../../shared/board-settings";
import { skillNameKey, type SkillEntry, type SkillsView } from "../../../../shared/skills";
import { t } from "../../../i18n";
import { Badge, Chip } from "../../../kit";
import { STRINGS } from "../../../strings";
import type { BoardGo } from "../../tabs";

const filters = ["claude", "codex", "gemini", "opencode", "omp"];
const tones: Record<SkillEntry["kind"], string> = {
  skill: "var(--muted-fg)",
  "plugin-skill": "color-mix(in srgb, var(--c-brief) 55%, var(--fg))",
  mcp: "color-mix(in srgb, var(--info) 60%, var(--fg))",
};

export function skillAgentLabel(agent: string): string {
  const labels = STRINGS.en.skills.agents;
  return Object.hasOwn(labels, agent) ? labels[agent as keyof typeof labels] : agent;
}

function GivenTo({ uses, go }: { uses: SkillsView["givenTo"][string] | undefined; go: BoardGo }) {
  if (!Array.isArray(uses) || !uses.length) return <span className="muted">{t("skills.noGivenTo")}</span>;
  const links = (items: typeof uses) => items.map(({ label, route }, index) =>
    <button key={index} type="button" className="btn sm ghost bs-link" onClick={() => go(route, { from: "settings" })}>{label}</button>);
  return <>
    <div className="row wrap">{links(uses.slice(0, 3))}</div>
    {uses.length > 3 && <details>
      <summary className="muted">{t("skills.moreGivenTo", { count: uses.length - 3 })}</summary>
      <div className="row wrap">{links(uses.slice(3))}</div>
    </details>}
  </>;
}

export function SkillsTable({ view, go }: { view: SkillsView; go: BoardGo }) {
  const [agent, setAgent] = useState("");
  const { entries, givenTo, scan } = view;
  const agents = new Set(filters);
  for (const entry of entries) for (const id of entry.agents) agents.add(id);
  if (agent) agents.add(agent);
  const rows = agent ? entries.filter((entry) => entry.agents.includes(agent)) : entries;
  const found = agent ? rows.length : rows.reduce((count, row) => count + Number(!!row.source), 0);
  const report = scan.agents[agent];
  const canCount = !agent || (scan.cli === "ok" && report?.skills === "ok" && (report.mcp === "ok" || report.mcp === "off"));
  const unsupported = report?.skills === "unsupported" ? "skillsInventory" : report?.mcp === "unsupported" ? "mcpInventory" : null;
  return <>
    <div className="row wrap" role="group" aria-label={t("skills.agent")}>
      <span className="muted">{t("skills.agent")}</span>
      <Chip on={!agent} pressed={!agent} onClick={() => setAgent("")}>{t("skills.all")}</Chip>
      {[...agents].map((id) => <Chip key={id} on={agent === id} pressed={agent === id} onClick={() => setAgent(id)}>{skillAgentLabel(id)}</Chip>)}
      <span className="grow" />
      {canCount && <span className="small muted" role="status">{agent
        ? t("skills.agentCount", { found, total: entries.length, agent: skillAgentLabel(agent) })
        : t("skills.foundCount", { found, total: entries.length })}</span>}
    </div>
    {agent && scan.cli === "ok" && unsupported && <p className="bs-note">
      {t("skills.unsupported", { inventory: t(`skills.${unsupported}`), agent: skillAgentLabel(agent) })}
    </p>}
    {rows.length ? <table className="bs-table" aria-label={SETTINGS_TITLES.skills}>
      <colgroup><col style={{ width: "23%" }} /><col style={{ width: "15%" }} /><col style={{ width: "33%" }} /><col style={{ width: "29%" }} /></colgroup>
      <thead><tr>{["columnName", "columnKind", "columnAgents", "columnGivenTo"].map((column) => <th key={column} scope="col">{t(`skills.${column}`)}</th>)}</tr></thead>
      <tbody>{rows.map(({ name, source, kind, agents }) => <tr key={`${kind}:${skillNameKey(name)}`}>
        <th scope="row"><b className="mono">{name}</b><small>{source || t("skills.notInstalled")}</small></th>
        <td><Badge tone={tones[kind]}>{t(`skills.kind.${kind}`)}</Badge></td>
        <td>{!source ? <Badge tone="var(--warn)">{t("skills.notInstalled")}</Badge>
          : agents.length ? <div className="row wrap">{agents.map((id) => <Badge key={id}>{skillAgentLabel(id)}</Badge>)}</div>
          : <span className="muted">{kind === "mcp" ? t("skills.noAgents") : t("skills.noEntries")}</span>}</td>
        <td><GivenTo uses={givenTo[skillNameKey(name)]} go={go} /></td>
      </tr>)}</tbody>
    </table> : <p className="bs-note">{t("skills.noEntries")}</p>}
  </>;
}
