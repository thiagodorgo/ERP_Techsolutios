import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export const NOTIFICATION_STATUSES = ["unread", "read", "archived"] as const;
export const NOTIFICATION_SEVERITIES = ["info", "success", "warning", "critical"] as const;

// B-CONFIGURACOES-USUARIO (F6) — o que a lista faz com os assuntos que a própria pessoa silenciou
// (/me/preferences `mutedNotifications`): `exclude` = sino e contagem (padrão); `only` = o filtro "Silenciadas" da
// central; `include` = tudo (nada se perde). Aviso crítico nunca sai do sino, mesmo com o assunto silenciado.
export const NOTIFICATION_MUTED_FILTERS = ["exclude", "only", "include"] as const;

export type NotificationMutedFilter = (typeof NOTIFICATION_MUTED_FILTERS)[number];

export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export type JsonRecord = Record<string, unknown>;

const CHECKLIST_KEYS = ["eventId", "eventName", "correlationId", "occurredAt", "runId", "templateId", "status"] as const;

// B-SEG-USUARIO-ALVO B0 — os dados que cada tipo de aviso leva a quem o recebe. Nenhuma chave de pessoa: o sino escolhe
// o destinatário na organização, e não confere se ele alcança quem agiu. Chave fora da lista do tipo não sai.
export const NOTIFICATION_METADATA_ALLOWLIST = {
  "checklist_run.completed": CHECKLIST_KEYS,
  "checklist_run.divergence_reported": CHECKLIST_KEYS,
  "checklist_run.acknowledgement_created": CHECKLIST_KEYS,
  "field_dispatch.checklist_run_failed": ["workOrderId", "checklistId", "reason"],
  "fine.due": ["fineId", "vehicleId", "numeroAuto", "prazoRecurso", "prazoPagamento"],
  "insurance.renewal": ["insurancePolicyId", "vehicleId", "numeroApolice", "vigenciaFim", "windowDays"],
  "inventory.reorder_point": ["itemId", "sku", "saldo", "reorderPoint"],
  "maintenance.due": ["maintenanceOrderId", "vehicleId", "scheduledFor", "nextDueOdometer", "effectiveOdometer"],
  "work_order.unable_to_start": ["workOrderId", "reason"],
  "approval.pending_approval": ["approval_id", "status"],
  "approval.approved": ["approval_id", "status"],
  "approval.rejected": ["approval_id", "status"],
  "scheduled.reminder": ["scheduledNotificationId", "occurrence"],
  "scheduled.notification": ["scheduledNotificationId", "occurrence"],
  "auction.same_person_exception": ["processId", "act"],
  "auction.lot_settled": [],
  "authority.removal_requested": [],
  "authority.removal_new_info": [],
  "impound_exit.same_person": ["processId", "exitId"],
  "impound.payment_review": [],
  "impound.repair_overdue": ["processId", "presentationId"],
  "release.same_person_approval": ["processId", "releaseId"],
  "release.approval_undone": ["processId", "releaseId"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type NotificationType = keyof typeof NOTIFICATION_METADATA_ALLOWLIST;
export const NOTIFICATION_TYPES = Object.keys(NOTIFICATION_METADATA_ALLOWLIST) as readonly NotificationType[];

/** Só as chaves do tipo, e só valor simples (objeto poderia trazer pessoa dentro). Tipo desconhecido: nada. */
export function projectNotificationMetadata(type: string, metadata: JsonRecord): JsonRecord {
  const keys: readonly string[] = Object.hasOwn(NOTIFICATION_METADATA_ALLOWLIST, type)
    ? NOTIFICATION_METADATA_ALLOWLIST[type as NotificationType]
    : [];
  const isPlain = (value: unknown) => value === null || typeof value !== "object";
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(metadata, key) && isPlain(metadata[key])).map((key) => [key, metadata[key]]));
}

export type Notification = {
  readonly id: string;
  readonly tenantId: string;
  readonly recipientUserId: string;
  readonly type: string;
  readonly title: string;
  readonly message: string;
  readonly severity: NotificationSeverity;
  readonly status: NotificationStatus;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly actionUrl?: string;
  readonly metadata: JsonRecord;
  readonly readAt?: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type NotificationActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type NotificationRecipientCandidate = {
  readonly userId: string;
  readonly status: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type CreateNotificationInput = {
  readonly tenantId: string;
  readonly recipientUserId: string;
  readonly type: NotificationType;
  readonly title: string;
  readonly message: string;
  readonly severity?: NotificationSeverity;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly actionUrl?: string;
  readonly metadata?: JsonRecord;
  readonly idempotencyKey?: string;
};

export type ListNotificationFilters = {
  readonly status?: NotificationStatus;
  readonly severity?: NotificationSeverity;
  readonly type?: string;
  readonly sourceType?: string;
  readonly limit?: number;
  readonly offset?: number;
  readonly muted?: NotificationMutedFilter;
};

export class NotificationError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}
