import { call } from "../../../orca";
import { t } from "../../../i18n";
import { ArchiveEvidence } from "./archive-evidence";
import { settingsPathEntry } from "../../../../shared/board-settings";
import { SelectField, Stepper, Unsaved } from "../controls";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";

function size(bytes: number): string {
  const unit = bytes >= 1e9 ? [1e9, "GB"] as const : bytes >= 1e6 ? [1e6, "MB"] as const : bytes >= 1e3 ? [1e3, "KB"] as const : [1, "B"] as const;
  return `${(bytes / unit[0]).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit[1]}`;
}

const keepDaysPath = ["archive", "keepDays"];

export function Archive({ projectId, settings: { archive }, draft, disabled }: SettingsSectionProps) {
  const { keepDays, keepAtLeast, evidence = "keep" } = archive;
  const key = JSON.stringify([projectId, keepDays, keepAtLeast, evidence]);
  const { value, error, retry } = useSettingsRead(key, () => call("archiveRetention", { projectId }));
  const previewError = error ?? (value && !value.ok ? value.error.message : null);
  const current = value?.ok && value.keepDays === keepDays && value.keepAtLeast === keepAtLeast && value.evidencePeriod === evidence ? value : null;
  const estimate = evidence === "keep" ? null : current?.evidence;
  return <section aria-label="Archive">
    <div className="bs-section-head" data-icon="archive"><span aria-hidden="true">▤</span><div><h3>Archive</h3><p>How long ended runs stay in the Archive tab.</p></div></div>
    <div className="bs-note-box stack">
      <dl className="bs-rows"><div><dt>Keep ended runs<small>Older runs are removed at the nightly clean-up.</small><Unsaved draft={draft} path={keepDaysPath} saved={keepDays} /></dt><dd><SelectField draft={draft} path={keepDaysPath} label="Keep ended runs" disabled={disabled} saved={keepDays} choices={[30, 90, 180, null].map(value => ({ value, label: settingsPathEntry(keepDaysPath)!.valueText(value, keepDaysPath) }))} /></dd></div>
        <div><dt>Always keep at least<small>The newest runs stay even when they are older than the limit.</small><Unsaved draft={draft} path={["archive", "keepAtLeast"]} saved={keepAtLeast} /></dt><dd><Stepper draft={draft} path={["archive", "keepAtLeast"]} label="Always keep at least" saved={keepAtLeast} disabled={disabled} min={50} max={2000} step={50} unit="runs" /></dd></div></dl>
      <p className="bs-small">Runs linked to an open item are never removed.</p>
      {keepDays === null && <p className="bs-small">Runs are not deleted automatically.</p>}
    </div>
    <ArchiveEvidence draft={draft} saved={archive.evidence} disabled={disabled} recording={current?.recordingAvailable} days={current?.runsRemovedFirst} />
    <div className="bs-note-box stack">
      {previewError ? <ReadError retry={retry}>{t("board.evidence.previewError", { error: previewError })}</ReadError> : !current ? <p className="bs-note" role="status">Loading clean-up preview…</p> : <>
        {(keepDays !== null || estimate) && <p role="status">
          {t("board.evidence.runs", { count: current.wouldRemove, size: size(current.wouldRemoveBytes) })}{" "}
          {estimate && <>{t("board.evidence.impact", { count: estimate.runs, size: size(estimate.bytes) })}{" "}</>}
          {t("board.evidence.next")}
        </p>}
        {current.evidenceError && <ReadError retry={retry}>{t("board.evidence.estimateError", { error: current.evidenceError })}</ReadError>}
        {current.keptByOpenItem > 0 && <p className="bs-small">{current.keptByOpenItem} kept for open items.</p>}
        {current.keptByMinimum > 0 && <p className="bs-warning">{current.keptByMinimum} kept by the minimum, even though they are older than {keepDays} days.</p>}
        {current.keptByChain > 0 && <p className="bs-small">{current.keptByChain} kept to preserve run history.</p>}
      </>}
      {value?.ok && <><p className="bs-small">Last clean-up on this host: {value.last ? `${new Date(value.last.at).toLocaleString()} · ${value.last.removed} removed` : "Never"}</p>
        {value.last?.error && <p className="bs-alert" role="alert">The last host clean-up reported an error: {value.last.error}</p>}</>}
    </div>
    <div className="bs-note-box"><h4>Where it is kept</h4><p className="bs-small">Run files stay {value?.ok ? <>under <code>{value.storePath}</code></> : "on the host that ran them"}. Use Export in the Archive tab for Markdown or JSON. Nothing is written into the repo.</p></div>
  </section>;
}
