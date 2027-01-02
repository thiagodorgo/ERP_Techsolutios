import type {
  ChargeCap,
  ChargeKind,
  ChargeLine,
  ChargeStatementView,
  ChargeSubtotal,
  DailyCap,
  DailyModel,
  EntryChargeOption,
  EntryCompositionReceiptView,
  EntryCompositionResult,
  ProjectedDailyLine,
} from "./charges.types";

const CHARGE_KINDS: readonly ChargeKind[] = ["REMOVAL", "DAILY", "ADDITIONAL", "ADJUSTMENT"];
const DAILY_MODELS: readonly DailyModel[] = ["ROLLING_24H", "CALENDAR", "DATE_BASED"];
const DAILY_CAPS: readonly DailyCap[] = ["SIX_MONTHS", "THIRTY_DAYS_LEGACY", "UNLIMITED"];
const ENTRY_DECIMAL = /^(\d{1,10})(?:[.,](\d{1,2}))?$/; // M03-03e-b entry decimal

export function parseEntryDecimalInput(raw: string): { ok: true; value: string } | { ok: false } {
  const match = ENTRY_DECIMAL.exec(raw.trim());
  if (!match?.[1]) return { ok: false };
  return { ok: true, value: `${match[1]}.${(match[2] ?? "").padEnd(2, "0")}` };
}

export function adaptEntryChargeOptions(response: unknown): readonly EntryChargeOption[] {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  const items = readArray(data?.items) ?? [];
  return items.map((value) => {
    const item = readRecord(value);
    const serviceCatalogId = readString(item, ["serviceCatalogId"]);
    const serviceCatalogName = readString(item, ["serviceCatalogName"]);
    const billingMode = readString(item, ["billingMode"]);
    if (!serviceCatalogId || !serviceCatalogName || !billingMode || !["UNIT", "DISTANCE", "HOURLY", "AMOUNT"].includes(billingMode)) {
      throw new Error("Contrato das opções da entrada indisponível");
    }
    return {
      serviceCatalogId,
      serviceCatalogName,
      billingMode: billingMode as EntryChargeOption["billingMode"],
      freeAllowance: readString(item, ["freeAllowance"]) ?? null,
      quantityCap: readString(item, ["quantityCap"]) ?? null,
    };
  });
}

export function adaptEntryCompositionReceipt(response: unknown): EntryCompositionReceiptView {
  const payload = readRecord(response);
  const data = readRecord(payload?.data);
  if (!data) return { registered: false, exempt: false, exemptionReason: null };
  return {
    registered: readBoolean(data, ["registered"]) === true, // fix-pr903 A1: o GET responde registered:false sem composição
    exempt: readBoolean(data, ["exempt"]) === true,
    exemptionReason: readString(data, ["exemptionReason"]) ?? null,
  };
}

export function adaptEntryCompositionResult(response: unknown): EntryCompositionResult {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  const rawCharges = readArray(data?.charges);
  if (!data || !rawCharges) throw new Error("Contrato da composição da entrada indisponível");
  const charges = rawCharges.map((value) => adaptLine(value, "BRL"));
  if (charges.some((value) => value === null)) throw new Error("Contrato da composição da entrada indisponível");
  return {
    charges: charges as ChargeLine[],
    exempt: readBoolean(data, ["exempt"]) === true,
    idempotentReplay: readBoolean(data, ["idempotentReplay"]) === true,
  };
}

// Rótulos PT-BR de FALLBACK (o backend já devolve kindLabel; a UI reusa e só cai aqui se ausente). White-label.
const KIND_LABELS: Record<ChargeKind, string> = {
  REMOVAL: "Remoção",
  DAILY: "Diária",
  ADDITIONAL: "Adicional",
  ADJUSTMENT: "Ajuste (correção retroativa)",
};

// §4.2/§9 — modelo de diária por perfil normativo. ROLLING_24H = §21 §1º (janela rolante de 24h a partir da
// entrada). CALENDAR = diária por dia-calendário (perfil contratual/legado). A UI só ROTULA o que o backend resolveu.
const DAILY_MODEL_LABELS: Record<DailyModel, string> = {
  ROLLING_24H: "Diária de 24h",
  CALENDAR: "Diária por calendário",
  DATE_BASED: "Diária por data",
};

// Teto intertemporal (I4): pela DATA DE ENTRADA — 6 meses (Res. 1025) | 30 diárias (Tema 124/STJ legado) | ilimitado.
const DAILY_CAP_LABELS: Record<DailyCap, string> = {
  SIX_MONTHS: "180 diárias (Res. 1025)",
  THIRTY_DAYS_LEGACY: "30 diárias (regime legado)",
  UNLIMITED: "180 diárias (contrato particular)",
};

