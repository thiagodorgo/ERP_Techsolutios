import { createHash } from "node:crypto";

import { FinancialTitleError } from "./financial-title.types.js";
import { parseDueDate } from "./financial-title.validators.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-02b (§3.3) — A REGRA DO CENTAVO: uma função pura, um lugar só.
//
// Nenhuma conta em number fracionário: todo dinheiro entra como texto/número validado por regex
// ESTRITA e vira CENTAVOS INTEIROS (o teto do numeric(12,2) cabe com folga em 2^53). A grade
// gerada distribui base = total div N nas parcelas 1..N-1 e A ÚLTIMA FECHA A CONTA
// (total - base*(N-1)); a grade informada exige soma exata ao centavo. Nada é arredondado calado:
// 0.1 + 0.2 vira "0.30000000000000004" e é recusado por precisão (E1-1: a regex vem PRIMEIRO,
// então negativo e notação científica também respondem invalid_amount_precision).
//
// Vencimentos gerados: parcela k vence em first_due_date + (k-1)*interval meses de calendário,
// SEMPRE a partir do dia da PRIMEIRA parcela (31/01 + 1 mês -> 28/02 -> 31/03, não 28/03); mês sem
// aquele dia -> último dia do mês. A data resultante passa pelo MESMO parseDueDate do
// POST /financial-titles (nenhuma convenção nova; §2.5).
// -----------------------------------------------------------------------------------------------

/** Teto do produto: 99 parcelas (o rótulo do velho é NN/NN). O CHECK do banco permite até 999. */
export const MAX_INSTALLMENTS = 99;

/** numeric(12,2) — 9999999999.99 em centavos. */
export const MAX_AMOUNT_CENTAVOS = 999_999_999_999;

/** §3.3 — número ou texto com no máximo 2 casas; a regex é a PRIMEIRA validação (E1-1). */
const AMOUNT_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;

/** Vencimento só-data: AAAA-MM-DD (outro formato -> 400 invalid_due_date). */
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function invalid(reason: string, message: string): FinancialTitleError {
  return new FinancialTitleError(400, "FINANCIAL_TITLE_INVALID", reason, message);
}

function unprocessable(reason: string, message: string): FinancialTitleError {
  return new FinancialTitleError(422, "FINANCIAL_TITLE_UNPROCESSABLE", reason, message);
}

export type InstallmentGrade = {
  readonly number: number;
  readonly label: string;
  readonly dueDate: Date;
  readonly amountCentavos: number;
};

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Rótulo do velho: <número com 2 dígitos>/<total com 2 dígitos> ("01/03"). Derivado; o banco guarda inteiros. */
export function installmentLabel(number: number, total: number): string {
  return `${pad2(number)}/${pad2(total)}`;
}

/**
 * Dinheiro do endpoint novo -> CENTAVOS INTEIROS. Ordem literal da §3.3 (E1-1): regex de precisão
 * primeiro (negativo, notação científica e terceira casa caem aqui), depois o piso (> 0) e o teto.
 */
export function parseAmountCentavos(value: unknown): number {
  if (value === undefined || value === null || value === "") {
    throw invalid("invalid_amount", "amount must be a positive value with at most two decimal places.");
  }
  const text = typeof value === "string" ? value.trim() : String(value);
  if (!AMOUNT_PATTERN.test(text)) {
    throw invalid(
      "invalid_amount_precision",
      "amount must be a plain decimal value with at most two decimal places (no scientific notation, no extra precision).",
    );
  }
  const [integerPart, fractionPart] = text.split(".");
  const centavos = Number(integerPart) * 100 + Number((fractionPart ?? "").padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(centavos)) {
    throw invalid("invalid_amount_precision", "amount must be a plain decimal value with at most two decimal places.");
  }
  if (centavos <= 0) {
    throw invalid("invalid_amount", "amount must be greater than zero.");
  }
  if (centavos > MAX_AMOUNT_CENTAVOS) {
    throw unprocessable("amount_overflow", "amount does not fit the monetary precision of the system.");
  }
  return centavos;
}

/** centavos -> reais (number com 2 casas, como o resto da API expõe dinheiro). */
export function centavosToAmount(centavos: number): number {
  return Math.round(centavos) / 100;
}

// B-FROTA-INTERLIGADA F4-SEGURO — exportado para a agenda do seguro revalidar a 1ª data pelo MESMO
// predicado (uma função, um lugar só); o uso interno (grade gerada/informada) não muda.
export function parseDateOnly(value: unknown, missingReason: "invalid_due_date" | "due_date_required"): string {
  if (value === undefined || value === null || value === "") {
    throw invalid(missingReason, "due_date must be a date-only value in YYYY-MM-DD format.");
  }
  const text = typeof value === "string" ? value.trim() : String(value);
  if (!DATE_ONLY_PATTERN.test(text)) {
    throw invalid("invalid_due_date", "due_date must be a date-only value in YYYY-MM-DD format.");
  }
  const [year, month, day] = text.split("-").map(Number);
  const roundTrip = new Date(Date.UTC(year, month - 1, day));
  if (
    roundTrip.getUTCFullYear() !== year ||
    roundTrip.getUTCMonth() !== month - 1 ||
    roundTrip.getUTCDate() !== day
  ) {
    throw invalid("invalid_due_date", "due_date must be a real calendar date in YYYY-MM-DD format.");
  }
  return text;
}

/**
 * first_due_date + months meses de calendário, SEMPRE a partir do dia da PRIMEIRA parcela e com
 * fim-de-mês fechado no último dia do mês alvo (31/01 + 1 -> 28/02 ou 29/02; + 1 de novo -> 31/03).
 * M18: somar a partir da parcela ANTERIOR é defeito (28/02 + 1 -> 28/03).
 */
