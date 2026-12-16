import { useEffect, useRef, useState } from "react";
import type { FactorySettings } from "../../../../../shared/factory-settings";
import type { SettingsDraft } from "../../../../../shared/settings-review";
import type { LimitsView } from "../../../../../shared/views";
import { t } from "../../../../i18n";
import { Button } from "../../../../kit";
import { FieldError, SelectField, TextField, Unsaved } from "../../controls";
import "./phrases-sheet.css";

export function PhrasesSheet({ agents, settings, draft, disabled, builtin }: {
  agents: readonly { id: keyof LimitsView["builtin"]; label: string }[];
  settings: FactorySettings;
  draft: SettingsDraft;
  disabled: boolean;
  builtin?: LimitsView["builtin"];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLSpanElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [agent, setAgent] = useState<keyof LimitsView["builtin"]>(agents[0]!.id);
  const [phrase, setPhrase] = useState("");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  useEffect(() => {
    if (adding) form.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, [adding]);

  const formDraft: SettingsDraft = {
    read: path => path[0] === "agent" ? agent : phrase,
    change: (path, value) => {
      if (path[0] === "agent") setAgent(value as keyof LimitsView["builtin"]);
      else setPhrase(String(value));
      setProblem("");
    },
    remove: () => setPhrase(""),
    error: path => path[0] === "phrase" ? problem || undefined : undefined,
  };
  function close() {
    setOpen(false);
    setAdding(false);
    setProblem("");
    opener.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }
  function add() {
    const path = ["agents", agent, "limitPhrases"];
    const current = (draft.read(path) as string[] | undefined) ?? [];
    const value = phrase.trim();
    if (current.length >= 20) {
      setProblem(t("board.settings.agents.phrasesCap"));
      return;
    }
    if ([...current, ...(builtin?.[agent] ?? []).map(item => item.text)].some(item => item.toLowerCase() === value.toLowerCase())) {
      setProblem(t("board.settings.agents.phrasesDuplicate"));
      return;
    }
    draft.change(path, [...current, value]);
    setPhrase("");
    setProblem("");
    setAdding(false);
  }

  return <>
    <span ref={opener}><Button size="sm" onClick={() => setOpen(true)}>{t("board.settings.agents.phrasesTitle")}</Button></span>
    {open && <dialog ref={dialog} className="fb-dialog bs-phrases" aria-label={t("board.settings.agents.phrasesTitle")} onCancel={event => { event.preventDefault(); dialog.current?.close(); }} onClose={close}>
      <header className="bs-phrases-head"><h3>{t("board.settings.agents.phrasesTitle")}</h3><Button size="sm" variant="ghost" title={t("board.settings.agents.phrasesClose")} onClick={() => dialog.current?.close()} icon="x" /></header>
      <p className="bs-phrases-intro">{t("board.settings.agents.phrasesDescription")}</p>
      <div className="bs-phrases-list">{agents.map(({ id, label }) => {
        const path = ["agents", id, "limitPhrases"];
        const saved = settings.agents[id]?.limitPhrases;
        const current = (draft.read(path) as string[] | undefined) ?? [];
        const same = current.length === (saved?.length ?? 0) && current.every((value, index) => value === saved?.[index]);
        const displayDraft: SettingsDraft = { ...draft, read: () => same ? saved : current };
        return <section className="bs-note-box bs-phrases-agent" key={id} aria-label={label}>
          <h4>{label}</h4>
          {!builtin && <p className="bs-phrases-muted">{t("board.settings.agents.phrasesBuiltinUnknown")}</p>}
          {builtin?.[id].map(item => <div className="bs-phrases-row" key={item.id}><span>{item.text}</span><small className="bs-phrases-tag">{t("board.settings.agents.phrasesBuiltin")}</small>{!item.verified && <small className="bs-phrases-tag">{t("board.settings.agents.phrasesUnverified")}</small>}</div>)}
          {current.map((text, index) => <div className="bs-phrases-row" key={`${index}:${text}`}><span>{text}</span><Button size="sm" variant="ghost" disabled={disabled} title={t("board.settings.agents.phrasesRemove", { phrase: text })} onClick={() => draft.change(path, current.filter((_, i) => i !== index))}>{t("board.settings.agents.phrasesRemoveButton")}</Button></div>)}
          <Unsaved draft={displayDraft} path={path} saved={saved} /><FieldError draft={draft} path={path} />
        </section>;
      })}</div>
      <p className="bs-note-box bs-dashed bs-phrases-muted">{t("board.settings.agents.phrasesAlsoCounts")}</p>
      {adding && <form ref={form} className="bs-phrases-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <label>{t("board.settings.agents.phrasesAgent")}<SelectField draft={formDraft} path={["agent"]} label={t("board.settings.agents.phrasesAgent")} saved={agent} disabled={disabled} choices={agents.map(item => ({ value: item.id, label: item.label }))} /></label>
        <label>{t("board.settings.agents.phrasesText")}<TextField draft={formDraft} path={["phrase"]} label={t("board.settings.agents.phrasesText")} saved="" disabled={disabled} /></label>
        <button type="submit" className="btn sm" disabled={disabled}>{t("board.settings.agents.phrasesAddButton")}</button>
        {problem && <small className="bs-field-error" role="alert">{problem}</small>}
      </form>}
      <footer className="bs-phrases-footer"><Button size="sm" disabled={disabled} onClick={() => { if (adding) form.current?.querySelector<HTMLInputElement>("input")?.focus(); else setAdding(true); }}>{t("board.settings.agents.phrasesAdd")}</Button><Button size="sm" onClick={() => dialog.current?.close()}>{t("board.settings.agents.phrasesDone")}</Button></footer>
    </dialog>}
  </>;
}