export function getKindLabel(kind: ChargeKind | string | null | undefined): string {
  return KIND_LABELS[(kind ?? "ADDITIONAL") as ChargeKind] ?? "Encargo";
}

export function getDailyModelLabel(model: DailyModel | string | null | undefined): string {
  return DAILY_MODEL_LABELS[(model ?? "ROLLING_24H") as DailyModel] ?? "Diária";
}

export function getDailyCapLabel(cap: DailyCap | string | null | undefined): string {
  return DAILY_CAP_LABELS[(cap ?? "UNLIMITED") as DailyCap] ?? "—";
}

export { formatMoney } from "../../../lib/format-money";

// refDate ("YYYY-MM-DD") → DD/MM/AAAA (legenda secundária local). NUNCA é o identificador primário de uma DAILY (F4).
export function formatRefDate(value: string | null | undefined): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return value.trim();
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

// B-LEG-M03-03e-a — data do lançamento (só a data, no fuso do navegador); a da diária segue `formatRefDate`.
export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

// B-LEG-M03-03e-a — rótulo PT-BR da modalidade de cobrança que o servidor gravou na linha (o "Tipo de Cobrança" do
// sistema anterior). Modalidade desconhecida ou ausente cai no rótulo do tipo do encargo; nunca o código cru.
const BILLING_MODE_LABELS: Record<string, string> = {
  UNIT: "Unitária",
  DISTANCE: "Por km rodado",
  HOURLY: "Por hora",
  AMOUNT: "Por valor",
  DAILY: "Diária",
};

export function getBillingModeLabel(line: Pick<ChargeLine, "kind" | "kindLabel" | "billingMode">): string {
  if (line.kind === "DAILY") return "Diária";
  return (line.billingMode ? BILLING_MODE_LABELS[line.billingMode] : undefined) ?? (line.kindLabel || getKindLabel(line.kind));
}

// F4 (herdado do PR-07) — o TÍTULO PRIMÁRIO de uma linha. Em DAILY o identificador é o `periodSeq`
// ("Diária #N"), NUNCA a `refDate` (não-injetiva no DST em ROLLING_24H). Nas demais, description → kindLabel.
export function getLinePrimaryLabel(line: ChargeLine): string {
  if (line.kind === "DAILY" && line.periodSeq != null) return `Diária #${line.periodSeq}`;
  if (line.serviceCatalogName?.trim()) return line.serviceCatalogName.trim();
  if (line.description && line.description.trim()) return line.description.trim();
  return line.kindLabel || getKindLabel(line.kind);
}

// F4 — legenda da JANELA da diária (rótulo do período de 24h). Para CALENDAR, "dia de calendário".
export function getDailyWindowLabel(model: DailyModel | string | null | undefined): string {
  const resolved = (model ?? "ROLLING_24H") as DailyModel;
  if (resolved === "CALENDAR") return "Dia de calendário";
  if (resolved === "DATE_BASED") return "Dia por data";
  return "Janela de 24h";
}