export function addCalendarMonthsFromDateOnly(dateOnly: string, months: number): string {
  const [year, month, day] = dateOnly.split("-").map(Number);
  const totalMonths = month - 1 + months;
  const targetYear = year + Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  // Dia 0 do mês seguinte = último dia do mês alvo.
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  return `${targetYear}-${pad2(targetMonth)}-${pad2(Math.min(day, lastDayOfTargetMonth))}`;
}

function toGrades(count: number, amounts: readonly number[], dueDates: readonly string[]): InstallmentGrade[] {
  return amounts.map((amountCentavos, index) => ({
    number: index + 1,
    label: installmentLabel(index + 1, count),
    // O MESMO parseDueDate do POST /financial-titles (§3.3): nenhuma convenção nova de ancoragem.
    dueDate: parseDueDate(dueDates[index]),
    amountCentavos,
  }));
}

/** Grade GERADA: base = total div N nas parcelas 1..N-1; a última fecha a conta (§3.3). */
export function buildGeneratedSchedule(totalCentavos: number, count: number, firstDueDate: string, intervalMonths: number): InstallmentGrade[] {
  const base = Math.floor(totalCentavos / count);
  if (base === 0) {
    throw unprocessable(
      "installment_amount_too_small",
      "The total amount is too small to be split into the requested number of installments.",
    );
  }
  const amounts: number[] = [];
  const dueDates: string[] = [];
  for (let index = 0; index < count; index += 1) {
    amounts.push(index === count - 1 ? totalCentavos - base * (count - 1) : base);
    dueDates.push(addCalendarMonthsFromDateOnly(firstDueDate, index * intervalMonths));
  }
  return toGrades(count, amounts, dueDates);
}

/** Quantidade de parcelas: inteiro de 1 a MAX_INSTALLMENTS; fora disso -> 400 invalid_installments (§3.3). */
export function parseInstallmentsCount(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_INSTALLMENTS) {
    throw invalid("invalid_installments", `installments count must be an integer between 1 and ${MAX_INSTALLMENTS}.`);
  }
  return parsed;
}

/** interval_months: inteiro de 1 a 12, padrão 1 (§3.3). */
export function parseIntervalMonths(value: unknown): number {
  if (value === undefined || value === null || value === "") return 1;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 12) {
    throw invalid("invalid_installments", "interval_months must be an integer between 1 and 12.");
  }
  return parsed;
}

/**
 * Entrada de parcelas do endpoint (§3.3/§3.4): grade GERADA ({count, first_due_date, interval_months?})
 * ou grade INFORMADA ([{due_date, amount}, ...]). A grade informada exige soma EXATA ao centavo
 * (senão 422 installment_sum_mismatch e nada é gravado); não há regra de ordem entre vencimentos.
 */
export function parseInstallmentsInput(totalCentavos: number, raw: unknown): InstallmentGrade[] {
  if (Array.isArray(raw)) {
    if (raw.length < 1 || raw.length > MAX_INSTALLMENTS) {
      throw invalid("invalid_installments", `installments must have between 1 and ${MAX_INSTALLMENTS} entries.`);
    }
    const amounts: number[] = [];
    const dueDates: string[] = [];
    for (const entry of raw) {
      if (typeof entry !== "object" || entry === null) {
        throw invalid("invalid_installments", "each installment must be an object with due_date and amount.");
      }
      const record = entry as Record<string, unknown>;
      dueDates.push(parseDateOnly(record.due_date ?? record.dueDate, "due_date_required"));
      amounts.push(parseAmountCentavos(record.amount));
    }
    const sum = amounts.reduce((accumulator, amount) => accumulator + amount, 0);
    if (sum !== totalCentavos) {
      throw unprocessable(
        "installment_sum_mismatch",
        "The sum of the installment amounts must equal the total amount, to the cent.",
      );
    }
    return toGrades(raw.length, amounts, dueDates);
  }
  if (typeof raw === "object" && raw !== null) {
    const record = raw as Record<string, unknown>;
    const count = parseInstallmentsCount(record.count);
    const firstDueDate = parseDateOnly(record.first_due_date ?? record.firstDueDate, "invalid_due_date");
    const intervalMonths = parseIntervalMonths(record.interval_months ?? record.intervalMonths);
    return buildGeneratedSchedule(totalCentavos, count, firstDueDate, intervalMonths);
  }
  throw invalid("invalid_installments", "installments must be a schedule object or a list of installments.");
}

/** Prévia (§3.4): a ÚNICA fonte da grade para a tela — a tela não faz conta de dinheiro. */
export function buildInstallmentPreview(totalCentavos: number, grades: readonly InstallmentGrade[]) {
  return {
    totalAmount: centavosToAmount(totalCentavos),
    installments: grades.map((grade) => ({
      number: grade.number,
      label: grade.label,
      dueDate: grade.dueDate.toISOString(),
      amount: centavosToAmount(grade.amountCentavos),
    })),
  };
}

// -----------------------------------------------------------------------------------------------
// Impressão digital do pedido (§3.4, E1-2): sha-256 do JSON canônico (chaves ordenadas) dos campos
// COMO VIERAM, normalizados pelos mesmos parsers. Padrões são normalizados ANTES do hash
// (interval_months omitido = 1; status/currency com padrão, idem): um reenvio semanticamente igual
// devolve o mesmo lançamento (replay), nunca 409. Valor derivado (competência, "agora") não entra.
// -----------------------------------------------------------------------------------------------

/** JSON canônico: chaves de objeto ordenadas recursivamente; arrays preservam ordem; Date -> ISO. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "null";
    return String(value);
  }
  return JSON.stringify(value);
}

export function buildLaunchFingerprint(normalizedRequest: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson(normalizedRequest)).digest("hex");
}