import type { BoardGo } from "../tabs";
import type { FlowBlock, FlowLink } from "../../../shared/workstream-flow";
import { DEFAULT_REWORK_LIMIT } from "../../../shared/item-flow";
import { t } from "../../i18n";
import type { call } from "../../orca";
import { skillAgentName } from "../../team/validate";
import { isRegistered } from "../settings/sections";
import { CommandJudge } from "../settings/sections/commands";
import { resultChipText } from "../../../shared/command-result";
import { jevThreshold, type FlowModelInput, type StageSkillWarning } from "./model";

export type EditContext = Extract<Awaited<ReturnType<typeof call<"workstreamEditContext">>>, { ok: true }>;
const text = (key: string, vars?: Record<string, string | number>) => t(`board.workstreams.edit.${key}`, vars);

export function scopedCommands(context: EditContext, id: string) {
  return context.commands.filter(command => !command.scope || command.scope === id);
}

export function GateNotify({ go }: { go: BoardGo }) {
  if (!isRegistered("notifications")) return null;
  return <p className="wf-note"><span>{t("board.workstreams.gateNotify")}</span>{" "}
    <button className="btn sm ghost" type="button" onClick={() => go({ tab: "settings", section: "notifications" }, { from: "workstreams" })}>
      {t("board.workstreams.gateNotifyLink")}
    </button>
  </p>;
}

const agentList = new Intl.ListFormat("en");

export function StageSkillWarnings({ warnings }: { warnings?: readonly StageSkillWarning[] }) {
  return warnings?.map(({ name, agents }, index) => <p className="wf-skill-warning warn" key={index}>
    {t("skills.stageLackingAgents", { name, agents: agentList.format(agents.map(skillAgentName)) })}
  </p>);
}

