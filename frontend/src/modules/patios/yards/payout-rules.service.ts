import { ApiError, apiRequest } from "../../../services/api/client";
import type {
  PayoutAccountConfirmPayload,
  PayoutRecipient,
  PayoutRecipientCreatePayload,
  PayoutRecipientStatus,
  PayoutRule,
  PayoutRuleCreatePayload,
  PayoutRuleExample,
  PayoutRulePart,
  PayoutRuleVersion,
  PendingPayoutRule,
  PayoutPendingReason,
} from "./payout-rules.types";
import type { YardsApiContext } from "./yards.types";

// B-LEG-M05-10 (F3) — repasse do pátio. Leitura fechada: só os campos previstos passam, e resposta fora do
// formato é ERRO, nunca "pátio sem regra". O percentual é texto do começo ao fim: a tela não faz conta com ele.

const basePath = (yardId: string) => `/payouts/yards/${encodeURIComponent(yardId)}`;
const STATUSES: readonly PayoutRecipientStatus[] = ["PENDING_ACCOUNT", "ACTIVE", "INACTIVE"];
const SERVER_PERCENTAGE = /^\d{1,3}(?:\.\d{1,6})?$/;

export async function listPayoutRecipients(context: YardsApiContext, yardId: string): Promise<PayoutRecipient[]> {
  const items = asRecord(await apiRequest<unknown>(`${basePath(yardId)}/recipients`, context)).items;
  if (!Array.isArray(items)) return unexpected();
  return items.map(adaptRecipient);
}

/** `null` = o pátio não tem regra em vigor. É diferente de regra de 0%. */
export async function getYardPayoutRule(context: YardsApiContext, yardId: string): Promise<PayoutRule | null> {
  const response = await apiRequest<unknown>(`${basePath(yardId)}/rules?scope=YARD`, context);
  return response === null ? null : adaptRule(response);
}

export async function getYardItemRuleExample(context: YardsApiContext, yardId: string, version: PayoutRuleVersion, signal: AbortSignal) {
  if (!version.itemScope) return null;
  const query = new URLSearchParams({ scope: "YARD_ITEM", ...version.itemScope });
  const response = await apiRequest<unknown>(`${basePath(yardId)}/rules?${query}`, { ...context, signal });
  if (response === null) return null;
  const active = adaptRule(response);
  // Se outra versão entrou em vigor, o exemplo novo não pertence à linha aberta.
  return active.id === version.id ? active.example ?? null : null;
}

/**
 * As regras trazidas do sistema antigo, ainda sem vigência. Regra em vigor no mesmo alcance torna a antiga obsoleta: a
 * comparação é por alcance (pátio ou item), e falha em qualquer leitura é falha da lista, nunca "nenhuma pendente".
 */
export async function listPendingPayoutRules(context: YardsApiContext, yardId: string, yardRule: PayoutRule | null): Promise<PendingPayoutRule[]> {
  const items = asRecord(await apiRequest<unknown>(`${basePath(yardId)}/rules?missingVigency=true`, context)).items;
  if (!Array.isArray(items)) return unexpected();
  return Promise.all(items.map(async (input) => {
    const item = asRecord(input);
    const base = { ...adaptRule(item), ...adaptPending(item) };
    const superseded = base.pendingReason === "active_rule_exists";
    if (item.scope === "YARD") return { ...base, forItem: false, itemName: null, obsolete: superseded || yardRule !== null };
    if (item.scope !== "YARD_ITEM") return unexpected();
    const query = new URLSearchParams({ scope: "YARD_ITEM", yardPriceSheetId: requiredText(item.yardPriceSheetId), priceSheetItemId: requiredText(item.priceSheetItemId) });
    const current = await apiRequest<unknown>(`${basePath(yardId)}/rules?${query}`, context);
    return { ...base, forItem: true, itemName: adaptItemName(item), obsolete: superseded || (current !== null && Boolean(adaptRule(current))) };
  }));
}

