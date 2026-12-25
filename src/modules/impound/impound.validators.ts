import {
  CUSTODY_EVENT_TYPES,
  IMPOUND_EXIT_DESTINATION_TYPES,
  IMPOUND_PERIOD_FIELDS,
  IMPOUND_QUEUES,
  IMPOUND_SORT_FIELDS,
  IMPOUND_STATUSES,
  ImpoundError,
  type CustodyEventType,
  type ImpoundPeriodField,
  type ImpoundQueue,
  type ImpoundSortDir,
  type ImpoundSortField,
  type ImpoundStatus,
  type ImpoundExitDestinationType,
  type ImpoundExitKind,
  IMPOUND_EXIT_KINDS,
} from "./impound.types.js";
import { judicialOrderDocumentRequired, parseConfirmedDebtAmount } from "./impound-exit-authorization.js";
import { parseBusinessDate } from "../../config/business-time.js";
import { normalizeChassisKey, normalizePlateKey, normalizeRenavamKey } from "../portal-shared/portal-crypto.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "required_field", `${field} is required.`, field);
  }
  if (normalized.length > maxLength) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function parseOptionalClock(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value, 5);
  if (normalized === undefined) return undefined;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_time", `${field} must use HH:mm.`, field);
  }
  return normalized;
}

export function parseOptionalDistance(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = String(value).trim().replace(",", ".");
  if (!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/.test(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_distance", `${field} must be a non-negative distance.`, field);
  }
  return normalized;
}

export function optionalString(value: unknown, maxLength = 240): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) return undefined;
  if (normalized.length > maxLength) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "field_too_long", `field must be at most ${maxLength} characters.`);
  }
  return normalized;
}

// PATCH nullable: undefined = não mexe; ""/null = limpa (null); string = novo valor.
export function nullableString(value: unknown, maxLength = 240): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return optionalString(value, maxLength) ?? null;
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_uuid", `${field} must be a valid UUID.`, field);
  }
  return normalized;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (!uuidPattern.test(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_uuid", `${field} must be a valid UUID.`, field);
  }
  return normalized;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_boolean", "boolean field must be true or false.");
}

export function parseOptionalYear(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 2100) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_year", "vehicleYear must be an integer between 1900 and 2100.");
  }
  return parsed;
}

// PATCH nullable year.
export function nullableYear(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parseOptionalYear(value) ?? null;
}

// D-Ω5P-09 / CHECK impound_processes_identity_chk (belt-and-suspenders no app):
// - não-identificado ⇒ justificativa obrigatória, e placa/chassi/renavam IGNORADOS (não devem ser exigidos);
// - identificado ⇒ ao menos um de placa/chassi/renavam.
export type IdentityInput = {
  readonly vehiclePlate?: string;
  readonly vehicleChassis?: string;
  readonly vehicleRenavam?: string;
  readonly vehicleUnidentified: boolean;
  readonly unidentifiedReason?: string;
};

export function assertIdentity(input: IdentityInput): void {
  if (input.vehicleUnidentified) {
    if (!input.unidentifiedReason || !input.unidentifiedReason.trim()) {
      throw new ImpoundError(
        400,
        "IMPOUND_INVALID",
        "unidentified_reason_required",
        "unidentifiedReason is required when the vehicle is unidentified (placa/chassi adulterados).",
      );
    }
    return;
  }
  const hasIdentifier = Boolean(input.vehiclePlate || input.vehicleChassis || input.vehicleRenavam);
  if (!hasIdentifier) {
    throw new ImpoundError(
      400,
      "IMPOUND_INVALID",
      "vehicle_identifier_required",
      "at least one of vehiclePlate/vehicleChassis/vehicleRenavam is required for an identified vehicle.",
    );
  }
}

// B-LEG-M12-12 / RN-PP-016 — conjunto mínimo da entrada manual do sistema velho, exigido NO SERVIDOR
// (chamada direta à API, não só o formulário). A mensagem nomeia o campo que falta, no mesmo contrato
// `required_field` dos demais obrigatórios do módulo (originAuthority, profileId).
export type ManualEntryMinimumInput = {
  readonly vehicleBrand?: string;
  readonly vehicleModel?: string;
  readonly vehicleColor?: string;
  readonly removalDocumentNumber?: string;
  readonly yardId?: string;
};

const MANUAL_ENTRY_REQUIRED_FIELDS: ReadonlyArray<keyof ManualEntryMinimumInput> = [
  "vehicleBrand",
  "vehicleModel",
  "vehicleColor",
  "removalDocumentNumber",
  "yardId",
];

