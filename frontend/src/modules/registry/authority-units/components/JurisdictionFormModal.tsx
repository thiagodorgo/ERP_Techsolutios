import { Plus, X } from "lucide-react";
import { useRef, useState, type CSSProperties, type FormEvent } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { DailyServiceField } from "../../../patios/profiles/components/DailyServiceField";
import { dailyServiceProblem, dailyServiceRefusal } from "../../../patios/profiles/daily-service";
import { getDailyCapLabel, getDailyModelLabel, getScopeLabel } from "../../../patios/profiles/profiles.adapter";
import { FEDERAL_RELEASE_REQUIREMENTS, fetchJurisdictionDefaults } from "../../../patios/profiles/profiles.service";
import type { DailyCap, DailyModel, ProfileDetail, ProfileScope } from "../../../patios/profiles/profiles.types";
import type { DailyRegistryLink } from "../../../patios/profiles/useDailyRegistryLinks";
import { useDailyServices } from "../../../patios/profiles/useDailyServices";
import { ApiError } from "../../../../services/api/client";
import { ActiveYardsNotice } from "../../authority-credentials/components/ActiveYardsNotice";
import { useActiveYards } from "../../authority-credentials/useActiveYards";
import { describeRegistryError, isAmbiguousFailure, RegistryConflict } from "../authority-units.errors";
import { createJurisdiction, recoverJurisdiction, updateJurisdiction } from "../authority-units.service";
import type { RegistryApiContext } from "../authority-units.types";
import { DEADLINES, defaultsToDraft, newRequirement, toJurisdictionDraft, validateJurisdiction, type DateRule, type JurisdictionDraft, type JurisdictionErrors } from "../jurisdiction-form";

const SCOPES: readonly ProfileScope[] = ["PUBLIC_AGREEMENT", "PRIVATE_CONTRACT"];
const MODELS: readonly DailyModel[] = ["ROLLING_24H", "CALENDAR", "DATE_BASED"];
const CAPS: readonly DailyCap[] = ["SIX_MONTHS", "THIRTY_DAYS_LEGACY", "UNLIMITED"];

// Três colunas na janela larga; cada uma pede 300 px, então no celular (até cerca de 640 px) elas empilham.
const columns: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: "var(--space-16)", alignItems: "start" };
const column: CSSProperties = { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "var(--space-10)", alignContent: "start", minWidth: 0 };
const pair: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-10)", alignItems: "end" };
const list: CSSProperties = { display: "grid", gridAutoRows: "max-content", gap: "var(--space-6)", maxHeight: 184, overflowY: "auto", border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-6)", padding: "var(--space-6) var(--space-10)" };
const line: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", minHeight: 32, fontSize: "var(--text-sm)" };
const grow: CSSProperties = { flex: 1, minWidth: 0 };

type Props = {
  readonly context: RegistryApiContext;
  /** Nulo = nova jurisdição. */
  readonly profile: ProfileDetail | null;
  readonly knownIds: readonly string[];
  readonly canReadYards: boolean;
  readonly yardNames: ReadonlyMap<string, string>;
  /** Onde a pessoa pode cadastrar o que falta para a diária. */
  readonly links?: readonly DailyRegistryLink[];
  readonly onClose: () => void;
  /** O reenvio achou um cadastro que a lista aberta ainda não mostra. */
  readonly onConflict: () => void;
  readonly onSaved: (saved: ProfileDetail) => void;
};

