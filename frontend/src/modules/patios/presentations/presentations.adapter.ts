import { ApiError } from "../../../services/api/client";
import type { PresentationEvent, PresentationEventKind, RepairPhoto, RepairTerm, PresentationChannel, PresentationItem, PresentationList, PresentationNotification, PresentationNotificationStatus, PresentationState, PresentationTarget, PresentationVehicle } from "./presentations.types";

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

/** A situação na hora da resposta do servidor: o prazo que virou o dia depois do cálculo dele já está vencido. */
export function presentationState(item: PresentationItem, serverNow: Date | string | null | undefined): PresentationState {
  return item.state === "OPEN" && serverNow && daysUntil(item.dueAt, new Date(serverNow)) < 0 ? "OVERDUE" : item.state;
}
export function presentationStateTone(item: PresentationItem, serverNow: Date | string | null | undefined) {
  return STATE_TONES[item.overdue ? "OVERDUE" : presentationState(item, serverNow)];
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
  const monthly = monthlyOf(asRecord(record?.summary)?.monthly);
  return monthly ? { items, total, monthly } : { items, total };
}

// A série vem pronta do servidor. Qualquer ponto ilegível derruba a série inteira: mês a menos seria número inventado.
function monthlyOf(value: unknown): PresentationList["monthly"] | undefined {
  if (!Array.isArray(value)) return undefined;
  const count = (entry: unknown): entry is number => typeof entry === "number" && Number.isInteger(entry) && entry >= 0;
  const points = value.map((entry) => {
    const raw = asRecord(entry);
    return raw && typeof raw.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw.month) && count(raw.onTime) && count(raw.late) ? { month: raw.month, onTime: raw.onTime, late: raw.late } : null;
  });
  return points.every((point) => point !== null) ? points as NonNullable<PresentationList["monthly"]> : undefined;
}

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
export const monthLabel = (month: string): string => `${MONTHS[Number(month.slice(5, 7)) - 1]}/${month.slice(2, 4)}`;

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
/** `serverNow` é a hora do SERVIDOR (`PresentationList.serverNow`). Sem ela, só a situação que ele informou, sem contar dias. */
export function presentationDueLabel(item: PresentationItem, serverNow: Date | string | null | undefined): string {
  if (item.state === "PRESENTED") return `apresentado em ${formatInstantDate(item.presentedAt)}`;
  if (item.state === "VOIDED") return "anulada";
  if (!serverNow) return item.overdue ? "vencida" : "no prazo";
  const days = daysUntil(item.dueAt, new Date(serverNow));
  if (item.overdue && days >= 0) return "vencida";
  if (days < 0) return `vencida há ${plural(Math.abs(days), "dia")}`;
  if (days === 0) return "vence hoje";
  return `vence em ${plural(days, "dia")}`;
}
export function presentationNotificationLabel(notification: PresentationNotification | null): string {
  if (!notification) return "—";
  if (notification.status !== "ISSUED") return "Devida";
  const date = formatInstantDate(notification.issuedAt);
  return date === "—" ? "Emitida" : `Emitida ${date}`;
}
export function presentationVehicleLabel(vehicle: PresentationVehicle): string { return [vehicle.brand, vehicle.model, vehicle.color].filter(Boolean).join(" · ") || "Veículo sem identificação"; }
const CHANNEL_LABELS: Record<PresentationChannel, string> = { POSTAL: "Postal", SNE: "SNE", EDICT: "Edital", IN_PERSON: "Presencial" };
export function presentationNotificationDetail(notification: PresentationNotification | null): string {
  if (!notification) return "sem notificação aberta";
  if (notification.status !== "ISSUED") return "devida, ainda não emitida";
  const date = formatInstantDate(notification.issuedAt);
  const issued = date === "—" ? "emitida, data não informada" : `emitida em ${date}`;
  return notification.channel ? `${issued} · ${CHANNEL_LABELS[notification.channel]}` : issued;
}

