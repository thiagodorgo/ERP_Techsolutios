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

  const { intent } = await apiRequest<{ readonly intent: unknown }>(paymentPath(processId), {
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

export type RequeryOutcome = "confirmed" | "pending_reconciliation";

/** Pergunta ao banco se o pagamento entrou. Corpo vazio: o servidor decide por si qual cobrança consultar. */
export async function requeryImpoundPayment(context: ImpoundPaymentApiContext, processId: string): Promise<RequeryOutcome> {
  const data = await apiData<{ readonly status?: unknown }>(`${paymentPath(processId)}/requery`, {
    ...context,
    method: "POST",
    retryOnUnauthorized: false,
  });
  return data.status === "confirmed" ? "confirmed" : "pending_reconciliation";
}
