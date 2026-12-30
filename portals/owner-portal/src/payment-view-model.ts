import type { PaymentIntent, PaymentMethod, PaymentOutcome } from "./api.js";

export const PAYMENT_POLL_MAX_ATTEMPTS = 12;

/** Decide apenas se a jornada ainda permite outra consulta. */
export function shouldContinuePaymentPolling(attemptsMade: number, stopped: boolean): boolean {
  return !stopped && attemptsMade < PAYMENT_POLL_MAX_ATTEMPTS;
}

export const PAYMENT_METHOD_NAMES: Readonly<Record<PaymentMethod, string>> = { pix: "Pix", credit_card: "Cartão à vista" };

export const PAYMENT_ANNOUNCEMENT = { ariaLive: "polite" as const };

export function classifyPayment(intent: PaymentIntent): "confirmed" | "expired" | "cancelled" | "pending" | "unavailable" {
  const confirmed = intent.status === "settled" && Boolean(intent.paidAmountLabel);
  if (confirmed) return "confirmed";
  if (intent.status === "expired") return "expired";
  if (intent.status === "cancelled") return "cancelled";
  if (intent.status === "pending" || intent.status === "cancel_requested" || intent.status === "funds_held") return "pending";
  return "unavailable";
}

export function paymentFailureText(kind: Exclude<PaymentOutcome<never>["kind"], "ok">): readonly [string, string] {
  switch (kind) {
    case "offline": return ["Você está sem conexão", "Reconecte-se à internet e consulte o pagamento novamente."];
    case "session_invalid": return ["Sua consulta expirou", "Faça uma nova consulta do veículo para continuar."];
    case "missing":
    case "unavailable": return ["Pagamento indisponível nesta consulta", "Consulte a situação do veículo para verificar as opções."];
    case "rate_limited": return ["Muitas tentativas seguidas", "Aguarde antes de consultar novamente."];
    case "checkout_window_blocked": return ["O navegador bloqueou a nova aba", "Permita a abertura de abas para este portal e tente novamente."];
    case "conflict": return ["Precisamos atualizar os valores", "Consulte a situação do pagamento antes de continuar."];
    case "error": return ["Não foi possível carregar o pagamento", "Tente consultar novamente."];
  }
}
