// B-LEG-M01-08 — notificações ao proprietário (console do operador). Espelha os DTOs REAIS do backend:
// GET /impound-notifications/to-notify, GET /impound-notifications e GET/POST /impound-processes/:id/received-documents.
// As situações são as FIXAS do ERP (Devida · Emitida · Dispensada · Falha); nenhum dado de pessoa vem nestas listas
// (o cadastro do proprietário é de outro bloco). D-007: nada aqui é fabricado — campo ausente fica ausente.

export type NotificationKind = "OWNER_INITIAL" | "COMPLEMENTARY_EDICT" | "AUCTION_EDICT";
export type NotificationStatus = "DUE" | "ISSUED" | "WAIVED" | "FAILED";
export type NotificationChannel = "POSTAL" | "SNE" | "EDICT" | "IN_PERSON";

export type QueueVehicle = {
  readonly processId: string;
  readonly plate: string | null;
  readonly brand: string | null;
  readonly model: string | null;
  readonly color: string | null;
  readonly enteredAt: string | null;
  readonly processStatus: string;
};

export type ToNotifyItem = QueueVehicle & {
  readonly kind: NotificationKind;
  readonly kindLabel: string;
  readonly dueAt: string;
  readonly overdue: boolean;
  readonly daysToDue: number;
  readonly notificationId: string | null;
  readonly notificationStatus: NotificationStatus | null;
  readonly notificationStatusLabel: string | null;
  readonly notificationReason: string | null;
  readonly notificationChannel: NotificationChannel | null;
};

export type ToNotifyCounts = {
  readonly overdue: number;
  readonly dueSoon: number;
  readonly due8To14: number;
  readonly due15To21: number;
  readonly dueAfter21: number;
  readonly all: number;
};

export type ToNotifyResult = {
  readonly items: readonly ToNotifyItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly counts: ToNotifyCounts;
  readonly lastAutomaticRefreshAt: string | null;
  readonly nextAutomaticRefreshAt: string | null;
  readonly preferredChannel: NotificationChannel | null;
};

export type TrailItem = {
  readonly id: string;
  readonly processId: string;
  readonly kind: NotificationKind;
  readonly kindLabel: string;
  readonly status: NotificationStatus;
  readonly statusLabel: string;
  readonly dueAt: string;
  readonly issuedAt: string | null;
  readonly channel: NotificationChannel | null;
  readonly channelLabel: string | null;
  readonly recipientRef: string | null;
  readonly reason: string | null;
  readonly vehicle: QueueVehicle;
};

export type TrailCounts = Readonly<Record<NotificationStatus, number>>;

export type TrailResult = {
  readonly items: readonly TrailItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly counts: TrailCounts;
};

export type ReceivedDocumentResponseState = "NONE" | "OPEN" | "DUE_TODAY" | "OVERDUE";

export type ReceivedDocument = {
  readonly id: string;
  readonly processId: string;
  readonly receivedOn: string;
  readonly description: string;
  readonly sender: string | null;
  readonly responseDueOn: string | null;
  readonly responseState: ReceivedDocumentResponseState;
  readonly createdAt: string;
  readonly voided: boolean;
  readonly voidedAt: string | null;
  readonly voidReason: string | null;
};

export type NotificationsApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

// Estado de carga de cada lista (§7): carregando · pronto · vazio é "pronto com 0" · erro · sem permissão.
export type LoadStatus = "loading" | "ready" | "error" | "forbidden";

// Bloco clicável que filtra a lista (D-PADRAO-BLOCOS-CLICAVEIS). "a-notificar:*" age na fila; "situacao:*" na trilha.
export type NotificationsTarget = "vencidas" | "vencem-7-dias" | "vencem-8-14" | "vencem-15-21" | "vencem-depois-21" | "a-notificar" | "registradas" | "devidas" | "emitidas" | "dispensadas" | "falharam";
