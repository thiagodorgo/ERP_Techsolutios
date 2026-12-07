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

// B-LEG-M08-05 (fatia 21A) — a carta ao proprietário (POST /impound-processes/:id/notifications/:nid/letter), na
// allowlist do backend (`toNotificationLetterDto`). Vive só em memória, na ação de imprimir; nunca em storage.
export type NotificationLetterAddress = {
  readonly street: string;
  readonly number: string | null;
  readonly complement: string | null;
  readonly neighborhood: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly postalCode: string | null;
};

export type NotificationLetterPerson = {
  readonly roleLabel: string | null;
  readonly name: string | null;
  readonly address: NotificationLetterAddress | null;
  readonly documentType: "CPF" | "CNPJ" | null;
  readonly documentNumber: string | null;
};

export type NotificationLetter = {
  readonly source: "dispatch" | "preview";
  readonly restricted: boolean;
  readonly restrictedReason?: "personal_data_permission_required";
  /** Página 1: sempre o proprietário. Telefone só aqui (o molde não imprime Fone do comprador). */
  readonly recipient: NotificationLetterPerson & {
    readonly label: string;
    readonly hasAddress: boolean;
    readonly phone: string | null;
  };
  /** Página 2, quando há comprador ativo. */
  readonly buyer: NotificationLetterPerson | null;
  readonly issuer: {
    readonly organizationName: string | null;
    readonly branchCity: string | null;
    readonly branchAddress: string | null;
    readonly branchPhone: string | null;
    readonly branchEmail: string | null;
    /** Rodapé de sede: endereço, telefone e e-mail da pessoa jurídica da organização ("" quando falta). */
    readonly footer: { readonly address: string; readonly phone: string; readonly email: string };
  };
  readonly marks: { readonly primaryLogoAvailable: boolean };
};