export const REPAIR_TERM_TYPE = "REPAIR_PRESENTATION_TERM";
export const EVENT_LABELS: Record<PresentationEventKind, string> = {
  CREATED: "Criada",
  IMPORTED: "Trazida do sistema anterior",
  CORRECTED: "Corrigida",
  NOTIFIED: "Notificação emitida",
  PRESENTED: "Baixada (veículo apresentado)",
  VOIDED: "Anulada",
};
const VERSION_KINDS: Record<string, PresentationEventKind> = { ORIGINAL: "CREATED", LEGACY_IMPORT: "IMPORTED", CORRECTION: "CORRECTED" };
const ACT_KINDS = ["NOTIFIED", "PRESENTED", "VOIDED"] as const;
export const PRESENTATION_HISTORY_FIELDS = {
  vehiclePlate: "Placa", vehicleBrand: "Marca", vehicleModel: "Modelo", vehicleColor: "Cor",
  vehicleChassis: "Chassi", vehicleRenavam: "RENAVAM", ownerName: "Proprietário",
  ownerDocument: "CPF/CNPJ", ownerCnh: "CNH", ownerPhone: "Telefone", ownerPostalCode: "CEP",
  ownerStreet: "Endereço", ownerNumber: "Número", ownerComplement: "Complemento",
  ownerNeighborhood: "Bairro", ownerCity: "Cidade", ownerState: "UF",
  releasedAt: "Data de saída", dueAt: "Prazo de apresentação", repair: "Reparos", note: "Observação",
} as const;
const records = (value: unknown): Raw[] => Array.isArray(value) ? value.map(asRecord).filter((row): row is Raw => row !== null) : [];

/** `GET …/history` → os fatos, do mais antigo ao mais novo. Contrato ilegível → null (a tela mostra erro, nunca histórico vazio). */
export function adaptPresentationHistory(response: unknown): readonly PresentationEvent[] | null {
  const data = asRecord(asRecord(response)?.data);
  if (!data || !Array.isArray(data.versions) || !Array.isArray(data.acts)) return null;
  const events: PresentationEvent[] = [];
  for (const value of data.versions) {
    const row = asRecord(value);
    if (!row || typeof row.kind !== "string" || !Object.hasOwn(VERSION_KINDS, row.kind)) return null;
    const kind = VERSION_KINDS[row.kind];
    const authorName = text(row.authorName);
    const snapshot = presentationHistorySnapshot(row.snapshot);
    if (snapshot === null) return null;
    if (kind) events.push({
      kind,
      at: text(row.recordedAt),
      reason: text(row.reason),
      dueAt: text(asRecord(row.snapshot)?.dueAt),
      version: typeof row.version === "number" ? row.version : null,
      proofId: null,
      ...(snapshot ? { snapshot } : {}),
      ...(authorName ? { authorName } : {}),
      ...(kind === "IMPORTED" ? { originLabel: "importado do sistema antigo" } : {}),
    });
  }
  for (const value of data.acts) {
    const row = asRecord(value);
    if (!row) return null;
    const kind = oneOf(row.kind, ACT_KINDS);
    if (!kind) return null;
    const originLabel = text(row.originLabel);
    const authorName = text(row.authorName);
    if (kind) events.push({ kind, at: text(row.occurredAt), reason: text(row.reason), dueAt: null, version: null, proofId: text(row.proofId), ...(originLabel ? { originLabel } : {}), ...(authorName ? { authorName } : {}) });
  }
  return events.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
}

function presentationHistorySnapshot(value: unknown): PresentationEvent["snapshot"] | null {
  if (value == null) return undefined;
  const source = asRecord(value);
  if (!source) return null;
  const snapshot: Record<string, string | null> = {};
  for (const field of Object.keys(PRESENTATION_HISTORY_FIELDS)) {
    if (!Object.hasOwn(source, field)) continue;
    const content = source[field];
    if (content !== null && typeof content !== "string") return null;
    snapshot[field] = content;
  }
  return snapshot;
}

/** As fotos de reparo DESTA obrigação, das que a vistoria do processo devolve (só as válidas). */
export function adaptRepairPhotos(response: unknown, presentationId: string): readonly RepairPhoto[] {
  const root = asRecord(response);
  return records(Array.isArray(response) ? response : root?.data ?? root?.items).flatMap((row) => {
    const id = text(row.id);
    const fileUrl = text(row.downloadPath);
    if (!id || !fileUrl || row.stage !== "REPAIRS" || row.presentationId !== presentationId || row.status !== "stored") return [];
    return [{ id, fileUrl, createdAt: text(row.createdAt), uploadedByName: text(row.uploadedByName) }];
  });
}

