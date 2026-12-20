import type { ChargeStatus } from "../payment-provider.port.js";

export function stripeStatusToOurs(status: string): ChargeStatus {
  switch (status) {
    case "succeeded":
      return "paid";
    case "processing":
    case "requires_action":
    case "requires_capture":
    case "requires_confirmation":
    case "requires_payment_method":
      return "pending";
    case "canceled":
      return "cancelled";
    default:
      return "unknown";
  }
}
