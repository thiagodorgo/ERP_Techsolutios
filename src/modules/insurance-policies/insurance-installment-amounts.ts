import {
  MAX_INSTALLMENTS,
  addCalendarMonthsFromDateOnly,
  installmentLabel,
  parseDateOnly,
  parseInstallmentsCount,
  parseInstallmentsInput,
  parseIntervalMonths,
  type InstallmentGrade,
} from "../financial-titles/financial-title.installments.js";
import { FinancialTitleError } from "../financial-titles/financial-title.types.js";
import { parseDueDate, roundMoney } from "../financial-titles/financial-title.validators.js";

/** Split an integer premium in cents, giving one extra cent to each of the first installments as needed. */
export function splitInsurancePremiumCentavos(totalCentavos: number, installmentCount: number): number[] {
  if (!Number.isSafeInteger(totalCentavos) || totalCentavos < 0) {
    throw new RangeError("Premium must be a non-negative safe integer in cents.");
  }
  if (!Number.isInteger(installmentCount) || installmentCount < 1 || installmentCount > MAX_INSTALLMENTS) {
    throw new RangeError(`Installment count must be an integer between 1 and ${MAX_INSTALLMENTS}.`);
  }

  const remainder = totalCentavos % installmentCount;
  const quotient = (totalCentavos - remainder) / installmentCount;
  return Array.from({ length: installmentCount }, (_, index) => quotient + (index < remainder ? 1 : 0));
}

/**
 * B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — o prêmio da apólice em CENTAVOS inteiros.
 * roundMoney é o MESMO do Financeiro (2 casas); fora disso (negativo, terceira casa depois do round) 422.
 */
export function insurancePremiumCentavos(valor: number): number {
  const centavos = Math.round(roundMoney(valor) * 100);
  if (!Number.isSafeInteger(centavos) || centavos < 0) {
    throw new FinancialTitleError(422, "FINANCIAL_TITLE_UNPROCESSABLE", "invalid_premium", "O prêmio da apólice deve ser um valor não negativo com até duas casas decimais.");
  }
  return centavos;
}

/**
 * SUGESTÃO do servidor (a tela não faz conta de dinheiro): datas pela 1ª data + meses de calendário
 * (dia 29/30/31 cai no último dia do mês curto — addCalendarMonthsFromDateOnly, o MESMO do lançamento em
 * parcelas do Financeiro) e valores pelo splitInsurancePremiumCentavos (resíduo de centavos nas PRIMEIRAS
 * parcelas; soma exata ao centavo). Parcela de zero centavo é recusada (o prêmio não cabe na quantidade).
 */
export function buildInsuranceInstallmentSchedule(
  totalCentavos: number,
  count: number,
  firstDueDateOnly: string,
  intervalMonths = 1,
): InstallmentGrade[] {
  const amounts = splitInsurancePremiumCentavos(totalCentavos, count);
  if (amounts.some((amount) => amount <= 0)) {
    throw new FinancialTitleError(
      422,
      "FINANCIAL_TITLE_UNPROCESSABLE",
      "installment_amount_too_small",
      "O prêmio é pequeno demais para a quantidade de parcelas pedida.",
    );
  }
  return amounts.map((amountCentavos, index) => ({
    number: index + 1,
    label: installmentLabel(index + 1, count),
    dueDate: parseDueDate(addCalendarMonthsFromDateOnly(firstDueDateOnly, index * intervalMonths)),
    amountCentavos,
  }));
}

/**
 * Entrada da agenda no lançamento: objeto {first_due_date, installment_count, interval_months?} (a pessoa
 * informou a 1ª data e a quantidade → o sistema SUGERE) ou grade CORRIGIDA [{due_date, amount}, ...] (ela
 * corrige antes de gravar → parseInstallmentsInput exige soma EXATA ao centavo do prêmio; diferente disso
 * 422 installment_sum_mismatch e nada é gravado).
 */
export function parseInsuranceScheduleInput(totalCentavos: number, raw: unknown): InstallmentGrade[] {
  if (Array.isArray(raw)) return parseInstallmentsInput(totalCentavos, raw);
  if (typeof raw === "object" && raw !== null) {
    const record = raw as Record<string, unknown>;
    const count = parseInstallmentsCount(record.installment_count ?? record.installmentCount ?? record.count);
    const firstDueDate = parseDateOnly(record.first_due_date ?? record.firstDueDate, "invalid_due_date");
    const intervalMonths = parseIntervalMonths(record.interval_months ?? record.intervalMonths);
    return buildInsuranceInstallmentSchedule(totalCentavos, count, firstDueDate, intervalMonths);
  }
  throw new FinancialTitleError(
    400,
    "FINANCIAL_TITLE_INVALID",
    "invalid_installments",
    "Informe a primeira data e a quantidade de parcelas, ou a agenda corrigida.",
  );
}
