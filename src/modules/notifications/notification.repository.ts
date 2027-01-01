import { randomUUID } from "node:crypto";

import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import type {
  CreateNotificationInput,
  ListNotificationFilters,
  Notification,
  NotificationRecipientCandidate,
  NotificationStatus,
} from "./notification.types.js";

/** De quem é a caixa de avisos e que origens ficam escondidas dela: obrigatório, para nenhum chamador esquecer o recorte. */
export type NotificationInboxScope = {
  readonly tenantId: string;
  readonly recipientUserId: string;
  readonly hiddenSourceTypes: readonly string[];
  readonly hiddenNotificationIds?: readonly string[];
  /** F6 — assuntos (tipos) silenciados pela própria pessoa: saem da lista/contagem; severity=critical nunca sai. */
  readonly hiddenMutedTypes?: readonly string[];
  /** F6 — filtro "Silenciadas" da central: SÓ o que o sino esconde (assunto silenciado e não crítico). */
  readonly onlyMutedTypes?: readonly string[];
};

export type NotificationInboxList = NotificationInboxScope & {
  readonly filters?: ListNotificationFilters;
  readonly unbounded?: boolean;
};

export interface NotificationRepository {
  create(input: CreateNotificationInput): Promise<Notification>;
  createMany(inputs: readonly CreateNotificationInput[]): Promise<readonly Notification[]>;
  listByRecipient(input: NotificationInboxList): Promise<readonly Notification[]>;
  countUnread(input: NotificationInboxScope): Promise<number>;
  markAsRead(input: NotificationInboxScope & { readonly notificationId: string }): Promise<Notification | null>;
  markAllAsRead(input: NotificationInboxScope): Promise<number>;
  archive(input: NotificationInboxScope & { readonly notificationId: string }): Promise<Notification | null>;
  listRecipientCandidates(tenantId: string): Promise<readonly NotificationRecipientCandidate[]>;
}

// No repositório em memória o recorte é opcional: os testes leem a caixa crua para conferir o que foi gravado. O serviço,
// que enxerga só a interface acima, é obrigado a informar.
type InMemoryInboxScope = Omit<NotificationInboxScope, "hiddenSourceTypes"> & Partial<Pick<NotificationInboxScope, "hiddenSourceTypes">>;

export class InMemoryNotificationRepository implements NotificationRepository {
  private readonly notifications = new Map<string, Notification & { readonly idempotencyKey?: string }>();
  private readonly recipientsByTenant = new Map<string, NotificationRecipientCandidate[]>();

  async create(input: CreateNotificationInput): Promise<Notification> {
    if (input.idempotencyKey) {
      const existing = [...this.notifications.values()].find(
        (notification) =>
          notification.tenantId === input.tenantId &&
          notification.recipientUserId === input.recipientUserId &&
          notification.idempotencyKey === input.idempotencyKey,
      );

      if (existing) return existing;
    }

    const now = new Date();
    const notification: Notification & { readonly idempotencyKey?: string } = {
      id: randomUUID(),
      tenantId: input.tenantId,
      recipientUserId: input.recipientUserId,
      type: input.type,
      title: input.title,
      message: input.message,
      severity: input.severity ?? "info",
      status: "unread",
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      actionUrl: input.actionUrl,
      metadata: input.metadata ?? {},
      idempotencyKey: input.idempotencyKey,
      createdAt: now,
      updatedAt: now,
    };

    this.notifications.set(notification.id, notification);

    return notification;
  }

  async createMany(inputs: readonly CreateNotificationInput[]): Promise<readonly Notification[]> {
    const created: Notification[] = [];

    for (const input of inputs) {
      created.push(await this.create(input));
    }

    return created;
  }

  async listByRecipient(input: Omit<NotificationInboxList, "hiddenSourceTypes"> & InMemoryInboxScope): Promise<readonly Notification[]> {
    const offset = input.unbounded ? 0 : (input.filters?.offset ?? 0);
    return [...this.notifications.values()]
      .filter((notification) => isVisibleInInbox(notification, input))
      .filter((notification) => matchesFilters(notification, input.filters))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(offset, input.unbounded ? undefined : offset + (input.filters?.limit ?? 50));
  }

