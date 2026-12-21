import { RECORDING_AVAILABLE } from "../../../../shared/uitest";
import { t } from "../../../i18n";
import { Segmented } from "../../../kit";
import { FieldError, Unsaved } from "../controls";
import type { SettingsSectionProps } from "./index";

const path = ["archive", "evidence"];

export function ArchiveEvidence({ draft, disabled, saved, recording = RECORDING_AVAILABLE, days }: Pick<SettingsSectionProps, "draft" | "disabled"> & {
  saved: SettingsSectionProps["settings"]["archive"]["evidence"]; recording?: boolean; days?: number | null;
}) {
  const label = t(recording ? "board.evidence.deleteMedia" : "board.evidence.deleteShots");
  return <section className="bs-note-box stack" aria-label={t("board.evidence.title")}>
    <h4>{t("board.evidence.title")}</h4>
    <div className="row wrap" role="group" aria-label={label}>
      <strong className="grow">{label}<Unsaved draft={draft} path={path} saved={saved} /></strong>
      <Segmented value={String(draft.read(path) ?? "keep")} disabled={disabled}
        options={["30", "90", "keep"].map(value => ({ value, label: value === "keep" ? t("board.evidence.keep") : t("board.evidence.days", { days: value }) }))}
        onChange={value => value === "keep" && saved === undefined ? draft.remove(path) : draft.change(path, value)} />
    </div>
    <FieldError draft={draft} path={path} />
    <p className="bs-small">{t("board.evidence.hint")}</p>
    {days != null && <p className="bs-warning">{t("board.evidence.warning", { days })}</p>}
  </section>;
}
