import type {
  NotificationChannel,
  NotificationKind,
  NotificationStatus,
  ProcessNotification,
} from "./impound.notifications.types.js";
import type { QueueVehicleSummary, ToNotifyItem, ToNotifyResult, TrailResult } from "./impound.notification-queue.js";
import { toDeliverySummaryDto } from "./impound.notification-dispatch.dto.js";

// Labels PT-BR (neutralidade white-label: "proprietário/autoridade/órgão", NUNCA termo de público-alvo/"polícia").
const KIND_LABELS: Record<NotificationKind, string> = {
  OWNER_INITIAL: "Notificação inicial ao proprietário",
  COMPLEMENTARY_EDICT: "Edital complementar",
  AUCTION_EDICT: "Edital de leilão",
  REPAIR_PRESENTATION_OVERDUE: "Reapresentação após reparo vencida",
};

export const STATUS_LABELS: Record<NotificationStatus, string> = {
  DUE: "Devida",
  ISSUED: "Emitida",
  WAIVED: "Dispensada",
  FAILED: "Falha",
};

export const CHANNEL_LABELS: Record<NotificationChannel, string> = {
  POSTAL: "Postal",
  SNE: "Sistema Nacional de Notificações Eletrônicas",
  EDICT: "Edital",
  IN_PERSON: "Pessoalmente",
  PHONE_MESSAGE: "Telefone ou mensagem",
};

// §allowlist: tenant_id NUNCA é exposto (resolvido pelo ator autenticado). Superfície do CONSOLE AUTENTICADO
// (impound:read/notify) — recipient_ref já vem MINIMIZADO (rótulo/máscara). Sem storage_key/token/PII/endereço
// do proprietário. O portal público (owner-portal, PR posterior) usará DTO próprio ainda mais minimizado.
export function toProcessNotificationDto(notification: ProcessNotification) {
  return {
    id: notification.id,
    processId: notification.processId,
    kind: notification.kind,
    kindLabel: KIND_LABELS[notification.kind],
    status: notification.status,
    statusLabel: STATUS_LABELS[notification.status],
    dueAt: notification.dueAt.toISOString(),
    issuedAt: notification.issuedAt ? notification.issuedAt.toISOString() : null,
    channel: notification.channel ?? null,
    channelLabel: notification.channel ? CHANNEL_LABELS[notification.channel] : null,
    recipientRef: notification.recipientRef ?? null,
    reason: notification.reason ?? null,
    issueNote: notification.issueNote ?? null,
    delivery: notification.delivery ? toDeliverySummaryDto(notification.delivery) : { dispatchCount: 0, openDispatches: 0, firstSentAt: null, lastSentAt: null, lastReturnedAt: null, lastResult: null, lastResultLabel: null, returnedUndelivered: false, detailed: false },
    financialInstitutionName: notification.financialInstitutionName ?? null,
    createdBy: notification.createdBy ?? null,
    updatedBy: notification.updatedBy ?? null,
    createdAt: notification.createdAt.toISOString(),
    updatedAt: notification.updatedAt.toISOString(),
  };
}

export function toProcessNotificationListDto(notifications: readonly ProcessNotification[]) {
  return { items: notifications.map(toProcessNotificationDto) };
}

// B-LEG-M05-06 F1 (R1 C3 / R-1874 NG-02) — resposta 201 do registro antecipado: conjunto EXATO de 9 chaves.
// recipientRef e issueNote ficam DE FORA (§2.8); storage/AR/PII nunca entram. A trilha de leitura (GET) mantém o
// DTO completo de console.
export function toRegisterPerformedDto(notification: ProcessNotification) {
  return {
    id: notification.id,
    processId: notification.processId,
    kind: notification.kind,
    status: notification.status,
    dueAt: notification.dueAt.toISOString(),
    issuedAt: notification.issuedAt ? notification.issuedAt.toISOString() : null,
    channel: notification.channel ?? null,
    createdAt: notification.createdAt.toISOString(),
    createdBy: notification.createdBy ?? null,
  };
}

// B-LEG-M01-08 — resumo do veículo nas filas. §allowlist: processo e veículo, nunca tenant_id nem dado de pessoa.
function toVehicleDto(vehicle: QueueVehicleSummary) {
  return {
    processId: vehicle.processId,
    plate: vehicle.plate ?? null,
    brand: vehicle.brand ?? null,
    model: vehicle.model ?? null,
    color: vehicle.color ?? null,
    enteredAt: vehicle.enteredAt ? vehicle.enteredAt.toISOString() : null,
    processStatus: vehicle.processStatus,
  };
}

function toToNotifyItemDto(item: ToNotifyItem) {
  return {
    ...toVehicleDto(item.vehicle),
    kind: item.kind,
    kindLabel: KIND_LABELS[item.kind],
    dueAt: item.dueAt.toISOString(),
    overdue: item.overdue,
    daysToDue: item.daysToDue,
    notificationId: item.notificationId ?? null,
    notificationStatus: item.notificationStatus ?? null,
    notificationStatusLabel: item.notificationStatus ? STATUS_LABELS[item.notificationStatus] : null,
    notificationReason: item.notificationReason ?? null,
    notificationChannel: item.notificationChannel ?? null,
  };
}

export function toToNotifyResultDto(result: ToNotifyResult) {
  return {
    items: result.items.map(toToNotifyItemDto),
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    counts: result.counts,
    lastAutomaticRefreshAt: "lastAutomaticRefreshAt" in result && result.lastAutomaticRefreshAt instanceof Date ? result.lastAutomaticRefreshAt.toISOString() : null,
    nextAutomaticRefreshAt: "nextAutomaticRefreshAt" in result && result.nextAutomaticRefreshAt instanceof Date ? result.nextAutomaticRefreshAt.toISOString() : null,
    preferredChannel: "preferredChannel" in result ? result.preferredChannel ?? null : null,
  };
}

export function toTrailResultDto(result: TrailResult) {
  return {
    items: result.items.map((item) => ({ ...toProcessNotificationDto(item.notification), vehicle: toVehicleDto(item.vehicle) })),
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    counts: result.counts,
    deliveryCounts: result.deliveryCounts,
  };
}
