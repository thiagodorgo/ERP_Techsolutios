import { HelpCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Select } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { readAllPages } from "../../../services/api/read-all-pages";
import { createApplicabilityRule, listApplicabilityRules, updateApplicabilityRule } from "../checklist.service";
import type {
  ApplicabilityRole,
  ApplicabilityRule,
  ApplicabilityRuleInput,
  ApplicabilityRulePatch,
  ApplicabilityVehicleType,
  ChecklistApiContext,
  TenantChecklistStatus,
} from "../types";

// F21 — "em qual etapa, tipo de veículo e pátio este modelo vale" (aba Aplicabilidade do editor). O servidor é a
// autoridade: modelo publicado grava a regra na hora; modelo ainda não publicado guarda a regra nesta tela e ela
// segue junto da publicação (a rota de regra só aceita modelo publicado).

export const APPLICABILITY_ROLE_LABELS: Readonly<Record<ApplicabilityRole, string>> = {
  collection: "Coleta do guincho",
  delivery: "Entrega do guincho",
  generic: "Guincho, quando não houver coleta nem entrega",
  custody_yard: "Entrada no pátio",
  custody_exit: "Saída do pátio",
};

export const APPLICABILITY_VEHICLE_LABELS: Readonly<Record<ApplicabilityVehicleType, string>> = {
  CAR: "Carro",
  MOTORCYCLE: "Moto",
  TRUCK: "Caminhão",
  TRAILER: "Reboque",
};

export const APPLICABILITY_MISSING_MESSAGE =
  "Este checklist ainda não vale para nenhuma vistoria. Abra a aba Onde vale e adicione ao menos uma regra.";

/** O mesmo aviso, para quem já está na aba das regras. */
export const APPLICABILITY_MISSING_HERE_MESSAGE =
  "Este checklist ainda não vale para nenhuma vistoria. Adicione ao menos uma regra abaixo.";

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  applicability_incomplete:
    "Falta dizer onde este checklist vale. Na aba Onde vale, deixe ao menos uma regra ativa, com a etapa e, para o pátio, o tipo de veículo.",
  applicability_bucket_conflict:
    "Outro checklist já atende essa mesma etapa, tipo de veículo e pátio. Desative a regra do outro checklist ou escolha outra combinação.",
  applicability_organization_scope_required: "Seu acesso não alcança todos os pátios. Escolha um pátio seu.",
  yard_not_found: "Esse pátio não está no seu acesso. Escolha outro.",
  template_not_published: "Publique o checklist antes de ativar a regra.",
  applicability_rule_not_found: "Essa regra não está mais disponível. Recarregue as regras.",
  template_name_exists: "Já existe um checklist ativo com este nome. Mude o nome e tente de novo.",
};

/** Motivo em português para as recusas de regra; `null` = a recusa é de outro assunto. */
export function applicabilityErrorMessage(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  return (error.reason && ERROR_MESSAGES[error.reason]) || null;
}

export function isCustodyRole(role: string): boolean {
  return role === "custody_yard" || role === "custody_exit";
}

export type RuleForm = { readonly role: string; readonly vehicle: string; readonly yardId: string };

export const EMPTY_RULE_FORM: RuleForm = { role: "", vehicle: "", yardId: "" };

/** O que falta no formulário da regra; `null` = pode enviar. */
export function ruleFormError(form: RuleForm): string | null {
  if (!form.role) return "Escolha a etapa da vistoria.";
  if (isCustodyRole(form.role) && !form.vehicle) return "Para a vistoria de pátio, escolha o tipo de veículo.";
  return null;
}

export function ruleInput(form: RuleForm): ApplicabilityRuleInput {
  return {
    role: form.role as ApplicabilityRole,
    ...(form.vehicle ? { vehicleInspectionType: form.vehicle as ApplicabilityVehicleType } : {}),
    ...(form.yardId ? { yardId: form.yardId } : {}),
  };
}

function sameTarget(a: ApplicabilityRuleInput, b: { role: string; vehicleInspectionType?: string | null; yardId?: string | null }): boolean {
  return a.role === b.role && (a.vehicleInspectionType ?? null) === (b.vehicleInspectionType ?? null) && (a.yardId ?? null) === (b.yardId ?? null);
}

