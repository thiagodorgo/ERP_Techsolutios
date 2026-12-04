import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import type {
  CreateDispatchInput,
  DispatchResult,
  NotificationDispatch,
} from "./impound.notification-dispatch.types.js";
import { NotificationDispatchError } from "./impound.notification-dispatch.types.js";
import type { NotificationDispatchRepository } from "./impound.notification-dispatch.repository.js";
type Executor = PrismaClient | Prisma.TransactionClient;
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
  async create(i: CreateDispatchInput) {
    const last = await this.client.processNotificationDispatch.findFirst({
      where: { tenant_id: i.tenantId, notification_id: i.notificationId },
      orderBy: { sequence: "desc" },
      select: { sequence: true },
    });
    try {
      return map(
        await this.client.processNotificationDispatch.create({
          data: {
            tenant_id: i.tenantId,
            process_id: i.processId,
            notification_id: i.notificationId,
            sequence: (last?.sequence ?? 0) + 1,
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
    } catch (e) {
      if (isUnique(e) && i.clientActionId) {
        const row = await this.findByClientAction(i.tenantId, i.clientActionId);
        if (row) return row;
      }
      if (isUnique(e))
        throw new NotificationDispatchError(
          409,
          "NOTIFICATION_CONFLICT",
          "dispatch_open",
          "An open dispatch already exists.",
        );
      throw e;
    }
  }
  async recordReturn(
    t: string,
    id: string,
    d: Date,
    r: DispatchResult,
    n: string | undefined,
    a: string,
  ) {
    const rows =
      await this.client.processNotificationDispatch.updateManyAndReturn({
        where: { tenant_id: t, id, returned_at: null, voided_at: null },
        data: {
          returned_at: d,
          result: r,
          result_note: n ?? null,
          returned_by: a,
        },
      });
    if (!rows[0]) {
      const current = await this.client.processNotificationDispatch.findFirst({
        where: { tenant_id: t, id },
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
  async void(t: string, id: string, reason: string, a: string) {
    const rows =
      await this.client.processNotificationDispatch.updateManyAndReturn({
        where: { tenant_id: t, id, voided_at: null },
        data: { voided_at: new Date(), voided_by: a, void_reason: reason },
      });
    if (!rows[0])
      throw new NotificationDispatchError(
        404,
        "NOTIFICATION_NOT_FOUND",
        "dispatch_not_found",
        "Dispatch not found or already voided.",
      );
    return map(rows[0]);
  }
}
export class RlsPrismaNotificationDispatchRepository implements NotificationDispatchRepository {
  constructor(private readonly client: PrismaClient) {}
  list(t: string, p: string, n: string) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).list(t, p, n),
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
  create(i: CreateDispatchInput) {
    return withTenantRls(this.client, i.tenantId, (tx) =>
      new PrismaNotificationDispatchRepository(tx).create(i),
    );
  }
  recordReturn(
    t: string,
    id: string,
    d: Date,
    r: DispatchResult,
    n: string | undefined,
    a: string,
  ) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).recordReturn(
        t,
        id,
        d,
        r,
        n,
        a,
      ),
    );
  }
  void(t: string, id: string, r: string, a: string) {
    return withTenantRls(this.client, t, (tx) =>
      new PrismaNotificationDispatchRepository(tx).void(t, id, r, a),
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
