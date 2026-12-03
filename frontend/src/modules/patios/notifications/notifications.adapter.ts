import type {
  NotificationChannel,
  NotificationKind,
  NotificationStatus,
  NotificationsTarget,
  QueueVehicle,
  ReceivedDocument,
  ReceivedDocumentResponseState,
  ToNotifyItem,
  ToNotifyResult,
  TrailCounts,
  TrailItem,
  TrailResult,
} from "./notifications.types";

// B-LEG-M01-08 — leitura DEFENSIVA dos DTOs (D-007): linha sem id/processo é descartada, nunca completada; número
// ausente vira 0 só nas contagens que o servidor manda (a contagem não é inventada aqui).

type Raw = Record<string, unknown>;

const KINDS: readonly NotificationKind[] = ["OWNER_INITIAL", "COMPLEMENTARY_EDICT", "AUCTION_EDICT"];
const STATUSES: readonly NotificationStatus[] = ["DUE", "ISSUED", "WAIVED", "FAILED"];
const CHANNELS: readonly NotificationChannel[] = ["POSTAL", "SNE", "EDICT", "IN_PERSON"];
const RESPONSE_STATES: readonly ReceivedDocumentResponseState[] = ["NONE", "OPEN", "DUE_TODAY", "OVERDUE"];

export const KIND_LABELS: Record<NotificationKind, string> = {
  OWNER_INITIAL: "Notificação inicial ao proprietário",
  COMPLEMENTARY_EDICT: "Edital complementar",
  AUCTION_EDICT: "Edital de leilão",
};

export const STATUS_LABELS: Record<NotificationStatus, string> = {
  DUE: "Devida",
  ISSUED: "Emitida",
  WAIVED: "Dispensada",
  FAILED: "Falha",
};

export const CHANNEL_OPTIONS: readonly { readonly value: NotificationChannel; readonly label: string }[] = [
  { value: "POSTAL", label: "Postal" },
  { value: "SNE", label: "Sistema Nacional de Notificações Eletrônicas" },
  { value: "EDICT", label: "Edital" },
  { value: "IN_PERSON", label: "Pessoalmente" },
];

export const STATUS_TONES: Record<NotificationStatus, { readonly bg: string; readonly fg: string }> = {
  DUE: { bg: "#FEF3C7", fg: "#B45309" },
  ISSUED: { bg: "#DCFCE7", fg: "#15803D" },
  WAIVED: { bg: "#F1F5F9", fg: "#475569" },
  FAILED: { bg: "#FEF2F2", fg: "#DC2626" },
};

function asRecord(value: unknown): Raw | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function itemsOf(response: unknown): unknown[] {
  const record = asRecord(response);
  return Array.isArray(record?.items) ? record.items : [];
}

function adaptVehicle(raw: Raw | null): QueueVehicle | null {
  const processId = text(raw?.processId);
  if (!raw || !processId) return null;
  return {
    processId,
    plate: text(raw.plate),
    brand: text(raw.brand),
    model: text(raw.model),
    color: text(raw.color),
    enteredAt: text(raw.enteredAt),
    processStatus: text(raw.processStatus) ?? "",
  };
}

export function adaptToNotifyResponse(response: unknown): ToNotifyResult {
  const record = asRecord(response);
  const counts = asRecord(record?.counts);
  const items: ToNotifyItem[] = [];
  for (const entry of itemsOf(response)) {
    const raw = asRecord(entry);
    const vehicle = adaptVehicle(raw);
    const kind = oneOf(raw?.kind, KINDS);
    const dueAt = text(raw?.dueAt);
    if (!raw || !vehicle || !kind || !dueAt) continue;
    const status = oneOf(raw.notificationStatus, STATUSES);
    items.push({
      ...vehicle,
      kind,
      kindLabel: text(raw.kindLabel) ?? KIND_LABELS[kind],
      dueAt,
      overdue: raw.overdue === true,
      daysToDue: num(raw.daysToDue),
      notificationId: text(raw.notificationId),
      notificationStatus: status,
      notificationStatusLabel: status ? (text(raw.notificationStatusLabel) ?? STATUS_LABELS[status]) : null,
      notificationReason: text(raw.notificationReason),
      notificationChannel: oneOf(raw.notificationChannel, CHANNELS),
    });
  }
  return {
    items,
    total: num(record?.total),
    page: num(record?.page) || 1,
    pageSize: num(record?.pageSize) || 25,
    counts: {
      overdue: num(counts?.overdue),
      dueSoon: num(counts?.dueSoon),
      due8To14: num(counts?.due8To14),
      due15To21: num(counts?.due15To21),
      dueAfter21: num(counts?.dueAfter21),
      all: num(counts?.all),
    },
    lastAutomaticRefreshAt: text(record?.lastAutomaticRefreshAt),
    nextAutomaticRefreshAt: text(record?.nextAutomaticRefreshAt),
    preferredChannel: oneOf(record?.preferredChannel, CHANNELS),
  };
}

