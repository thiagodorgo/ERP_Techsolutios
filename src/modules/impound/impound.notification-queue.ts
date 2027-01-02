import { deriveBusinessDate } from "../../config/business-time.js";
import { DELIVERY_FILTERS, type DeliveryCounts, type DeliveryFilter } from "./impound.notification-dispatch.js";
import { computeNotificationSchedule } from "./impound.notifications.js";
import {
  NOTIFICATION_KINDS,
  NOTIFICATION_STATUSES,
  NotificationError,
  type NotificationChannel,
  type NotificationKind,
  type NotificationStatus,
  type ProcessNotification,
} from "./impound.notifications.types.js";

// B-LEG-M01-08 — filas de notificação da organização inteira (paridade com "Veículos a Notificar" e "Controle de
// Notificações" do sistema anterior). Este arquivo é PURO (sem I/O): recebe o retrato dos processos que correm o rito
// e a trilha já materializada, e devolve as linhas, as contagens dos blocos e a página pedida. As situações são as
// FIXAS do ERP (DUE · ISSUED · WAIVED · FAILED); nenhuma situação nova nasce aqui (o cadastro livre do velho não é
// recriado). O prazo vem do regime capturado no processo — a mesma função pura que a varredura usa
// (`computeNotificationSchedule`), nunca um número escrito aqui.

const MS_PER_DAY = 86_400_000;
// "Vencem em breve" = até 7 dias no calendário, o mesmo número que a linha mostra. Só organiza a fila: quem diz se o
// prazo venceu continua sendo o instante gravado (`overdue`).
export const DUE_SOON_WINDOW_DAYS = 7;
export const QUEUE_MAX_PAGE_SIZE = 100;
export const QUEUE_DEFAULT_PAGE_SIZE = 25;
// B-LEG-M01-08 (achado da conferência) — teto do número da página. Sem teto, OFFSET=(page-1)*pageSize
// estoura o bigint do Postgres (P2010/22P02) em vez de responder 400. 1.000.000 de páginas × 100 = 1e8
// linhas — muito além de qualquer uso real da tela e longe do limite do bigint.
export const QUEUE_MAX_PAGE = 1_000_000;

// Resumo do veículo do processo — só o que a fila mostra. Sem proprietário: o cadastro de pessoas do processo é do
// M08 (ainda não está no ERP); o endereço para notificar segue a regra de endereço do dono quando o M08 entrar.
export type QueueVehicleSummary = {
  readonly processId: string;
  readonly plate?: string;
  readonly brand?: string;
  readonly model?: string;
  readonly color?: string;
  readonly enteredAt?: Date;
  readonly processStatus: string;
};

// Processo que ainda corre o rito (entrada registrada, não congelado, não suspenso por ordem judicial, perfil
// público), com os prazos do regime capturado na abertura.
export type ToNotifyCandidate = QueueVehicleSummary & {
  readonly enteredAt: Date;
  readonly ownerNotifDays: number;
  readonly noticeEdictDay: number;
};

export type ToNotifySnapshot = {
  readonly candidates: readonly ToNotifyCandidate[];
  // Trilha já materializada destes processos (qualquer situação).
  readonly notifications: readonly ProcessNotification[];
};

export type ToNotifyWindow = "overdue" | "due_soon" | "due_8_14" | "due_15_21" | "due_after_21";

export type ToNotifyItem = {
  readonly vehicle: QueueVehicleSummary;
  readonly kind: NotificationKind;
  readonly dueAt: Date;
  readonly overdue: boolean;
  // Dias de calendário (São Paulo) de hoje até o dia do prazo; negativo = vencida há N dias. Zero é hoje, e pode ser
  // antes ou depois da hora: quem separa os dois é `overdue`.
  readonly daysToDue: number;
  // Quando a varredura já materializou o marco (DUE ou FAILED), a linha carrega a notificação para as ações.
  readonly notificationId?: string;
  readonly notificationStatus?: NotificationStatus;
  // Fundamento/canal da notificação correspondente à MESMA chave processo+tipo. A fila os transporta por
  // allowlist para explicar uma falha sem depender da página auxiliar da trilha.
  readonly notificationReason?: string;
  readonly notificationChannel?: NotificationChannel;
};

export type ToNotifyQuery = {
  readonly window?: ToNotifyWindow;
  readonly kind?: NotificationKind;
  readonly plate?: string;
  readonly page: number;
  readonly pageSize: number;
};

export type ToNotifyResult = {
  readonly items: readonly ToNotifyItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly counts: {
    readonly overdue: number;
    readonly dueSoon: number;
    readonly due8To14: number;
    readonly due15To21: number;
    readonly dueAfter21: number;
    readonly all: number;
  };
};

