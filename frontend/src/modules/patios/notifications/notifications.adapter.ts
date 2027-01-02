import type {
  DeliveryCounts,
  DeliverySummary,
  DispatchRecipient,
  DispatchResult,
  NotificationChannel,
  NotificationDispatch,
  NotificationLetter,
  NotificationLetterAddress,
  NotificationLetterPerson,
  PartyAddressCorrection,
  ProcessNotificationItem,
  RecipientOption,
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

const KINDS: readonly NotificationKind[] = ["OWNER_INITIAL", "COMPLEMENTARY_EDICT", "AUCTION_EDICT", "REPAIR_PRESENTATION_OVERDUE"];
const RESULTS: readonly DispatchResult[] = ["DELIVERED", "REFUSED", "ABSENT", "WRONG_ADDRESS", "OTHER"];
const STATUSES: readonly NotificationStatus[] = ["DUE", "ISSUED", "WAIVED", "FAILED"];
const CHANNELS: readonly NotificationChannel[] = ["POSTAL", "SNE", "EDICT", "IN_PERSON", "PHONE_MESSAGE"];
const RESPONSE_STATES: readonly ReceivedDocumentResponseState[] = ["NONE", "OPEN", "DUE_TODAY", "OVERDUE"];

export const KIND_LABELS: Record<NotificationKind, string> = {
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

export const CHANNEL_OPTIONS: readonly { readonly value: NotificationChannel; readonly label: string }[] = [
  { value: "POSTAL", label: "Postal" },
  { value: "SNE", label: "Sistema Nacional de Notificações Eletrônicas" },
  { value: "EDICT", label: "Edital" },
  { value: "IN_PERSON", label: "Pessoalmente" },
  { value: "PHONE_MESSAGE", label: "Telefone ou mensagem" },
];

export const STATUS_TONES: Record<NotificationStatus, { readonly bg: string; readonly fg: string }> = {
  DUE: { bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" },
  ISSUED: { bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" },
  WAIVED: { bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)" },
  FAILED: { bg: "var(--tela-perigo-fundo)", fg: "var(--tela-perigo-marca)" },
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

const EMPTY_DELIVERY: DeliverySummary = {
  dispatchCount: 0,
  openDispatches: 0,
  firstSentAt: null,
  lastSentAt: null,
  lastReturnedAt: null,
  lastResult: null,
  lastResultLabel: null,
  returnedUndelivered: false,
  detailed: false,
};

// B-LEG-M08-05b — resumo de entrega (§4.1). Sem o bloco, nada é inventado: zero envio, não detalhado.
export function adaptDelivery(value: unknown): DeliverySummary {
  const raw = asRecord(value);
  if (!raw) return EMPTY_DELIVERY;
  const lastResult = oneOf(raw.lastResult, RESULTS);
  return {
    dispatchCount: num(raw.dispatchCount),
    openDispatches: num(raw.openDispatches),
    firstSentAt: text(raw.firstSentAt),
    lastSentAt: text(raw.lastSentAt),
    lastReturnedAt: text(raw.lastReturnedAt),
    lastResult,
    lastResultLabel: lastResult ? (text(raw.lastResultLabel) ?? RESULT_LABELS[lastResult]) : null,
    returnedUndelivered: raw.returnedUndelivered === true,
    detailed: raw.detailed === true,
  };
}

function adaptNotificationBase(raw: Raw | null, processId: string | null): ProcessNotificationItem | null {
  const id = text(raw?.id);
  const kind = oneOf(raw?.kind, KINDS);
  const status = oneOf(raw?.status, STATUSES);
  const dueAt = text(raw?.dueAt);
  if (!raw || !id || !processId || !kind || !status || !dueAt) return null;
  const channel = oneOf(raw.channel, CHANNELS);
  return {
    id,
    processId,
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
    issueNote: text(raw.issueNote),
    delivery: adaptDelivery(raw.delivery),
    createdAt: text(raw.createdAt),
  };
}

export function adaptTrailResponse(response: unknown): TrailResult {
  const record = asRecord(response);
  const rawCounts = asRecord(record?.counts);
  const rawDelivery = asRecord(record?.deliveryCounts);
  const items: TrailItem[] = [];
  for (const entry of itemsOf(response)) {
    const raw = asRecord(entry);
    const vehicle = adaptVehicle(asRecord(raw?.vehicle));
    const base = adaptNotificationBase(raw, vehicle?.processId ?? null);
    if (!base || !vehicle) continue;
    items.push({ ...base, vehicle });
  }
  const counts: TrailCounts = { DUE: num(rawCounts?.DUE), ISSUED: num(rawCounts?.ISSUED), WAIVED: num(rawCounts?.WAIVED), FAILED: num(rawCounts?.FAILED) };
  const deliveryCounts: DeliveryCounts = { awaitingReturn: num(rawDelivery?.awaitingReturn), returnedUndelivered: num(rawDelivery?.returnedUndelivered) };
  return { items, total: num(record?.total), page: num(record?.page) || 1, pageSize: num(record?.pageSize) || 25, counts, deliveryCounts };
}

/** `GET /impound-processes/:id/notifications` — as notificações do processo (dossiê). */
export function adaptProcessNotificationsResponse(response: unknown): ProcessNotificationItem[] {
  return itemsOf(response)
    .map((entry) => {
      const raw = asRecord(entry);
      return adaptNotificationBase(raw, text(raw?.processId));
    })
    .filter((item): item is ProcessNotificationItem => item !== null);
}

// ── B-LEG-M08-05b — envios com AR ───────────────────────────────────────────────────────────────────────────
export const RESULT_LABELS: Record<DispatchResult, string> = {
  DELIVERED: "Entregue",
  REFUSED: "Recusado",
  ABSENT: "Ausente",
  WRONG_ADDRESS: "Endereço errado",
  OTHER: "Outro",
};

export const RESULT_OPTIONS: readonly { readonly value: DispatchResult; readonly label: string }[] = RESULTS.map((value) => ({ value, label: RESULT_LABELS[value] }));

function adaptRecipient(value: unknown): DispatchRecipient | null {
  const raw = asRecord(value);
  if (!raw) return null;
  return {
    role: text(raw.role),
    roleLabel: text(raw.roleLabel),
    label: text(raw.label),
    hasAddress: raw.hasAddress === true,
    addressIsCurrent: raw.addressIsCurrent !== false,
  };
}

export function adaptDispatch(entry: unknown): NotificationDispatch | null {
  const raw = asRecord(entry);
  const id = text(raw?.id);
  const channel = oneOf(raw?.channel, CHANNELS);
  const sentAt = text(raw?.sentAt);
  const sequence = num(raw?.sequence);
  if (!raw || !id || !channel || !sentAt || sequence < 1) return null;
  const result = oneOf(raw.result, RESULTS);
  return {
    id,
    sequence,
    channel,
    channelLabel: text(raw.channelLabel) ?? CHANNEL_OPTIONS.find((option) => option.value === channel)?.label ?? "—",
    recipient: adaptRecipient(raw.recipient),
    arNumber: text(raw.arNumber),
    sentAt,
    returnedAt: text(raw.returnedAt),
    result,
    resultLabel: result ? (text(raw.resultLabel) ?? RESULT_LABELS[result]) : null,
    resultNote: text(raw.resultNote),
    voidedAt: text(raw.voidedAt),
    voidReason: text(raw.voidReason),
    createdAt: text(raw.createdAt) ?? sentAt,
  };
}

/** Do mais novo para o mais antigo, como o servidor entrega; linha sem id, canal ou data é descartada. */
export function adaptDispatchesResponse(response: unknown): NotificationDispatch[] {
  return itemsOf(response)
    .map(adaptDispatch)
    .filter((dispatch): dispatch is NotificationDispatch => dispatch !== null)
    .sort((a, b) => b.sequence - a.sequence);
}

/** Envio aguardando retorno: não anulado e sem retorno. */
export function isOpenDispatch(dispatch: NotificationDispatch): boolean {
  return !dispatch.voidedAt && !dispatch.returnedAt;
}

function adaptLetterAddress(value: unknown): NotificationLetterAddress | null {
  const raw = asRecord(value);
  const street = text(raw?.street);
  if (!raw || !street) return null;
  return {
    street,
    number: text(raw.number),
    complement: text(raw.complement),
    neighborhood: text(raw.neighborhood),
    city: text(raw.city),
    state: text(raw.state),
    postalCode: text(raw.postalCode),
  };
}

function adaptLetterPerson(raw: Raw | null): NotificationLetterPerson {
  const documentType = raw?.documentType === "CPF" || raw?.documentType === "CNPJ" ? raw.documentType : null;
  return {
    roleLabel: text(raw?.roleLabel),
    name: text(raw?.name),
    address: adaptLetterAddress(raw?.address),
    documentType,
    documentNumber: text(raw?.documentNumber),
  };
}

/** A carta (`POST …/letter`), na allowlist do servidor; vive só em memória. Sem `recipient`, não há carta. */
export function adaptNotificationLetter(response: unknown): NotificationLetter | null {
  const data = asRecord(asRecord(response)?.data);
  const recipient = asRecord(data?.recipient);
  const issuer = asRecord(data?.issuer);
  if (!data || !recipient || !issuer || data.deliveryMode !== "MANUAL") return null;
  const footer = asRecord(issuer.footer);
  const buyer = asRecord(data.buyer);
  const restricted = data.restricted === true;
  const authoritySeal = asRecord(asRecord(data.marks)?.authoritySeal);
  const attachmentId = text(authoritySeal?.attachmentId);
  return {
    deliveryMode: "MANUAL",
    source: data.source === "dispatch" ? "dispatch" : "preview",
    restricted,
    ...(restricted ? { restrictedReason: "personal_data_permission_required" as const } : {}),
    recipient: {
      ...adaptLetterPerson(recipient),
      label: text(recipient.label) ?? "",
      hasAddress: recipient.hasAddress === true,
      phone: text(recipient.phone),
    },
    buyer: buyer ? adaptLetterPerson(buyer) : null,
    issuer: {
      organizationName: text(issuer.organizationName),
      branchCity: text(issuer.branchCity),
      branchAddress: text(issuer.branchAddress),
      branchPhone: text(issuer.branchPhone),
      branchEmail: text(issuer.branchEmail),
      footer: { address: text(footer?.address) ?? "", phone: text(footer?.phone) ?? "", email: text(footer?.email) ?? "" },
    },
    marks: {
      primaryLogoAvailable: asRecord(data.marks)?.primaryLogoAvailable === true,
      ...(attachmentId ? { authoritySeal: { attachmentId, roleTitle: text(authoritySeal?.roleTitle) } } : {}),
    },
  };
}

const RECIPIENT_ROLES = ["OWNER", "BUYER", "DRIVER", "ATTORNEY", "PAYER"] as const;

/** Iniciais ("A. B."), do jeito que o servidor mascara o nome: a escolha do destinatário nunca mostra o nome inteiro. */
export function initialsLabel(name: string | null): string {
  if (!name) return "";
  return name
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean)
    .map((part) => `${part[0]!.toUpperCase()}.`)
    .join(" ");
}

function addressLineOf(contact: Raw): string | null {
  const parts = [text(contact.street), text(contact.number), text(contact.neighborhood), text(contact.city), text(contact.state)].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** `GET /impound-processes/:id/parties` → as pessoas ATIVAS do processo que podem receber a carta. */
export function adaptRecipientOptions(response: unknown): RecipientOption[] {
  const data = asRecord(response)?.data;
  const rows = Array.isArray(data) ? data : [];
  const options: RecipientOption[] = [];
  for (const entry of rows) {
    const raw = asRecord(entry);
    const roleId = text(raw?.id);
    const partyId = text(raw?.partyId);
    const role = oneOf(raw?.role, RECIPIENT_ROLES);
    if (!raw || !roleId || !partyId || !role || text(raw.endedAt)) continue;
    const party = asRecord(raw.party);
    const contacts = Array.isArray(party?.contacts) ? party.contacts : [];
    const address = contacts.map(asRecord).find((contact): contact is Raw => Boolean(contact) && contact!.kind === "ADDRESS" && contact!.isCurrent === true) ?? null;
    const roleLabel = text(raw.roleLabel) ?? role;
    const initials = initialsLabel(text(party?.displayName));
    options.push({
      roleId,
      partyId,
      role,
      roleLabel,
      label: initials ? `${roleLabel} · ${initials}` : roleLabel,
      hasAddress: Boolean(address),
      addressSince: address ? text(address.validFrom) : null,
      addressLine: address ? addressLineOf(address) : null,
    });
  }
  return options;
}

export function adaptAddressCorrection(response: unknown): PartyAddressCorrection {
  const data = asRecord(asRecord(response)?.data);
  return { unchanged: data?.unchanged === true, validFrom: text(data?.validFrom) };
}

/** Dias inteiros (calendário de São Paulo) entre um instante e hoje; nunca negativo. */
export function daysSince(value: string | null, now: Date = new Date()): number | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const day = (instant: Date) => Date.parse(`${todayBusinessDay(instant)}T00:00:00Z`);
  return Math.max(0, Math.round((day(now) - day(date)) / 86_400_000));
}

/** Tom dos dias aguardando retorno: âmbar a partir de 15, vermelho acima de 20 (o alerta do sistema velho). */
export function waitingTone(days: number | null): "ok" | "attention" | "late" {
  if (days === null) return "ok";
  if (days > 20) return "late";
  if (days >= 15) return "attention";
  return "ok";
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
  if (item.daysToDue === 0) return "Vence hoje";
  return item.daysToDue === 1 ? "Vence em 1 dia" : `Vence em ${item.daysToDue} dias`;
}

export function queueSituationLabel(item: Pick<ToNotifyItem, "notificationStatusLabel" | "overdue">): string {
  return item.notificationStatusLabel ?? (item.overdue ? "Prazo vencido · entra para registro em até 1 hora" : "Prazo ainda não venceu");
}

export function queueAvailabilityMessage(item: Pick<ToNotifyItem, "notificationId" | "overdue"> & Partial<Pick<ToNotifyItem, "kind">>): string | null {
  if (item.notificationId) return null;
  return item.overdue
    ? "O prazo venceu. A notificação entra para registro na próxima atualização automática da fila, em até 1 hora."
    : item.kind === "OWNER_INITIAL"
      ? "A notificação fica disponível automaticamente quando o prazo vencer. Se o envio já aconteceu, registre agora."
      : "A notificação fica disponível automaticamente quando o prazo vencer. Acompanhe a data acima.";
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
export const TRAIL_TARGETS: readonly NotificationsTarget[] = ["registradas", "devidas", "emitidas", "dispensadas", "falharam", "aguardando-retorno", "cartas-devolvidas"];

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
  "aguardando-retorno": "Aguardando retorno",
  "cartas-devolvidas": "Cartas devolvidas",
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

/** Fila de trabalho (opção C): os prazos a notificar e os dois blocos de entrega. O resto é "Todas as notificações". */
export function isWorkTarget(target: NotificationsTarget | null): boolean {
  return isQueueTarget(target) || target === "aguardando-retorno" || target === "cartas-devolvidas";
}

export function readKind(value: string | null): NotificationKind | null {
  return oneOf(value, KINDS);
}

export const KIND_OPTIONS: readonly { readonly value: NotificationKind; readonly label: string }[] = KINDS.map((value) => ({ value, label: KIND_LABELS[value] }));

export function toNotifyQuery(target: NotificationsTarget | null, plate: string, page: number, pageSize: number, kind: NotificationKind | null = null): string {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (target === "vencidas") params.set("window", "overdue");
  if (target === "vencem-7-dias") params.set("window", "due_soon");
  if (target === "vencem-8-14") params.set("window", "due_8_14");
  if (target === "vencem-15-21") params.set("window", "due_15_21");
  if (target === "vencem-depois-21") params.set("window", "due_after_21");
  if (plate.trim()) params.set("plate", plate.trim());
  if (kind) params.set("kind", kind);
  return params.toString();
}

// B-LEG-M08-05b — os dois blocos de entrega viram o filtro `delivery` que o servidor já aceita (§3.6).
const DELIVERY_QUERY: Partial<Record<NotificationsTarget, string>> = {
  "aguardando-retorno": "delivery=awaiting_return",
  "cartas-devolvidas": "delivery=returned_undelivered",
};

export function trailQuery(target: NotificationsTarget | null, plate: string, page: number, pageSize: number, kind: NotificationKind | null = null): string {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  const status = target ? TARGET_STATUS[target] : undefined;
  if (status) params.set("status", status);
  if (plate.trim()) params.set("plate", plate.trim());
  if (kind) params.set("kind", kind);
  const delivery = target ? DELIVERY_QUERY[target] : undefined;
  return delivery ? `${params.toString()}&${delivery}` : params.toString();
}
