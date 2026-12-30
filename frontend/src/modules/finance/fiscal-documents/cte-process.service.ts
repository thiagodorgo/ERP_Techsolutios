import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { isUnknownActionOutcome } from "./fiscal-documents.labels";
import type { FiscalApiContext, FiscalRecipientRole } from "./fiscal-documents.types";

export type CteMunicipality = { readonly city: string; readonly uf: string; readonly ibge: string };
export type CteTransportConfirmation = {
  readonly version: number;
  readonly origin: CteMunicipality;
  readonly destination: CteMunicipality;
};

function readMunicipality(data: unknown): CteMunicipality {
  if (typeof data !== "object" || data === null) throw new Error("Município inválido.");
  const { city, uf, ibge } = data as Record<string, unknown>;
  if (typeof city !== "string" || typeof uf !== "string" || typeof ibge !== "string") {
    throw new Error("Município inválido.");
  }
  return { city, uf, ibge };
}

function readConfirmation(data: unknown): CteTransportConfirmation {
  if (typeof data !== "object" || data === null) throw new Error("Confirmação de trajeto inválida.");
  const { version, origin, destination } = data as Record<string, unknown>;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    throw new Error("Confirmação de trajeto inválida.");
  }
  return { version, origin: readMunicipality(origin), destination: readMunicipality(destination) };
}

export async function requestCteIssue(
  context: FiscalApiContext, processId: string, route: CteTransportConfirmation,
  recipientRole: FiscalRecipientRole, stateRegistration: string, clientActionId: string,
): Promise<void> {
  await apiRequest(`/impound-processes/${encodeURIComponent(processId)}/cte`, {
    ...context, method: "POST", body: {
      confirmationVersion: route.version, origin: route.origin, destination: route.destination,
      recipientRole, client_action_id: clientActionId, ...(stateRegistration.trim() && { stateRegistration: stateRegistration.trim() }),
    },
  });
}

function confirmationPath(processId: string) {
  return `/impound-processes/${encodeURIComponent(processId)}/cte/transport-confirmation`;
}

export async function loadCteTransportConfirmation(context: FiscalApiContext, processId: string) {
  const { data: result } = await apiRequest<{ data: unknown }>(confirmationPath(processId), context);
  return result === null ? null : readConfirmation(result);
}

export async function confirmCteTransport(context: FiscalApiContext, processId: string, confirmation: CteTransportConfirmation) {
  const { version, origin, destination } = confirmation;
  const { data: result } = await apiRequest<{ data: unknown }>(confirmationPath(processId), {
    ...context, method: "PUT", body: { expectedVersion: version, origin, destination },
  });
  return readConfirmation(result);
}

const statuses = ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "REJECTED", "CANCELLED"] as const;
type CteStatus = (typeof statuses)[number];

type CteDetails = {
  readonly totalAmount: string | null;
  readonly currency: string | null;
  readonly recipientName: string | null;
  readonly origin: string | null;
  readonly destination: string | null;
  readonly accessKey: string | null;
  readonly yardName: string | null;
};

export type CteRow = {
  readonly id: string;
  readonly number: number;
  readonly status: CteStatus;
  readonly issuedAt: string | null;
  readonly canCancel: boolean;
  readonly details: CteDetails | null;
};

function readDetails(raw: unknown): CteDetails | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Detalhe do CT-e inválido.");
  const { totalAmount, currency, recipientName, origin, destination, accessKey, yardName } = raw as Record<string, unknown>;
  const fields = { totalAmount, currency, recipientName, origin, destination, accessKey, yardName };
  if (Object.values(fields).some((field) => field !== null && typeof field !== "string")) {
    throw new Error("Detalhe do CT-e inválido.");
  }
  return fields as CteDetails;
}

export async function listCteForProcess(context: FiscalApiContext, processId: string): Promise<readonly CteRow[]> {
  if (isMockMode()) return [];
  const { data: result } = await apiRequest<{ data: unknown }>(`/impound-processes/${encodeURIComponent(processId)}/cte`, context);
  if (!Array.isArray(result)) throw new Error("Resposta de consulta inválida.");
  return result.map((row: unknown) => {
    if (typeof row !== "object" || row === null) throw new Error("Documento de transporte inválido.");
    const { id, number, status, issuedAt, canCancel, details } = row as Record<string, unknown>;
    if (typeof id !== "string" || typeof number !== "number" || !Number.isSafeInteger(number) ||
        !statuses.some((value) => value === status) || (issuedAt !== null && typeof issuedAt !== "string") ||
        typeof canCancel !== "boolean") {
      throw new Error("Documento de transporte inválido.");
    }
    return { id, number, status: status as CteStatus, issuedAt, canCancel, details: readDetails(details) };
  });
}

export async function requestCteCancellation(context: FiscalApiContext, documentId: string, reason: string, clientActionId: string) {
  const { data: result } = await apiRequest<{ data: { status: string; cancelPending?: boolean } }>(
    `/fiscal/documents/${encodeURIComponent(documentId)}/cancel`,
    { ...context, method: "POST", body: { reason, client_action_id: clientActionId } },
  );
  if (result.status === "CANCELLED") return "cancelled";
  if (result.cancelPending === true) return "pending";
  throw new Error("Resposta de cancelamento inválida.");
}

export function cteCancellationUncertain(error: unknown): boolean {
  return !(error instanceof ApiError && error.reason === "cte_dispatch_closed") && isUnknownActionOutcome(error);
}

export function cteCancellationError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.reason === "cte_dispatch_closed") return "O serviço de cancelamento está indisponível.";
    if (error.reason === "cte_cancel_refused") return "O cancelamento foi recusado pelo emissor.";
    if (error.reason === "cte_cancel_in_flight") return "Já existe um cancelamento em andamento.";
    if (error.status === 403 || error.status === 404) return "Seu acesso ou a situação do documento mudou. Confira a lista.";
  }
  return cteCancellationUncertain(error)
    ? "Não foi possível confirmar o cancelamento. Tente novamente com o mesmo motivo."
    : "Não foi possível cancelar. Confira a situação do documento e tente novamente.";
}
