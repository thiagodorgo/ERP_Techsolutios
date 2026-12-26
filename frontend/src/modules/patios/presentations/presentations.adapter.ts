import type { PresentationChannel, PresentationItem, PresentationList, PresentationNotification, PresentationNotificationStatus, PresentationState, PresentationTarget, PresentationVehicle } from "./presentations.types";

type Raw = Record<string, unknown>;
const STATES: readonly PresentationState[] = ["OPEN", "OVERDUE", "NOTIFIED", "PRESENTED", "VOIDED"];
const NOTIFICATION_STATES: readonly PresentationNotificationStatus[] = ["DUE", "ISSUED", "WAIVED", "FAILED"];
const CHANNELS: readonly PresentationChannel[] = ["POSTAL", "SNE", "EDICT", "IN_PERSON"];
const TARGETS: readonly PresentationTarget[] = ["vencidas", "no-prazo", "sem-notificacao", "apresentados", "anuladas"];

export const STATE_LABELS: Record<PresentationState, string> = {
  OPEN: "No prazo",
  OVERDUE: "Vencida",
  NOTIFIED: "Notificado",
  PRESENTED: "Apresentado",
  VOIDED: "Anulada",
};
export const TARGET_LABELS: Record<PresentationTarget, string> = { vencidas: "Apresentação vencida", "no-prazo": "No prazo", "sem-notificacao": "Vencidas sem notificação emitida", apresentados: "Apresentados", anuladas: "Anuladas" };
export const STATE_TONES: Record<PresentationState, { readonly bg: string; readonly fg: string }> = {
  OPEN: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" },
  OVERDUE: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-danger)" },
  NOTIFIED: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" },
  PRESENTED: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-success)" },
  VOIDED: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-pending)" },
};

export function presentationStateTone(item: PresentationItem) {
  return STATE_TONES[item.overdue ? "OVERDUE" : item.state];
}

const asRecord = (value: unknown): Raw | null => value && typeof value === "object" && !Array.isArray(value) ? value as Raw : null;
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value : null;
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null => typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : null;

function vehicleOf(value: unknown): PresentationVehicle {
  const raw = asRecord(value);
  return { plate: text(raw?.plate), brand: text(raw?.brand), model: text(raw?.model), color: text(raw?.color) };
}

function notificationOf(value: unknown): PresentationNotification | null {
  const raw = asRecord(value);
  const id = text(raw?.id);
  const status = oneOf(raw?.status, NOTIFICATION_STATES);
  if (!raw || !id || !status) return null;
  return { id, status, issuedAt: text(raw.issuedAt), channel: oneOf(raw.channel, CHANNELS), note: text(raw.note) };
}

export function adaptPresentationsResponse(response: unknown): PresentationList {
  const outer = asRecord(response);
  const record = asRecord(outer?.data) ?? outer;
  const total = record?.total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
    return { items: [], total: 0 };
  }
  const items: PresentationItem[] = [];
  for (const entry of Array.isArray(record?.items) ? record.items : []) {
    const raw = asRecord(entry);
    const id = text(raw?.id);
    const processId = text(raw?.processId);
    const dueAt = text(raw?.dueAt);
    const state = oneOf(raw?.state, STATES);
    if (!id || !processId || !dueAt || !state) continue;
    const version = typeof raw?.version === "number" && Number.isInteger(raw.version) && raw.version >= 1 ? raw.version : null;
    items.push({ id, processId, releaseId: text(raw?.releaseId), dueAt, version, presentedAt: text(raw?.presentedAt), voidedAt: text(raw?.voidedAt), voidReason: text(raw?.voidReason), state, overdue: typeof raw?.overdue === "boolean" ? raw.overdue : state === "OVERDUE", vehicle: vehicleOf(raw?.vehicle), notification: notificationOf(raw?.notification) });
  }
  return { items, total };
}

export function readTarget(value: string | null): PresentationTarget | null {
  return value && (TARGETS as readonly string[]).includes(value) ? value as PresentationTarget : null;
}

export function targetFilter(target: PresentationTarget | null): { state?: PresentationState; notified?: boolean } {
  if (target === "vencidas") return { state: "OVERDUE" };
  if (target === "no-prazo") return { state: "OPEN" };
  if (target === "sem-notificacao") return { state: "OVERDUE", notified: false };
  if (target === "apresentados") return { state: "PRESENTED" };
  if (target === "anuladas") return { state: "VOIDED" };
  return {};
}

export function presentationsQuery(target: PresentationTarget | null, page: number, pageSize: number): string {
  const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  const filter = targetFilter(target);
  if (filter.state) params.set("state", filter.state);
  if (filter.notified !== undefined) params.set("notified", String(filter.notified));
  return params.toString();
}
export const presentationCountQuery = (target: PresentationTarget): string => presentationsQuery(target, 1, 1);

const dateFormatter = (withTime: boolean) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}) });
export function formatInstantDate(value: string | null): string { const date = value ? new Date(value) : null; return date && !Number.isNaN(date.getTime()) ? dateFormatter(false).format(date) : "—"; }
export function formatInstantDateTime(value: string | null): string { const date = value ? new Date(value) : null; return date && !Number.isNaN(date.getTime()) ? dateFormatter(true).format(date) : "—"; }
// F2 — o dia escolhido vira o fim do dia útil em São Paulo (o "vencida" do servidor compara due_at < agora).
export function dueAtFromBusinessDay(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const calendar = new Date(`${day}T12:00:00.000Z`);
  if (Number.isNaN(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== day) return null;
  return new Date(`${day}T23:59:59.999-03:00`).toISOString();
}
function businessDay(value: Date): string { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(value); }
export function daysUntil(dueAt: string, now: Date): number { const [ny, nm, nd] = businessDay(now).split("-").map(Number); const [dy, dm, dd] = businessDay(new Date(dueAt)).split("-").map(Number); return Math.round((Date.UTC(dy!, dm! - 1, dd) - Date.UTC(ny!, nm! - 1, nd)) / 86400000); }
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
export function presentationDueLabel(item: PresentationItem, now: Date): string {
  if (item.state === "PRESENTED") return `apresentado em ${formatInstantDate(item.presentedAt)}`;
  if (item.state === "VOIDED") return "anulada";
  const days = daysUntil(item.dueAt, now);
  if (days < 0) return `vencida há ${plural(Math.abs(days), "dia")}`;
  if (days === 0) return "vence hoje";
  return `vence em ${plural(days, "dia")}`;
}
export function presentationNotificationLabel(notification: PresentationNotification | null): string { return notification ? notification.status === "ISSUED" ? `Emitida ${formatInstantDate(notification.issuedAt)}` : "Devida" : "—"; }
export function presentationVehicleLabel(vehicle: PresentationVehicle): string { return [vehicle.brand, vehicle.model, vehicle.color].filter(Boolean).join(" · ") || "Veículo sem identificação"; }
const CHANNEL_LABELS: Record<PresentationChannel, string> = { POSTAL: "Postal", SNE: "SNE", EDICT: "Edital", IN_PERSON: "Presencial" };
export function presentationNotificationDetail(notification: PresentationNotification | null): string { if (!notification) return "sem notificação aberta"; if (notification.status !== "ISSUED") return "devida, ainda não emitida"; return `emitida em ${formatInstantDate(notification.issuedAt)} · ${notification.channel ? CHANNEL_LABELS[notification.channel] : "—"}`; }
