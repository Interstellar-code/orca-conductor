import { SETTINGS_TITLES } from "../../../../shared/board-settings";
import { resolveM6Settings } from "../../../../shared/factory-settings";
import { Icon, Segmented, Switch } from "../../../kit";
import { call } from "../../../orca";
import { FieldError, Stepper, TextField } from "../controls";
import { ReadError, useSettingsRead } from "../read";
import type { SettingsSectionProps } from "./index";
import { TestersBox, text } from "./uitest/testers";
import "./uitest/uitest.css";

const address = ["uitest", "app", "address"];
const start = ["uitest", "app", "start"];
const wait = ["uitest", "app", "waitSeconds"];
const shots = ["uitest", "evidence", "screenshots"];

function AppBox({ projectId, draft, disabled, go }: SettingsSectionProps) {
  const { value, error, retry } = useSettingsRead(projectId, () => call("commands", { projectId }));
  const commands = value?.ok ? value.commands.filter(c => c.scope === null) : null;
  const id = String(draft.read(start) ?? "");
  const missing = id && commands && !commands.some(c => c.id === id);
  return <section className="bs-note-box"><h4>{text("app")}</h4>
    <div className="bs-ui-app">
      <div><strong>{text("address")}</strong>
        <TextField draft={draft} path={address} saved={undefined} label={text("address")} disabled={disabled} />
        <small>{text("addressHelp")}</small>
        {draft.error(address) && <small className="bs-field-error" role="alert">{String(draft.read(address)).length > 200 ? draft.error(address) : text("invalid")}</small>}
      </div>
      <div><strong>{text("start")}</strong>
        {commands ? <select className="bs-input" aria-label={text("start")} disabled={disabled} value={id} onChange={event => draft.change(start, event.target.value)}>
          <option value="">{text("none")}</option>
          {missing && <option value={id}>{id}</option>}
          {commands.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select> : <TextField draft={draft} path={start} saved={undefined} label={text("start")} disabled={disabled || !error && !value} />}
        {(error || value && !value.ok) && <ReadError retry={retry}>{text("error.command")}</ReadError>}
        {missing ? <small role="alert" className="bs-field-error">{text("missing")}</small> : <FieldError draft={draft} path={start} />}
        <button type="button" className="btn sm bs-link" disabled={disabled} onClick={() => go({ tab: "settings", section: "commands", new: true })}>{text("new")}</button>
        <small>{text("startHelp", { seconds: String(draft.read(wait)) })}</small>
        <Stepper draft={draft} path={wait} label={text("wait")} disabled={disabled} saved={undefined} min={10} max={300} step={10} unit="s" />
        <FieldError draft={draft} path={wait} />
      </div>
    </div>
    <small>{text("desktop")}</small>
  </section>;
}

function EvidenceBox({ settings, draft, disabled, recording }: SettingsSectionProps & { recording: boolean }) {
  const saved = resolveM6Settings(settings).uitest.evidence;
  return <section className="bs-note-box bs-rows"><h4>{text("evidence")}</h4>
    <div><strong>{text("screenshots")}<small>{text("kept")}</small></strong>
      <Segmented value={String(draft.read(shots))} disabled={disabled} options={["steps", "failures", "end"].map(value => ({ value, label: text(value) }))} onChange={value => draft.change(shots, value)} />
    </div>
    {(["recording", "onApproval"] as const).map(key => {
      if (key === "recording" && !recording) return null;
      const path = ["uitest", "evidence", key];
      const proposed = Boolean(draft.read(path));
      return <div key={key}><strong>{text(key)}{proposed !== saved[key] && <small>{text("pending", { value: proposed ? "On" : "Off" })}</small>}</strong>
        <Switch label={text(key)} checked={saved[key]} disabled={disabled} onChange={() => draft.change(path, !proposed)} /></div>;
    })}
  </section>;
}

function SharingBox() {
  return <section className="bs-note-box"><h4>{text("sharing")}</h4><p>{text("lock")}</p></section>;
}

export function UiTesting(props: SettingsSectionProps) {
  const { projectId, settings, draft } = props;
  const { value, error, retry } = useSettingsRead(projectId, () => call("uitest", { projectId }));
  const saved = resolveM6Settings(settings).uitest;
  const fields = { ...props, draft: { ...draft,
    read: (path: readonly string[]) => draft.read(path) ?? (path[1] === "app"
      ? saved.app[path[2] as keyof typeof saved.app]
      : path[1] === "evidence" ? saved.evidence[path[2] as keyof typeof saved.evidence] : undefined),
  } };
  return <section className="stack bs-ui" aria-label={SETTINGS_TITLES.uitest}>
    <header className="bs-section-head"><span><Icon name="eye" /></span><div><h3>{SETTINGS_TITLES.uitest}</h3><p>{text("description")}</p></div></header>
    <AppBox {...fields} />
    {error ? <ReadError retry={retry}>{text("failed")} {error}</ReadError> : value ? <TestersBox {...fields} view={value} /> : <p role="status">{text("loading")}</p>}
    <EvidenceBox {...fields} recording={!!value?.recordingAvailable} />
    <SharingBox />
  </section>;
}
