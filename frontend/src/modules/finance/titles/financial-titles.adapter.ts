import { formatBRL } from "../../registry/service-catalog/service-catalog.adapter";
import type {
  FinancialTitle,
  FinancialTitleHistoryItem,
  FinancialTitleDirection,
  FinancialTitlePartyType,
  FinancialTitlesData,
  FinancialTitlesPagination,
  FinancialTitleStatus,
  InstallmentPreview,
} from "./financial-titles.types";

// Reexport do formatador de moeda do repo (fonte única — Catálogo de Serviço). "R$ 1.234,56".
export { formatBRL };

// ── Humanização (§3/§11.2: a UI NUNCA mostra o enum cru) ─────────────────────────────────────────
const STATUS_LABEL: Record<FinancialTitleStatus, string> = {
  open: "Em aberto",
  scheduled: "Agendado",
  partially_paid: "Parcial",
  paid: "Pago",
  in_dispute: "Em contestação",
  cancelled: "Cancelado",
};

export type StatusTone = { readonly bg: string; readonly color: string };

// Cor por status COM semântica (azul=aberto · roxo=agendado · ciano=parcial · verde=pago ·
// âmbar=contestação · slate=cancelado). Sem colisão de cor entre estados distintos.
const STATUS_TONE: Record<FinancialTitleStatus, StatusTone> = {
  open: { bg: "var(--tela-info-fundo)", color: "var(--tela-info)" },
  scheduled: { bg: "var(--tela-violeta-fundo)", color: "var(--tela-violeta)" },
  partially_paid: { bg: "var(--tela-ciano-fundo)", color: "var(--tela-ciano-vivo)" },
  paid: { bg: "var(--tela-sucesso-fundo)", color: "var(--tela-ok-marca)" },
  in_dispute: { bg: "var(--tela-aviso-fundo)", color: "var(--tela-aviso-marca)" },
  cancelled: { bg: "var(--tela-neutro-fundo)", color: "var(--tela-texto-3)" },
};

// B-LEG-M04-10 — a ORIGEM do título em linguagem de negócio (§3: nunca o valor cru). Origem que a tela não conhece vira
// "Outra origem"; título sem origem não tem rótulo.
const SOURCE_LABEL: Readonly<Record<string, string>> = {
  impound_process: "Quitação de pátio",
};

export function getTitleSourceLabel(sourceType: string | null | undefined): string | null {
  if (!sourceType) return null;
  return SOURCE_LABEL[sourceType] ?? "Outra origem";
}

export function getTitleStatusLabel(status: FinancialTitleStatus): string {
  return STATUS_LABEL[status];
}

export function getTitleStatusTone(status: FinancialTitleStatus): StatusTone {
  return STATUS_TONE[status];
}

export function parseAmountInput(raw: string): number {
  return Number(String(raw).replace(",", "."));
}

// ── Formatação de datas / competência ────────────────────────────────────────────────────────────
export function formatDueDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number) => `${n}`.padStart(2, "0");
  // dd/mm em UTC (determinístico; o due_date é uma data de calendário, não um instante local).
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}`;
}

// Valor grande em formato compacto para os cards de KPI ("R$ 184k", "R$ 11,5k", "R$ 1,2M").
// SEMPRE derivado de uma soma real — o front nunca inventa número. O valor exato fica no `title`/aria.
export function formatCompactBRL(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "R$ 0";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  const trim = (n: number) => {
    const rounded = Math.round(n * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}` : rounded.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  };
  if (abs >= 1_000_000) return `${sign}R$ ${trim(abs / 1_000_000)}M`;
  if (abs >= 1_000) return `${sign}R$ ${trim(abs / 1_000)}k`;
  return `${sign}R$ ${abs.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}`;
}

// ── Leitura defensiva do envelope { data: { items, pagination } } ────────────────────────────────
export function adaptFinancialTitlesResponse(
  response: unknown,
  source: FinancialTitlesData["source"] = "api",
  fallbackReason?: string,
): FinancialTitlesData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data) ?? payload;
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? [];
  const items = itemsSource
    .map((item) => adaptFinancialTitle(item))
    .filter((item): item is FinancialTitle => item !== null);

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
  };
}

export function adaptFinancialTitleResponse(response: unknown): FinancialTitle | null {
  const payload = readRecord(response);
  return adaptFinancialTitle(readRecord(payload?.data) ?? response);
}

const readOpenBalance = (cents: unknown): number | null => (typeof cents === "number" && Number.isSafeInteger(cents) ? Math.max(0, cents) / 100 : null);

