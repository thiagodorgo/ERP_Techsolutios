import assert from "node:assert/strict";
import test from "node:test";

import { PurchaseOrderError } from "../src/modules/purchase-orders/purchase-order.types";
import { calculatePurchaseReceiptBalance } from "../src/modules/purchase-orders/purchase-receipt-balance";

test("[T-05c domínio] acumula 0,1 e 0,2 em pedido de 0,3 e preserva a entrada", () => {
  const order = [{ id: "item-a", quantity: "0.3" }];
  const previous = [{ orderItemId: "item-a", quantity: "0.1" }];
  const receipt = [{ orderItemId: "item-a", quantity: "0.2" }];
  const input = [order, previous, receipt] as const;
  const before = structuredClone(input);

  assert.deepEqual(calculatePurchaseReceiptBalance(...input), new Map([["item-a", "0.000"]]));
  assert.deepEqual(input, before);
});

test("[T-05c domínio] recusa excesso de 0,001 mesmo quando outro item tem saldo", () => {
  const order = [{ id: "item-a", quantity: "0.300" }, { id: "item-b", quantity: "1.000" }];
  const previous = [{ orderItemId: "item-a", quantity: "0.100" }];
  const receipt = [{ orderItemId: "item-a", quantity: "0.200" }, { orderItemId: "item-a", quantity: "0.001" }];
  const input = [order, previous, receipt] as const;
  const before = structuredClone(input);

  assert.throws(() => calculatePurchaseReceiptBalance(...input), {
    name: PurchaseOrderError.name,
    statusCode: 422,
    reason: "receipt_quantity_exceeded",
  });
  assert.deepEqual(input, before);
});

test("[T-05c domínio] soma linhas repetidas e retorna saldos independentes", () => {
  const balance = calculatePurchaseReceiptBalance(
    [{ id: "item-a", quantity: "2" }, { id: "item-b", quantity: "3" }],
    [{ orderItemId: "item-a", quantity: "0.3" }, { orderItemId: "item-a", quantity: "0.2" }],
    [{ orderItemId: "item-b", quantity: "1.125" }, { orderItemId: "item-b", quantity: "0.375" }],
  );
  assert.deepEqual(balance, new Map([["item-a", "1.500"], ["item-b", "1.500"]]));
});

test("[T-05c domínio] recusa ID alheio tanto no histórico quanto no recebimento", () => {
  const order = [{ id: "item-a", quantity: "1" }];
  const foreign = [{ orderItemId: "outro-pedido", quantity: "0.001" }];
  const expected = {
    name: PurchaseOrderError.name,
    statusCode: 422,
    reason: "receipt_item_not_in_order",
  };

  assert.throws(() => calculatePurchaseReceiptBalance(order, foreign, []), expected);
  assert.throws(() => calculatePurchaseReceiptBalance(order, [], foreign), expected);
});
