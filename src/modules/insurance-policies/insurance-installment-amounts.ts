import { MAX_INSTALLMENTS } from "../financial-titles/financial-title.installments.js";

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
