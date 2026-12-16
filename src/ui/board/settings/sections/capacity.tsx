import type { CSSProperties } from "react";
import { HIDDEN_SECTIONS } from "../../../../shared/board-settings";
import { t } from "../../../i18n";
import { Icon } from "../../../kit";
import { call } from "../../../orca";
import { FieldError, Stepper, Unsaved } from "../controls";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";

const itemsPath = ["capacity", "itemsInFlight"];
const tileStyle = { "--bs-icon": "var(--ok)" } as CSSProperties;

export function Capacity({ projectId, settings: { capacity }, draft, disabled, go }: SettingsSectionProps) {
  const streamsRead = useSettingsRead(projectId, () => call("workstreams", { projectId }));
  const capacityRead = useSettingsRead(projectId, () => call("capacity", { projectId }));
  const streamsError = streamsRead.error ?? streamsRead.value?.projectProblems?.[0]?.message;
  const streams = streamsError ? undefined : streamsRead.value?.workstreams;
  const empty = streams?.length === 0;
  const live = capacityRead.error === null && !Array.isArray(capacityRead.value) ? capacityRead.value : null;
  const max = live?.inFlight.max;
  const applied = typeof max === "number";
  const itemsLabel = t("board.settings.capacity.items");

  return <section aria-label={t("board.settings.capacity.title")}>
    <div className="bs-section-head" style={tileStyle}>
      <span aria-hidden="true"><Icon name="boxes" /></span>
      <div><h3>{t("board.settings.capacity.title")}</h3><p>{t("board.settings.capacity.description")}</p></div>
    </div>
    <dl className="bs-rows">
      <div>
        <dt>{itemsLabel}<small>{t("board.settings.capacity.itemsHint")}</small>
          {live && applied && <small>{t("board.strip.slots", { used: live.inFlight.used, max })}</small>}
          <Unsaved draft={draft} path={itemsPath} saved={capacity.itemsInFlight} />
          <FieldError draft={draft} path={itemsPath} />
        </dt>
        <dd><Stepper draft={draft} path={itemsPath} label={itemsLabel} saved={capacity.itemsInFlight} disabled={disabled} min={1} max={12} step={1} unit="" /></dd>
      </div>
      {streams?.map(stream => {
        const path = ["capacity", "perWorkstream", stream.id];
        const savedCap = capacity.perWorkstream[stream.id];
        const saved = savedCap ?? 1;
        const rowDraft: SettingsSectionProps["draft"] = savedCap === undefined ? {
          ...draft,
          read: path => draft.read(path) ?? 1,
          change: (path, value) => value === 1 ? draft.remove(path) : draft.change(path, value),
        } : draft;
        const label = t("board.settings.capacity.workstream", { name: stream.name });
        const usage = applied ? live?.workstreams.find(item => item.id === stream.id) : undefined;
        return <div key={stream.id}>
          <dt>{label}<small>{stream.id}</small>
            {usage && usage.cap !== null && <small>{t("board.strip.slots", { used: usage.used, max: usage.cap })}</small>}
            {applied && rowDraft.read(path) === 0 && <small>{t("board.settings.capacity.zero", { name: stream.name })}</small>}
            <Unsaved draft={rowDraft} path={path} saved={saved} />
            <FieldError draft={rowDraft} path={path} />
          </dt>
          <dd><Stepper draft={rowDraft} path={path} label={label} saved={saved} disabled={disabled} min={0} max={6} step={1} unit="" /></dd>
        </div>;
      })}
    </dl>
    {streamsError && <ReadError retry={streamsRead.retry}>{t("board.workstreams.error", { message: streamsError })}</ReadError>}
    {empty ? <p className="bs-note">{t("board.settings.capacity.noWorkstreams")}</p>
      : max === null ? <p className="bs-note-box">{t("board.settings.capacity.notApplied")}</p>
      : live && applied && <p className="bs-note-box">
        {t("board.settings.capacity.lowestLimit", { items: max, agents: live.agents.reduce((total, agent) => total + (agent.on ? agent.max ?? 0 : 0), 0) })}
        {!("agents" in HIDDEN_SECTIONS) && <button type="button" className="btn sm bs-link" onClick={() => go({ tab: "settings", section: "agents" })}>{t("board.settings.capacity.agents")}</button>}
      </p>}
  </section>;
}
