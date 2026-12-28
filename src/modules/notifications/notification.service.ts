import type { DomainEventEnvelope } from "../../infra/events/domain-event.types.js";
import { env } from "../../config/env.js";
import { recordCloudUsageBestEffort } from "../cloud-usage/cloud-usage.service.js";
import type {
  CreateNotificationInput,
  ListNotificationFilters,
  Notification,
  NotificationActorContext,
  NotificationError,
  NotificationRecipientCandidate,
} from "./notification.types.js";
import { NotificationError as NotificationRouteError, projectNotificationMetadata } from "./notification.types.js";
import {
  InMemoryNotificationRepository,
  type NotificationInboxScope,
  type NotificationRepository,
} from "./notification.repository.js";
import { hiddenFleetSources } from "./fleet-notice-access.js";
import { NotificationRecipientResolver } from "./notification.recipient-resolver.js";
import { hideUnreadableWorkOrders, type ReadableWorkOrdersResolver } from "./notification.work-order-visibility.js";

import {
  hideUnreadableRemovalNotices, removalNoticeResolver, REMOVAL_NOTICE_SOURCE, REMOVAL_OPENING_NOTICE,
  type ReadableRemovalNoticesResolver,
} from "./notification.removal-visibility.js";

/** F6 — lê os assuntos que a própria pessoa silenciou na conta dela (lista já normalizada e fechada). */
export type MutedSubjectsReader = (actor: { readonly tenantId: string; readonly userId: string }) => Promise<readonly string[]>;

export class NotificationService {
  constructor(
    private readonly repository: NotificationRepository,
    private readonly recipientResolver = new NotificationRecipientResolver(repository),
    // B-SEG-OS-PATIO — montado só na raiz com banco; em memória não há alcance gravado.
    private readonly readableWorkOrders?: ReadableWorkOrdersResolver,
    private readonly readableRemovalNotices?: ReadableRemovalNoticesResolver,
    // B-CONFIGURACOES-USUARIO (F6) — sem leitor, ninguém silencia (serviço em memória padrão).
    private readonly readMutedSubjects?: MutedSubjectsReader,
  ) {}

  async createNotification(input: CreateNotificationInput): Promise<Notification> {
    const notification = await this.repository.create({
      ...input,
      metadata: sanitizeNotificationMetadata(input.metadata),
    });

    recordNotificationUsage(notification);

    return notification;
  }

  async createManyNotifications(inputs: readonly CreateNotificationInput[]): Promise<readonly Notification[]> {
    const notifications = await this.repository.createMany(
      inputs.map((input) => ({
        ...input,
        metadata: sanitizeNotificationMetadata(input.metadata),
      })),
    );

    for (const notification of notifications) {
      recordNotificationUsage(notification);
    }

    return notifications;
  }

  async listMyNotifications(actor: NotificationActorContext, filters: ListNotificationFilters = {}): Promise<readonly Notification[]> {
    // F6 — padrão do sino: exclui os assuntos silenciados pela pessoa (crítico nunca sai). `only` é o filtro
    // "Silenciadas" da central e `include` traz tudo (nada se perde). O MESMO recorte vale para a contagem.
    const mutedMode = filters.muted ?? "exclude";
    const mutedTypes = mutedMode === "include" ? [] : await this.readMutedSubjectsSafe(actor);
    const notifications = await this.repository.listByRecipient({
      ...await this.inboxScope(actor, filters.status),
      ...(mutedMode === "only" ? { onlyMutedTypes: mutedTypes } : { hiddenMutedTypes: mutedTypes }),
      filters,
    });
    return hideUnreadableRemovalNotices(this.readableRemovalNotices, actor, await hideUnreadableWorkOrders(this.readableWorkOrders, actor, notifications));
  }

  async countUnread(actor: NotificationActorContext): Promise<number> {
    return this.repository.countUnread({
      ...await this.inboxScope(actor, "unread"),
      hiddenMutedTypes: await this.readMutedSubjectsSafe(actor),
    });
  }

  async markAsRead(actor: NotificationActorContext, notificationId: string): Promise<Notification> {
    const notification = await this.repository.markAsRead({
      ...await this.inboxScope(actor),
      notificationId,
    });

    return this.readUpdatedNotification(actor, notification);
  }

  async markAllAsRead(actor: NotificationActorContext): Promise<number> {
    // F6 — "marcar todas" age sobre o que o sino mostra: as silenciadas seguem não lidas (nada se perde).
    return this.repository.markAllAsRead({
      ...await this.inboxScope(actor, "unread"),
      hiddenMutedTypes: await this.readMutedSubjectsSafe(actor),
    });
  }