export function assertManualEntryMinimum(input: ManualEntryMinimumInput): void {
  for (const field of MANUAL_ENTRY_REQUIRED_FIELDS) {
    const value = input[field];
    if (typeof value !== "string" || !value.trim()) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "required_field", `${field} is required.`, field);
    }
  }
}

export function parsePlate(value: unknown): string | undefined {
  const normalized = optionalString(value, 16);
  if (!normalized) return undefined;
  const key = normalizePlateKey(normalized);
  return key || undefined;
}

export function parseChassis(value: unknown): string | undefined {
  const normalized = optionalString(value, 40);
  if (!normalized) return undefined;
  const key = normalizeChassisKey(normalized);
  return key || undefined;
}

export function parseRenavam(value: unknown): string | undefined {
  const normalized = optionalString(value, 40);
  if (!normalized) return undefined;
  const key = normalizeRenavamKey(normalized);
  return key || undefined;
}

export function parseStatus(value: unknown): ImpoundStatus {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(IMPOUND_STATUSES as readonly string[]).includes(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_status", `status must be one of: ${IMPOUND_STATUSES.join(", ")}.`);
  }
  return normalized as ImpoundStatus;
}

export function parseOptionalStatus(value: unknown): ImpoundStatus | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  return parseStatus(normalized);
}

export function parseEventType(value: unknown): CustodyEventType {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(CUSTODY_EVENT_TYPES as readonly string[]).includes(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_event_type", `type must be one of: ${CUSTODY_EVENT_TYPES.join(", ")}.`);
  }
  return normalized as CustodyEventType;
}

export function parseOptionalReason(value: unknown): string | undefined {
  return optionalString(value, 500);
}

// B-LEG-M01-03 (emenda E-M01-03-late-entry) — o escopo da concessão diária é domínio fechado: só "impound_entry".
// Valor ausente/vazio cai no padrão; qualquer outro valor é recusado com 400 (nunca gravado em silêncio).
export function parseLateEntryScope(value: unknown): "impound_entry" {
  const normalized = optionalString(value);
  if (normalized === undefined || normalized === "impound_entry") return "impound_entry";
  throw new ImpoundError(400, "IMPOUND_INVALID", "late_entry_scope_invalid", "scope must be impound_entry.");
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

// B-LEG-M01-02 — parsers dos filtros de servidor da lista (fila, período, busca multi-campo).
export function parseOptionalQueue(value: unknown): ImpoundQueue | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  const queue = normalized.toLowerCase();
  if (!(IMPOUND_QUEUES as readonly string[]).includes(queue)) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_queue", `queue must be one of: ${IMPOUND_QUEUES.join(", ")}.`);
  }
  return queue as ImpoundQueue;
}

export function parseOptionalExitDestinationType(value: unknown): ImpoundExitDestinationType | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  const destinationType = normalized.toUpperCase();
  if (!(IMPOUND_EXIT_DESTINATION_TYPES as readonly string[]).includes(destinationType)) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_destination_type", `destination_type must be one of: ${IMPOUND_EXIT_DESTINATION_TYPES.join(", ")}.`);
  }
  return destinationType as ImpoundExitDestinationType;
}

export function parseOptionalExitKind(value: unknown): ImpoundExitKind | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  const kind = normalized.toUpperCase();
  if (!(IMPOUND_EXIT_KINDS as readonly string[]).includes(kind)) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_exit_kind", `kind must be one of: ${IMPOUND_EXIT_KINDS.join(", ")}.`);
  }
  return kind as ImpoundExitKind;
}

export function parseOptionalYardDays(value: unknown, field: "yard_days_min" | "yard_days_max"): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", `invalid_${field}`, `${field} must be an integer greater than or equal to zero.`);
  }
  return parsed;
}

export function assertYardDaysRange(minimum?: number, maximum?: number): void {
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_yard_days_range", "yard_days_min must be less than or equal to yard_days_max.");
  }
}

export function parsePeriodField(value: unknown): ImpoundPeriodField {
  const normalized = optionalString(value);
  if (normalized === undefined) return "entry";
  const field = normalized.toLowerCase();
  if (!(IMPOUND_PERIOD_FIELDS as readonly string[]).includes(field)) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_period_field", `period_field must be one of: ${IMPOUND_PERIOD_FIELDS.join(", ")}.`);
  }
  return field as ImpoundPeriodField;
}