/** As versões da regra, da mais nova para a mais antiga, na ordem do servidor. */
export async function listPayoutRuleHistory(context: YardsApiContext, yardId: string): Promise<PayoutRuleVersion[]> {
  const items = asRecord(await apiRequest<unknown>(`${basePath(yardId)}/rules/history`, context)).items;
  if (!Array.isArray(items)) return unexpected();
  return items.map((input) => {
    const item = asRecord(input);
    if (typeof item.version !== "number" || (item.status !== "ACTIVE" && item.status !== "ARCHIVED") || (item.scope !== "YARD" && item.scope !== "YARD_ITEM")) return unexpected();
    const parts = adaptParts(item.shares);
    if (parts.length === 0) return unexpected();
    return {
      id: requiredText(item.id),
      version: item.version,
      inForce: item.status === "ACTIVE",
      forItem: item.scope === "YARD_ITEM",
      itemName: adaptItemName(item),
      itemScope: item.scope === "YARD_ITEM" && typeof item.yardPriceSheetId === "string" && typeof item.priceSheetItemId === "string"
        ? { yardPriceSheetId: item.yardPriceSheetId, priceSheetItemId: item.priceSheetItemId }
        : null,
      yardPercentage: item.yardPercentage == null ? null : adaptPercentage(item.yardPercentage),
      parts,
      effectiveFrom: optionalText(item.effectiveFrom),
      effectiveTo: optionalText(item.effectiveTo),
      reason: requiredText(item.reason),
      confirmedAt: optionalText(item.confirmedAt),
      confirmedBy: optionalText(item.confirmedByName),
    };
  });
}

export async function createPayoutRecipient(context: YardsApiContext, yardId: string, payload: PayoutRecipientCreatePayload): Promise<void> {
  await apiRequest<unknown>(`${basePath(yardId)}/recipients`, { ...context, method: "POST", body: payload });
}

export async function confirmPayoutAccount(context: YardsApiContext, yardId: string, recipientId: string, payload: PayoutAccountConfirmPayload): Promise<void> {
  await apiRequest<unknown>(`${basePath(yardId)}/recipients/${encodeURIComponent(recipientId)}/confirm-account`, { ...context, method: "POST", body: payload });
}

/** Cria a regra como rascunho e devolve o identificador dela; só passa a valer com `activatePayoutRule`. */
export async function createPayoutRuleDraft(context: YardsApiContext, yardId: string, payload: PayoutRuleCreatePayload): Promise<string> {
  return requiredText(asRecord(await apiRequest<unknown>(`${basePath(yardId)}/rules`, { ...context, method: "POST", body: payload })).id);
}

/**
 * `expectedActiveRuleId` é a regra em vigor que a pessoa viu (`null` = nenhuma): se outra estiver valendo, o servidor
 * recusa a troca. Reenviar a mesma ativação é seguro: ele devolve a regra que ela já criou.
 * `effectiveFrom` só vai na confirmação de regra trazida sem data.
 */
export async function activatePayoutRule(context: YardsApiContext, yardId: string, ruleId: string, reason: string, expectedActiveRuleId: string | null, effectiveFrom?: string, yardPercentage?: string): Promise<void> {
  await apiRequest<unknown>(`${basePath(yardId)}/rules/${encodeURIComponent(ruleId)}/activate`, { ...context, method: "POST", body: { reason, expectedActiveRuleId, ...(effectiveFrom ? { effectiveFrom } : {}), ...(yardPercentage !== undefined ? { yardPercentage } : {}) } });
}

/** `confirmable` só vale com o `true` do servidor: rascunho sem essa resposta não ganha botão. */
function adaptPending(item: Record<string, unknown>): { confirmable: boolean; pendingReason: PayoutPendingReason | null } {
  const reason = item.pendingReason;
  return { confirmable: item.confirmable === true, pendingReason: reason === "awaiting_confirmation" || reason === "active_rule_exists" ? reason : null };
}