export type ReturnedLetterPresentation = {
  readonly plate: string;
  readonly reason: string;
  readonly guidance: string;
};

function normalizedReason(reason: string): string {
  return reason.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// Conservador: falha postal + fundamento afirmativo. Nem FAILED sozinho, nem POSTAL sozinho, nem uma negação
// ("carta não devolvida") viram carta devolvida.
export function returnedLetterPresentation(item: ToNotifyItem | TrailItem): ReturnedLetterPresentation | null {
  const trail = "vehicle" in item;
  const status = trail ? item.status : item.notificationStatus;
  const channel = trail ? item.channel : item.notificationChannel;
  const reason = trail ? item.reason : item.notificationReason;
  if (status !== "FAILED" || channel !== "POSTAL" || !reason) return null;
  const normalized = normalizedReason(reason);
  if (/\b(?:nao|sem)\s+(?:foi\s+)?(?:devolvid|retornad)/.test(normalized)) return null;
  const returned = /\b(?:carta|correspondencia)\b.{0,80}\b(?:devolvid|retornad)/.test(normalized)
    || /\b(?:devolucao|retorno)\b.{0,80}\b(?:carta|correspondencia)\b/.test(normalized);
  if (!returned) return null;
  const plate = trail ? item.vehicle.plate : item.plate;
  return {
    plate: plate ?? "veículo sem placa",
    reason,
    guidance: "Próximo passo sugerido: preparar edital complementar.",
  };
}

export function adaptTrailResponse(response: unknown): TrailResult {
  const record = asRecord(response);
  const rawCounts = asRecord(record?.counts);
  const items: TrailItem[] = [];
  for (const entry of itemsOf(response)) {
    const raw = asRecord(entry);
    const id = text(raw?.id);
    const kind = oneOf(raw?.kind, KINDS);
    const status = oneOf(raw?.status, STATUSES);
    const vehicle = adaptVehicle(asRecord(raw?.vehicle));
    const dueAt = text(raw?.dueAt);
    if (!raw || !id || !kind || !status || !vehicle || !dueAt) continue;
    const channel = oneOf(raw.channel, CHANNELS);
    items.push({
      id,
      processId: vehicle.processId,
      kind,
      kindLabel: text(raw.kindLabel) ?? KIND_LABELS[kind],
      status,
      statusLabel: text(raw.statusLabel) ?? STATUS_LABELS[status],
      dueAt,
      issuedAt: text(raw.issuedAt),
      channel,
      channelLabel: channel ? (text(raw.channelLabel) ?? null) : null,
      recipientRef: text(raw.recipientRef),
      reason: text(raw.reason),
      vehicle,
    });
  }
  const counts: TrailCounts = { DUE: num(rawCounts?.DUE), ISSUED: num(rawCounts?.ISSUED), WAIVED: num(rawCounts?.WAIVED), FAILED: num(rawCounts?.FAILED) };
  return { items, total: num(record?.total), page: num(record?.page) || 1, pageSize: num(record?.pageSize) || 25, counts };
}

export function adaptReceivedDocument(entry: unknown): ReceivedDocument | null {
  const raw = asRecord(entry);
  const id = text(raw?.id);
  const processId = text(raw?.processId);
  const receivedOn = text(raw?.receivedOn);
  const description = text(raw?.description);
  if (!raw || !id || !processId || !receivedOn || !description) return null;
  return {
    id,
    processId,
    receivedOn,
    description,
    sender: text(raw.sender),
    responseDueOn: text(raw.responseDueOn),
    responseState: oneOf(raw.responseState, RESPONSE_STATES) ?? "NONE",
    createdAt: text(raw.createdAt) ?? "",
    voided: raw.voided === true,
    voidedAt: text(raw.voidedAt),
    voidReason: text(raw.voidReason),
  };
}

export function adaptReceivedDocumentsResponse(response: unknown): ReceivedDocument[] {
  return itemsOf(response)
    .map(adaptReceivedDocument)
    .filter((document): document is ReceivedDocument => document !== null);
}

// ── formatação (fuso de São Paulo) ──────────────────────────────────────────────────────────────────────────
const dateFormatter = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" });

export function formatInstantDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateFormatter.format(date);
}

