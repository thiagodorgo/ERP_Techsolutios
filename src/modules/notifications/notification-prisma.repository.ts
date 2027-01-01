import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { applyFleetProfileDefaults } from "../core-saas/permissions/fleet-profile-policy.js";
import {
  isValidPermission,
  isValidRole,
  type Permission,
  type Role,
} from "../core-saas/permissions/catalog.js";
import type {
  CreateNotificationInput,
  Notification,
  NotificationRecipientCandidate,
  NotificationSeverity,
  NotificationStatus,
} from "./notification.types.js";
import type { NotificationInboxList, NotificationInboxScope, NotificationRepository } from "./notification.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaNotificationRepository implements NotificationRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateNotificationInput): Promise<Notification> {
    if (input.idempotencyKey) {
      // ON CONFLICT DO NOTHING keeps the transaction usable if another delivery inserts this key first.
      const [created] = await this.createManyIfAbsent([input]);
      if (created) return created;

      const existing = await this.client.notification.findUniqueOrThrow({
        where: {
          tenant_id_recipient_user_id_idempotency_key: {
            tenant_id: input.tenantId,
            recipient_user_id: input.recipientUserId,
            idempotency_key: input.idempotencyKey,
          },
        },
      });

      return mapNotificationRecord(existing);
    }

    const notification = await this.client.notification.create({
      data: notificationData(input),
    });

    return mapNotificationRecord(notification);
  }

  async createMany(inputs: readonly CreateNotificationInput[]): Promise<readonly Notification[]> {
    const notifications: Notification[] = [];

    for (const input of inputs) {
      notifications.push(await this.create(input));
    }

    return notifications;
  }

  async createManyIfAbsent(inputs: readonly CreateNotificationInput[]): Promise<readonly Notification[]> {
    if (inputs.length === 0) return [];
    const rows = await this.client.notification.createManyAndReturn({
      data: inputs.map(notificationData),
      skipDuplicates: true,
    });
    return rows.map(mapNotificationRecord);
  }

  async listByRecipient(input: NotificationInboxList): Promise<readonly Notification[]> {
    const notifications = await this.client.notification.findMany({
      where: {
        ...inboxWhere(input),
        ...(input.filters?.status ? { status: input.filters.status } : {}),
        ...(input.filters?.severity ? { severity: input.filters.severity } : {}),
        ...(input.filters?.type ? { type: input.filters.type } : {}),
        ...(input.filters?.sourceType ? { source_type: input.filters.sourceType } : {}),
      },
      orderBy: [{ created_at: "desc" }, { id: "asc" }],
      ...(input.unbounded ? {} : { take: input.filters?.limit ?? 50, skip: input.filters?.offset ?? 0 }),
    });

    return notifications.map(mapNotificationRecord);
  }

  countUnread(input: NotificationInboxScope): Promise<number> {
    return this.client.notification.count({
      where: {
        ...inboxWhere(input),
        status: "unread",
      },
    });
  }

  async markAsRead(input: NotificationInboxScope & { readonly notificationId: string }): Promise<Notification | null> {
    const result = await this.client.notification.updateManyAndReturn({
      where: {
        id: input.notificationId,
        ...inboxWhere(input),
      },
      data: {
        status: "read",
        read_at: new Date(),
      },
      limit: 1,
    });

    return result[0] ? mapNotificationRecord(result[0]) : null;
  }

  async markAllAsRead(input: NotificationInboxScope): Promise<number> {
    const result = await this.client.notification.updateMany({
      where: {
        ...inboxWhere(input),
        status: "unread",
      },
      data: {
        status: "read",
        read_at: new Date(),
      },
    });

    return result.count;
  }

  async archive(input: NotificationInboxScope & { readonly notificationId: string }): Promise<Notification | null> {
    const result = await this.client.notification.updateManyAndReturn({
      where: {
        id: input.notificationId,
        ...inboxWhere(input),
      },
      data: {
        status: "archived",
      },
      limit: 1,
    });

    return result[0] ? mapNotificationRecord(result[0]) : null;
  }

  async listRecipientCandidates(tenantId: string): Promise<readonly NotificationRecipientCandidate[]> {
    const now = new Date();
    const users = await this.client.user.findMany({
      where: {
        tenant_id: tenantId,
        status: "active",
      },
      include: {
        role_assignments: {
          include: {
            role: {
              include: {
                role_permissions: {
                  include: {
                    permission: true,
                  },
                },
              },
            },
          },
        },
        // Concessões individuais vigentes ajustam o padrão da Frota do papel.
        permission_grants: {
          where: {
            revoked_at: null,
            starts_at: { lte: now },
            OR: [{ expires_at: null }, { expires_at: { gt: now } }],
          },
          select: { effect: true, permission: { select: { key: true } } },
        },
      },
      orderBy: {
        created_at: "asc",
      },
    });

    return users.map((user) => {
      const roles = new Set<Role>();
      const permissions = new Set<Permission>();

      for (const assignment of user.role_assignments) {
        if (isValidRole(assignment.role.key)) {
          roles.add(assignment.role.key as Role);
        }

        // A mesma fonte por papel usada na sessão: remove o padrão antigo antes de unir os papéis.
        const recorded = assignment.role.role_permissions.map(entry => entry.permission.key);
        for (const key of applyFleetProfileDefaults(recorded, isValidRole(assignment.role.key) ? [assignment.role.key] : [])) {
          if (isValidPermission(key)) permissions.add(key as Permission);
        }
      }

      const liveKeys = (effect: string) =>
        user.permission_grants.filter((grant) => grant.effect === effect).map((grant) => grant.permission.key);

      for (const key of liveKeys("allow")) {
        if (isValidPermission(key)) permissions.add(key as Permission);
      }
      // A negação individual vence o papel e a liberação, como na autorização da sessão.
      for (const key of liveKeys("deny")) permissions.delete(key as Permission);

      return {
        userId: user.id,
        status: user.status,
        roles: [...roles],
        permissions: [...permissions],
      };
    });
  }
}