function adaptRecipient(input: unknown): PayoutRecipient {
  const item = asRecord(input);
  const status = STATUSES.find((known) => known === item.status);
  if (!status || typeof item.accountConfirmed !== "boolean") return unexpected();
  return { id: requiredText(item.id), displayName: requiredText(item.displayName), status, accountConfirmed: item.accountConfirmed, effectiveFrom: optionalText(item.effectiveFrom) };
}

function adaptRule(input: unknown): PayoutRule {
  const item = asRecord(input);
  const recipientId = optionalText(item.recipientId);
  const common = {
    id: requiredText(item.id), version: typeof item.version === "number" ? item.version : null,
    effectiveFrom: optionalText(item.effectiveFrom), example: adaptExample(item.example),
    yardPercentage: item.yardPercentage == null ? null : adaptPercentage(item.yardPercentage),
  };
  if (!recipientId && optionalText(item.profileId)) return { ...common, share: { kind: "shared", parts: adaptParts(item.shares) } };
  if (!recipientId || typeof item.percentage !== "string" || !SERVER_PERCENTAGE.test(item.percentage)) return unexpected();
  return { ...common, share: { kind: "single", recipientId, percentage: item.percentage } };
}

function adaptPercentage(value: unknown): string {
  return typeof value === "string" && SERVER_PERCENTAGE.test(value) && parsePayoutPercentage(value) !== null ? value : unexpected();
}

function adaptExample(input: unknown): PayoutRuleExample | null {
  if (input == null) return null;
  const row = asRecord(input);
  if (row.paymentMethod !== "pix" || typeof row.yardPercentage !== "string" || !SERVER_PERCENTAGE.test(row.yardPercentage)) return unexpected();
  const money = (value: unknown) => typeof value === "string" && /^\d+\.\d{2}$/.test(value) ? value : unexpected();
  return {
    paymentMethod: row.paymentMethod, serviceDue: money(row.serviceDue), gatewayFee: money(row.gatewayFee),
    invoiceTax: money(row.invoiceTax), municipalTax: money(row.municipalTax), distributableBase: money(row.distributableBase),
    platformMargin: money(row.platformMargin), gross: money(row.gross),
    yardPercentage: row.yardPercentage, yardAmount: money(row.yardAmount),
  };
}

/** Sem as partes na resposta, a regra continua "dividida" e a tela não oferece confirmação. Parte fora do formato é erro. */
function adaptParts(input: unknown): PayoutRulePart[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return unexpected();
  return input.map((value) => {
    const part = asRecord(value);
    if (typeof part.percentage !== "string" || !SERVER_PERCENTAGE.test(part.percentage)) return unexpected();
    return { recipientId: requiredText(part.recipientId), recipientName: requiredText(part.recipientName), percentage: part.percentage };
  });
}

function adaptItemName(item: Record<string, unknown>): string | null {
  const name = optionalText(item.priceSheetItemName);
  const vehicle = optionalText(item.vehicleCategory);
  return name && vehicle ? `${name} (${vehicle})` : name;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : unexpected();
}

