// B-LEG-M08-05 (§3.7, §3.8, E4.3, E4.5) — funções PURAS dos envios: a carga do evento de cadeia e o resumo de
// entrega. Uma fonte só para a memória, o Prisma, os DTOs e a porta do leilão.
import type { CanonicalValue } from "./impound.types.js";
import type { DeliverySummary, NotificationDispatch } from "./impound.notification-dispatch.types.js";
import type { NotificationKind } from "./impound.notifications.types.js";

export type DispatchEventAction = "dispatched" | "returned" | "dispatch_voided";

// Carga do CustodyEvent NOTIFICATION dos envios. §allowlist §2.8 ESTRITA — exatamente:
//   { event, kind, notificationId, dispatchSeq, channel, sentAt, recipientRole? } e, só em `returned`,
//   { returnedAt, result }.
// NUNCA: nome, rótulo, endereço, id de pessoa, id de contato, número do AR, nota do retorno, motivo da anulação,
// tenant_id. Datas em ISO (o canonicalJson exige data como string).
export function buildDispatchEventPayload(
  kind: NotificationKind,
  dispatch: NotificationDispatch,
  action: DispatchEventAction,
): CanonicalValue {
  const payload: { [key: string]: CanonicalValue } = {
    event: action,
    kind,
    notificationId: dispatch.notificationId,
    dispatchSeq: dispatch.sequence,
    channel: dispatch.channel,
    sentAt: dispatch.sentAt.toISOString(),
  };
  if (dispatch.recipientRole) payload.recipientRole = dispatch.recipientRole;
  if (action === "returned") {
    if (!dispatch.returnedAt || !dispatch.result) {
      throw new Error("returned event requires the return fields of the dispatch");
    }
    payload.returnedAt = dispatch.returnedAt.toISOString();
    payload.result = dispatch.result;
  }
  return payload;
}

// Do mais antigo para o mais novo: por `sentAt` e, no empate, por `sequence`. O último da lista é o "último envio"
// (E4.5; o mesmo ORDER BY sent_at DESC, sequence DESC do SQL da trilha). Não filtra: quem chama tira os anulados.
export function dispatchesInOrder(dispatches: readonly NotificationDispatch[]): readonly NotificationDispatch[] {
  return [...dispatches].sort((left, right) => left.sentAt.getTime() - right.sentAt.getTime() || left.sequence - right.sequence);
}

// Resumo de entrega de UMA notificação a partir dos envios dela (só os NÃO anulados contam). `openDispatches > 0`
// é o "aguardando retorno"; `returnedUndelivered` é o último envio com resultado diferente de DELIVERED. As duas
// situações podem valer juntas (envio em aberto para uma pessoa e devolvido para outra).
export function summarizeDelivery(dispatches: readonly NotificationDispatch[]): DeliverySummary {
  const rows = dispatchesInOrder(dispatches.filter((row) => !row.voidedAt));
  const last = rows.at(-1);
  return {
    dispatchCount: rows.length,
    openDispatches: rows.filter((row) => !row.returnedAt).length,
    firstSentAt: rows[0]?.sentAt,
    lastSentAt: last?.sentAt,
    lastReturnedAt: last?.returnedAt,
    lastResult: last?.result,
    returnedUndelivered: Boolean(last?.result && last.result !== "DELIVERED"),
    detailed: rows.length > 0,
  };
}

export const DELIVERY_FILTERS = ["awaiting_return", "returned_undelivered"] as const;
export type DeliveryFilter = (typeof DELIVERY_FILTERS)[number];

// Contagens da trilha por situação de entrega. Podem se sobrepor (a mesma notificação conta nas duas).
export type DeliveryCounts = { readonly awaitingReturn: number; readonly returnedUndelivered: number };

export function countDelivery(summaries: Iterable<DeliverySummary>): DeliveryCounts {
  let awaitingReturn = 0;
  let returnedUndelivered = 0;
  for (const summary of summaries) {
    if (matchesDeliveryFilter(summary, "awaiting_return")) awaitingReturn += 1;
    if (matchesDeliveryFilter(summary, "returned_undelivered")) returnedUndelivered += 1;
  }
  return { awaitingReturn, returnedUndelivered };
}

// Resumo por notificação a partir dos envios de VÁRIAS notificações (uma leitura para a página inteira).
export function summarizeDeliveryByNotification(
  notificationIds: readonly string[],
  dispatches: readonly NotificationDispatch[],
): ReadonlyMap<string, DeliverySummary> {
  const grouped = new Map<string, NotificationDispatch[]>(notificationIds.map((id) => [id, []]));
  for (const row of dispatches) grouped.get(row.notificationId)?.push(row);
  return new Map([...grouped].map(([id, rows]) => [id, summarizeDelivery(rows)]));
}

export function matchesDeliveryFilter(summary: DeliverySummary, filter: DeliveryFilter): boolean {
  return filter === "awaiting_return" ? summary.openDispatches > 0 : summary.returnedUndelivered;
}