function adaptFinancialTitle(input: unknown): FinancialTitle | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const direction = normalizeDirection(readString(item, ["direction"]));
  const partyType = normalizePartyType(readString(item, ["partyType", "party_type"]));
  const partyName = readString(item, ["partyName", "party_name"]);
  const status = normalizeStatus(readString(item, ["status"]));
  const dueDate = readString(item, ["dueDate", "due_date"]);

  // Campos essenciais faltando ⇒ linha descartada (defensivo: o front nunca fabrica um título parcial).
  if (!id || !direction || !partyType || !partyName || !status || !dueDate) return null;

  return {
    id,
    direction,
    partyType,
    partyName,
    document: readNullableString(item, ["document"]),
    category: readNullableString(item, ["category"]),
    description: readNullableString(item, ["description"]),
    amount: readNumber(item, ["amount"]) ?? 0,
    currency: readString(item, ["currency"]) ?? "BRL",
    issueDate: readNullableString(item, ["issueDate", "issue_date"]),
    dueDate,
    paidAmount: readNumber(item, ["paidAmount", "paid_amount"]) ?? 0,
    abatementAmount: readNumber(item, ["abatementAmount", "abatement_amount"]) ?? 0,
    legacyDifferenceAmount: readNumber(item, ["legacyDifferenceAmount"]) ?? 0,
    openBalance: readOpenBalance(item.openBalanceCents),
    installmentLabel: readString(readRecord(item.installment), ["label"]) ?? null,
    yardId: readNullableString(item, ["yardId", "yard_id"]),
    status,
    competencia: readString(item, ["competencia"]) ?? "",
    accountId: readNullableString(item, ["accountId", "account_id"]),
    costCenterId: readString(item, ["costCenterId", "cost_center_id"]) || null,
    originCategoryId: readString(item, ["originCategoryId", "origin_category_id"]) || null,
    partyId: readString(item, ["partyId", "party_id"]) || null,
    workOrderId: readNullableString(item, ["workOrderId", "work_order_id"]),
    sourceType: readNullableString(item, ["sourceType", "source_type"]),
    sourceId: readNullableString(item, ["sourceId", "source_id"]),
    overdue: readBoolean(item, ["overdue"]) ?? false,
    active: readBoolean(item, ["active"]) ?? true,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
  };
}

/** Prévia das parcelas: linha sem número, vencimento ou valor é erro, nunca uma parcela completada pela tela. */
export function adaptInstallmentPreview(response: unknown): InstallmentPreview {
  const data = readRecord(readRecord(response)?.data);
  const items = readArray(data?.installments);
  const totalAmount = readNumber(data ?? {}, ["totalAmount"]);
  if (!items || items.length === 0 || totalAmount === undefined) throw new Error("invalid_installment_preview_response");
  return {
    totalAmount,
    installments: items.map((value) => {
      const item = readRecord(value) ?? {};
      const number = readNumber(item, ["number"]);
      const label = readString(item, ["label"]);
      const dueDate = readString(item, ["dueDate"]);
      const amount = readNumber(item, ["amount"]);
      if (number === undefined || !label || !dueDate || amount === undefined) throw new Error("invalid_installment_preview_response");
      return { number, label, dueDate, amount };
    }),
  };
}

/** Histórico do título: resposta fora do contrato é erro, nunca "nenhuma alteração". */
export function adaptFinancialTitleHistory(response: unknown): FinancialTitleHistoryItem[] {
  const payload = readRecord(response);
  const items = readArray(payload?.items) ?? readArray(readRecord(payload?.data)?.items);
  if (!items) throw new Error("invalid_financial_title_history_response");
  return items.map((value) => {
    const item = readRecord(value);
    const id = readString(item, ["id"]);
    const kind = readString(item, ["kind"]);
    const occurredAt = readString(item, ["occurredAt"]);
    if (!id || !kind || !occurredAt) throw new Error("invalid_financial_title_history_response");
    return { id, kind, occurredAt, actorName: readString(readRecord(item?.actor), ["name"]) ?? null, changes: readRecord(item?.changes) ?? {} };
  });
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): FinancialTitlesPagination {
  const pagination = readRecord(dataRecord?.pagination) ?? readRecord(payload?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

// ── Normalizadores de enum (fora do conjunto conhecido → null, linha descartada) ─────────────────
function normalizeDirection(value: string | undefined): FinancialTitleDirection | null {
  return value === "receivable" || value === "payable" ? value : null;
}

function normalizePartyType(value: string | undefined): FinancialTitlePartyType | null {
  return value === "customer" || value === "supplier" || value === "other" ? value : null;
}

function normalizeStatus(value: string | undefined): FinancialTitleStatus | null {
  if (
    value === "open" ||
    value === "scheduled" ||
    value === "partially_paid" ||
    value === "paid" ||
    value === "in_dispute" ||
    value === "cancelled"
  ) {
    return value;
  }
  return null;
}

// ── Leitores defensivos (snake_case/camelCase → DTO) ─────────────────────────────────────────────
function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNullableString(input: Record<string, unknown>, keys: readonly string[]): string | null {
  return readString(input, keys) ?? null;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readBoolean(input: Record<string, unknown>, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}
