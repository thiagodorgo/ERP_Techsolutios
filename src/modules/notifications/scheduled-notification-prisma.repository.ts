import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  CreateScheduledNotificationInput,
  ScheduledNotification,
  ScheduledNotificationCentralFilters,
  ScheduledNotificationListFilters,
} from "./scheduled-notification.types.js";
import {
  duplicateClientActionError,
  type HiddenSources,
  type ScheduledNotificationRepository,
} from "./scheduled-notification.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaScheduledNotificationRepository implements ScheduledNotificationRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async create(input: CreateScheduledNotificationInput): Promise<ScheduledNotification> {
    if (input.clientActionId) {
      const existing = await this.client.scheduledNotification.findFirst({
        where: { tenant_id: input.tenantId, client_action_id: input.clientActionId },
      });
      if (existing) return mapRecord(existing);
    }

    try {
      const created = await this.client.scheduledNotification.create({
        data: {
          tenant_id: input.tenantId,
          title: input.title,
          message: input.message,
          notify_at: input.notifyAt,
          remind_before_minutes: input.remindBeforeMinutes ?? null,
          reminder_at: input.reminderAt ?? null,
          visibility: input.visibility,
          custom_recipient_ids: [...input.customRecipientIds] as Prisma.InputJsonValue,
          source_type: input.sourceType ?? null,
          source_id: input.sourceId ?? null,
          status: "pending",
          created_by: input.createdBy,
          client_action_id: input.clientActionId ?? null,
        },
      });
      return mapRecord(created);
    } catch (error) {
      if (isPrismaError(error, "P2002")) {
        throw duplicateClientActionError();
      }
      throw error;
    }
  }

  async findById(tenantId: string, id: string): Promise<ScheduledNotification | null> {
    const record = await this.client.scheduledNotification.findFirst({
      where: { tenant_id: tenantId, id, deleted_at: null },
    });
    return record ? mapRecord(record) : null;
  }

  async listByCreator(
    tenantId: string,
    createdBy: string,
    filters?: ScheduledNotificationListFilters & Partial<HiddenSources>,
  ): Promise<ScheduledNotification[]> {
    const records = await this.client.scheduledNotification.findMany({
      where: { tenant_id: tenantId, created_by: createdBy, deleted_at: null, ...visibleSourcesWhere(filters) },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      take: filters?.limit ?? 20,
      skip: filters?.offset ?? 0,
    });
    return records.map(mapRecord);
  }

  countByCreator(tenantId: string, createdBy: string, filters?: Partial<HiddenSources>): Promise<number> {
    return this.client.scheduledNotification.count({
      where: { tenant_id: tenantId, created_by: createdBy, deleted_at: null, ...visibleSourcesWhere(filters) },
    });
  }

  // CENTRAL tenant-wide (PR-20): qualquer criador, INCLUINDO canceladas (sem gate de deleted_at → histórico).
  async listByTenant(
    tenantId: string,
    filters?: ScheduledNotificationCentralFilters & Partial<HiddenSources>,
  ): Promise<ScheduledNotification[]> {
    const records = await this.client.scheduledNotification.findMany({
      where: centralWhere(tenantId, filters),
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      take: filters?.limit ?? 20,
      skip: filters?.offset ?? 0,
    });
    return records.map(mapRecord);
  }

  countByTenant(tenantId: string, filters?: ScheduledNotificationCentralFilters & Partial<HiddenSources>): Promise<number> {
    return this.client.scheduledNotification.count({ where: centralWhere(tenantId, filters) });
  }

  // soft-cancel tenant-wide ATÔMICO: um único UPDATE que só casa deleted_at NULL ∧ status=pending → nunca
  // cancela uma já-disparada/já-cancelada nem cross-tenant (RLS + where). null quando 0 linhas.
  async cancelCentral(tenantId: string, id: string, filters?: Partial<HiddenSources>): Promise<ScheduledNotification | null> {
    const result = await this.client.scheduledNotification.updateManyAndReturn({
      where: { tenant_id: tenantId, id, deleted_at: null, status: "pending", ...visibleSourcesWhere(filters) },
      data: { status: "cancelled", deleted_at: new Date() },
      limit: 1,
    });
    return result[0] ? mapRecord(result[0]) : null;
  }

  async softCancel(tenantId: string, id: string): Promise<ScheduledNotification | null> {
    const result = await this.client.scheduledNotification.updateManyAndReturn({
      where: { tenant_id: tenantId, id, deleted_at: null },
      data: { status: "cancelled", deleted_at: new Date() },
      limit: 1,
    });
    return result[0] ? mapRecord(result[0]) : null;
  }

  async findDueReminders(tenantId: string, now: Date): Promise<ScheduledNotification[]> {
    const records = await this.client.scheduledNotification.findMany({
      where: {
        tenant_id: tenantId,
        deleted_at: null,
        status: "pending",
        reminder_fired_at: null,
        reminder_at: { not: null, lte: now },
      },
      orderBy: [{ reminder_at: "asc" }, { id: "asc" }],
    });
    return records.map(mapRecord);
  }

  async findDueMain(tenantId: string, now: Date): Promise<ScheduledNotification[]> {
    const records = await this.client.scheduledNotification.findMany({
      where: {
        tenant_id: tenantId,
        deleted_at: null,
        status: "pending",
        fired_at: null,
        notify_at: { lte: now },
      },
      orderBy: [{ notify_at: "asc" }, { id: "asc" }],
    });
    return records.map(mapRecord);
  }

  async markReminderFired(tenantId: string, id: string, firedAt: Date): Promise<void> {
    await this.client.scheduledNotification.updateMany({
      where: { tenant_id: tenantId, id },
      data: { reminder_fired_at: firedAt },
    });
  }

  async markMainFired(tenantId: string, id: string, firedAt: Date): Promise<void> {
    await this.client.scheduledNotification.updateMany({
      where: { tenant_id: tenantId, id },
      data: { fired_at: firedAt, status: "fired" },
    });
  }
}

