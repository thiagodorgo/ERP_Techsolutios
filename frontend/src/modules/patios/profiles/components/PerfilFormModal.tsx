import { Plus, Trash2 } from "lucide-react";
import type { CSSProperties, FormEvent } from "react";
import { useState } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { useUserYardOptions } from "../../../users/useUserYardOptions";
import { dailyServiceProblem, dailyServiceRefusal } from "../daily-service";
import { validateProfileName } from "../profiles.adapter";
import { createProfile, FEDERAL_RELEASE_REQUIREMENTS, fetchJurisdictionDefaults, resolveLocalDefaults, updateProfile } from "../profiles.service";
import type {
  DailyCap,
  DailyModel,
  ProfileCreatePayload,
  ProfileDetail,
  ProfileScope,
  ProfileUpdatePayload,
  ProfilesApiContext,
  ReleaseRequirement,
} from "../profiles.types";
import type { DailyRegistryLink } from "../useDailyRegistryLinks";
import { useDailyServices } from "../useDailyServices";
import { DailyServiceField } from "./DailyServiceField";

const SCOPE_OPTIONS: readonly { value: ProfileScope; label: string }[] = [
  { value: "PUBLIC_AGREEMENT", label: "Convênio público" },
  { value: "PRIVATE_CONTRACT", label: "Contrato privado" },
];

const DAILY_MODEL_OPTIONS: readonly { value: DailyModel; label: string }[] = [
  { value: "ROLLING_24H", label: "24 horas corridas" },
  { value: "CALENDAR", label: "Dia-calendário" },
  { value: "DATE_BASED", label: "Por data" },
];

const DAILY_CAP_OPTIONS: readonly { value: DailyCap; label: string }[] = [
  { value: "SIX_MONTHS", label: "180 diárias (art. 271 §10)" },
  { value: "THIRTY_DAYS_LEGACY", label: "30 diárias (Tema 124)" },
  { value: "UNLIMITED", label: "180 diárias (contrato particular)" },
];

const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "var(--space-12)", alignItems: "start" };
const fullWidth: CSSProperties = { gridColumn: "1 / -1" };
// O rodapé fica pregado no pé da janela: o botão de salvar aparece sem rolar.
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)", position: "sticky", bottom: 0, background: "var(--surface-panel)", padding: "var(--space-8) 0", zIndex: 1 };
const fieldsetStyle: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-6)", padding: "var(--space-8) var(--space-12)", margin: "var(--space-12) 0 0", minWidth: 0 };
const yardListStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", columnGap: "var(--space-12)", maxHeight: 176, overflowY: "auto" };
const yardOptionStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", minHeight: 44, fontSize: "var(--text-sm)" };
const SCOPE_REQUIRED = "Marque ao menos um pátio ou “Vale para todos os pátios”.";
const YARD_REFUSALS: Readonly<Record<string, string>> = {
  jurisdiction_scope_required: SCOPE_REQUIRED,
  invalid_yard_reference: "Um pátio escolhido não existe mais nesta organização. Reabra a janela e escolha de novo.",
};
const SAVE_REFUSALS: Readonly<Record<string, string>> = {
  org_scope_forbidden: "Só quem tem acesso à organização inteira cria ou altera convênios.",
  scope_reader_unavailable: "Não foi possível conferir o seu acesso agora. Tente de novo.",
};
const reqRowStyle: CSSProperties = { display: "grid", gridTemplateColumns: "minmax(0, 1fr) 140px auto auto", gap: 8, alignItems: "center", marginBottom: 8 };
const sectionTitleStyle: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 800, color: "var(--text-strong)", margin: "var(--space-16) 0 var(--space-8)" };