export type TrailItem = {
  readonly notification: ProcessNotification;
  readonly vehicle: QueueVehicleSummary;
};

export type TrailQuery = {
  readonly status?: NotificationStatus;
  readonly kind?: NotificationKind;
  readonly plate?: string;
  // B-LEG-M08-05 (E4.5) — situação de entrega; soma-se aos outros filtros ANTES da paginação.
  readonly delivery?: DeliveryFilter;
  readonly page: number;
  readonly pageSize: number;
};

export type TrailPage = {
  readonly items: readonly TrailItem[];
  readonly total: number;
};

export type TrailCounts = Readonly<Record<NotificationStatus, number>>;

export type TrailResult = TrailPage & {
  readonly page: number;
  readonly pageSize: number;
  readonly counts: TrailCounts;
  // B-LEG-M08-05 (E4.5) — respeita tipo e placa (como `counts`); ignora `status` e `delivery`.
  readonly deliveryCounts: DeliveryCounts;
};

// Placa comparada sem hífen, espaço nem caixa — a mesma placa digitada de dois jeitos acha o mesmo veículo.
export function normalizePlateQuery(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.replace(/[^0-9a-z]/gi, "").toUpperCase();
  return normalized.length > 0 ? normalized : undefined;
}

export function plateMatches(plate: string | undefined, query: string | undefined): boolean {
  if (!query) return true;
  return (normalizePlateQuery(plate) ?? "").includes(query);
}

// Monta a fila "Veículos a Notificar": para cada processo que corre o rito, cada marco do regime que AINDA não foi
// emitido nem dispensado vira uma linha com o prazo. Marco com prazo ausente/<=0 não existe (o motor o omite —
// nunca se fabrica data). Ordem: o prazo mais antigo primeiro.
export function buildToNotifyItems(snapshot: ToNotifySnapshot, now: Date): readonly ToNotifyItem[] {
  const byProcessKind = new Map<string, ProcessNotification>();
  for (const notification of snapshot.notifications) {
    byProcessKind.set(`${notification.processId}:${notification.kind}`, notification);
  }
  const items: ToNotifyItem[] = [];
  for (const candidate of snapshot.candidates) {
    const schedule = computeNotificationSchedule(candidate.enteredAt, {
      ownerNotifDays: candidate.ownerNotifDays,
      noticeEdictDay: candidate.noticeEdictDay,
    });
    for (const mark of schedule) {
      const existing = byProcessKind.get(`${candidate.processId}:${mark.kind}`);
      if (existing && (existing.status === "ISSUED" || existing.status === "WAIVED")) continue;
      const dueAt = existing?.dueAt ?? mark.dueAt;
      const deltaMs = dueAt.getTime() - now.getTime();
      items.push({
        vehicle: toVehicleSummary(candidate),
        kind: mark.kind,
        dueAt,
        overdue: deltaMs <= 0,
        daysToDue: calendarDaysBetween(now, dueAt),
        notificationId: existing?.id,
        notificationStatus: existing?.status,
        notificationReason: existing?.reason,
        notificationChannel: existing?.channel,
      });
    }
  }
  return items.sort((left, right) => left.dueAt.getTime() - right.dueAt.getTime() || compareText(left.vehicle.plate, right.vehicle.plate));
}

function calendarDaysBetween(from: Date, to: Date): number {
  const day = (instant: Date) => Date.parse(`${deriveBusinessDate(instant)}T00:00:00Z`);
  return Math.round((day(to) - day(from)) / MS_PER_DAY);
}

export function isDueSoon(item: ToNotifyItem): boolean {
  return !item.overdue && item.daysToDue <= DUE_SOON_WINDOW_DAYS;
}

export function queryToNotify(snapshot: ToNotifySnapshot, query: ToNotifyQuery, now: Date): ToNotifyResult {
  const all = buildToNotifyItems(snapshot, now);
  const plate = normalizePlateQuery(query.plate);
  const scoped = all.filter((item) => (query.kind ? item.kind === query.kind : true) && plateMatches(item.vehicle.plate, plate));
  const counts = {
    overdue: scoped.filter((item) => item.overdue).length,
    dueSoon: scoped.filter(isDueSoon).length,
    due8To14: scoped.filter((item) => item.daysToDue >= 8 && item.daysToDue <= 14).length,
    due15To21: scoped.filter((item) => item.daysToDue >= 15 && item.daysToDue <= 21).length,
    dueAfter21: scoped.filter((item) => item.daysToDue > 21).length,
    all: scoped.length,
  };
  const filtered = query.window === "overdue"
    ? scoped.filter((item) => item.overdue)
    : query.window === "due_soon"
      ? scoped.filter(isDueSoon)
      : query.window === "due_8_14"
        ? scoped.filter((item) => item.daysToDue >= 8 && item.daysToDue <= 14)
        : query.window === "due_15_21"
          ? scoped.filter((item) => item.daysToDue >= 15 && item.daysToDue <= 21)
          : query.window === "due_after_21"
            ? scoped.filter((item) => item.daysToDue > 21)
            : scoped;
  const start = (query.page - 1) * query.pageSize;
  return {
    items: filtered.slice(start, start + query.pageSize),
    total: filtered.length,
    page: query.page,
    pageSize: query.pageSize,
    counts,
  };
}