// withTenantRls por operação: cada chamada carrega app.current_tenant_id → a policy USING/WITH CHECK escopa
// tudo por tenant (espelha RlsPrismaProfessionalStatementRepository).
export class RlsPrismaScheduledNotificationRepository implements ScheduledNotificationRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(input: CreateScheduledNotificationInput): Promise<ScheduledNotification> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).create(input));
  }
  findById(tenantId: string, id: string): Promise<ScheduledNotification | null> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).findById(tenantId, id));
  }
  listByCreator(tenantId: string, createdBy: string, filters?: ScheduledNotificationListFilters & Partial<HiddenSources>): Promise<ScheduledNotification[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).listByCreator(tenantId, createdBy, filters));
  }
  countByCreator(tenantId: string, createdBy: string, filters?: Partial<HiddenSources>): Promise<number> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).countByCreator(tenantId, createdBy, filters));
  }
  listByTenant(tenantId: string, filters?: ScheduledNotificationCentralFilters & Partial<HiddenSources>): Promise<ScheduledNotification[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).listByTenant(tenantId, filters));
  }
  countByTenant(tenantId: string, filters?: ScheduledNotificationCentralFilters & Partial<HiddenSources>): Promise<number> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).countByTenant(tenantId, filters));
  }
  cancelCentral(tenantId: string, id: string, filters?: Partial<HiddenSources>): Promise<ScheduledNotification | null> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).cancelCentral(tenantId, id, filters));
  }
  softCancel(tenantId: string, id: string): Promise<ScheduledNotification | null> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).softCancel(tenantId, id));
  }
  findDueReminders(tenantId: string, now: Date): Promise<ScheduledNotification[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).findDueReminders(tenantId, now));
  }
  findDueMain(tenantId: string, now: Date): Promise<ScheduledNotification[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).findDueMain(tenantId, now));
  }
  markReminderFired(tenantId: string, id: string, firedAt: Date): Promise<void> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).markReminderFired(tenantId, id, firedAt));
  }
  markMainFired(tenantId: string, id: string, firedAt: Date): Promise<void> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaScheduledNotificationRepository(tx).markMainFired(tenantId, id, firedAt));
  }
}

export async function createPrismaScheduledNotificationRepository(): Promise<RlsPrismaScheduledNotificationRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaScheduledNotificationRepository(prisma);
}

// Tira da consulta as origens escondidas da pessoa. A linha sem origem (`NULL`) entra à parte: `NOT IN` a descartaria.
function visibleSourcesWhere(filters: Partial<HiddenSources> | undefined): Prisma.ScheduledNotificationWhereInput {
  return { AND: [{ OR: [{ source_type: null }, { source_type: { notIn: [...(filters?.hiddenSourceTypes ?? [])] } }] }] };
}

// WHERE da CENTRAL: tenant + (situação) + (período sobre notify_at). SEM gate de deleted_at → inclui canceladas
// (histórico). A RLS é a autoridade de isolamento; o tenant_id explícito é defesa-em-camadas.
function centralWhere(
  tenantId: string,
  filters?: ScheduledNotificationCentralFilters & Partial<HiddenSources>,
): Prisma.ScheduledNotificationWhereInput {
  const notifyAt: Prisma.DateTimeFilter = {};
  if (filters?.notifyAtFrom !== undefined) notifyAt.gte = filters.notifyAtFrom;
  if (filters?.notifyAtTo !== undefined) notifyAt.lte = filters.notifyAtTo;
  return {
    tenant_id: tenantId,
    ...visibleSourcesWhere(filters),
    ...(filters?.status !== undefined ? { status: filters.status } : {}),
    ...(notifyAt.gte !== undefined || notifyAt.lte !== undefined ? { notify_at: notifyAt } : {}),
  };
}

function mapRecord(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly title: string;
  readonly message: string;
  readonly notify_at: Date;
  readonly remind_before_minutes: number | null;
  readonly reminder_at: Date | null;
  readonly visibility: string;
  readonly custom_recipient_ids: unknown;
  readonly source_type: string | null;
  readonly source_id: string | null;
  readonly status: string;
  readonly reminder_fired_at: Date | null;
  readonly fired_at: Date | null;
  readonly created_by: string;
  readonly client_action_id: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly deleted_at: Date | null;
}): ScheduledNotification {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    title: record.title,
    message: record.message,
    notifyAt: record.notify_at,
    remindBeforeMinutes: record.remind_before_minutes ?? undefined,
    reminderAt: record.reminder_at ?? undefined,
    visibility: record.visibility,
    customRecipientIds: toStringArray(record.custom_recipient_ids),
    sourceType: record.source_type ?? undefined,
    sourceId: record.source_id ?? undefined,
    status: record.status,
    reminderFiredAt: record.reminder_fired_at ?? undefined,
    firedAt: record.fired_at ?? undefined,
    createdBy: record.created_by,
    clientActionId: record.client_action_id ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at ?? undefined,
  };
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}
