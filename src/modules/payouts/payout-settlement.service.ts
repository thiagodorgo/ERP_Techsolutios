import type { ChargeLookup } from "../subscription-billing/providers/payment/payment-provider.port.js";

/** Preserva a diferença entre valor desconhecido e zero informado pelo provedor. */
export function parsePaidCentsPreserveAbsent(
  result: Pick<ChargeLookup, "paidCents">,
): number | undefined {
  return result.paidCents;
}
