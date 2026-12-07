import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import {
  appendNotificationEventTx,
  lockProcessTx,
  type LockedProcessRow,
} from "./impound.notification-chain-tx.js";
import {
  buildDispatchEventPayload,
  type DispatchEventAction,
} from "./impound.notification-dispatch.js";
import type {
  CreateDispatchInput,
  DispatchResult,
  NotificationDispatch,
} from "./impound.notification-dispatch.types.js";
import { NotificationDispatchError } from "./impound.notification-dispatch.types.js";
import type { NotificationDispatchRepository } from "./impound.notification-dispatch.repository.js";
import type { NotificationKind } from "./impound.notifications.types.js";
type Executor = PrismaClient | Prisma.TransactionClient;
// B-LEG-M08-05 (E4.3) — cada escrita é a MESMA sequência de três passos, na transação de quem chama:
// `lockProcessTx` (trava do processo) → `apply…` (a linha) → `appendNotificationEventTx` (o evento da cadeia).
// Se o evento não grava, a transação inteira cai: não sobra linha de envio, de retorno nem de anulação.
export class PrismaNotificationDispatchRepository implements NotificationDispatchRepository {
  constructor(private readonly client: Executor) {}
  async list(t: string, p: string, n: string) {
    return (
      await this.client.processNotificationDispatch.findMany({
        where: { tenant_id: t, process_id: p, notification_id: n },
        orderBy: { sequence: "desc" },
      })
    ).map(map);
  }
  async listByNotifications(t: string, notificationIds: readonly string[]) {
    if (notificationIds.length === 0) return [];
    return (
      await this.client.processNotificationDispatch.findMany({
        where: { tenant_id: t, notification_id: { in: [...notificationIds] } },
      })
    ).map(map);
  }
  async find(t: string, p: string, n: string, id: string) {
    const row = await this.client.processNotificationDispatch.findFirst({
      where: { tenant_id: t, process_id: p, notification_id: n, id },
    });
    return row ? map(row) : undefined;
  }
  async findByClientAction(t: string, c: string) {
    const row = await this.client.processNotificationDispatch.findFirst({
      where: { tenant_id: t, client_action_id: c },
    });
    return row ? map(row) : undefined;
  }
  // Erro de unicidade NÃO é apanhado aqui: depois dele a transação está abortada (25P02) e qualquer consulta
  // falharia. Quem decide (replay do client_action_id ou 409 dispatch_open) é o wrapper RLS, fora da transação.
  async create(i: CreateDispatchInput) {
    const head = await lockProcessTx(this.client, i.tenantId, i.processId);
    if (!head) throw processNotFound();
    const row = await this.applyCreate(i);
    await this.appendDispatchEvent(head, row, i.notificationKind, "dispatched", row.sentAt, i.createdBy);
    return row;
  }
  // A maior sequência é lida DEPOIS da trava do processo (E4.4, §3.2 regra 2): dois envios novos da mesma
  // notificação nunca leem o mesmo número.
  async applyCreate(i: CreateDispatchInput) {
    const last = await this.client.processNotificationDispatch.findFirst({
      where: { tenant_id: i.tenantId, notification_id: i.notificationId },
      orderBy: { sequence: "desc" },
      select: { sequence: true },
    });
    return this.insert(i, (last?.sequence ?? 0) + 1);
  }
  // B-LEG-M08-05 (E1.5) — envio nº 1 da emissão, com o MESMO executor da emissão (uma transação só). INSERT simples
  // com sequence = 1; não apanha erro nem consulta depois dele: a transação inteira tem de cair. NÃO grava evento:
  // o `dispatched` do nº 1 é de quem emite, logo depois do `issued` (E4.3).
  async insertFirst(i: CreateDispatchInput) {
    return this.insert(i, 1);
  }
  private async insert(i: CreateDispatchInput, sequence: number) {
    return map(
      await this.client.processNotificationDispatch.create({
        data: {
          tenant_id: i.tenantId,
          process_id: i.processId,
          notification_id: i.notificationId,
          sequence,
          channel: i.channel,
          recipient_party_id: i.recipientPartyId ?? null,
          recipient_role: i.recipientRole ?? null,
          recipient_contact_id: i.recipientContactId ?? null,
          recipient_label: i.recipientLabel ?? null,
          ar_number: i.arNumber ?? null,
          sent_at: i.sentAt,
          client_action_id: i.clientActionId ?? null,
          created_by: i.createdBy ?? null,
        },
      }),
    );
  }
  async recordReturn(
    t: string,
    p: string,
    notificationId: string,
    id: string,
    d: Date,
    r: DispatchResult,
    n: string | undefined,
    a: string,
  ) {
    const head = await lockProcessTx(this.client, t, p);
    if (!head) throw processNotFound();
    const row = await this.applyReturn(t, p, notificationId, id, d, r, n, a);
    await this.appendDispatchEvent(head, row, await this.kindOf(row), "returned", d, a);
    return row;
  }
  async applyReturn(
    t: string,
    p: string,
    notificationId: string,
    id: string,
    d: Date,
    r: DispatchResult,
    n: string | undefined,
    a: string,
  ) {
    const rows =
      await this.client.processNotificationDispatch.updateManyAndReturn({
        where: {
          tenant_id: t,
          process_id: p,
          notification_id: notificationId,
          id,
          returned_at: null,
          voided_at: null,
        },
        data: {
          returned_at: d,
          result: r,
          result_note: n ?? null,
          returned_by: a,
        },
      });
    if (!rows[0]) {
      const current = await this.client.processNotificationDispatch.findFirst({
        where: { tenant_id: t, process_id: p, notification_id: notificationId, id },
      });
      if (!current)
        throw new NotificationDispatchError(
          404,
          "NOTIFICATION_NOT_FOUND",
          "dispatch_not_found",
          "Dispatch not found.",
        );
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        current.voided_at ? "dispatch_voided" : "return_already_registered",
        "Dispatch cannot receive this return.",
      );
    }
    return map(rows[0]);
  }
  async void(
    t: string,
    p: string,
    notificationId: string,
    id: string,
    reason: string,
    a: string,
  ) {
    const head = await lockProcessTx(this.client, t, p);
    if (!head) throw processNotFound();
    const row = await this.applyVoid(t, p, notificationId, id, reason, a);
    await this.appendDispatchEvent(head, row, await this.kindOf(row), "dispatch_voided", row.voidedAt ?? new Date(), a);
    return row;
  }
  async applyVoid(
    t: string,
    p: string,
    notificationId: string,
    id: string,
    reason: string,
    a: string,
  ) {
    const rows =
      await this.client.processNotificationDispatch.updateManyAndReturn({
        where: { tenant_id: t, process_id: p, notification_id: notificationId, id, voided_at: null },
        data: { voided_at: new Date(), voided_by: a, void_reason: reason },
      });
    if (!rows[0]) {
      // E4.1 F10 — anular duas vezes é 409 dispatch_voided (como na memória e no §4.2); 404 só para o que não existe.
      const alreadyVoided = await this.client.processNotificationDispatch.findFirst({
        where: { tenant_id: t, process_id: p, notification_id: notificationId, id },
      });
      if (!alreadyVoided)
        throw new NotificationDispatchError(404, "NOTIFICATION_NOT_FOUND", "dispatch_not_found", "Dispatch not found.");
      throw new NotificationDispatchError(409, "NOTIFICATION_CONFLICT", "dispatch_voided", "Dispatch is already voided.");
    }
    return map(rows[0]);
  }
  // O evento da cadeia (carga pela allowlist de `buildDispatchEventPayload`), com a cabeça lida sob a trava.
  async appendDispatchEvent(
    head: LockedProcessRow,
    row: NotificationDispatch,
    kind: NotificationKind,
    action: DispatchEventAction,
    occurredAt: Date,
    actorId: string | undefined,
  ) {
    return appendNotificationEventTx(
      this.client,
      row.tenantId,
      row.processId,
      head,
      buildDispatchEventPayload(kind, row, action),
      occurredAt,
      actorId,
    );
  }
  // O tipo da notificação (a carga do evento o exige; não é coluna do envio), lido na mesma transação.
  async kindOf(row: NotificationDispatch): Promise<NotificationKind> {
    const notification = await this.client.processNotification.findFirst({
      where: {
        tenant_id: row.tenantId,
        process_id: row.processId,
        id: row.notificationId,
      },
      select: { kind: true },
    });
    if (!notification) throw processNotFound();
    return notification.kind as NotificationKind;
  }
}
export class RlsPrismaNotificationDispatchRepository implements NotificationDispatchRepository {
  constructor(private readonly client: PrismaClient) {}
  list(t: string, p: string, n: string) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).list(t, p, n),
    );
  }
  listByNotifications(t: string, notificationIds: readonly string[]) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).listByNotifications(
        t,
        notificationIds,
      ),
    );
  }
  find(t: string, p: string, n: string, id: string) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).find(t, p, n, id),
    );
  }
  findByClientAction(t: string, c: string) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).findByClientAction(t, c),
    );
  }
  insertFirst(i: CreateDispatchInput) {
    return withTenantRls(this.client, i.tenantId, (tx) =>
      new PrismaNotificationDispatchRepository(tx).insertFirst(i),
    );
  }
  // S3 (estudo §4.3): a unicidade derruba a transação; a decisão é tomada aqui, já fora dela.
  async create(i: CreateDispatchInput) {
    try {
      return await withTenantRls(this.client, i.tenantId, (tx) =>
        new PrismaNotificationDispatchRepository(tx).create(i),
      );
    } catch (e) {
      if (!isUnique(e)) throw e;
      if (i.clientActionId && i.createdBy) {
        const row = await withTenantRls(this.client, i.tenantId, (db) =>
          db.processNotificationDispatch.findFirst({
            where: {
              tenant_id: i.tenantId,
              client_action_id: i.clientActionId,
              created_by: i.createdBy,
            },
          }),
        );
        if (row) return map(row);
      }
      const constraint = uniqueConstraintName(e);
      if (constraint !== "process_notification_dispatches_open_recipient_key") throw e;
      throw new NotificationDispatchError(
        409,
        "NOTIFICATION_CONFLICT",
        "dispatch_open",
        "An open dispatch already exists.",
      );
    }
  }
  recordReturn(
    t: string,
    p: string,
    notificationId: string,
    id: string,
    d: Date,
    r: DispatchResult,
    n: string | undefined,
    a: string,
  ) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).recordReturn(
        t,
        p,
        notificationId,
        id,
        d,
        r,
        n,
        a,
      ),
    );
  }
  void(
    t: string,
    p: string,
    notificationId: string,
    id: string,
    r: string,
    a: string,
  ) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).void(
        t,
        p,
        notificationId,
        id,
        r,
        a,
      ),
    );
  }
}
export async function createPrismaNotificationDispatchRepository() {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaNotificationDispatchRepository(prisma);
}
function map(r: any): NotificationDispatch {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    processId: r.process_id,
    notificationId: r.notification_id,
    sequence: r.sequence,
    channel: r.channel,
    recipientPartyId: r.recipient_party_id ?? undefined,
    recipientRole: r.recipient_role ?? undefined,
    recipientContactId: r.recipient_contact_id ?? undefined,
    recipientLabel: r.recipient_label ?? undefined,
    arNumber: r.ar_number ?? undefined,
    sentAt: r.sent_at,
    returnedAt: r.returned_at ?? undefined,
    result: r.result ?? undefined,
    resultNote: r.result_note ?? undefined,
    returnedBy: r.returned_by ?? undefined,
    voidedAt: r.voided_at ?? undefined,
    voidedBy: r.voided_by ?? undefined,
    voidReason: r.void_reason ?? undefined,
    clientActionId: r.client_action_id ?? undefined,
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function isUnique(e: unknown) {
  return (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    (e as { code?: unknown }).code === "P2002"
  );
}
function uniqueConstraintName(error: unknown): string | undefined {
  if (!isUnique(error)) return undefined;
  const meta = (error as { meta?: { driverAdapterError?: { cause?: { originalMessage?: unknown } } } }).meta;
  const message = meta?.driverAdapterError?.cause?.originalMessage;
  return typeof message === "string" ? /unique constraint "([^"]+)"/.exec(message)?.[1] : undefined;
}
function processNotFound() {
  return new NotificationDispatchError(
    404,
    "NOTIFICATION_NOT_FOUND",
    "notification_not_found",
    "Notification not found.",
  );
}