export function PerfilFormModal({
  profile,
  context,
  links = [],
  onClose,
  onSaved,
}: {
  readonly profile: ProfileDetail | null;
  readonly context: ProfilesApiContext;
  /** Onde a pessoa pode cadastrar o que falta para a diária. */
  readonly links?: readonly DailyRegistryLink[];
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const isEdit = Boolean(profile);
  const initialScope: ProfileScope = profile?.scope ?? "PUBLIC_AGREEMENT";
  const initialDefaults = resolveLocalDefaults(initialScope);

  const [name, setName] = useState(profile?.name ?? "");
  const [scope, setScope] = useState<ProfileScope>(initialScope);
  const [ownerNotifDays, setOwnerNotifDays] = useState(String(profile?.ownerNotifDays ?? initialDefaults.ownerNotifDays));
  const [noticeEdictDay, setNoticeEdictDay] = useState(String(profile?.noticeEdictDay ?? initialDefaults.noticeEdictDay));
  const [auctionEligibleDay, setAuctionEligibleDay] = useState(String(profile?.auctionEligibleDay ?? initialDefaults.auctionEligibleDay));
  const [auctionEdictBusinessDays, setAuctionEdictBusinessDays] = useState(String(profile?.auctionEdictBusinessDays ?? initialDefaults.auctionEdictBusinessDays));
  const [dailyModel, setDailyModel] = useState<DailyModel>(profile?.dailyModel ?? initialDefaults.dailyModel);
  const [dailyDateRule, setDailyDateRule] = useState<"none" | "midnight" | "overnight">(
    profile?.dailyDateMidnightRule ? "midnight" : profile?.dailyDateOvernightRule ? "overnight" : "none",
  );
  const [dailyCap, setDailyCap] = useState<DailyCap>(profile?.dailyCap ?? initialDefaults.dailyCap);
  const [entryCompositionRequired, setEntryCompositionRequired] = useState(profile?.entryCompositionRequired === true); // M03-03e-b P6
  const [requirements, setRequirements] = useState<ReleaseRequirement[]>(profile?.releaseRequirements ?? []);
  const [notes, setNotes] = useState(profile?.notes ?? "");
  const [active, setActive] = useState(profile?.active ?? true);
  const [nameError, setNameError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  // Nada vem marcado ao criar; o registro existente abre com o que está gravado.
  const [allYards, setAllYards] = useState(profile?.appliesToAllYards === true);
  const [yardIds, setYardIds] = useState<readonly string[]>(profile?.yardIds ?? []);
  const [yardsError, setYardsError] = useState<string | null>(null);
  const [yardSearch, setYardSearch] = useState("");
  const yardOptions = useUserYardOptions(context);
  const search = yardSearch.trim().toLowerCase();
  const visibleYards = search ? yardOptions.yards.filter((yard) => yard.name.toLowerCase().includes(search)) : yardOptions.yards;
  const [saving, setSaving] = useState(false);
  // O serviço de diária: o que a pessoa escolheu, senão o gravado, senão o único que serve.
  const daily = useDailyServices(context, scope);
  const { suggestedDailyServiceId } = daily;
  const suggested = suggestedDailyServiceId ?? "";
  const [pickedDailyService, setPickedDailyService] = useState<string | null>(null);
  const storedDailyService = profile?.dailyServiceCatalogId ?? null;
  const dailyServiceId = pickedDailyService ?? storedDailyService ?? suggested;
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [dailyRefused, setDailyRefused] = useState<string | undefined>(undefined);

  // Ao escolher o Escopo num perfil NOVO, consome GET /jurisdiction-defaults?scope= e pré-preenche prazos/modelo/teto.
  async function handleScopeChange(next: ProfileScope) {
    setScope(next);
    setPickedDailyService(null);
    setDailyError(null);
    setDailyRefused(undefined);
    if (isEdit) return;
    const defaults = await fetchJurisdictionDefaults(context, next);
    setOwnerNotifDays(String(defaults.ownerNotifDays));
    setNoticeEdictDay(String(defaults.noticeEdictDay));
    setAuctionEligibleDay(String(defaults.auctionEligibleDay));
    setAuctionEdictBusinessDays(String(defaults.auctionEdictBusinessDays));
    setDailyModel(defaults.dailyModel);
    setDailyDateRule("none");
    setDailyCap(defaults.dailyCap);
  }

  function updateRequirement(index: number, patch: Partial<ReleaseRequirement>) {
    setRequirements((current) => current.map((requirement, position) => (position === index ? { ...requirement, ...patch } : requirement)));
  }

  function toInt(value: string): number | undefined {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  }

  function cleanRequirements(): ReleaseRequirement[] {
    return requirements
      .map((requirement) => ({ code: requirement.code.trim(), label: requirement.label.trim(), required: requirement.required }))
      .filter((requirement) => requirement.code && requirement.label);
  }

  function toggleYard(yardId: string) {
    setYardsError(null);
    setYardIds((current) => (current.includes(yardId) ? current.filter((id) => id !== yardId) : [...current, yardId]));
  }

  /** Na edição só vai o que a pessoa mudou; as duas regras por data são julgadas em conjunto pelo servidor. */
  function changesOf(current: ProfileDetail, fields: ProfileUpdatePayload): ProfileUpdatePayload {
    const before: ProfileUpdatePayload = {
      scope: current.scope,
      ownerNotifDays: current.ownerNotifDays,
      noticeEdictDay: current.noticeEdictDay,
      auctionEligibleDay: current.auctionEligibleDay,
      auctionEdictBusinessDays: current.auctionEdictBusinessDays,
      dailyModel: current.dailyModel,
      dailyDateMidnightRule: current.dailyDateMidnightRule === true,
      dailyDateOvernightRule: current.dailyDateOvernightRule === true,
      dailyCap: current.dailyCap,
      entryCompositionRequired: current.entryCompositionRequired === true,
      releaseRequirements: current.releaseRequirements,
      notes: current.notes ?? "",
      active: current.active,
      dailyServiceCatalogId: storedDailyService ?? undefined,
    };
    const changed = Object.fromEntries(
      Object.entries(fields).filter(([key, value]) => value !== undefined && JSON.stringify(value) !== JSON.stringify(before[key as keyof ProfileUpdatePayload])),
    ) as ProfileUpdatePayload;
    const rules = "dailyModel" in changed || "dailyDateMidnightRule" in changed || "dailyDateOvernightRule" in changed;
    const { dailyModel: model, dailyDateMidnightRule, dailyDateOvernightRule } = fields;
    return rules ? { ...changed, dailyModel: model, dailyDateMidnightRule, dailyDateOvernightRule } : changed;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);

    const error = validateProfileName(name);
    if (!isEdit && error) {
      setNameError(error);
      return;
    }
    setNameError(null);

    if (!allYards && yardIds.length === 0) {
      setYardsError(SCOPE_REQUIRED);
      return;
    }
    setYardsError(null);
    const application = { appliesToAllYards: allYards, yardIds: allYards ? [] : [...yardIds] };
    // Na edição, a aplicação só vai quando a pessoa a mudou.
    const applicationChanged =
      !profile || allYards !== profile.appliesToAllYards || (!allYards && [...yardIds].sort().join() !== [...profile.yardIds].sort().join());

    const shared = {
      scope,
      ownerNotifDays: toInt(ownerNotifDays),
      noticeEdictDay: toInt(noticeEdictDay),
      auctionEligibleDay: toInt(auctionEligibleDay),
      auctionEdictBusinessDays: toInt(auctionEdictBusinessDays),
      dailyModel,
      dailyDateMidnightRule: dailyModel === "DATE_BASED" && dailyDateRule === "midnight",
      dailyDateOvernightRule: dailyModel === "DATE_BASED" && dailyDateRule === "overnight",
      dailyCap,
      entryCompositionRequired,
      releaseRequirements: cleanRequirements(),
      ...(dailyServiceId ? { dailyServiceCatalogId: dailyServiceId } : {}),
    };
    // Nome é chave natural IMUTÁVEL — fica FORA do payload de edição (lição veto B2).
    const changes = profile ? { ...changesOf(profile, { ...shared, notes: notes.trim(), active }), ...(applicationChanged ? application : {}) } : null;
    // Só desativar sempre passa, mesmo sem serviço.
    const onlyDeactivating = changes !== null && Object.keys(changes).join() === "active" && !active;
    const problem = onlyDeactivating ? null : dailyServiceProblem(dailyServiceId, daily.options);
    setDailyRefused(undefined);
    setDailyError(problem);
    if (problem) return;

    setSaving(true);
    try {

      if (isEdit && profile) {
        await updateProfile(context, profile.id, changes && Object.keys(changes).length ? changes : { active });
      } else {
        const payload: ProfileCreatePayload = { name: name.trim(), ...shared, notes: notes.trim() || undefined, ...application };
        await createProfile(context, payload);
      }
      onSaved();
    } catch (err) {
      const reason = err instanceof ApiError ? (err.reason ?? "") : "";
      if (YARD_REFUSALS[reason]) {
        setYardsError(YARD_REFUSALS[reason]);
      } else if (dailyServiceRefusal(reason, null)) {
        // O que servia mudou enquanto a janela estava aberta: a lista é lida de novo.
        setDailyRefused(reason);
        daily.reload();
      } else if (SAVE_REFUSALS[reason]) {
        setServerError(SAVE_REFUSALS[reason]);
      } else if (err instanceof ApiError && err.status === 409) {
        setServerError("Já existe um perfil normativo com este nome nesta organização. Informe outro nome.");
      } else {
        setServerError(err instanceof Error ? err.message : "Não foi possível salvar o perfil normativo.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={isEdit ? "Editar perfil normativo" : "Novo perfil normativo"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {serverError ? (
          <Alert title="Não foi possível salvar" tone="danger">
            {serverError}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <div style={fullWidth}>
            <Input
              id="perfil-field-name"
              label="Nome *"
              value={name}
              maxLength={160}
              autoComplete="off"
              disabled={isEdit}
              helper={isEdit ? "Fixo após a criação — o nome identifica o perfil na organização." : "Ex.: Convênio Estadual · Contrato Pátio Norte"}
              aria-invalid={nameError ? true : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            {nameError ? <small className="form-error">{nameError}</small> : null}
          </div>

          <Select id="perfil-field-scope" label="Escopo" value={scope} onChange={(event) => void handleScopeChange(event.target.value as ProfileScope)}>
            {SCOPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>

          <Select id="perfil-field-daily-model" label="Modelo de diária" value={dailyModel} onChange={(event) => { setDailyModel(event.target.value as DailyModel); if (event.target.value !== "DATE_BASED") setDailyDateRule("none"); }}>
            {DAILY_MODEL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>

          {dailyModel === "DATE_BASED" ? <Select id="perfil-field-daily-date-rule" label="Regra da diária por data" value={dailyDateRule} onChange={(event) => setDailyDateRule(event.target.value as "none" | "midnight" | "overnight")}>
            <option value="none">Sem regra adicional</option>
            <option value="midnight">Virada da meia-noite</option>
            <option value="overnight">Pernoite</option>
          </Select> : null}

          <Select id="perfil-field-daily-cap" label="Teto de estada" value={dailyCap} onChange={(event) => setDailyCap(event.target.value as DailyCap)}>
            {DAILY_CAP_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>

          <DailyServiceField
            id="perfil-field-daily-service"
            daily={daily}
            value={dailyServiceId}
            stored={storedDailyService ? { id: storedDailyService, name: profile?.dailyServiceName ?? null } : null}
            error={dailyServiceRefusal(dailyRefused, daily.options) ?? dailyError}
            links={links}
            onChange={(id) => { setPickedDailyService(id); setDailyError(null); setDailyRefused(undefined); }}
          />
        </div>

        <fieldset style={fieldsetStyle} aria-invalid={yardsError ? true : undefined} aria-describedby={yardsError ? "perfil-yards-error" : undefined}>
          <legend style={sectionTitleStyle}>A que pátios se aplica *</legend>
          <label style={yardOptionStyle}>
            <input id="perfil-field-all-yards" type="checkbox" checked={allYards} onChange={(event) => { setYardsError(null); setAllYards(event.target.checked); }} />
            <span>Vale para todos os pátios</span>
          </label>
          {yardOptions.yards.length > 8 ? (
            <Input id="perfil-field-yard-search" label="Buscar pátio" placeholder="Digite para filtrar" value={yardSearch} disabled={allYards} onChange={(event) => setYardSearch(event.target.value)} />
          ) : null}
          <div style={yardListStyle} role="group" aria-label="Pátios">
            {visibleYards.map((yard) => (
              <label key={yard.id} style={yardOptionStyle}>
                <input id={`perfil-field-yard-${yard.id}`} type="checkbox" checked={yardIds.includes(yard.id)} disabled={allYards} onChange={() => toggleYard(yard.id)} />
                <span>{yard.name}</span>
              </label>
            ))}
          </div>
          {yardOptions.loading ? <small role="status">Carregando pátios…</small> : null}
          {yardOptions.error ? (
            <div style={yardOptionStyle}>
              <small className="form-error">{yardOptions.error}</small>
              <Button type="button" size="sm" variant="secondary" onClick={yardOptions.retry}>Tentar novamente</Button>
            </div>
          ) : null}
          {!yardOptions.loading && !yardOptions.error && visibleYards.length === 0 ? <small>{search ? "Nenhum pátio encontrado." : "Nenhum pátio cadastrado."}</small> : null}
          {yardsError ? <small id="perfil-yards-error" className="form-error" role="alert">{yardsError}</small> : null}
        </fieldset>

        <p style={sectionTitleStyle}>Prazos legais (dias)</p>
        <div style={gridStyle}>
          <NumberField id="perfil-field-owner-notif" label="Notificação ao proprietário" value={ownerNotifDays} onChange={setOwnerNotifDays} helper="Res. 1025 art. 15" />
          <NumberField id="perfil-field-notice-edict" label="Edital complementar" value={noticeEdictDay} onChange={setNoticeEdictDay} helper="Res. 1025 art. 26" />
          <NumberField id="perfil-field-auction-eligible" label="Elegível a leilão" value={auctionEligibleDay} onChange={setAuctionEligibleDay} helper="CTB art. 328 / Res. 1025 art. 25" />
          <NumberField id="perfil-field-auction-edict" label="Edital do leilão (dias úteis)" value={auctionEdictBusinessDays} onChange={setAuctionEdictBusinessDays} helper="Lei 14.133/2021" />
        </div>

        <p style={sectionTitleStyle}>Exigências de liberação</p>
        <div style={{ marginBottom: "var(--space-12)" }}>
          <Checkbox
            label="Exigir os itens da entrada antes de ativar a custódia"
            checked={entryCompositionRequired}
            onChange={(event) => setEntryCompositionRequired(event.target.checked)}
          />
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          <Button type="button" size="sm" variant="secondary" onClick={() => setRequirements([...FEDERAL_RELEASE_REQUIREMENTS])}>
            Usar baseline federal
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setRequirements((current) => [...current, { code: "", label: "", required: true }])}>
            <Plus size={13} aria-hidden /> Adicionar exigência
          </Button>
        </div>
        {requirements.length === 0 ? (
          <p style={{ color: "var(--text-secondary)", fontSize: "var(--text-sm)", margin: "0 0 var(--space-8)" }}>
            Nenhuma exigência definida. Os documentos variam por órgão — use o baseline federal ou adicione as suas.
          </p>
        ) : (
          requirements.map((requirement, index) => (
            <div key={index} style={reqRowStyle}>
              <input
                className="ui-input"
                aria-label={`Descrição da exigência ${index + 1}`}
                placeholder="Descrição (ex.: Comprovante de propriedade)"
                value={requirement.label}
                maxLength={160}
                onChange={(event) => updateRequirement(index, { label: event.target.value })}
              />
              <input
                className="ui-input"
                aria-label={`Código da exigência ${index + 1}`}
                placeholder="CÓDIGO"
                value={requirement.code}
                maxLength={60}
                onChange={(event) => updateRequirement(index, { code: event.target.value.toUpperCase() })}
              />
              <Checkbox label="Obrigatória" checked={requirement.required} onChange={(event) => updateRequirement(index, { required: event.target.checked })} />
              <Button type="button" size="sm" variant="ghost" aria-label={`Remover a exigência ${index + 1}`} onClick={() => setRequirements((current) => current.filter((_, position) => position !== index))}>
                <Trash2 size={13} aria-hidden />
              </Button>
            </div>
          ))
        )}

        <label className="ui-field" style={{ ...fullWidth, marginTop: "var(--space-12)" }}>
          <span>Observações</span>
          <textarea
            id="perfil-field-notes"
            className="ui-input"
            style={{ minHeight: 72, padding: "var(--space-10)", resize: "vertical" }}
            rows={2}
            value={notes}
            maxLength={500}
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>

        {isEdit ? (
          <div style={{ marginTop: "var(--space-12)" }}>
            <Checkbox label="Perfil ativo" checked={active} onChange={(event) => setActive(event.target.checked)} />
          </div>
        ) : null}

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Salvando…" : isEdit ? "Salvar alterações" : "Criar perfil"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
  helper,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly helper?: string;
}) {
  return (
    <Input id={id} label={label} value={value} inputMode="numeric" maxLength={4} helper={helper} onChange={(event) => onChange(event.target.value)} />
  );
}
