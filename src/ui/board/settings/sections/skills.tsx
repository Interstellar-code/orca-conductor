import { useRef, useState, type CSSProperties } from "react";
import { SURFACES } from "../../../../shared/agents";
import { SETTINGS_TITLES, settingsPathEntry } from "../../../../shared/board-settings";
import { capabilityPlan, ENFORCEMENT } from "../../../../shared/capabilities";
import { skillNameKey, STAGE_SKILL_CHECK_LIVE, type SkillReadErrorKind, type SkillsView } from "../../../../shared/skills";
import { t } from "../../../i18n";
import { Badge, Banner, Button, Icon } from "../../../kit";
import { call } from "../../../orca";
import { agoText } from "../../../run/common";
import { FieldError, SelectField, Unsaved } from "../controls";
import { useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";
import { skillAgentLabel, SkillsTable } from "./skills-table";

const path = ["skills", "stageCheck"] as const;
const stageCheck = settingsPathEntry(path)!;
const choices = (["escalate", "warn"] as const).map(value => ({ value, label: stageCheck.valueText(value, path) }));
const tile = { "--bs-icon": "var(--wf-skill, var(--c-board))" } as CSSProperties;
const list = new Intl.ListFormat("en");
const inventories = ["skills", "mcp"] as const;

const help = skillsHelpText();

export function skillsHelpText(): string {
  const only = { mode: "only" as const, names: [] };
  const enforced = Object.keys(ENFORCEMENT).some(agent => SURFACES.some(surface => {
    const plan = capabilityPlan({ agent, surface, skills: only, mcp: only }, { skills: null, mcp: null });
    return inventories.some(kind => plan[kind].level === "enforced");
  }));
  return t(enforced ? "skills.helpEnforced" : "skills.helpAdvice");
}

function readFailures(scan: SkillsView["scan"], age: string | null): string[] {
  if (scan.cli === "missing") return [t("skills.cliMissing"), ...(age && scan.entries.length ? [t("skills.cached", { age })] : [])];
  const failures: string[] = [];
  for (const kind of inventories) {
    const inventory = t(kind === "skills" ? "skills.skillsInventory" : "skills.mcpInventory");
    const groups = new Map<SkillReadErrorKind, string[]>();
    for (const [agent, report] of Object.entries(scan.agents)) {
      if (report?.[kind] !== "unreadable") continue;
      const reason = (kind === "skills" ? report.skillsError : report.mcpError)?.kind ?? "unreadable";
      const group = groups.get(reason);
      if (group) group.push(skillAgentLabel(agent));
      else groups.set(reason, [skillAgentLabel(agent)]);
    }
    for (const [reason, agents] of groups) {
      failures.push(t("skills.couldNotRead", { inventory, reason: t(`skills.${reason}`) }));
      if (age && scan.entries.some(entry => (entry.kind === "mcp") === (kind === "mcp"))) failures.push(t("skills.cached", { age }));
      if (Object.values(scan.agents).some(report => report?.[kind] === "ok")) failures.push(t("skills.unreadableAgents", { inventory, agents: list.format(agents) }));
    }
  }
  return failures;
}

function Warnings({ entries, problems }: SkillsView) {
  const missing = new Map<string, string>();
  const unavailable = new Map<string, string>();
  for (const { name, kind } of problems) {
    const key = skillNameKey(name);
    const row = entries.find(entry => skillNameKey(entry.name) === key && (entry.kind === "mcp") === (kind === "mcp"));
    const group = kind === "skill" && row && !row.source ? missing : unavailable;
    group.set(key, row?.name ?? name);
  }
  return <>
    {!!missing.size && <Banner tone="warn">{t(STAGE_SKILL_CHECK_LIVE ? "skills.missingStops" : "skills.missing", { count: missing.size, names: list.format([...missing.values()]) })}</Banner>}
    {!!unavailable.size && <Banner tone="warn">{t("skills.unavailable", { names: list.format([...unavailable.values()]) })}</Banner>}
  </>;
}

export function Skills({ projectId, settings, go, draft, disabled }: SettingsSectionProps) {
  const { value, error, retry } = useSettingsRead(projectId, () => call("skills", { projectId }));
  const [rescanError, setRescanError] = useState<string | null>(null);
  const [rescanPending, setRescanPending] = useState(false);
  const pending = useRef(false);
  const scan = value?.scan;
  const scanning = rescanPending || !!scan?.scanning;
  const age = scan?.scannedAt ? agoText(scan.scannedAt, Date.now()) : null;
  const failures = scan ? readFailures(scan, age) : [];
  const agents = scan ? Object.values(scan.agents) : [];
  const partial = scan?.cli === "ok" && agents.some(report => report?.skills === "ok" || report?.mcp === "ok");
  const mcpOff = agents.some(report => report?.mcp === "off");
  const saved = settings.skills.stageCheck;
  const label = stageCheck.label(path);

  async function rescan() {
    if (pending.current || scanning) return;
    pending.current = true;
    setRescanError(null);
    setRescanPending(true);
    try {
      await call("skillsRescan", { projectId });
      retry();
    } catch {
      setRescanError(t("skills.rescanRejected"));
    } finally {
      pending.current = false;
      setRescanPending(false);
    }
  }

  const hasCachedRows = !!value?.entries.length;
  return <section className="bs-skills" aria-label={SETTINGS_TITLES.skills}>
    <header className="row wrap between">
      <div className="bs-section-head grow" style={tile}>
        <span aria-hidden="true"><Icon name="sparkles" /></span>
        <div><h3>{SETTINGS_TITLES.skills}</h3><p>
          {t("skills.description")} <code>{t("skills.command")}</code>. {t("skills.assignRole")}{" "}
          <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "teams", projectId }, { from: "settings" })}>{t("skills.teamsLink")}</button>{", "}
          {t("skills.assignStage")}{" "}
          <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "workstreams", projectId }, { from: "settings" })}>{t("skills.workstreamsLink")}</button>.
        </p></div>
      </div>
      <div className="row wrap">
        <span role="status">{age ? <Badge>{t("skills.scanAge", { age })}</Badge>
          : scan && !failures.length ? t("skills.neverScanned") : !error && !scan ? t("skills.loading") : null}</span>
        <Button size="sm" disabled={scanning} onClick={() => void rescan()}>{t(scanning ? "skills.scanning" : "skills.rescan")}</Button>
      </div>
    </header>
    {error !== null && <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("skills.retry")}</Button>}>{t("skills.workerUnavailable")}</Banner>}
    {(rescanError || failures.length > 0) && <Banner tone={!rescanError && partial ? "warn" : "error"} action={<Button size="sm" disabled={scanning} onClick={() => void rescan()}>{t("skills.retry")}</Button>}>
      {rescanError ? `${rescanError}${age && hasCachedRows ? ` ${t("skills.cached", { age })}` : ""}` : failures.join(" ")}
    </Banner>}
    {scan && !scan.scannedAt && !scanning && !failures.length && !rescanError && <p className="bs-note">{t("skills.notChecked")}</p>}
    {mcpOff && <p className="bs-note">{t("skills.mcpOff")}</p>}
    {value && (hasCachedRows || (age && !failures.length)) && <SkillsTable view={value} go={go} />}
    {value && <Warnings {...value} />}
    {STAGE_SKILL_CHECK_LIVE && <dl className="bs-rows bs-note-box"><div>
      <dt>{label}<small>{t(draft.read(path) === "warn" ? "skills.stageCheck.warnHint" : "skills.stageCheck.hint")}</small>
        <Unsaved draft={draft} path={path} saved={saved} /><FieldError draft={draft} path={path} />
      </dt>
      <dd><SelectField draft={draft} path={path} label={label} saved={saved} disabled={disabled} choices={choices} /></dd>
    </div></dl>}
    <p className="bs-note"><strong>{t("skills.helpTitle")}</strong> {help}</p>
  </section>;
}