export function adaptRepairTerm(value: unknown): RepairTerm | null {
  const row = asRecord(value);
  const payload = asRecord(row?.payload);
  const documentId = text(row?.documentId);
  const issuedAt = text(row?.issuedAt);
  const dueAt = text(payload?.dueAt);
  if (row?.documentType !== REPAIR_TERM_TYPE || !documentId || !issuedAt || !dueAt) return null;
  const source = asRecord(payload?.sourceAct);
  const own = source?.kind === "REPAIR_PRESENTATION";
  return {
    documentId, issuedAt, dueAt, presentedAt: text(payload?.presentedAt),
    ...adaptRepairTermPrintSnapshot(payload?.printSnapshot),
    presentationId: own ? text(source.id) : null,
    presentationVersion: own && typeof source.version === "number" ? source.version : null,
  };
}

function adaptRepairTermPrintSnapshot(value: unknown): Pick<RepairTerm, "printSnapshot"> {
  const snapshot = asRecord(value);
  if (!snapshot || !asRecord(snapshot.vehicle)) return {};
  const issuer = asRecord(snapshot.issuer);
  const address = asRecord(issuer?.address);
  const displayName = text(issuer?.displayName);
  return {
    printSnapshot: {
      vehicle: vehicleOf(snapshot.vehicle),
      issuer: displayName ? {
        displayName, cnpj: text(issuer?.cnpj), phone: text(issuer?.phone),
        address: {
          postalCode: text(address?.postalCode), street: text(address?.street), number: text(address?.number),
          district: text(address?.district), city: text(address?.city), state: text(address?.state),
        },
      } : null,
      originLabel: text(snapshot.originLabel),
    },
  };
}

export function termBelongsToPresentation(term: RepairTerm, item: PresentationItem): boolean {
  return term.presentationId === item.id && term.presentationVersion !== null;
}

// Ao escolher o termo mais atualizado, preferir o que já retrata a situação da baixa.
export function termMatches(term: RepairTerm, item: PresentationItem): boolean {
  return termBelongsToPresentation(term, item)
    && term.presentationVersion === item.version
    && (term.presentedAt === null) === (item.presentedAt === null);
}

export const NO_ANSWER = "A resposta do servidor não chegou. O que você preencheu continua aqui: tente de novo. Se o ato já tiver sido registrado, ele não se repete.";
const REFUSALS: Record<string, string> = {
  presentation_changed: "A reapresentação mudou. Atualize a lista e confira antes de imprimir.",
  presentation_version_conflict: "Outra pessoa alterou este registro. Atualize a lista e corrija de novo.",
  presentation_closed: "Esta apresentação já foi encerrada. Atualize a lista.",
  presentation_not_found: "Registro não encontrado.",
  invalid_act_reason: "Escreva o motivo, com até 500 caracteres.",
  invalid_void_reason: "Escreva o motivo da anulação, com até 500 caracteres.",
  invalid_presentation_proof: "O comprovante não está armazenado para este ato. Anexe o arquivo de novo.",
  invalid_act_date: "A data do ato não foi aceita. Confira o relógio do computador e tente de novo.",
  invalid_correction_reason: "O motivo da correção precisa ter de 5 a 500 caracteres.",
  invalid_due_at: "Informe um novo prazo válido.",
  invalid_expected_version: "Não foi possível montar o pedido. Atualize a lista e tente de novo.",
  invalid_correction_patch: "Não foi possível montar o pedido. Atualize a lista e tente de novo.",
  invalid_uuid: "Não foi possível montar o pedido. Atualize a lista e tente de novo.",
  personal_data_permission_required: "O seu perfil não pode alterar dados pessoais.",
  screen_permission_required: "O seu acesso não inclui esta parte do sistema. Peça ao administrador.",
  authentication_required: "A sua sessão terminou. Entre de novo.",
  scope_reader_unavailable: "O servidor não conseguiu conferir o seu acesso agora. Tente de novo.",
};

/** A recusa em português; sem resposta (ou falha do servidor) a frase diz que dá para tentar de novo sem repetir o ato. */
export function presentationErrorText(error: unknown): string {
  if (!(error instanceof ApiError)) return NO_ANSWER;
  const known = error.reason ? REFUSALS[error.reason] : undefined;
  if (known) return known;
  if (error.status >= 500) return NO_ANSWER;
  if (error.status === 401) return "A sua sessão terminou. Entre de novo.";
  if (error.status === 403) return "O seu perfil não pode registrar esta ação.";
  if (error.status === 404) return "Registro não encontrado.";
  return "O servidor recusou o pedido. Atualize a lista e tente de novo.";
}

export function isUnanswered(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status >= 500;
}

export function isAccessRefusal(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}
