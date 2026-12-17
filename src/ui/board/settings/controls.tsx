import type { SettingsDraft, SettingsPath } from "../../../shared/settings-review";
import { settingsPathEntry } from "../../../shared/board-settings";

interface FieldProps { draft: SettingsDraft; path: SettingsPath; label: string; disabled: boolean; saved: unknown }

export function FieldError({ draft, path }: Pick<FieldProps, "draft" | "path">) {
  const error = draft.error(path);
  return error ? <small className="bs-field-error" role="alert">{error}</small> : null;
}
export function Unsaved({ draft, path, saved }: Pick<FieldProps, "draft" | "path" | "saved">) {
  const value = draft.read(path);
  return !Object.is(value, saved) ? <small className="bs-unsaved">Not saved. Now: {settingsPathEntry(path)?.valueText(saved, path) ?? String(saved)}</small> : null;
}
export function Switch({ draft, path, label, disabled }: FieldProps) {
  return <button type="button" className="bs-switch" role="switch" aria-label={label} aria-checked={Boolean(draft.read(path))} disabled={disabled} onClick={() => draft.change(path, !draft.read(path))} />;
}
export function TextField({ draft, path, label, disabled, size, placeholder }: FieldProps & { size?: number; placeholder?: string }) {
  return <input className="bs-input" aria-label={label} aria-invalid={!!draft.error(path)} value={String(draft.read(path) ?? "")} disabled={disabled} size={size} placeholder={placeholder} onChange={event => draft.change(path, event.target.value)} />;
}
export function TimeField(props: FieldProps) {
  return <TextField {...props} size={5} placeholder="HH:MM" />;
}
export function SelectField({ draft, path, label, disabled, choices }: FieldProps & { choices: readonly { value: string | number | null; label: string }[] }) {
  const value = draft.read(path) as string | number | null;
  const options = choices.some(option => Object.is(option.value, value)) ? choices : [{ value, label: settingsPathEntry(path)?.valueText(value, path) ?? String(value) }, ...choices];
  return <select className="bs-input" aria-label={label} value={JSON.stringify(value)} disabled={disabled} onChange={event => draft.change(path, JSON.parse(event.target.value))}>{options.map(option => <option key={JSON.stringify(option.value)} value={JSON.stringify(option.value)}>{option.label}</option>)}</select>;
}
export function Stepper({ draft, path, label, disabled, min, max, step, unit }: FieldProps & { min: number; max: number; step: number; unit: string }) {
  const value = Number(draft.read(path));
  return <div className="bs-stepper"><button type="button" className="btn sm" aria-label={`Decrease ${label}`} disabled={disabled || value <= min} onClick={() => draft.change(path, Math.max(min, value - step))}>−</button><span>{value} {unit}</span><button type="button" className="btn sm" aria-label={`Increase ${label}`} disabled={disabled || value >= max} onClick={() => draft.change(path, Math.min(max, value + step))}>+</button></div>;
}