function requiredText(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : unexpected();
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function unexpected(): never {
  throw new Error("Resposta inesperada do repasse do pátio.");
}

// ---- percentual e vigência --------------------------------------------------------------------------------------------

/** "12,5" ou "12.5" → "12.5"; fora de 0 a 100, com mais de 6 casas ou com separador de milhar → `null`. Só texto. */
export function parsePayoutPercentage(typed: string): string | null {
  const match = /^(\d{1,3})(?:[.,](\d{1,6}))?$/.exec(typed.trim());
  if (!match) return null;
  const whole = match[1].replace(/^0+(?=\d)/, "");
  const fraction = match[2] ?? "";
  if (whole.length === 3 && (whole !== "100" || /[1-9]/.test(fraction))) return null;
  return fraction ? `${whole}.${fraction}` : whole;
}

/** "12.500000" → "12,5%". */
export function formatPayoutPercentage(value: string): string {
  const [whole, fraction = ""] = value.split(".");
  const kept = fraction.replace(/0+$/, "");
  return `${whole.replace(/^0+(?=\d)/, "")}${kept ? `,${kept}` : ""}%`;
}

function zonedParts(instant: Date, timeZone: string): Record<string, string> {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return Object.fromEntries(format.formatToParts(instant).map((part) => [part.type, part.value]));
}

/** O dia de agora no fuso do pátio, no formato do campo de data. */
export function payoutToday(timeZone: string, now: Date = new Date()): string {
  const { year, month, day } = zonedParts(now, timeZone);
  return `${year}-${month}-${day}`;
}

/** "2026-12-01" → o começo desse dia no fuso do pátio. Dia que não existe → `null`. */
export function payoutDayToIso(day: string, timeZone: string): string | null {
  const wanted = Date.parse(`${day}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(wanted) || new Date(wanted).toISOString().slice(0, 10) !== day) return null;
  let instant = wanted;
  // Duas passadas: a segunda acerta o dia em que o fuso muda de deslocamento.
  for (let pass = 0; pass < 2; pass += 1) {
    const local = zonedParts(new Date(instant), timeZone);
    instant += wanted - Date.UTC(Number(local.year), Number(local.month) - 1, Number(local.day), Number(local.hour), Number(local.minute), Number(local.second));
  }
  return new Date(instant).toISOString();
}

export function formatPayoutDay(value: string | null, timeZone: string): string {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "Não informada";
  // Meia-noite exata em UTC é data gravada sem hora: vale o dia escrito, sem voltar um dia pelo fuso.
  const zone = date.getTime() % 86_400_000 === 0 ? "UTC" : timeZone;
  return new Intl.DateTimeFormat("pt-BR", { timeZone: zone, day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

// ---- recusas ------------------------------------------------------------------------------------------------------------

const REFUSALS: Readonly<Record<string, string>> = {
  payout_recipient_name_exists: "Já existe um recebedor com este nome neste pátio.",
  payment_account_required: "Informe a conta de repasse.",
  invalid_payment_account: "A conta de repasse não foi aceita. Confira o que foi digitado.",
  payout_recipient_vigency_required: "Informe o início da vigência do recebedor.",
  payout_rule_vigency_required: "Informe o início da vigência da regra.",
  payout_rule_vigency_not_started: "A vigência ainda não começou. Use hoje ou uma data anterior.",
  payout_active_rule_changed: "A regra em vigor mudou enquanto esta janela estava aberta.",
  payout_yard_percentage_required: "Informe o percentual do pátio.",
  payout_yard_percentage_changed: "Esta regra já foi confirmada com outro percentual do pátio. Feche a janela e confira a regra em vigor.",
  payout_rule_superseded: "A sua regra entrou em vigor e depois foi trocada por outra. Feche a janela para ver a atual.",
  recipient_not_eligible: "O recebedor precisa estar ativo e com a conta conferida.",
  payout_rule_history_not_confirmable: "Há uma regra em vigor: a regra do sistema antigo não pode substituí-la.",
  invalid_percentage: "O percentual precisa ficar entre 0 e 100.",
  invalid_displayName: "Informe o nome do recebedor, com até 160 letras.",
  invalid_reason: "Informe o motivo, com até 500 letras.",
};

export function payoutRefusalReason(error: unknown): string | undefined {
  return error instanceof ApiError ? error.reason : undefined;
}

/** O servidor respondeu que não gravou. Sem resposta, ou com falha dele, não dá para saber. */
export function wasPayoutRefused(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export function describePayoutError(error: unknown): string {
  if (error instanceof ApiError) {
    const known = error.reason ? REFUSALS[error.reason] : undefined;
    if (known) return known;
    if (error.status === 403) return "O seu acesso não permite mudar o repasse deste pátio. Peça ao administrador.";
    if (error.status === 404) return "Este cadastro não foi encontrado neste pátio. Feche a janela e confira a lista.";
    if (error.status === 401 || error.status === 409) return error.safeMessage;
    if (error.status === 422) return "Os dados não foram aceitos. Confira os campos e tente de novo.";
  }
  return "Não foi possível falar com o servidor. O que você digitou continua aqui: tente de novo.";
}