  private async readMutedSubjectsSafe(actor: { readonly tenantId: string; readonly userId: string }): Promise<readonly string[]> {
    if (!this.readMutedSubjects) return [];
    try {
      return await this.readMutedSubjects(actor);
    } catch {
      // Na dúvida, não silencia: falha ao ler a preferência deixa o sino mostrar tudo (fail-open; nada se perde).
      return [];
    }
  }

  async archiveNotification(actor: NotificationActorContext, notificationId: string): Promise<Notification> {
    const notification = await this.repository.archive({
      ...await this.inboxScope(actor),
      notificationId,
    });

    return this.readUpdatedNotification(actor, notification);
  }

  private async readUpdatedNotification(actor: NotificationActorContext, notification: Notification | null): Promise<Notification> {
    if (!notification) {
      throw new NotificationRouteError(404, "NOTIFICATION_NOT_FOUND", "notification_not_found", "Notification not found.");
    }
    const workOrderVisible = await hideUnreadableWorkOrders(this.readableWorkOrders, actor, [notification]);
    // Uma troca concorrente pode ocorrer depois que a ação já foi gravada.
    const [visible] = await hideUnreadableRemovalNotices(this.readableRemovalNotices, actor, workOrderVisible, { keepRedactedOpening: true });
    return visible!;
  }

  private async inboxScope(actor: NotificationActorContext, status?: ListNotificationFilters["status"]): Promise<NotificationInboxScope> {
    const scope = {
      tenantId: actor.tenantId,
      recipientUserId: actor.userId,
      hiddenSourceTypes: hiddenFleetSources(actor.permissions),
    };
    if (!this.readableRemovalNotices) return scope;

    // Aplica o recorte antes do limite da lista e da contagem.
    const candidates = await this.repository.listByRecipient({
      ...scope, unbounded: true, filters: { sourceType: REMOVAL_NOTICE_SOURCE, type: REMOVAL_OPENING_NOTICE, status },
    });
    const visible = new Set((await hideUnreadableRemovalNotices(this.readableRemovalNotices, actor, candidates)).map(({ id }) => id));
    return { ...scope, hiddenNotificationIds: candidates.filter(({ id }) => !visible.has(id)).map(({ id }) => id) };
  }

  /**
   * Exposes the tenant's recipient candidates (active users with their roles and
   * permissions) so app-level orchestrators (e.g. fleet alerts) can pick who
   * should receive a batch of notifications. Read-only, tenant-scoped.
   */
  listRecipientCandidates(tenantId: string): Promise<readonly NotificationRecipientCandidate[]> {
    return this.repository.listRecipientCandidates(tenantId);
  }

  async createFromDomainEvent(event: DomainEventEnvelope): Promise<readonly Notification[]> {
    const template = notificationTemplateFor(event);
    if (!template || !event.tenantId) return [];

    const recipientUserIds = await this.recipientResolver.resolve(event);
    if (recipientUserIds.length === 0) return [];

    return this.createManyNotifications(
      recipientUserIds.map((recipientUserId) => ({
        tenantId: event.tenantId as string,
        recipientUserId,
        type: template.type,
        title: template.title,
        message: template.message,
        severity: template.severity,
        sourceType: template.sourceType,
        sourceId: template.sourceId,
        actionUrl: template.actionUrl,
        idempotencyKey: `${event.id}:${recipientUserId}`,
        metadata: buildEventMetadata(template.type, event),
      })),
    );
  }
}

/** Registra consumo após confirmar a escrita, inclusive para quem usa a transação de outro módulo. */
export function recordNotificationUsage(notification: Notification): void {
  recordCloudUsageBestEffort({
    tenantId: notification.tenantId,
    sourceType: "notification",
    sourceId: notification.id,
    metricKey: "notification.created",
    quantity: 1,
    unit: "count",
    occurredAt: notification.createdAt,
    idempotencyKey: `${notification.id}:notification.created`,
    metadata: {
      type: notification.type,
      severity: notification.severity,
      sourceType: notification.sourceType,
    },
  });
  recordCloudUsageBestEffort({
    tenantId: notification.tenantId,
    sourceType: "notification",
    sourceId: notification.id,
    metricKey: "notifications_count",
    quantity: 1,
    unit: "count",
    occurredAt: notification.createdAt,
    idempotencyKey: `${notification.id}:notifications_count`,
    metadata: {
      type: notification.type,
    },
  });
}