export function BlockFields({ block, context, id, workstreamName, links, skillWarnings, change, changeLink, go, jevSettings }: {
  jevSettings?: FlowModelInput["jevSettings"];
  block: FlowBlock; context: EditContext | null; id: string; workstreamName: string; links: FlowLink[];
  skillWarnings?: readonly StageSkillWarning[];
  change(value: FlowBlock): void; changeLink(value: FlowLink): void; go: BoardGo;
}) {
  const commands = context ? scopedCommands(context, id) : [];
  const options = commands.map(command => <option key={command.id} value={command.id}>{command.name} · {command.scope ? workstreamName : text("factoryScope")}</option>);
  function commandOptions(current?: string) {
    return <><option value="">{text("pickCommand")}</option>{options}{current && !commands.some(command => command.id === current) && <option value={current}>{current}</option>}</>;
  }
  function commandDetails(current?: string) {
    const command = commands.find(row => row.id === current);
    const origin = { from: "workstreams" as const, block: block.id };
    return <>
      {command && <CommandJudge live={!!jevSettings} judge={command.judge} resultFile={!!command.resultFile} />}
      {command?.last && <p className="wf-note">{t("board.settings.commands.last")}: {resultChipText(command.last)}</p>}
      {command?.last && context?.verdictsUnavailable && <p className="wf-note warn" role="status">{t("board.jev.verdictError")}</p>}
      {isRegistered("commands") && <div className="row wrap">
        <button className="btn sm ghost" type="button" onClick={() => go({ tab: "settings", section: "commands", new: true }, origin)}>{t("board.settings.commands.pickerNew")}</button>
        <button className="btn sm ghost" type="button" onClick={() => go({ tab: "settings", section: "commands", command: command?.id }, origin)}>{t("board.settings.commands.manage")}</button>
      </div>}
    </>;
  }
  const settings = (key: string, section: "decisions" | "intake") => context?.links[section]
    ? <button className="btn sm" type="button" onClick={() => go({ tab: "settings", section }, { from: "workstreams" })}>{text(key)}</button>
    : <p>{text(key)}</p>;
  function decisionNote(id?: string) {
    const score = jevThreshold(jevSettings, id);
    const point = context?.decisionPoints.find(point => point.id === id);
    return score && point && <p className="wf-note">
      {text("decisionPoint")}: {point.label} · {t("board.jev.reads")} · {t("board.jev.sure", { score })}
    </p>;
  }
  const title = block.kind !== "start" && <label>{text(block.kind === "team" ? "stageName" : "blockName")}
    <input className="input" maxLength={80} value={block.title} onChange={event => change({ ...block, title: event.target.value })} /></label>;
  const branchLabels = (["yes", "no"] as const).map(on => {
    const link = links.find(link => link.on === on);
    return <label key={on}>{text(on === "yes" ? "yesBranch" : "noBranch")}
      <input className="input" disabled={!link} maxLength={40} value={link?.label ?? ""} onChange={event => {
        if (link) changeLink({ ...link, label: event.target.value || undefined });
      }} /></label>;
  });
  switch (block.kind) {
    case "team": {
      const teams = context?.teams ?? [];
      const team = teams.find(team => team.name === block.team);
      return <>{title}<label>{text("teamField")}<select className="select" value={block.team} onChange={event => change({ ...block, team: event.target.value })}>
        <option value="">{text("pickTeam")}</option>{Array.from(new Set(teams.map(team => team.name))).map(name => <option key={name}>{name}</option>)}
        {block.team && !team && <option>{block.team}</option>}</select></label>
        {team && <details><summary>{text("seeTeam")}</summary><p>{[team.lead.agent, team.lead.model].filter(Boolean).join(" · ")}</p>{team.roles.map(role => <p key={role.name}>{role.name} · {[role.agent, role.model].filter(Boolean).join(" · ")}</p>)}</details>}
        <label>{text("stageSkills")}<textarea key={block.id} className="input" defaultValue={block.skills.join("\n")} onBlur={event => {
          const skills = event.target.value.split("\n").map(skill => skill.trim()).filter(Boolean);
          if (skills.join("\n") !== block.skills.join("\n")) change({ ...block, skills });
        }} /></label>
        <StageSkillWarnings warnings={skillWarnings} />
        <label>{text("doneWhen")}<select className="select" value={block.exit.by} onChange={event => {
          const by = event.target.value;
          if (by === "checks" || by === "lead" || by === "command" || by === "checks-then-jev") change({ ...block, exit: { by } });
        }}>
          <option value="checks">{text("checksPass")}</option><option value="lead">{text("teamLead")}</option><option value="command">{text("command")}</option>
          {jevSettings ? <option value="checks-then-jev">{t("board.jev.checksThen")}</option>
            : block.exit.by === "checks-then-jev" && <option disabled value={block.exit.by}>{text("storedTeamLead")}</option>}
          {block.exit.by === "pr-checks" && <option disabled value={block.exit.by}>{text("storedPrChecks")}</option>}
        </select></label>
        {block.exit.by === "command" && <label>{text("command")}<select className="select" value={block.exit.command ?? ""} onChange={event => change({ ...block, exit: { by: "command", command: event.target.value || undefined } })}>{commandOptions(block.exit.command)}</select></label>}
        {block.exit.by === "command" && commandDetails(block.exit.command)}
        {block.exit.by === "checks-then-jev" && decisionNote("exit")}
        <label>{text("reworkLimit")}<select className="select" value={block.reworkMax ?? ""} onChange={event => change({ ...block, reworkMax: event.target.value ? Number(event.target.value) : undefined })}>
          <option value="">{text("usesSettingsLimit", { count: context?.gates.reworkLimit ?? DEFAULT_REWORK_LIMIT })}</option>{[1, 2, 3, 4, 5].map(value => <option key={value}>{value}</option>)}
        </select></label>
      </>;
    }
    case "decision": {
      const point = context?.decisionPoints.find(point => point.id === block.point);
      return <>{title}<label>{text("question")}<input className="input" value={block.question} onChange={event => change({ ...block, question: event.target.value })} /></label>
        <label>{text("decidedBy")}<select className="select" value={block.by} onChange={event => change(event.target.value === "lead" ? { ...block, by: "lead", point: undefined } : { ...block, by: "rules-then-jev" })}>
          <option value="rules-then-jev">{jevSettings ? t("board.jev.rulesThen") : text("rules")}</option><option value="lead">{text("teamLead")}</option>
        </select></label>
        {block.by !== "lead" && <><label>{text("decisionPoint")}<select className="select" value={block.point ?? ""} onChange={event => change({ ...block, point: event.target.value || undefined })}>
          <option value="">{text("pickDecisionPoint")}</option>{context?.decisionPoints.map(point =>
            point.id !== "inject" && point.id !== "order" && <option key={point.id} value={point.id}>{point.label}</option>)}
          {block.point && !point && <option>{block.point}</option>}
        </select></label>{point && <p>{text("decisionFallback", { point: point.label, fallback: point.fallback ? text(`fallback.${point.fallback}`) : text("noFallback") })}</p>}{settings("settingsDecisions", "decisions")}</>}
        {block.by !== "lead" && decisionNote(block.point)}
        {branchLabels}
      </>;
    }
    case "command": {
      const no = links.find(link => link.on === "no");
      return <>{title}<label>{text("commandMode")}<select className="select" value={block.mode} onChange={event => {
        // Ports and a command's branch vocabulary change together.
        change({ ...block, mode: event.target.value === "check" ? "check" : "run" });
      }}><option value="check">{text("modeCheck")}</option><option value="run">{text("modeRun")}</option></select></label>
      <label>{text("command")}<select className="select" value={block.oneOff === undefined ? block.command ?? "" : ":inline"} onChange={event => {
        const value = event.target.value;
        change({ ...block, command: value === ":inline" ? undefined : value || undefined, oneOff: value === ":inline" ? "" : undefined });
      }}>{commandOptions(block.command)}<option value=":inline">{text("oneOff")}</option></select></label>
      {commandDetails(block.oneOff === undefined ? block.command : undefined)}
      {block.oneOff !== undefined && <label>{text("commandLine")}<textarea className="input" maxLength={2000} value={block.oneOff} onChange={event => change({ ...block, oneOff: event.target.value })} /></label>}
      {block.mode === "check" ? <>{branchLabels}<label>{text("reworkLimit")}<select className="select" disabled={!no} value={no?.max ?? ""} onChange={event => {
        if (no) changeLink({ ...no, max: event.target.value ? Number(event.target.value) : undefined });
      }}><option value="">{text("useSettingsLimit")}</option>{[1, 2, 3, 4, 5].map(value => <option key={value}>{value}</option>)}</select></label></>
      : <label>{text("ifFails")}<select className="select" value={block.onFail} onChange={event => change({ ...block, onFail: event.target.value === "warn" ? "warn" : "stop" })}>
        <option value="stop">{text("stop")}</option><option value="warn">{text("warn")}</option></select></label>}
      </>;
    }
    case "gate": return <>{title}<p>{text("approvedBy")}</p>{block.purpose && <span className="chip">{text(block.purpose === "plan" ? "planApproval" : block.purpose === "release" ? "releaseGate" : "reviewGate")}</span>}
      <label>{text("escalateAfter")}<select className="select" value={[4, 24, 72].includes(block.timeoutHours) ? block.timeoutHours : "other"} onChange={event => change({ ...block, timeoutHours: event.target.value === "other" ? 25 : Number(event.target.value) })}>
        <option value="4">{text("fourHours")}</option><option value="24">{text("oneDay")}</option><option value="72">{text("threeDays")}</option><option value="other">{text("otherHours")}</option>
      </select></label>{![4, 24, 72].includes(block.timeoutHours) && <label>{text("hours")}<input className="input" type="number" min={1} max={168} defaultValue={block.timeoutHours} onBlur={event => {
        const value = event.target.valueAsNumber;
        const timeoutHours = Number.isInteger(value) ? Math.min(168, Math.max(1, value)) : block.timeoutHours;
        event.target.value = String(timeoutHours);
        if (timeoutHours !== block.timeoutHours) change({ ...block, timeoutHours });
      }} /></label>}<p className="muted">{text("escalateHint")}</p><GateNotify go={go} /></>;
    case "start": return <><label>{text("intakeSource")}<input className="input" value={block.sub} readOnly /></label>{settings("settingsIntake", "intake")}</>;
    case "end": return <>{title}<label>{text("detail")}<input className="input" value={block.sub} onChange={event => change({ ...block, sub: event.target.value })} /></label></>;
  }
}