export function adaptStatement(response: unknown): ChargeStatementView | null {
  const payload = readRecord(response);
  const record = readRecord(payload?.data) ?? payload;
  if (!record) return null;
  const processId = readString(record, ["processId", "process_id"]);
  if (!processId) return null;
  const currency = readString(record, ["currency"]) ?? "BRL";
  const total = readMoney(record, ["total"]);
  const paidTotal = readMoney(record, ["paidTotal"]);
  const balance = readMoney(record, ["balance"]);
  if (total === undefined || paidTotal === undefined || balance === undefined) return null;
  const lines = (readArray(record.lines) ?? []).map((item) => adaptLine(item, currency));
  if (lines.some((line) => line === null)) return null;
  const subtotals = (readArray(record.subtotals) ?? []).map((item) => adaptSubtotal(item));
  if (subtotals.some((entry) => entry === null)) return null;
  const projected = record.projectedLines == null ? null : (readArray(record.projectedLines) ?? []).map((item) => adaptProjectedLine(item, currency));
  if (projected?.some((line) => line === null)) return null;
  const projectedSubtotals = readArray(record.projectedSubtotals)?.map((value) => {
    const entry = readRecord(value);
    const kind = readString(entry, ["kind"]);
    const total = readMoney(entry, ["total"]);
    return kind === "DAILY" && total !== undefined
      ? { kind: "DAILY" as const, kindLabel: readString(entry, ["kindLabel"]) ?? getKindLabel(kind), total }
      : null;
  });
  if (projectedSubtotals?.some((entry) => entry === null)) return null;
  const projectedTotal = readMoney(record, ["projectedTotal"]);
  const projectedBalance = readMoney(record, ["projectedBalance"]);
  if (projected && (projectedTotal === undefined || projectedBalance === undefined)) return null;
  const exemptionRecord = readRecord(record.exemption);
  const reason = readString(exemptionRecord, ["reason"]);
  const authorName = readString(exemptionRecord, ["authorName"]);
  const registeredAt = readString(exemptionRecord, ["registeredAt"]);
  const exemption = reason && authorName && registeredAt && lines.length === 0 && total === "0.00" && balance === "0.00"
    ? { reason, authorName, registeredAt } : undefined;
  const removalState = record.legacyRemovalState;
  const legacyRemovalState = removalState === "settled_in_legacy" || removalState === "unconfirmed" ||
    removalState === "needs_correction" || removalState === "already_charged" || removalState === "not_applicable"
    ? removalState
    : undefined;
  return {
    processId,
    currency,
    ...(legacyRemovalState === undefined ? {} : { legacyRemovalState }),
    ...(exemption ? { exemption } : {}),
    lines: lines as ChargeLine[],
    subtotals: subtotals as ChargeSubtotal[],
    total: readMoney(record, ["total"]) ?? null,
    paidTotal,
    balance: readMoney(record, ["balance"]) ?? null,
    asOfSource: readString(record, ["asOfSource"]) === "frozen" ? "frozen" : readString(record, ["asOfSource"]) === "requested" ? "requested" : "now",
    projectedLines: projected as ProjectedDailyLine[] | null,
    projectedSubtotals: projectedSubtotals?.filter((entry) => entry !== null) ?? null,
    projectedTotal: projectedTotal ?? null,
    projectedBalance: projectedBalance ?? null,
    projectionBlocked: readString(record, ["projectionBlocked"]) ?? null,
    projectionBlockedBy: readString(record, ["projectionBlockedBy"]) ?? null,
    dailyPending: adaptDailyPending(record.dailyPending),
    cap: adaptCap(readRecord(record.cap)),
    asOf: readString(record, ["asOf", "as_of"]) ?? new Date().toISOString(),
    reconciliationPending: readBoolean(record, ["reconciliationPending", "reconciliation_pending"]) ?? false,
    overAccruedDailies: readNumber(record, ["overAccruedDailies", "over_accrued_dailies"]) ?? 0,
  };
}

function adaptDailyPending(input: unknown): ChargeStatementView["dailyPending"] {
  const item = readRecord(input);
  const code = readString(item, ["code"]);
  const message = readString(item, ["message"]);
  return code && message ? { code, message } : null;
}

function adaptLine(input: unknown, fallbackCurrency: string): ChargeLine | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  const kind = coerceKind(readString(item, ["kind"]));
  const quantity = readMoney(item, ["quantity"]);
  const unitAmount = readMoney(item, ["unitAmount", "unit_amount"]);
  const totalAmount = readMoney(item, ["totalAmount", "total_amount"]);
  if (quantity === undefined || unitAmount === undefined || totalAmount === undefined) return null;
  const invoiceBasis = readString(item, ["invoiceBasis"]);
  const invoiceAmount = readMoney(item, ["invoiceAmount"]);
  return {
    id,
    kind,
    kindLabel: readString(item, ["kindLabel"]) ?? getKindLabel(kind),
    periodSeq: readNumber(item, ["periodSeq", "period_seq"]) ?? null,
    refDate: readString(item, ["refDate", "ref_date"]) ?? null,
    description: readString(item, ["description"]) ?? null,
    serviceCatalogName: readString(item, ["serviceCatalogName"]) ?? null,
    billingMode: readString(item, ["billingMode"]) ?? null,
    informedQuantity: readMoney(item, ["informedQuantity"]) ?? null,
    franchiseApplied: readMoney(item, ["franchiseApplied"]) ?? null,
    capApplied: readMoney(item, ["capApplied"]) ?? null,
    capBaseQuantity: readMoney(item, ["capBaseQuantity"]) ?? null,
    authorName: readString(item, ["authorName"]) ?? "não registrado",
    capReached: readBoolean(item, ["capReached"]) ?? null,
    quantity,
    unitAmount,
    totalAmount,
    currency: readString(item, ["currency"]) ?? fallbackCurrency,
    tariffId: readString(item, ["tariffId", "tariff_id"]) ?? null,
    adjustmentOfChargeId: readString(item, ["adjustmentOfChargeId", "adjustment_of_charge_id"]) ?? null,
    paymentNotRequired: readBoolean(item, ["paymentNotRequired"]) === true,
    settledAt: readString(item, ["settledAt", "settled_at"]) ?? null,
    ...(invoiceBasis === "paid" || invoiceBasis === "unpaid" || invoiceBasis === "none" ? { invoiceBasis } : {}),
    ...(invoiceAmount !== undefined ? { invoiceAmount } : {}),
    createdAt: readString(item, ["createdAt", "created_at"]) ?? null,
  };
}