export function JurisdictionFormModal({ context, profile, knownIds, canReadYards, yardNames, links = [], onClose, onConflict, onSaved }: Props) {
  const source = useActiveYards(context, canReadYards);
  const [draft, setDraft] = useState<JurisdictionDraft>(() => toJurisdictionDraft(profile));
  const [requirement, setRequirement] = useState("");
  const [errors, setErrors] = useState<JurisdictionErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const known = useRef<ReadonlySet<string>>(new Set(knownIds));
  /** Tentativas que ficaram sem resposta: qualquer uma pode ter sido gravada. */
  const unanswered = useRef<JurisdictionDraft[]>([]);
  // Cadastro que a pessoa já viu no aviso. Mudar o formulário desfaz a decisão.
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const scopeAsked = useRef(0);
  // O serviço de diária: o escolhido ou o gravado, senão o único que serve.
  const daily = useDailyServices(context, draft.scope);
  const dailyServiceId = draft.dailyServiceCatalogId || (daily.suggestedDailyServiceId ?? "");
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [dailyRefused, setDailyRefused] = useState<string | undefined>(undefined);

  // Pátio já marcado que foi desativado segue na lista: a pessoa vê o que está gravado.
  const active = source.yards ?? [];
  const yards = [...draft.yardIds.filter((id) => !active.some((yard) => yard.id === id)).map((id) => ({ id, name: yardNames.get(id) ?? "Pátio já marcado" })), ...active];

  function change(patch: Partial<JurisdictionDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setAccepted(new Set());
    setErrors({});
    setDailyError(null);
    setDailyRefused(undefined);
  }

  // Na jurisdição nova, a natureza traz os prazos que o servidor recomenda para ela.
  async function changeScope(scope: ProfileScope) {
    change({ scope, dailyServiceCatalogId: profile?.dailyServiceCatalogId ?? "" });
    if (profile) return;
    const mine = ++scopeAsked.current;
    const defaults = await fetchJurisdictionDefaults(context, scope);
    if (mine === scopeAsked.current) change(defaultsToDraft(defaults));
  }

  function addRequirement() {
    if (!requirement.trim()) return;
    change({ requirements: [...draft.requirements, newRequirement(requirement, draft.requirements)] });
    setRequirement("");
  }

  async function save(draft: JurisdictionDraft): Promise<ProfileDetail> {
    if (profile) return updateJurisdiction(context, profile, draft);
    if (unanswered.current.length) {
      const recovered = await recoverJurisdiction(context, unanswered.current, new Set([...known.current, ...accepted]), draft);
      if (recovered) return recovered;
    }
    try {
      return await createJurisdiction(context, draft);
    } catch (cause) {
      if (isAmbiguousFailure(cause)) unanswered.current.push(draft);
      throw cause;
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current) return;
    const found = validateJurisdiction(draft);
    const problem = dailyServiceProblem(dailyServiceId, daily.options);
    setErrors(found);
    setDailyRefused(undefined);
    setDailyError(problem);
    if (problem || Object.keys(found).length) return;
    sending.current = true;
    setSaving(true);
    setServerError(null);
    try {
      onSaved(await save({ ...draft, dailyServiceCatalogId: dailyServiceId }));
    } catch (cause) {
      sending.current = false;
      if (cause instanceof RegistryConflict) {
        if (cause.canProceed) setAccepted((current) => new Set([...current, cause.existingId]));
        onConflict();
      }
      setSaving(false);
      const reason = cause instanceof ApiError ? cause.reason : undefined;
      if (dailyServiceRefusal(reason, null)) {
        // O que servia mudou enquanto a janela estava aberta: a lista é lida de novo.
        setDailyRefused(reason);
        daily.reload();
        return;
      }
      setServerError(describeRegistryError(cause, "Não tivemos resposta do servidor. O que você preencheu continua aqui: tente de novo."));
    }
  }

  const error = (text?: string) => (text ? <small className="form-error" role="alert">{text}</small> : null);

  return (
    <Modal open size="lg" title={profile ? `Editar ${profile.name}` : "Nova jurisdição"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="page-stack">
        {serverError ? (
          <div role="alert">
            <Alert title="Não foi possível salvar" tone="danger">
              {serverError}
            </Alert>
          </div>
        ) : null}
        <div style={columns}>
          <div style={column}>
            <div>
              <Input id="jur-name" label="Nome *" value={draft.name} maxLength={160} autoComplete="off" disabled={Boolean(profile)} aria-invalid={errors.name ? true : undefined} helper={profile ? "O nome não muda depois do cadastro." : undefined} onChange={(event) => change({ name: event.target.value })} />
              {error(errors.name)}
            </div>
            <Select id="jur-scope" label="Natureza *" value={draft.scope} onChange={(event) => void changeScope(event.target.value as ProfileScope)}>
              {SCOPES.map((scope) => <option key={scope} value={scope}>{getScopeLabel(scope)}</option>)}
            </Select>
            <Checkbox id="jur-all-yards" label="Vale para todos os pátios" checked={draft.appliesToAllYards} onChange={(event) => change({ appliesToAllYards: event.target.checked })} />
            {draft.appliesToAllYards ? null : (
              <div>
                <ActiveYardsNotice source={source} emptyDetail="Cadastre ou reative um pátio, ou marque “Vale para todos os pátios”." />
                {yards.length ? (
                  <div style={list} role="group" aria-label="Pátios em que vale">
                    {yards.map((yard) => (
                      <label key={yard.id} style={line}>
                        <input type="checkbox" checked={draft.yardIds.includes(yard.id)} onChange={() => change({ yardIds: draft.yardIds.includes(yard.id) ? draft.yardIds.filter((id) => id !== yard.id) : [...draft.yardIds, yard.id] })} />
                        <span>{yard.name}</span>
                      </label>
                    ))}
                  </div>
                ) : null}
                {error(errors.yards)}
              </div>
            )}
          </div>

          <div style={column}>
            <div style={pair}>
              {DEADLINES.map(({ key, label }) => (
                <div key={key}>
                  <Input id={`jur-${key}`} label={label} inputMode="numeric" maxLength={4} value={draft[key]} aria-invalid={errors[key] ? true : undefined} onChange={(event) => change({ [key]: event.target.value })} />
                  {error(errors[key])}
                </div>
              ))}
            </div>
            <Select id="jur-model" label="Como conta a diária" value={draft.dailyModel} onChange={(event) => change({ dailyModel: event.target.value as DailyModel, dateRule: "none" })}>
              {MODELS.map((model) => <option key={model} value={model}>{getDailyModelLabel(model)}</option>)}
            </Select>
            {draft.dailyModel === "DATE_BASED" ? (
              <Select id="jur-date-rule" label="Regra da diária por data" value={draft.dateRule} onChange={(event) => change({ dateRule: event.target.value as DateRule })}>
                <option value="none">Sem regra adicional</option>
                <option value="midnight">Virada da meia-noite</option>
                <option value="overnight">Pernoite</option>
              </Select>
            ) : null}
            <Select id="jur-cap" label="Teto de diárias" value={draft.dailyCap} onChange={(event) => change({ dailyCap: event.target.value as DailyCap })}>
              {CAPS.map((cap) => <option key={cap} value={cap}>{getDailyCapLabel(cap)}</option>)}
            </Select>
            <DailyServiceField
              id="jur-daily-service"
              daily={daily}
              value={dailyServiceId}
              stored={profile?.dailyServiceCatalogId ? { id: profile.dailyServiceCatalogId, name: profile.dailyServiceName } : null}
              error={dailyServiceRefusal(dailyRefused, daily.options) ?? dailyError}
              links={links}
              onChange={(id) => change({ dailyServiceCatalogId: id })}
            />
          </div>

          <div style={column}>
            <Checkbox label="Exigir os itens da entrada antes de ativar a custódia" checked={draft.entryCompositionRequired} onChange={(event) => change({ entryCompositionRequired: event.target.checked })} />
            <strong style={{ fontSize: "var(--text-sm)" }}>Documentos para liberar</strong>
            {draft.requirements.length ? (
              <div style={list} role="group" aria-label="Documentos para liberar">
                {draft.requirements.map((item, index) => (
                  <div key={item.code} style={line}>
                    <span style={grow}>{item.label}</span>
                    <label style={line}>
                      <input type="checkbox" aria-label={`${item.label}: obrigatório`} checked={item.required} onChange={(event) => change({ requirements: draft.requirements.map((other, position) => (position === index ? { ...other, required: event.target.checked } : other)) })} />
                      Obrigatório
                    </label>
                    <Button type="button" size="sm" variant="ghost" aria-label={`Tirar ${item.label}`} onClick={() => change({ requirements: draft.requirements.filter((_, position) => position !== index) })}>
                      <X size={14} aria-hidden />
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <Button type="button" size="sm" variant="secondary" style={{ whiteSpace: "normal", padding: "var(--space-4) var(--space-10)" }} onClick={() => change({ requirements: [...FEDERAL_RELEASE_REQUIREMENTS] })}>
                Usar os documentos da norma federal
              </Button>
            )}
            <div style={{ display: "flex", gap: "var(--space-8)", alignItems: "end" }}>
              <div style={grow}>
                <Input id="jur-requirement" label="Outro documento" value={requirement} maxLength={160} autoComplete="off" onChange={(event) => setRequirement(event.target.value)} />
              </div>
              <Button type="button" variant="secondary" aria-label="Incluir o documento" disabled={!requirement.trim()} onClick={addRequirement}>
                <Plus size={15} aria-hidden /> Incluir
              </Button>
            </div>
            <label className="ui-field">
              <span>Observações</span>
              <textarea id="jur-notes" className="ui-input" style={{ height: 64, padding: "var(--space-8)", resize: "none" }} maxLength={500} value={draft.notes} onChange={(event) => change({ notes: event.target.value })} />
            </label>
          </div>
        </div>
        <footer className="quitacao__rodape">
          <p className="quitacao__ajuda">Os campos com * são obrigatórios.</p>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : profile ? "Salvar alterações" : accepted.size ? "Cadastrar assim mesmo" : "Cadastrar jurisdição"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
