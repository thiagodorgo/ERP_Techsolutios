import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptAppliedHeld, adaptHeldPaymentPage, HeldPaymentContractError, strictCents } from "./held-payments.adapter";
import type { AppliedHeld, ApplyHeldBody, HeldPaymentPage, HeldPaymentsApiContext } from "./held-payments.types";

// GET /impound-payments/held (`impound_payments:read` + `screen:impound_online_payment`), paginado no servidor. 100 é o
// máximo da rota. Modo de demonstração: vazio honesto; erro propaga.
export const HELD_PAGE_SIZE = 100;

export async function listHeldPayments(context: HeldPaymentsApiContext, page: number): Promise<HeldPaymentPage> {
  if (isMockMode()) return { items: [], total: 0 };
  return adaptHeldPaymentPage(await apiRequest<unknown>(`/impound-payments/held?page=${page}&page_size=${HELD_PAGE_SIZE}`, context));
}

const paymentsPath = (processId: string) => `/impound-processes/${encodeURIComponent(processId)}/online-payments`;

// POST …/apply-held (`charging:settle` + `screen:impound_settlement`). O corpo não leva valor: quem decide é o servidor.
// Repetir o mesmo corpo é seguro: ele devolve o recibo já gravado.
export async function applyHeldPayment(context: HeldPaymentsApiContext, processId: string, intentId: string, body: ApplyHeldBody): Promise<AppliedHeld> {
  return adaptAppliedHeld(await apiRequest<unknown>(`${paymentsPath(processId)}/${encodeURIComponent(intentId)}/apply-held`, { ...context, method: "POST", body }), processId);
}

/** Quanto deste pagamento continua retido agora, lido do servidor. */
export async function readHeldBalance(context: HeldPaymentsApiContext, processId: string, intentId: string): Promise<number> {
  const response = await apiRequest<{ readonly data?: unknown }>(paymentsPath(processId), context);
  const rows = Array.isArray(response.data) ? (response.data as readonly { readonly id?: unknown; readonly heldCents?: unknown }[]) : [];
  const row = rows.find((candidate) => candidate?.id === intentId);
  if (!row) throw new HeldPaymentContractError();
  return strictCents(row.heldCents);
}
