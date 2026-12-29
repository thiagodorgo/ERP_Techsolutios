import { isMockMode } from "../../../config/env";
import { apiData, apiRequest } from "../../../services/api/client";
import { adaptImpoundPayment } from "./impound-payments.adapter";
import type {
  CreateImpoundPaymentInput,
  ImpoundPayment,
  ImpoundPaymentApiContext,
  ImpoundPaymentRequeryResult,
  ReissueImpoundPaymentInput,
} from "./impound-payments.types";

function paymentPath(processId: string, history = false): string {
  const suffix = history ? "online-payments" : "online-payment";
  return `/impound-processes/${encodeURIComponent(processId)}/${suffix}`;
}

export async function createImpoundPayment(
  context: ImpoundPaymentApiContext,
  processId: string,
  input: CreateImpoundPaymentInput,
): Promise<ImpoundPayment> {
  return submitImpoundPayment(context, paymentPath(processId), input);
}

export async function reissueImpoundPayment(
  context: ImpoundPaymentApiContext,
  processId: string,
  input: ReissueImpoundPaymentInput,
): Promise<ImpoundPayment> {
  return submitImpoundPayment(context, `${paymentPath(processId)}/reissue`, input, input.intentId);
}

async function submitImpoundPayment(
  context: ImpoundPaymentApiContext,
  path: string,
  input: CreateImpoundPaymentInput,
  intentId?: ReissueImpoundPaymentInput["intentId"],
): Promise<ImpoundPayment> {
  if (isMockMode()) throw new Error("A emissão de cobrança on-line exige a API.");

  const { intent } = await apiRequest<{ readonly intent: unknown }>(path, {
    ...context,
    method: "POST",
    retryOnUnauthorized: false,
    body: {
      ...(intentId === undefined ? {} : { intentId }),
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
): Promise<ImpoundPaymentRequeryResult> {
  if (isMockMode()) throw new Error("A reconsulta de cobrança on-line exige a API.");

  return apiData<ImpoundPaymentRequeryResult>(`${paymentPath(processId)}/requery`, {
    ...context,
    method: "POST",
    retryOnUnauthorized: false,
  });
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

export type RequeryOutcome = ImpoundPaymentRequeryResult["status"];
