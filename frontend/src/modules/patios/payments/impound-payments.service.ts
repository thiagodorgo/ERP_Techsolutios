import { isMockMode } from "../../../config/env";
import { apiData } from "../../../services/api/client";
import { adaptImpoundPayment } from "./impound-payments.adapter";
import type { ImpoundPayment, ImpoundPaymentApiContext } from "./impound-payments.types";

function paymentPath(processId: string, history = false): string {
  const suffix = history ? "online-payments" : "online-payment";
  return `/impound-processes/${encodeURIComponent(processId)}/${suffix}`;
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

