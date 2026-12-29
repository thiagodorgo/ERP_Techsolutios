import type { FieldDispatchStatus } from "../field-dispatch/field-dispatch.types.js";
import type { AppendPortalAccessLogInput } from "../portal-shared/portal-access-log.types.js";
import type { AuthorityRemovalStatus } from "./authority-removal.types.js";

// B-LEG-M10-02a — os chamados de remoção que o órgão vê no portal e a confirmação de chegada feita por ele.

// O que a tela filtra: à espera de guincho · a caminho · no local · encerrado.
export const AUTHORITY_CALL_SITUATIONS = ["waiting", "on_the_way", "arrived", "closed"] as const;
export type AuthorityCallSituation = (typeof AUTHORITY_CALL_SITUATIONS)[number];

// Estados do despacho que valem como guincho designado para o chamado. Rascunho, cancelado e falha não valem.
export const LIVE_DISPATCH_STATUSES = [
  "assigned", "accepted", "on_route", "arrived", "in_service", "completed", "reassigned",
] as const satisfies readonly FieldDispatchStatus[];

export type AuthorityCallDispatch = {
  readonly status: FieldDispatchStatus;
  readonly estimatedMinutes: number | null;
  readonly acceptedAt: Date | null;
  readonly updatedAt: Date;
  readonly arrivedAt: Date | null;
  readonly completedAt: Date | null;
};

export type AuthorityCallRow = {
  readonly callRef: string; // referência opaca do pedido; o id interno nunca sai daqui
  readonly plate: string | null;
  readonly requestedAt: Date;
  readonly callStatus: AuthorityRemovalStatus;
  readonly situation: AuthorityCallSituation;
  readonly dispatch: AuthorityCallDispatch | null;
  readonly timeline: readonly { readonly status: FieldDispatchStatus; readonly occurredAt: Date }[];
  readonly authorityArrivalConfirmedAt: Date | null;
};

export type AuthorityCallsSummary = Readonly<Record<AuthorityCallSituation, number>>;

export type AuthorityCallsPage = {
  readonly items: readonly AuthorityCallRow[];
  readonly total: number;
  readonly summary: AuthorityCallsSummary;
};

export type ListAuthorityCallsInput = {
  readonly tenantId: string;
  readonly unitIds: readonly string[];
  readonly situation?: AuthorityCallSituation;
  readonly limit: number;
  readonly offset: number;
};

export type ConfirmAuthorityArrivalInput = {
  readonly tenantId: string;
  readonly unitIds: readonly string[];
  readonly callRef: string;
  readonly credentialId: string;
  readonly confirmedAt: Date;
  readonly accessEntry?: AppendPortalAccessLogInput;
};

export type ConfirmAuthorityArrivalOutcome =
  | { readonly kind: "confirmed"; readonly confirmedAt: Date }
  | { readonly kind: "already_confirmed"; readonly confirmedAt: Date }
  | { readonly kind: "call_cancelled" }
  | { readonly kind: "call_not_dispatched" }
  | { readonly kind: "not_found" };

export interface AuthorityRemovalCallsRepository {
  listPortalCalls(input: ListAuthorityCallsInput): Promise<AuthorityCallsPage>;
  confirmArrivalAtomic(input: ConfirmAuthorityArrivalInput): Promise<ConfirmAuthorityArrivalOutcome>;
}

export const EMPTY_CALLS_SUMMARY: AuthorityCallsSummary = { waiting: 0, on_the_way: 0, arrived: 0, closed: 0 };

export function isLiveDispatch(status: FieldDispatchStatus | null | undefined): boolean {
  return (LIVE_DISPATCH_STATUSES as readonly string[]).includes(status ?? "");
}

// A mesma regra da coluna `situation` da consulta em authority-removal-calls.repository.ts.
export function authorityCallSituation(
  callStatus: AuthorityRemovalStatus,
  workOrderStatus: string | null,
  dispatchStatus: FieldDispatchStatus | null,
): AuthorityCallSituation {
  if (callStatus === "CANCELLED" || workOrderStatus === "completed" || dispatchStatus === "completed") return "closed";
  if (dispatchStatus === "arrived" || dispatchStatus === "in_service") return "arrived";
  if (dispatchStatus === "accepted" || dispatchStatus === "on_route") return "on_the_way";
  return "waiting";
}
