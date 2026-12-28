import { Prisma } from "@prisma/client";
import { PurchaseOrderError, type PurchaseOrderItem } from "./purchase-order.types.js";
import { parseQuantity } from "./purchase-order.validators.js";

type ReceiptQuantity = {
  readonly orderItemId: string;
  readonly quantity: string;
};

/** Calcula o saldo de cada item do pedido aprovado, em texto com três casas decimais. */
export function calculatePurchaseReceiptBalance(
  orderItems: readonly Pick<PurchaseOrderItem, "id" | "quantity">[],
  previous: readonly ReceiptQuantity[],
  receipt: readonly ReceiptQuantity[],
): ReadonlyMap<string, string> {
  const balances = new Map(orderItems.map(({ id, quantity }) => [
    id,
    new Prisma.Decimal(parseQuantity(quantity)),
  ]));

  for (const lines of [previous, receipt]) {
    for (const { orderItemId, quantity } of lines) {
      const balance = balances.get(orderItemId);
      if (balance === undefined) {
        throw new PurchaseOrderError(
          422, "PURCHASE_ORDER_INVALID", "receipt_item_not_in_order",
          "O item recebido não pertence ao pedido de compra.",
        );
      }

      const remaining = balance.minus(parseQuantity(quantity));
      if (remaining.lessThan(0)) {
        throw new PurchaseOrderError(
          422, "PURCHASE_ORDER_INVALID", "receipt_quantity_exceeded",
          "A quantidade recebida excede o saldo do item do pedido de compra.",
        );
      }
      balances.set(orderItemId, remaining);
    }
  }

  return new Map(Array.from(balances, ([id, balance]) => [id, balance.toFixed(3)]));
}
