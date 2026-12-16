import { useState } from "react";
import type { FactorySettings } from "../../../../../shared/factory-settings";
import type { SettingsDraft } from "../../../../../shared/settings-review";
import type { LimitView } from "../../../../../shared/views";
import { t } from "../../../../i18n";
import { Badge } from "../../../../kit";
import type { ChainUsage } from "../../../../limits/data";
import { chainRows } from "../../../../limits/model";
import { FieldError, Unsaved } from "../../controls";
import "./chain-list.css";

interface ChainListProps {
  settings: FactorySettings;
  draft: SettingsDraft;
  disabled: boolean;
  enabledModels: readonly { key: string; label: string }[];
  modelKeys: readonly string[];
  effectiveAgents: FactorySettings["agents"];
  limits: readonly LimitView[] | null;
  now: number;
  usedBy: ReadonlyMap<string, ChainUsage> | null;
  usageError: boolean;
}

export function ChainList({ settings, draft, disabled, enabledModels, modelKeys, effectiveAgents, limits, now, usedBy, usageError }: ChainListProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const keys = [...new Set([...Object.keys(settings.fallbacks), ...picked, ...modelKeys.filter((key) => draft.read(["fallbacks", key]) !== undefined)])];
  const fallbacks = Object.fromEntries(keys.map(key => [key, (draft.read(["fallbacks", key]) as string[] | undefined) ?? []]));
  const rows = chainRows({ agents: effectiveAgents, fallbacks }, limits, usedBy ?? new Map(), now);
  const addable = enabledModels.filter(model => !keys.includes(model.key));

  function setChain(key: string, chain: string[]) {
    const path = ["fallbacks", key];
    if (!chain.length && settings.fallbacks[key] === undefined) {
      draft.remove(path);
      setPicked(current => current.filter(item => item !== key));
    } else {
      draft.change(path, chain);
    }
  }

  return <div className="bs-chains">
    <div className="bs-chains-heading"><h4>{t("board.settings.agents.chains")}</h4><span className="bs-note">{t("board.settings.agents.chainsHint")}</span></div>
    {rows.length ? <table className="bs-table bs-chains-table">
      <thead><tr><th scope="col">{t("board.settings.agents.chainModels")}</th><th scope="col">{t("board.settings.agents.usedBy")}</th><th scope="col">{t("board.settings.agents.now")}</th></tr></thead>
      <tbody>{rows.map(row => {
        const path = ["fallbacks", row.key];
        const saved = settings.fallbacks[row.key];
        const choices = enabledModels.filter(model => model.key !== row.key && !row.chain.some(item => item.key === model.key));
        const usage = row.usedBy?.map(item => `${item.team}: ${item.roles.join(", ")}`).join("; ");
        return <tr key={row.key} className={row.now.limited ? "bs-chain-hit" : undefined}>
          <td><div className="bs-chain-models"><span className="bs-chain-label" title={row.label}><Badge>{row.label}</Badge></span>
            {row.chain.map(item => <span className="bs-chain-fallback" key={item.key}><span aria-hidden="true">→</span><button type="button" className="btn sm" disabled={disabled} aria-label={t("board.settings.agents.removeFallback")} title={item.label} onClick={() => setChain(row.key, row.chain.filter(fallback => fallback.key !== item.key).map(fallback => fallback.key))}><span>{item.label}</span> ×</button>
              {item.now.limited && <Badge tone="var(--c-limit-ink)">{item.now.text}</Badge>}
            </span>)}
            {row.chain.length < 2 ? <select className="bs-input bs-chain-add" aria-label={t("board.settings.agents.addFallback", { model: row.label })} title={t("board.settings.agents.addFallback", { model: row.label })} value="" disabled={disabled || choices.length === 0} onChange={event => { if (event.target.value) setChain(row.key, [...row.chain.map(item => item.key), event.target.value]); }}><option value="">+</option>{choices.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}</select> : <small>{t("board.settings.agents.chainFull")}</small>}
          </div><Unsaved draft={draft} path={path} saved={saved} /><FieldError draft={draft} path={path} /></td>
          <td className="bs-chain-usage">{saved === undefined ? t("board.settings.agents.usageUnsaved") : usageError ? t("board.settings.agents.usageError") : usedBy === null ? t("board.settings.agents.usageLoading") : usage || t("board.settings.agents.noRoles")}</td>
          <td><span className={row.now.limited ? "bs-chain-limited" : "bs-note"}>{row.now.text}</span></td>
        </tr>;
      })}</tbody>
    </table> : <p className="bs-note">{t("board.settings.agents.noChains")}</p>}
    <select className="bs-input bs-chain-pick" aria-label={t("board.settings.agents.addChain")} value="" disabled={disabled || addable.length === 0} onChange={event => { if (event.target.value) setPicked(current => [...current, event.target.value]); }}><option value="">{t("board.settings.agents.addChain")}</option>{addable.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}</select>
  </div>;
}