/** Junta a regra às que esperam a publicação; a repetida (ou já ativa no modelo) não entra duas vezes. */
export function addPendingRule(
  pending: readonly ApplicabilityRuleInput[],
  rules: readonly ApplicabilityRule[],
  rule: ApplicabilityRuleInput,
): readonly ApplicabilityRuleInput[] {
  if (pending.some((item) => sameTarget(item, rule)) || rules.some((item) => item.isActive && sameTarget(rule, item))) return pending;
  return [...pending, rule];
}

export type ApplicabilityLoad = "loading" | "ready" | "error" | "forbidden";

export type ApplicabilityState = {
  readonly status: ApplicabilityLoad;
  /** Só as regras DESTE modelo. */
  readonly rules: readonly ApplicabilityRule[];
  readonly pending: readonly ApplicabilityRuleInput[];
  readonly yards: readonly { readonly id: string; readonly name: string }[];
  readonly yardsFailed: boolean;
};

/** Sem regra ativa nem regra esperando a publicação — só afirma depois de ler. */
export function lacksApplicability(state: Pick<ApplicabilityState, "status" | "rules" | "pending">): boolean {
  return state.status === "ready" && state.pending.length === 0 && !state.rules.some((rule) => rule.isActive);
}

export function useApplicabilityRules(
  context: ChecklistApiContext | null,
  templateId: string | undefined,
  initial?: Partial<ApplicabilityState>,
) {
  const [state, setState] = useState<ApplicabilityState>({
    status: initial?.status ?? (initial?.rules ? "ready" : "loading"),
    rules: initial?.rules ?? [],
    pending: initial?.pending ?? [],
    yards: initial?.yards ?? [],
    yardsFailed: initial?.yardsFailed ?? false,
  });

  const reload = useCallback(async () => {
    if (!context || !templateId) return;
    try {
      const all = await listApplicabilityRules(context);
      setState((current) => ({ ...current, status: "ready", rules: all.filter((rule) => rule.templateId === templateId) }));
    } catch (error) {
      const status = error instanceof ApiError && error.status === 403 ? "forbidden" : "error";
      setState((current) => ({ ...current, status }));
    }
  }, [context, templateId]);

  useEffect(() => {
    // Trocar de organização ou de modelo não carrega regra de um para o outro.
    setState({ status: "loading", rules: [], pending: [], yards: [], yardsFailed: false });
    if (!context || !templateId) return;
    let active = true;
    void reload();
    void readAllPages((page) => listYardsFromApi(context, page)).then((data) => {
      if (!active) return;
      setState((current) => ({
        ...current,
        yards: data.items.map((yard) => ({ id: yard.id, name: yard.name })),
        yardsFailed: data.source === "fallback",
      }));
    });
    return () => {
      active = false;
    };
  }, [context, templateId, reload]);

  /** Modelo publicado grava já; nos demais a regra espera a publicação. Erro sobe para a tela dizer o motivo. */
  async function add(rule: ApplicabilityRuleInput, published: boolean): Promise<void> {
    if (!context || !templateId) return;
    if (published) {
      await createApplicabilityRule(context, templateId, rule);
      await reload();
      return;
    }
    setState((current) => ({ ...current, pending: addPendingRule(current.pending, current.rules, rule) }));
  }

  async function change(ruleId: string, patch: ApplicabilityRulePatch): Promise<void> {
    if (!context) return;
    await updateApplicabilityRule(context, ruleId, patch);
    await reload();
  }

  function removePending(index: number) {
    setState((current) => ({ ...current, pending: current.pending.filter((_, position) => position !== index) }));
  }

  /** Depois de publicar, as regras pendentes viraram regras do servidor. */
  async function published(): Promise<void> {
    setState((current) => ({ ...current, pending: [] }));
    await reload();
  }

  return { ...state, add, change, removePending, published, reload };
}

export type ApplicabilitySectionProps = ApplicabilityState & {
  readonly templateStatus: TenantChecklistStatus;
  readonly canCreate: boolean;
  readonly canUpdate: boolean;
  readonly canPublish: boolean;
  readonly onAdd: (rule: ApplicabilityRuleInput) => Promise<void>;
  readonly onChange: (ruleId: string, patch: ApplicabilityRulePatch) => Promise<void>;
  readonly onRemovePending: (index: number) => void;
  readonly onReload: () => void;
};

