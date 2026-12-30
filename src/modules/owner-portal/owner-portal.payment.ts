import type { ImpoundPaymentService } from "../impound-payments/impound-payment.service.js";
import type { PublicPaymentMethod, PublicPaymentSession } from "../impound-payments/impound-payment.types.js";
import { formatMoneyLabel } from "./owner-portal.dto.js";

type PaymentService = Pick<ImpoundPaymentService, "projectPublicPayment" | "readPublicPayment">;
type Amounts = Awaited<ReturnType<PaymentService["projectPublicPayment"]>>;

function toAmountLabels(amounts: Amounts) {
  const { yardAmountCents, platformFeeCents, providerFeeCents, totalPayableCents, currency } = amounts;
  return {
    yardAmountLabel: formatMoneyLabel(yardAmountCents, currency),
    platformFeeLabel: formatMoneyLabel(platformFeeCents, currency),
    providerFeeLabel: formatMoneyLabel(providerFeeCents, currency),
    totalPayableLabel: formatMoneyLabel(totalPayableCents, currency),
  };
}

export function createOwnerPortalPayment(payments: PaymentService) {
  return {
    async project(session: PublicPaymentSession, method: PublicPaymentMethod) {
      const projection = await payments.projectPublicPayment(session, method);
      return { method, ...toAmountLabels(projection) };
    },
    async getCurrent(session: PublicPaymentSession) {
      const view = await payments.readPublicPayment(session);
      return {
        method: view.method,
        status: view.status,
        expiresAt: view.expiresAt,
        ...toAmountLabels(view),
        ...(view.pixCopyPaste ? { pixCopyPaste: view.pixCopyPaste } : {}),
        checkoutAvailable: view.checkoutAvailable,
      };
    },
  };
}
