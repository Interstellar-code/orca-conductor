import { settingsPathEntry } from "../../../../../shared/board-settings";
import { defaultFactorySettings, resolveDecisionPoints, THRESHOLD_MAX, THRESHOLD_MIN, THRESHOLD_STEP } from "../../../../../shared/factory-settings";
import { JEV_POINTS, resolvePoint, type JevPoint, type PointMode } from "../../../../../shared/jev";
import { t } from "../../../../i18n";
import { thresholdText } from "../../../jev/model";
import { FieldError, SelectField, Unsaved } from "../../controls";
import { fallbackChoices } from "../../decision-points";
import type { SettingsSectionProps } from "../index";

const defaults = resolveDecisionPoints(defaultFactorySettings());
const columns = ["point", "asked", "by", "mode", "sure", "otherwise"] as const;
const fallbackColumns = ["point", "asked", "otherwise"] as const;
const text = (key: string) => t(`board.settings.decisions.${key}`);
type Props = SettingsSectionProps & { live: boolean };

function PointRow({ id, props }: { id: JevPoint; props: Props }) {
  const { decisions, draft, settings, live, disabled, go } = props;
  const point = decisions.find(item => item.id === id);
  if (!point) return null;
  const { name } = point;
  const options = fallbackChoices(id);
  const saved = resolvePoint(id, settings);
  const modePath = ["decisions", id, "mode"];
  const thresholdPath = ["decisions", id, "threshold"];
  const path = ["decisions", id, "fallback"];
  const mode = (draft.read(modePath) ?? saved.mode) as PointMode;
  const threshold = Number(draft.read(thresholdPath) ?? saved.threshold);
  const policyFirst = id === "stuck" && (!live || saved.mode !== "decide");
  const fallback = defaults.find(row => row.id === id)!.fallback;
  const normalize = (value: unknown) => id === "stuck" && value !== "hold" ? "escalate" : value;
  const current = normalize(point.fallback);
  const fallbackDraft = { ...draft, read: () => normalize(draft.read(path) ?? fallback), change: (_: readonly string[], value: unknown) => {
    const stored = settings.decisions[id]?.fallback;
    if (value === current && stored !== undefined) draft.change(path, stored);
    else if (value === fallback) draft.remove(path);
    else draft.change(path, value);
  } };
  const modeDraft = { ...draft, read: () => mode, change: (_: readonly string[], value: unknown) => {
    if (value === saved.mode && settings.decisions[id]?.mode === undefined) draft.remove(modePath);
    else draft.change(modePath, value);
  } };
  function step(delta: number) {
    const next = Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, Number((threshold + delta).toFixed(10))));
    if (next === saved.threshold && settings.decisions[id]?.threshold === undefined) draft.remove(thresholdPath);
    else draft.change(thresholdPath, next);
  }
  return <tr>
    <th scope="row">{name}{!options && <small>{text("advice")}</small>}<Unsaved draft={fallbackDraft} path={path} saved={current} /></th>
    <td className="bs-asked">{id === "stuck" ? t("board.settings.stuck.asked") : text(`when.${id}`)}
      {id === "stuck" && <div className="row wrap">{policyFirst && <small>{t("board.settings.stuck.policyFirst")}</small>}
        <button type="button" className="btn sm ghost bs-link" onClick={() => go({ tab: "settings", section: "agents" })}>{t("board.settings.stuck.agentsLink")}</button></div>}</td>
    {live && <>
      <td data-label={text("by")}>{text(saved.mode === "decide" ? "provider" : policyFirst ? "policy" : current === "team-lead" ? "lead" : "owner")}</td>
      <td data-label={text("mode")}><SelectField draft={modeDraft} path={modePath} saved={saved.mode} label={`${name} ${text("mode")}`} disabled={disabled}
        choices={(options ? ["off", "advise", "decide"] : ["off", "advise"]).map(value => ({ value, label: text(`modes.${value}`) }))} />
        <Unsaved draft={modeDraft} path={modePath} saved={saved.mode} /><FieldError draft={draft} path={modePath} /></td>
      <td data-label={mode === "off" ? undefined : text("sure")}>{mode !== "off" && <>
        <div className="bs-stepper">
          <button type="button" className="btn sm" aria-label={t("board.settings.decisions.decrease", { point: name })} disabled={disabled || threshold <= THRESHOLD_MIN} onClick={() => step(-THRESHOLD_STEP)}>−</button>
          <span>{thresholdText(threshold)}</span>
          <button type="button" className="btn sm" aria-label={t("board.settings.decisions.increase", { point: name })} disabled={disabled || threshold >= THRESHOLD_MAX} onClick={() => step(THRESHOLD_STEP)}>+</button>
        </div><Unsaved draft={{ ...draft, read: () => threshold }} path={thresholdPath} saved={saved.threshold} />
        <FieldError draft={draft} path={thresholdPath} /></>}</td>
    </>}
    <td data-label={text("otherwise")}>{options ? <SelectField draft={fallbackDraft} path={path} label={name} saved={current} disabled={disabled}
      choices={options.map(value => ({ value, label: settingsPathEntry(path)!.valueText(value, path) }))} /> : text("adviceNote")}
      <FieldError draft={draft} path={path} /></td>
  </tr>;
}

export function DecisionTable(props: Props) {
  return <table className="bs-table bs-decisions" data-live={props.live}>
    <thead><tr>{(props.live ? columns : fallbackColumns).map(key => <th key={key} scope="col" className={`bs-col-${key}`}>{text(key)}</th>)}</tr></thead>
    <tbody>{JEV_POINTS.map(id => <PointRow key={id} id={id} props={props} />)}</tbody>
  </table>;
}
