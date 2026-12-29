import { isMockMode } from "../../../config/env";
import { apiData, apiRequest } from "../../../services/api/client";
import { adaptImpoundPayment } from "./impound-payments.adapter";
import type { CreateImpoundPaymentInput, ImpoundPayment, ImpoundPaymentApiContext } from "./impound-payments.types";

function paymentPath(processId: string, history = false): string {
  const suffix = history ? "online-payments" : "online-payment";
  return `/impound-processes/${encodeURIComponent(processId)}/${suffix}`;
}

export async function createImpoundPayment(
  context: ImpoundPaymentApiContext,
  processId: string,
  input: CreateImpoundPaymentInput,
): Promise<ImpoundPayment> {
  if (isMockMode()) throw new Error("A emissão de cobrança on-line exige a API.");

  const { intent } = await apiRequest<{ readonly intent: unknown }>(`/impound-processes/${encodeURIComponent(processId)}/online-payment`, {
    ...context,
    method: "POST",
    retryOnUnauthorized: false,
    body: {
      payerName: input.payerName,
      payerDocument: input.payerDocument,
      methods: [input.method],
      clientActionId: input.clientActionId,
    },
  });
  return adaptImpoundPayment(intent);
}

/** Troca a cobrança pendente por outra: o servidor cancela a anterior no provedor antes de criar a nova. */
export async function reissueImpoundPayment(
  context: ImpoundPaymentApiContext,
  processId: string,
  previousIntentId: string,
  input: CreateImpoundPaymentInput,
): Promise<ImpoundPayment> {
  if (isMockMode()) throw new Error("A emissão de cobrança on-line exige a API.");
  const { intent } = await apiRequest<{ readonly intent: unknown }>(`/impound-processes/${encodeURIComponent(processId)}/online-payment/reissue`, {
    ...context,
    method: "POST",
    retryOnUnauthorized: false,
    body: {
      intentId: previousIntentId,
      payerName: input.payerName,
      payerDocument: input.payerDocument,
      methods: [input.method],
      clientActionId: input.clientActionId,
    },
  });
  return adaptImpoundPayment(intent);
}

export async function requeryImpoundPayment(
  context: ImpoundPaymentApiContext,
  processId: string,
): Promise<{ readonly status: "confirmed" | "pending_reconciliation" }> {
  if (isMockMode()) throw new Error("A consulta de cobrança on-line exige a API.");
  return apiData(`/impound-processes/${encodeURIComponent(processId)}/online-payment/requery`, { ...context, method: "POST", retryOnUnauthorized: false });
}

export async function getCurrentImpoundPayment(
  context: ImpoundPaymentApiContext,
  processId: string,
): Promise<ImpoundPayment | null> {
  if (isMockMode() || !processId) return null;
  const data = await apiData<{ readonly intent: unknown }>(paymentPath(processId), context);
  return data.intent === null || data.intent === undefined ? null : adaptImpoundPayment(data.intent);
}

export async function getImpoundPaymentHistory(
  context: ImpoundPaymentApiContext,
  processId: string,
): Promise<readonly ImpoundPayment[]> {
  if (isMockMode() || !processId) return [];
  const data = await apiData<readonly unknown[]>(paymentPath(processId, true), context);
  return Array.isArray(data) ? data.map(adaptImpoundPayment) : [];
}