function adaptSubtotal(input: unknown): ChargeSubtotal | null {
  const item = readRecord(input);
  if (!item) return null;
  const kind = coerceKind(readString(item, ["kind"]));
  const total = readMoney(item, ["total"]);
  const paid = readMoney(item, ["paid"]);
  const balance = readMoney(item, ["balance"]);
  if (total === undefined || paid === undefined || balance === undefined) return null;
  return { kind, kindLabel: readString(item, ["kindLabel"]) ?? getKindLabel(kind), total, paid, balance };
}

function adaptProjectedLine(input: unknown, fallbackCurrency: string): ProjectedDailyLine | null {
  const item = readRecord(input);
  if (!item) return null;
  const periodSeq = readNumber(item, ["periodSeq"]);
  const refDate = readString(item, ["refDate"]);
  const quantity = readMoney(item, ["quantity"]);
  const unitAmount = readMoney(item, ["unitAmount"]);
  const totalAmount = readMoney(item, ["totalAmount"]);
  if (periodSeq === undefined || !refDate || !quantity || !unitAmount || !totalAmount) return null;
  return { kind: "DAILY", periodSeq, refDate, quantity, unitAmount, totalAmount, currency: readString(item, ["currency"]) ?? fallbackCurrency, projected: true };
}

function adaptCap(item: Record<string, unknown> | undefined): ChargeCap | null {
  if (!item) return null;
  const model = coerceModel(readString(item, ["model"]));
  const cap = coerceCap(readString(item, ["cap"]));
  return {
    model,
    cap,
    capCount: readNumber(item, ["capCount", "cap_count"]) ?? null,
    nDue: readNumber(item, ["nDue", "n_due"]) ?? 0,
    nCharged: readNumber(item, ["nCharged"]) ?? 0,
    nAccrue: readNumber(item, ["nAccrue", "n_accrue"]) ?? 0,
    capReached: readBoolean(item, ["capReached", "cap_reached"]) ?? false,
    dailyFreeAllowance: readNumber(item, ["dailyFreeAllowance"]) ?? null,
    dailyItemCap: readNumber(item, ["dailyItemCap"]) ?? null,
  };
}

// Só encargos NÃO-ADJUSTMENT podem ser alvo de um ADJUSTMENT (o backend recusa adjustment_of_adjustment). O
// seletor usa o id como key/decisão (nunca renderiza o UUID) e exibe rótulo+valor amigável (§2.8).
export function adjustableLines(lines: readonly ChargeLine[]): ChargeLine[] {
  return lines.filter((line) => line.kind !== "ADJUSTMENT");
}

// Normaliza a entrada de dinheiro do operador ("150,00" | "150.00" | "-50,00") → canônica "0.00". Retorna null se
// inválida. `allowNegative` só p/ ADJUSTMENT (estorno/redução). Nunca float cru vai ao backend.
export function normalizeMoneyInput(raw: string, allowNegative = false): string | null {
  const trimmed = (raw ?? "").trim().replace(/\s/g, "");
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\./g, "").replace(",", ".");
  // Aceita "1234.56" (após normalizar milhar/decimal) ou "1234" — e o sinal quando permitido.
  const withDot = /,/.test(trimmed) ? normalized : trimmed.replace(",", ".");
  const numeric = Number(withDot);
  if (!Number.isFinite(numeric)) return null;
  if (!allowNegative && numeric < 0) return null;
  return numeric.toFixed(2);
}

function coerceKind(value: string | undefined): ChargeKind {
  return value && CHARGE_KINDS.includes(value as ChargeKind) ? (value as ChargeKind) : "ADDITIONAL";
}

function coerceModel(value: string | undefined): DailyModel {
  return value && DAILY_MODELS.includes(value as DailyModel) ? (value as DailyModel) : "ROLLING_24H";
}

function coerceCap(value: string | undefined): DailyCap {
  return value && DAILY_CAPS.includes(value as DailyCap) ? (value as DailyCap) : "UNLIMITED";
}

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

// Money vem como string canônica do backend. Um número é erro de contrato, sem arredondamento no cliente.
function readMoney(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && /^-?\d+\.\d{2}$/.test(value.trim())) return value.trim();
  }
  return undefined;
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

function readBoolean(input: Record<string, unknown> | undefined, keys: readonly string[]): boolean | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}