export class RlsPrismaNotificationRepository implements NotificationRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateNotificationInput): Promise<Notification> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaNotificationRepository(tx).create(input),
    );
  }

  createMany(inputs: readonly CreateNotificationInput[]): Promise<readonly Notification[]> {
    if (inputs.length === 0) return Promise.resolve([]);
    const tenantIds = new Set(inputs.map((input) => input.tenantId));

    if (tenantIds.size !== 1) {
      return Promise.reject(new Error("createManyNotifications requires a single tenant."));
    }

    const [tenantId] = tenantIds;

    return withTenantRls(this.prismaClient, tenantId ?? "", (tx) =>
      new PrismaNotificationRepository(tx).createMany(inputs),
    );
  }

  listByRecipient(input: NotificationInboxList): Promise<readonly Notification[]> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaNotificationRepository(tx).listByRecipient(input),
    );
  }

  countUnread(input: NotificationInboxScope): Promise<number> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaNotificationRepository(tx).countUnread(input),
    );
  }

  markAsRead(input: NotificationInboxScope & { readonly notificationId: string }): Promise<Notification | null> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaNotificationRepository(tx).markAsRead(input),
    );
  }

  markAllAsRead(input: NotificationInboxScope): Promise<number> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaNotificationRepository(tx).markAllAsRead(input),
    );
  }

  archive(input: NotificationInboxScope & { readonly notificationId: string }): Promise<Notification | null> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaNotificationRepository(tx).archive(input),
    );
  }

  listRecipientCandidates(tenantId: string): Promise<readonly NotificationRecipientCandidate[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaNotificationRepository(tx).listRecipientCandidates(tenantId),
    );
  }
}

export async function createPrismaNotificationRepository(): Promise<RlsPrismaNotificationRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaNotificationRepository(prisma);
}

/**
 * A caixa da pessoa sem as origens escondidas. Vai na CONSULTA, para o limite e a contagem já saírem certos. O aviso sem
 * origem (`NULL`) entra à parte: em SQL, `NOT IN` sozinho o descartaria.
 */
function inboxWhere(input: NotificationInboxScope): Prisma.NotificationWhereInput {
  return {
    tenant_id: input.tenantId,
    recipient_user_id: input.recipientUserId,
    AND: [
      { OR: [{ source_type: null }, { source_type: { notIn: [...input.hiddenSourceTypes] } }] },
      ...(input.hiddenNotificationIds?.length ? [{ id: { notIn: [...input.hiddenNotificationIds] } }] : []),
      // F6 — silêncio da própria pessoa: o assunto silenciado sai do sino/contagem, mas critical nunca sai
      // (MESMO predicado da lista em memória; a contagem usa este mesmo where).
      ...(input.hiddenMutedTypes?.length
        ? [{ OR: [{ type: { notIn: [...input.hiddenMutedTypes] } }, { severity: "critical" }] }]
        : []),
      // F6 — filtro "Silenciadas" da central: exatamente o complemento do que o sino esconde.
      ...(input.onlyMutedTypes !== undefined
        ? [{ type: { in: [...input.onlyMutedTypes] }, severity: { not: "critical" } }]
        : []),
    ],
  };
}

function notificationData(input: CreateNotificationInput) {
  return {
    tenant_id: input.tenantId,
    recipient_user_id: input.recipientUserId,
    type: input.type,
    title: input.title,
    message: input.message,
    severity: input.severity ?? "info",
    source_type: input.sourceType ?? null,
    source_id: input.sourceId ?? null,
    action_url: input.actionUrl ?? null,
    metadata: toJsonObject(input.metadata ?? {}),
    idempotency_key: input.idempotencyKey ?? null,
  };
}

function mapNotificationRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly recipient_user_id: string;
  readonly type: string;
  readonly title: string;
  readonly message: string;
  readonly severity: string;
  readonly status: string;
  readonly source_type: string | null;
  readonly source_id: string | null;
  readonly action_url: string | null;
  readonly metadata: unknown;
  readonly read_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): Notification {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    recipientUserId: record.recipient_user_id,
    type: record.type,
    title: record.title,
    message: record.message,
    severity: record.severity as NotificationSeverity,
    status: record.status as NotificationStatus,
    sourceType: record.source_type ?? undefined,
    sourceId: record.source_id ?? undefined,
    actionUrl: record.action_url ?? undefined,
    metadata: isRecord(record.metadata) ? record.metadata : {},
    readAt: record.read_at ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function toJsonObject(input: Record<string, unknown>): Prisma.InputJsonObject {
  return input as Prisma.InputJsonObject;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