export function emptyTrailCounts(): Record<NotificationStatus, number> {
  return { DUE: 0, ISSUED: 0, WAIVED: 0, FAILED: 0 };
}

function toVehicleSummary(candidate: QueueVehicleSummary): QueueVehicleSummary {
  return {
    processId: candidate.processId,
    plate: candidate.plate,
    brand: candidate.brand,
    model: candidate.model,
    color: candidate.color,
    enteredAt: candidate.enteredAt,
    processStatus: candidate.processStatus,
  };
}

function compareText(left: string | undefined, right: string | undefined): number {
  return (left ?? "").localeCompare(right ?? "", "pt-BR");
}

// ── validação da querystring (400 com código estável) ───────────────────────────────────────────────────────
type RawQuery = Record<string, unknown>;

function firstString(value: unknown): string | undefined {
  if (Array.isArray(value)) return firstString(value[0]);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parsePositiveInt(value: unknown, field: string, fallback: number, max?: number): number {
  const raw = firstString(value);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_pagination", `${field} must be a positive integer.`);
  }
  const parsed = Number(raw);
  if (parsed < 1 || (max !== undefined && parsed > max)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_pagination", `${field} must be between 1 and ${max ?? "∞"}.`);
  }
  return parsed;
}

function parseKind(value: unknown): NotificationKind | undefined {
  const raw = firstString(value)?.toUpperCase();
  if (raw === undefined) return undefined;
  if (!(NOTIFICATION_KINDS as readonly string[]).includes(raw)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_kind", `kind must be one of: ${NOTIFICATION_KINDS.join(", ")}.`);
  }
  return raw as NotificationKind;
}

function parsePlate(value: unknown): string | undefined {
  const raw = firstString(value);
  if (raw === undefined) return undefined;
  if (raw.length > 20) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_plate", "plate must be at most 20 characters.");
  }
  return raw;
}

export function parseToNotifyQuery(query: RawQuery): ToNotifyQuery {
  const window = firstString(query.window);
  if (window !== undefined && !["overdue", "due_soon", "due_8_14", "due_15_21", "due_after_21"].includes(window)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_window", "window is invalid.");
  }
  return {
    window: window as ToNotifyWindow | undefined,
    kind: parseKind(query.kind),
    plate: parsePlate(query.plate),
    page: parsePositiveInt(query.page, "page", 1, QUEUE_MAX_PAGE),
    pageSize: parsePositiveInt(query.pageSize ?? query.page_size, "pageSize", QUEUE_DEFAULT_PAGE_SIZE, QUEUE_MAX_PAGE_SIZE),
  };
}

export function parseTrailQuery(query: RawQuery): TrailQuery {
  const statusRaw = firstString(query.status)?.toUpperCase();
  if (statusRaw !== undefined && !(NOTIFICATION_STATUSES as readonly string[]).includes(statusRaw)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_status", `status must be one of: ${NOTIFICATION_STATUSES.join(", ")}.`);
  }
  const deliveryRaw = firstString(query.delivery)?.toLowerCase();
  if (deliveryRaw !== undefined && !(DELIVERY_FILTERS as readonly string[]).includes(deliveryRaw)) {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "invalid_delivery_filter", `delivery must be one of: ${DELIVERY_FILTERS.join(", ")}.`);
  }
  return {
    status: statusRaw as NotificationStatus | undefined,
    kind: parseKind(query.kind),
    plate: parsePlate(query.plate),
    // A chave só existe quando o filtro veio (quem compara a consulta inteira não vê campo novo sem filtro).
    ...(deliveryRaw === undefined ? {} : { delivery: deliveryRaw as DeliveryFilter }),
    page: parsePositiveInt(query.page, "page", 1, QUEUE_MAX_PAGE),
    pageSize: parsePositiveInt(query.pageSize ?? query.page_size, "pageSize", QUEUE_DEFAULT_PAGE_SIZE, QUEUE_MAX_PAGE_SIZE),
  };
}