  async countUnread(input: InMemoryInboxScope): Promise<number> {
    return [...this.notifications.values()].filter(
      (notification) =>
        isVisibleInInbox(notification, input) &&
        notification.status === "unread",
    ).length;
  }

  async markAsRead(input: InMemoryInboxScope & { readonly notificationId: string }): Promise<Notification | null> {
    return this.updateStatus(input, "read");
  }

  async markAllAsRead(input: InMemoryInboxScope): Promise<number> {
    let count = 0;

    for (const notification of this.notifications.values()) {
      if (!isVisibleInInbox(notification, input) || notification.status !== "unread") {
        continue;
      }

      this.notifications.set(notification.id, {
        ...notification,
        status: "read",
        readAt: notification.readAt ?? new Date(),
        updatedAt: new Date(),
      });
      count += 1;
    }

    return count;
  }

  async archive(input: InMemoryInboxScope & { readonly notificationId: string }): Promise<Notification | null> {
    return this.updateStatus(input, "archived");
  }

  async listRecipientCandidates(tenantId: string): Promise<readonly NotificationRecipientCandidate[]> {
    return this.recipientsByTenant.get(tenantId) ?? [];
  }

  setRecipientCandidatesForTests(
    tenantId: string,
    candidates: readonly NotificationRecipientCandidate[],
  ): void {
    this.recipientsByTenant.set(tenantId, candidates.map((candidate) => ({ ...candidate })));
  }

  reset(): void {
    this.notifications.clear();
    this.recipientsByTenant.clear();
  }

  private async updateStatus(
    input: InMemoryInboxScope & { readonly notificationId: string },
    status: NotificationStatus,
  ): Promise<Notification | null> {
    const notification = this.notifications.get(input.notificationId);

    if (!notification || !isVisibleInInbox(notification, input)) {
      return null;
    }

    const updated = {
      ...notification,
      status,
      readAt: status === "read" ? notification.readAt ?? new Date() : notification.readAt,
      updatedAt: new Date(),
    };

    this.notifications.set(updated.id, updated);

    return updated;
  }
}

function isVisibleInInbox(notification: Notification, scope: InMemoryInboxScope): boolean {
  if (notification.tenantId !== scope.tenantId || notification.recipientUserId !== scope.recipientUserId) return false;
  if (scope.hiddenNotificationIds?.includes(notification.id)) return false;
  if (isMutedFromInbox(notification, scope.hiddenMutedTypes)) return false;
  if (scope.onlyMutedTypes !== undefined && !isMutedFromInbox(notification, scope.onlyMutedTypes)) return false;
  return notification.sourceType === undefined || !(scope.hiddenSourceTypes ?? []).includes(notification.sourceType);
}

/**
 * F6 — a regra do silêncio, a MESMA da lista e da contagem: assunto silenciado pela própria pessoa some do sino,
 * mas aviso crítico nunca se desliga (plano B-CONFIGURACOES-USUARIO :74). Lista vazia/ausente não silencia nada.
 */
function isMutedFromInbox(notification: Notification, mutedTypes: readonly string[] | undefined): boolean {
  if (!mutedTypes || mutedTypes.length === 0) return false;
  return notification.severity !== "critical" && mutedTypes.includes(notification.type);
}

function matchesFilters(notification: Notification, filters: ListNotificationFilters | undefined): boolean {
  if (!filters) return true;
  if (filters.status && notification.status !== filters.status) return false;
  if (filters.severity && notification.severity !== filters.severity) return false;
  if (filters.type && notification.type !== filters.type) return false;
  if (filters.sourceType && notification.sourceType !== filters.sourceType) return false;
  return true;
}

export function toRecipientCandidate(input: {
  readonly userId: string;
  readonly status: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
}): NotificationRecipientCandidate {
  return input;
}
