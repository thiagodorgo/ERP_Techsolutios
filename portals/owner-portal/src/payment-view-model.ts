export const PAYMENT_POLL_MAX_ATTEMPTS = 12;

/** Decide apenas se a jornada ainda permite outra consulta. */
export function shouldContinuePaymentPolling(attemptsMade: number, stopped: boolean): boolean {
  return !stopped && attemptsMade < PAYMENT_POLL_MAX_ATTEMPTS;
}