type NotificationTemplate = Pick<
  CreateNotificationInput,
  "type" | "title" | "message" | "severity" | "sourceType" | "sourceId" | "actionUrl"
>;

function notificationTemplateFor(event: DomainEventEnvelope): NotificationTemplate | null {
  const runId = readString(event.payload.runId);

  if (event.name === "checklist_run.completed") {
    return {
      type: "checklist_run.completed",
      title: "Checklist concluido",
      message: "Uma execucao de checklist foi concluida.",
      severity: "success",
      sourceType: "checklist_run",
      sourceId: runId,
      actionUrl: "/operations/checklists",
    };
  }

  if (event.name === "checklist_run.divergence_reported") {
    return {
      type: "checklist_run.divergence_reported",
      title: "Divergencia em checklist",
      message: "Uma execucao de checklist registrou divergencia e requer acompanhamento.",
      severity: "warning",
      sourceType: "checklist_run",
      sourceId: runId,
      actionUrl: "/operations/checklists",
    };
  }

  if (event.name === "checklist_run.acknowledgement_created") {
    return {
      type: "checklist_run.acknowledgement_created",
      title: "Ciencia registrada",
      message: "A ciencia de responsabilidade de uma divergencia foi registrada.",
      severity: "info",
      sourceType: "checklist_run",
      sourceId: runId,
      actionUrl: "/operations/checklists",
    };
  }

  return null;
}

function buildEventMetadata(type: string, event: DomainEventEnvelope) {
  const metadata = sanitizeNotificationMetadata({
    eventId: event.id,
    eventName: event.name,
    correlationId: event.correlationId,
    occurredAt: event.occurredAt,
    runId: readString(event.payload.runId),
    templateId: readString(event.payload.templateId),
    status: readString(event.payload.status),
  });
  return projectNotificationMetadata(type, metadata); // usuario-alvo=sino-escrita
}

const sensitiveKeyPattern =
  /(authorization|access_?token|refresh_?token|password|passwd|pwd|secret|api_?key|token_hash|password_hash|refresh_token_hash|storage_key|storagekey|bucket|private_url|privateurl|path)/i;

export function sanitizeNotificationMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!metadata) return {};

  return compactRecord(sanitizeRecord(metadata));
}

function sanitizeRecord(metadata: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(metadata)) {
    if (sensitiveKeyPattern.test(key)) {
      sanitized[key] = "[REDACTED]";
      continue;
    }

    sanitized[key] = sanitizeValue(value);
  }

  return sanitized;
}

function sanitizeValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sanitizeValue).filter((item) => item !== undefined);
  if (typeof value === "object" && value !== null) return sanitizeRecord(value as Record<string, unknown>);
  return value;
}

function compactRecord(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function readString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

const memoryRepository = new InMemoryNotificationRepository();
let defaultServicePromise: Promise<NotificationService> | undefined;

export function createMemoryNotificationService(): NotificationService {
  return new NotificationService(memoryRepository);
}

export function getMemoryNotificationRepositoryForTests(): InMemoryNotificationRepository {
  return memoryRepository;
}

export async function createDefaultNotificationService(): Promise<NotificationService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryNotificationService();
  }

  defaultServicePromise ??= createPrismaNotificationService();

  return defaultServicePromise;
}

export function resetNotificationRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaNotificationService(): Promise<NotificationService> {
  const { createPrismaNotificationRepository } = await import("./notification-prisma.repository.js");
  const { prisma } = await import("../../database/prisma.js");
  const repository = await createPrismaNotificationRepository();

  // Import preguiçoso: work-orders já importa este módulo.
  return new NotificationService(
    repository,
    undefined,
    async (actor, workOrderIds) =>
      (await (await import("../work-orders/work-order.service.js")).createDefaultWorkOrderService()).readableWorkOrderIds(actor, workOrderIds),
    removalNoticeResolver(prisma),
    // F6 — os assuntos silenciados moram nas preferências da conta da própria pessoa (users.ui_preferences →
    // account.mutedNotifications), já normalizados pela lista fechada. Import preguiçoso: account importa os
    // tipos deste módulo; sem ciclo. Falha na leitura ⇒ nada silenciado (fail-open, o sino mostra tudo).
    async (actor) => {
      const { getAccountService } = await import("../account/account.service.js");
      const preferences = await (await getAccountService()).getPreferences({ tenantId: actor.tenantId, userId: actor.userId, roles: [] }, undefined);
      return preferences.mutedNotifications ?? [];
    },
  );
}