export function ApplicabilitySection(props: ApplicabilitySectionProps) {
  const { status, rules, pending, yards, templateStatus } = props;
  const published = templateStatus === "published";
  // Publicado: quem cria regra. Ainda não publicado: a regra só sai daqui publicando.
  const canAdd = published ? props.canCreate : props.canPublish && templateStatus === "draft";
  const canEdit = props.canUpdate;

  const [form, setForm] = useState<RuleForm>(EMPTY_RULE_FORM);
  const [editing, setEditing] = useState<{ readonly id: string; readonly form: RuleForm } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const yardName = (yardId: string | null | undefined) =>
    yardId ? (yards.find((yard) => yard.id === yardId)?.name ?? "Pátio específico") : "Todos os pátios";

  async function run(action: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      return true;
    } catch (error) {
      setMessage(applicabilityErrorMessage(error) ?? "Não foi possível gravar a regra. Tente de novo.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleAdd() {
    const missing = ruleFormError(form);
    if (missing) {
      setMessage(missing);
      return;
    }
    if (await run(() => props.onAdd(ruleInput(form)))) setForm(EMPTY_RULE_FORM);
  }

  async function handleSaveEdit() {
    if (!editing) return;
    const missing = ruleFormError(editing.form);
    if (missing) {
      setMessage(missing);
      return;
    }
    const patch: ApplicabilityRulePatch = {
      role: editing.form.role as ApplicabilityRole,
      vehicleInspectionType: (editing.form.vehicle || null) as ApplicabilityVehicleType | null,
      yardId: editing.form.yardId || null,
    };
    if (await run(() => props.onChange(editing.id, patch))) setEditing(null);
  }

  function fields(value: RuleForm, onValue: (next: RuleForm) => void) {
    return (
      <>
        <Select label="Etapa da vistoria" value={value.role} onChange={(event) => onValue({ ...value, role: event.target.value })}>
          <option value="">Escolha a etapa</option>
          {Object.entries(APPLICABILITY_ROLE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
        <Select label="Tipo de veículo" value={value.vehicle} onChange={(event) => onValue({ ...value, vehicle: event.target.value })}>
          <option value="">{isCustodyRole(value.role) ? "Escolha o tipo" : "Qualquer tipo"}</option>
          {Object.entries(APPLICABILITY_VEHICLE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </Select>
        <Select label="Pátio" value={value.yardId} onChange={(event) => onValue({ ...value, yardId: event.target.value })}>
          <option value="">Todos os pátios</option>
          {yards.map((yard) => (
            <option key={yard.id} value={yard.id}>{yard.name}</option>
          ))}
        </Select>
      </>
    );
  }

  function boxes(rule: { role: ApplicabilityRole; vehicleInspectionType?: string | null; yardId?: string | null }) {
    const values = [
      ["Etapa da vistoria", APPLICABILITY_ROLE_LABELS[rule.role]],
      [
        "Tipo de veículo",
        rule.vehicleInspectionType ? APPLICABILITY_VEHICLE_LABELS[rule.vehicleInspectionType as ApplicabilityVehicleType] : "Qualquer tipo",
      ],
      ["Pátio", yardName(rule.yardId)],
    ];
    return values.map(([label, value]) => (
      <div key={label}>
        <span className="ckb-ed-rule-label">{label}</span>
        <div className="ckb-ed-rule-value">{value}</div>
      </div>
    ));
  }

  return (
    <div data-secao="aplicabilidade-vistoria-tipo">
      <div className="ckb-ed-info">
        <div className="ckb-ed-info-tile" aria-hidden="true">
          <HelpCircle size={16} />
        </div>
        <div>
          <div className="ckb-ed-info-title">Onde este checklist vale</div>
          <div className="ckb-ed-info-sub">
            Diga a etapa da vistoria, o tipo de veículo e o pátio. Sem ao menos uma regra ativa, o checklist não pode ser
            publicado.
          </div>
        </div>
      </div>

      <div className="ckb-ed-card">
        <div className="ckb-ed-card-head">
          <div>
            <div className="ckb-ed-card-title">Regras de aplicação</div>
            <div className="ckb-ed-card-sub">A regra de um pátio vale mais que a de todos os pátios</div>
          </div>
        </div>

        {status === "loading" ? <div className="ckb-ed-rule-note" role="status">Carregando as regras…</div> : null}
        {status === "forbidden" ? (
          <div className="ckb-ed-rule-note" role="alert">Seu perfil não pode ver as regras deste checklist.</div>
        ) : null}
        {status === "error" ? (
          <div className="ckb-ed-rule-note" role="alert">
            Não foi possível carregar as regras. Verifique a conexão.
            <button type="button" className="ckb-ed-btn ckb-ed-btn--rule" onClick={props.onReload}>Tentar de novo</button>
          </div>
        ) : null}

        {status === "ready" ? (
          <>
            {rules.length === 0 && pending.length === 0 ? (
              <div className="ckb-ed-rule-note">Nenhuma regra ainda. Este checklist não é usado em nenhuma vistoria.</div>
            ) : null}

            {rules.map((rule) =>
              editing?.id === rule.id ? (
                <div key={rule.id} className="ckb-ed-rule ckb-ed-rule--applic">
                  {fields(editing.form, (next) => setEditing({ id: rule.id, form: next }))}
                  <div className="ckb-ed-rule-actions">
                    <button type="button" className="ckb-ed-btn ckb-ed-btn--rule" disabled={busy} onClick={() => void handleSaveEdit()}>
                      Salvar regra
                    </button>
                    <button type="button" className="ckb-ed-btn ckb-ed-btn--rule" disabled={busy} onClick={() => setEditing(null)}>
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                <div key={rule.id} className="ckb-ed-rule ckb-ed-rule--applic">
                  {boxes(rule)}
                  <div className="ckb-ed-rule-actions">
                    {rule.isActive ? null : <span className="ckb-pill ckb-pill--pending">Desativada</span>}
                    {rule.serviceType || rule.serviceCatalogId || rule.customerId ? (
                      <span className="ckb-pill ckb-pill--inuse" title="Vale só para um serviço ou cliente específico">
                        Serviço ou cliente
                      </span>
                    ) : null}
                    {canEdit && rule.isActive ? (
                      <button
                        type="button"
                        className="ckb-ed-btn ckb-ed-btn--rule"
                        disabled={busy}
                        onClick={() => {
                          setMessage(null);
                          setEditing({
                            id: rule.id,
                            form: { role: rule.role, vehicle: rule.vehicleInspectionType ?? "", yardId: rule.yardId ?? "" },
                          });
                        }}
                      >
                        Editar
                      </button>
                    ) : null}
                    {canEdit && (rule.isActive || published) ? (
                      <button
                        type="button"
                        className="ckb-ed-btn ckb-ed-btn--rule"
                        disabled={busy}
                        onClick={() => void run(() => props.onChange(rule.id, { isActive: !rule.isActive }))}
                      >
                        {rule.isActive ? "Desativar" : "Reativar"}
                      </button>
                    ) : null}
                  </div>
                </div>
              ),
            )}

            {pending.map((rule, index) => (
              <div key={`${rule.role}-${rule.vehicleInspectionType ?? ""}-${rule.yardId ?? ""}`} className="ckb-ed-rule ckb-ed-rule--applic">
                {boxes(rule)}
                <div className="ckb-ed-rule-actions">
                  <span className="ckb-pill ckb-pill--pending">Grava ao publicar</span>
                  <button type="button" className="ckb-ed-btn ckb-ed-btn--rule" onClick={() => props.onRemovePending(index)}>
                    Remover
                  </button>
                </div>
              </div>
            ))}

            {canAdd ? (
              <div className="ckb-ed-rule ckb-ed-rule--applic">
                {fields(form, setForm)}
                <div className="ckb-ed-rule-actions">
                  <button type="button" className="ckb-ed-btn ckb-ed-btn--rule" disabled={busy} onClick={() => void handleAdd()}>
                    Adicionar regra
                  </button>
                </div>
              </div>
            ) : null}
            {props.yardsFailed ? (
              <div className="ckb-ed-rule-note">Não foi possível consultar os pátios agora. A regra pode valer para todos.</div>
            ) : null}
            {pending.length > 0 ? (
              <div className="ckb-ed-rule-note">As regras marcadas são gravadas quando você publicar. Se sair antes, elas se perdem.</div>
            ) : null}
          </>
        ) : null}

        {message ? <div className="ckb-ed-rule-note ckb-ed-rule-note--erro" role="alert">{message}</div> : null}
      </div>
    </div>
  );
}