// Aceita "YYYY-MM-DD" ou ISO completo. Data-only = meia-noite BR-LOCAL (fuso de negócio, parseBusinessDate),
// NUNCA meia-noite UTC: o período é um intervalo de DIAS DE NEGÓCIO (aceite 009, "fim do dia 15 incluso").
// O repositório fecha o fim do dia no periodEnd com endOfBusinessDay (fim do dia em São Paulo, inclusive).
// B-LEG-M01-11 (11a) — deep link do painel: `?group=situation:<status-fsm>` abre na lista a MESMA população do
// grupo 047. Devolve o status FSM; o serviço combina com queue/status (interseção). M-08 muta esta função para
// ignorar o filtro.
export function parseOptionalAnalyticsGroup(value: unknown): ImpoundStatus | undefined {
  const raw = optionalString(value, 80);
  if (raw === undefined) return undefined;
  if (!raw.startsWith("situation:")) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_group", "group must be a situation:<status> key from the dashboard.");
  }
  const status = raw.slice("situation:".length);
  const normalized = status.toUpperCase();
  if (!(IMPOUND_STATUSES as readonly string[]).includes(normalized)) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_group", `Unknown dashboard group: ${raw}.`);
  }
  return normalized as ImpoundStatus;
}
export function parseOptionalDate(value: unknown, field: string): Date | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  const date = parseBusinessDate(normalized);
  if (Number.isNaN(date.getTime())) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_date", `${field} must be a valid date.`);
  }
  return date;
}

// Busca de servidor: string livre (o repositório aplica contains case-insensitive nos campos do bem).
export function parseSearch(value: unknown): string | undefined {
  return optionalString(value, 160);
}

// Ordenação de servidor (B-LEG-M01-02): campo da allowlist + direção.
export function parseSortBy(value: unknown): ImpoundSortField | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  const field = normalized.toLowerCase();
  if (!(IMPOUND_SORT_FIELDS as readonly string[]).includes(field)) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_sort_by", `sort_by must be one of: ${IMPOUND_SORT_FIELDS.join(", ")}.`);
  }
  return field as ImpoundSortField;
}

export function parseSortDir(value: unknown): ImpoundSortDir | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  const dir = normalized.toLowerCase();
  if (dir !== "asc" && dir !== "desc") {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_sort_dir", "sort_dir must be asc or desc.");
  }
  return dir;
}

// B-LEG-M01-04a (E1 / Emenda 1d item 2) — o lacre nasce SOMENTE de duas portas: a declaração do cadastro
// (POST /impound-processes, coluna `seal_number`) e a confirmação de chegada (transição IN_REMOVAL→RECEPTION,
// evento SEAL). PATCH de processo, vistoria e perfil operacional NÃO são porta alternativa: a presença do
// campo é recusada com 400, em vez de ser ignorada em silêncio.
export function assertNoSealWrite(body: Record<string, unknown>): void {
  const hasSnake = Object.prototype.hasOwnProperty.call(body, "seal_number");
  const hasCamel = Object.prototype.hasOwnProperty.call(body, "sealNumber");
  if (!hasSnake && !hasCamel) return;
  const snake = body.seal_number;
  const camel = body.sealNumber;
  if ((!hasSnake || snake === undefined || snake === null) && (!hasCamel || camel === undefined || camel === null)) return;
  throw new ImpoundError(
    400,
    "IMPOUND_INVALID",
    "seal_not_writable_here",
    "O lacre só é escrito no cadastro ou confirmado na chegada.",
  );
}


// B-LEG-M01-01a ? payload da saida para outro destino (ato imutavel ProcessExit). destination_type vem do
// dominio fechado; saida para patio da MESMA organizacao exige destination_yard_id + destination_spot_id
// (validados no servico). exit_at e o instante efetivo INFORMADO pelo operador.
export type OtherDestinationExitDraft = {
  readonly destinationType: ImpoundExitDestinationType;
  readonly destinationRef?: string;
  readonly destinationYardId?: string;
  readonly destinationSpotId?: string;
  readonly exitAt: Date;
  readonly reason: string;
  readonly confirmedDebtAmount?: string;
};

export function parseExitDestinationType(value: unknown): ImpoundExitDestinationType {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!(IMPOUND_EXIT_DESTINATION_TYPES as readonly string[]).includes(normalized)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_destination_type", `destination_type must be one of: ${IMPOUND_EXIT_DESTINATION_TYPES.join(", ")}.`);
  }
  return normalized as ImpoundExitDestinationType;
}

export function parseExitAt(value: unknown, field = "exit_at"): Date {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "required_field", `${field} is required.`, field);
  }
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_date", `${field} must be a valid ISO instant.`, field);
  }
  return date;
}

