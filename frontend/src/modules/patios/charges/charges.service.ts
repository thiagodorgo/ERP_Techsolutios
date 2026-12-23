import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import {
  adaptEntryChargeOptions,
  adaptEntryCompositionReceipt,
  adaptEntryCompositionResult,
  adaptStatement,
} from "./charges.adapter";
import type {
  ChargeCommentView,
  ChargeSubmitInput,
  ChargeStatementView,
  ChargesApiContext,
  EntryChargeOption,
  EntryCompositionBody,
  EntryCompositionReceiptView,
  EntryCompositionResult,
} from "./charges.types";

export async function getEntryChargeOptions(context: ChargesApiContext, processId: string): Promise<readonly EntryChargeOption[]> {
  if (isMockMode() || !processId) return [];
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/entry-charge-options`, context);
  return adaptEntryChargeOptions(response);
}

export async function getEntryComposition(context: ChargesApiContext, processId: string): Promise<EntryCompositionReceiptView> {
  if (isMockMode() || !processId) return { registered: false, exempt: false, exemptionReason: null };
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/entry-charges`, context);
  return adaptEntryCompositionReceipt(response);
}

export async function registerEntryComposition(
  context: ChargesApiContext,
  processId: string,
  body: EntryCompositionBody,
): Promise<EntryCompositionResult> {
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/entry-charges`, {
    ...context,
    method: "POST",
    body,
  });
  return adaptEntryCompositionResult(response);
}

// Guia de débitos (memória de cálculo, RN-DIA-06). Caminho REAL = /charges/statement (4 segmentos; SEM query —
// asOf é "agora" server-side). D-007: modo mock → null (guia vazia honesta, NUNCA fabricar linhas de dinheiro).
export async function getStatement(context: ChargesApiContext, processId: string, asOfDate?: string): Promise<ChargeStatementView | null> {
  if (isMockMode() || !processId) return null;
  const query = asOfDate === undefined ? "" : `?asOf=${encodeURIComponent(asOfDate)}`;
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/charges/statement${query}`, context);
  const statement = adaptStatement(response);
  if (!statement) throw new Error("Contrato da guia de débitos indisponível");
  return statement;
}

// Lançamento manual (charging:create) — ADDITIONAL | ADJUSTMENT. DAILY é engine-only (backend → 422
// daily_is_engine_only): a UI nem oferece. A atomicidade/regra (append-only, alvo do ajuste) vive no backend;
// a UI molda e delega ao 409/422. `replayed`: o servidor reconheceu a chave e devolveu a cobrança que já existia.
export async function createCharge(context: ChargesApiContext, processId: string, input: ChargeSubmitInput): Promise<{ readonly replayed: boolean }> {
  const response = await apiRequest<{ readonly replayed?: unknown }>(`/impound-processes/${encodeURIComponent(processId)}/charges`, {
    ...context,
    method: "POST",
    body: toCreateBody(input),
  });
  return { replayed: response.replayed === true };
}

export async function getChargeComments(context: ChargesApiContext, processId: string): Promise<ChargeCommentView[]> {
  if (isMockMode() || !processId) return [];
  const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/charge-comments`, context);
  if (typeof response !== "object" || response === null || !("data" in response) || !Array.isArray(response.data)) {
    throw new Error("Contrato das observações indisponível");
  }
  return response.data.map((value: unknown) => {
    if (typeof value !== "object" || value === null) throw new Error("Contrato das observações indisponível");
    const record = value as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.authorName !== "string" || typeof record.body !== "string" ||
        typeof record.alert !== "boolean" || typeof record.createdAt !== "string") throw new Error("Contrato das observações indisponível");
    return { id: record.id, chargeId: typeof record.chargeId === "string" ? record.chargeId : null, authorName: record.authorName, body: record.body, alert: record.alert, createdAt: record.createdAt };
  });
}

// B-LEG-M03-03e-a — `chargeId` liga a observação a um encargo do processo (o servidor confere que ele é do processo).
export async function createChargeComment(context: ChargesApiContext, processId: string, body: string, alert: boolean, chargeId?: string): Promise<void> {
  await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/charge-comments`, {
    ...context, method: "POST", body: chargeId ? { body, alert, chargeId } : { body, alert },
  });
}

// Corpo em snake_case (contrato do backend — charge.service.ts createManual). ADDITIONAL: quantity × unit_amount
// (total calculado no backend se omitido). ADJUSTMENT: total_amount ASSINADO (delta) + adjustment_of_charge_id
// (obrigatório; unit_amount é a MAGNITUDE >= 0 exigida pelo CHECK do ledger).
function toCreateBody(input: ChargeSubmitInput): Record<string, unknown> {
  const body: Record<string, unknown> = { kind: input.kind, currency: input.currency ?? "BRL", client_action_id: input.clientActionId };
  if (input.description?.trim()) body.description = input.description.trim();

  if (input.kind === "ADJUSTMENT") {
    if (input.adjustmentOfChargeId) body.adjustment_of_charge_id = input.adjustmentOfChargeId;
    if (input.totalAmount) body.total_amount = input.totalAmount; // assinado (pode ser negativo = estorno)
    body.quantity = input.quantity ?? "1";
    if (input.unitAmount) body.unit_amount = input.unitAmount; // magnitude (>= 0)
    return body;
  }

  // ADDITIONAL — quantidade × valor unitário; total_amount omitido ⇒ backend calcula (aritmética de centavos).
  body.quantity = input.quantity ?? "1";
  if (input.unitAmount) body.unit_amount = input.unitAmount;
  if (input.totalAmount) body.total_amount = input.totalAmount;
  return body;
}
