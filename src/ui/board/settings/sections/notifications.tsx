import type { ReactNode } from "react";
import { ITEM_STATE_ICONS } from "../../../../shared/board-views";
import { SETTINGS_TITLES } from "../../../../shared/board-settings";
import type { SettingsPath } from "../../../../shared/settings-review";
import { t } from "../../../i18n";
import { Icon, Switch } from "../../../kit";
import { call } from "../../../orca";
import { Unsaved } from "../controls";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";
import "./notifications.css";

const title = SETTINGS_TITLES.notifications!;
const text = (key: string, values?: Record<string, string>) => t(`board.settings.notifications.${key}`, values);
const states = Object.entries(ITEM_STATE_ICONS);

function Rule({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <div><div><strong>{title}</strong>{note && <small>{note}</small>}</div><div className="bs-notify-action">{children}</div></div>;
}

export function Notifications({ projectId, settings, go, draft, disabled, hasQuietHours }: SettingsSectionProps & { hasQuietHours: boolean }) {
  const { value, error, retry } = useSettingsRead(projectId, () => call("notifications", { projectId }));
  const failure = error ?? (value && !value.ok ? value.error : null);
  function control<T extends boolean | string>(path: SettingsPath, label: string, saved: T, effective: T, on: T, off: T) {
    const pending = draft.read(path);
    return <><Switch label={label} checked={(Object.is(pending, saved) ? effective : pending) === on} disabled={disabled}
      onChange={checked => draft.change(path, checked ? on : off)} />
      <Unsaved draft={draft} path={path} saved={saved} />
    </>;
  }
  return <section aria-label={title} className="bs-notifications">
    <header className="bs-section-head" data-icon="notifications"><span><Icon name="bell" /></span>
      <div><h3>{title}</h3><p>{text("description")}</p></div>
    </header>
    {failure && <ReadError retry={retry}>{text("error", { error: failure })}</ReadError>}
    {!value && !error && <p className="bs-note" role="status">{text("loading")}</p>}
    {value?.ok && <>
      <div className="bs-rows">
        <Rule title={text("gate")} note={text("orca")}>
          {control(["notifications", "gateWaits"], text("gateSwitch"), settings.notifications.gateWaits, value.notifications.gateWaits, true, false)}
        </Rule>
        <div role="group" aria-label={text("escalation")}>
          <div><strong>{text("escalation")}</strong><small>{text("orca")}</small></div>
          <div className="bs-notify-action">{control(["notifications", "escalations"], text("escalationSwitch"), settings.notifications.escalations, value.notifications.escalations, true, false)}</div>
          <strong className="bs-notify-option">{text("githubSwitch")}</strong>
          <div className="bs-notify-action">{control(["notifications", "escalationIssueComment"], text("githubSwitch"), settings.notifications.escalationIssueComment, value.notifications.escalationIssueComment, true, false)}</div>
        </div>
        <Rule title={text("ship")} note={text("shipNote")}>
          {control(["digest", "enabled"], text("shipSwitch"), settings.digest.enabled, value.digest.enabled, true, false)}
        </Rule>
        <Rule title={text("limit")} note={text("limitNote")}>
          {control(["notifications", "limits"], text("limitSwitch"), settings.notifications.limits, value.notifications.limits, true, false)}
        </Rule>
        <div role="group" aria-label={text("quiet")}>
          <div><strong>{text("quiet")}</strong><small>{value.quietHours.enabled
            ? text(value.notifications.duringQuietHours === "hold" ? "quietHoldNote" : "quietSendNote", { from: value.quietHours.from, to: value.quietHours.to })
            : text("quietOff")}</small></div>
          <div className="bs-notify-action">{hasQuietHours && <button className="btn sm ghost bs-link" type="button"
            onClick={() => go({ tab: "settings", section: "automations" })}>{text("setHours")}</button>}</div>
          <strong className="bs-notify-option">{text("quietSwitch")}</strong>
          <div className="bs-notify-action">{control(["notifications", "duringQuietHours"], text("quietSwitch"), settings.notifications.duringQuietHours, value.notifications.duringQuietHours, "hold", "send")}</div>
        </div>
      </div>
      <div className="bs-note-box stack" role="group" aria-label={text("legend")}>
        <strong>{text("legend")}</strong>
        <div className="row wrap">{states.map(([state, icon]) => <span className="bs-small" key={state}>
          <span aria-hidden="true" data-state={state}>{icon}</span> <span>{text(state)}</span>
        </span>)}</div>
      </div>
    </>}
  </section>;
}