// Dia de negócio AAAA-MM-DD → DD/MM/AAAA, sem passar por fuso (é um dia, não um instante).
export function formatBusinessDay(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "—";
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

// Hoje no calendário de São Paulo (AAAA-MM-DD) — teto da data do ofício no formulário.
export function todayBusinessDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

// B-LEG-M01-08 — instante da emissão com a hora REAL do ato. A data vem do operador (para lançar emissão
// retroativa); a hora não é fabricada: hoje = agora; data passada = fim daquele dia em São Paulo (nunca um
// instante futuro — o T12:00:00 fixo gravava futuro antes do meio-dia de SP).
export function issueTimestamp(issuedOn: string, now: Date = new Date()): string | undefined {
  if (!issuedOn) return undefined;
  if (issuedOn === todayBusinessDay(now)) return now.toISOString();
  return `${issuedOn}T23:59:59-03:00`;
}

export function dueLabel(item: Pick<ToNotifyItem, "overdue" | "daysToDue">): string {
  if (item.overdue) {
    const days = Math.abs(item.daysToDue);
    return days === 0 ? "Venceu hoje" : days === 1 ? "Vencida há 1 dia" : `Vencida há ${days} dias`;
  }
  return item.daysToDue === 1 ? "Vence em 1 dia" : `Vence em ${item.daysToDue} dias`;
}

export function queueSituationLabel(item: Pick<ToNotifyItem, "notificationStatusLabel" | "overdue">): string {
  return item.notificationStatusLabel ?? (item.overdue ? "Prazo vencido · entra para registro em até 1 hora" : "Prazo ainda não venceu");
}

export function queueAvailabilityMessage(item: Pick<ToNotifyItem, "notificationId" | "overdue">): string | null {
  if (item.notificationId) return null;
  return item.overdue
    ? "O prazo venceu. A notificação entra para registro na próxima atualização automática da fila, em até 1 hora."
    : "A notificação fica disponível automaticamente quando o prazo vencer. Se o envio já aconteceu, registre agora.";
}

export function vehicleLabel(vehicle: QueueVehicle): string {
  const parts = [vehicle.brand, vehicle.model, vehicle.color].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : "Veículo sem identificação";
}

export function responseLabel(document: Pick<ReceivedDocument, "responseState" | "responseDueOn">): string {
  switch (document.responseState) {
    case "OVERDUE":
      return `Prazo de resposta vencido (${formatBusinessDay(document.responseDueOn)})`;
    case "DUE_TODAY":
      return "Prazo de resposta vence hoje";
    case "OPEN":
      return `Responder até ${formatBusinessDay(document.responseDueOn)}`;
    default:
      return "Sem prazo de resposta";
  }
}

// ── blocos clicáveis → consulta do servidor ─────────────────────────────────────────────────────────────────
export const QUEUE_TARGETS: readonly NotificationsTarget[] = ["vencidas", "vencem-7-dias", "vencem-8-14", "vencem-15-21", "vencem-depois-21", "a-notificar"];
export const TRAIL_TARGETS: readonly NotificationsTarget[] = ["registradas", "devidas", "emitidas", "dispensadas", "falharam"];

export const TARGET_LABELS: Record<NotificationsTarget, string> = {
  vencidas: "Prazo vencido",
  "vencem-7-dias": "Vencem em 7 dias",
  "vencem-8-14": "Vencem em 8 a 14 dias",
  "vencem-15-21": "Vencem em 15 a 21 dias",
  "vencem-depois-21": "Vencem em mais de 21 dias",
  "a-notificar": "A notificar",
  registradas: "Registradas",
  devidas: "Devidas",
  emitidas: "Emitidas",
  dispensadas: "Dispensadas",
  falharam: "Falharam",
};

const TARGET_STATUS: Partial<Record<NotificationsTarget, NotificationStatus>> = {
  devidas: "DUE",
  emitidas: "ISSUED",
  dispensadas: "WAIVED",
  falharam: "FAILED",
};

export function readTarget(value: string | null): NotificationsTarget | null {
  return value && (value in TARGET_LABELS) ? (value as NotificationsTarget) : null;
}

export function isQueueTarget(target: NotificationsTarget | null): boolean {
  return target === null || QUEUE_TARGETS.includes(target);
}

export function toNotifyQuery(target: NotificationsTarget | null, plate: string, page: number, pageSize: number): string {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (target === "vencidas") params.set("window", "overdue");
  if (target === "vencem-7-dias") params.set("window", "due_soon");
  if (target === "vencem-8-14") params.set("window", "due_8_14");
  if (target === "vencem-15-21") params.set("window", "due_15_21");
  if (target === "vencem-depois-21") params.set("window", "due_after_21");
  if (plate.trim()) params.set("plate", plate.trim());
  return params.toString();
}

export function trailQuery(target: NotificationsTarget | null, plate: string, page: number, pageSize: number): string {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  const status = target ? TARGET_STATUS[target] : undefined;
  if (status) params.set("status", status);
  if (plate.trim()) params.set("plate", plate.trim());
  return params.toString();
}