export function parseOtherDestinationExitBody(body: Record<string, unknown>): OtherDestinationExitDraft {
  const destinationType = parseExitDestinationType(body.destination_type ?? body.destinationType);
  const destinationRef = optionalString(body.destination_ref ?? body.destinationRef, 240);
  const destinationYardId = parseOptionalUuid(body.destination_yard_id ?? body.destinationYardId, "destination_yard_id");
  const destinationSpotId = parseOptionalUuid(body.destination_spot_id ?? body.destinationSpotId, "destination_spot_id");
  const exitAt = parseExitAt(body.exit_at ?? body.exitAt);
  const reason = assertNonEmptyString(body.reason, "reason", 500);
  const confirmedDebtAmount = parseConfirmedDebtAmount(body.confirmed_debt_amount ?? body.confirmedDebtAmount);
  return { destinationType, destinationRef, destinationYardId, destinationSpotId, exitAt, reason, confirmedDebtAmount };
}

// B-LEG-M01-01b — payload da saída judicial. A ordem judicial É a autoridade: número do processo/mandado, vara,
// identificação funcional do oficial e documento/referência da ordem são TODOS obrigatórios (authorityMissing/
// recipientMissing do EM-3b nascem aqui, 400). O débito é apurado pelo SERVIDOR (chargeState/getPublicSummary),
// nunca vem do corpo. exit_at é o instante efetivo informado pelo operador (mesma validação da saída comum).
export type JudicialExitDraft = {
  readonly courtCaseNumber: string;
  readonly courtName: string;
  readonly officerName: string;
  readonly officerFunctionalId: string;
  readonly orderReference: string;
  readonly documentId: string;
  readonly exitAt: Date;
  readonly confirmedDebtAmount?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseJudicialExitBody(body: Record<string, unknown>): JudicialExitDraft {
  const courtCaseNumber = assertNonEmptyString(body.court_case_number ?? body.courtCaseNumber, "court_case_number", 160);
  const courtName = assertNonEmptyString(body.court_name ?? body.courtName, "court_name", 160);
  const officerName = assertNonEmptyString(body.officer_name ?? body.officerName, "officer_name", 160);
  const officerFunctionalId = assertNonEmptyString(body.officer_functional_id ?? body.officerFunctionalId, "officer_functional_id", 80);
  const orderReference = assertNonEmptyString(body.order_reference ?? body.orderReference, "order_reference", 240);
  // B-SAIDA-JUDICIAL-MANDADO — o mandado é obrigatório no pedido (ausente/mal formado = 422, sem gravar).
  const documentId = body.document_id ?? body.documentId;
  if (typeof documentId !== "string" || !UUID.test(documentId.trim())) throw judicialOrderDocumentRequired();
  const exitAt = parseExitAt(body.exit_at ?? body.exitAt);
  const confirmedDebtAmount = parseConfirmedDebtAmount(body.confirmed_debt_amount ?? body.confirmedDebtAmount);
  return { courtCaseNumber, courtName, officerName, officerFunctionalId, orderReference, documentId: documentId.trim(), exitAt, confirmedDebtAmount };
}

// B-LEG-M02-10b — motivo da correção da vistoria concluída: obrigatório, 5 a 500 caracteres depois do trim
// (mesmo teto da reabertura da vistoria de pátio, checklist.validator.ts). O texto só sai no histórico
// autenticado; nunca em log nem em metadado de auditoria.
export function parseInspectionCorrectionReason(value: unknown): string {
  if (value === undefined || value === null || (typeof value === "string" && value.trim().length === 0)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "inspection_correction_reason_required", "Informe o motivo da correção da vistoria.", "reason");
  }
  if (typeof value !== "string") {
    throw new ImpoundError(400, "IMPOUND_INVALID", "inspection_correction_reason_invalid", "O motivo da correção deve ser um texto.", "reason");
  }
  const normalized = value.trim();
  // Conta CARACTERES (pontos de código), como o `char_length` do CHECK do banco; `.length` conta unidades
  // UTF-16 e deixaria passar um motivo com emoji que o banco recusa (erro 500 em vez de 400).
  const characters = Array.from(normalized).length;
  if (characters < 5) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "inspection_correction_reason_too_short", "O motivo da correção deve ter ao menos 5 caracteres.", "reason");
  }
  if (characters > 500) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "inspection_correction_reason_too_long", "O motivo da correção deve ter no máximo 500 caracteres.", "reason");
  }
  return normalized;
}
