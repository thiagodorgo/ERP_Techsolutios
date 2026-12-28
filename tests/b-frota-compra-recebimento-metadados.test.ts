import assert from "node:assert/strict";
import test from "node:test";
import { parsePurchaseReceiptMetadata } from "../src/modules/purchase-orders/purchase-receipt-metadata.js";

const metadata = {
  nf_number: "000123",
  nf_series: "01",
  received_at: "2026-12-28",
  due_date: "2027-01-31",
};

test("recusa recebimento sem número da nota", () => {
  assert.throws(
    () => parsePurchaseReceiptMetadata({ ...metadata, nf_number: "   " }),
    /nf_number/,
  );
  assert.throws(
    () => parsePurchaseReceiptMetadata({ ...metadata, nf_number: undefined }),
    /nf_number/,
  );
});

test("recusa datas de calendário inválidas no recebimento e no vencimento", () => {
  assert.throws(
    () => parsePurchaseReceiptMetadata({ ...metadata, received_at: "2026-11-31" }),
    /received_at/,
  );
  for (const due_date of ["2027-02-29", "2027-04-31", "2027-13-01", "2027-02-00", "31/01/2027"]) {
    assert.throws(() => parsePurchaseReceiptMetadata({ ...metadata, due_date }), /due_date/);
  }
});

test("preserva as duas datas informadas e aceita vencimento no fim do mês", () => {
  assert.deepEqual(parsePurchaseReceiptMetadata(metadata), metadata);
  assert.deepEqual(
    parsePurchaseReceiptMetadata({ ...metadata, due_date: "2028-02-29" }),
    { ...metadata, due_date: "2028-02-29" },
  );
});

test("exige vencimento explícito mesmo com data de recebimento válida", () => {
  const { due_date, ...withoutDueDate } = metadata;
  assert.throws(() => parsePurchaseReceiptMetadata(withoutDueDate), /due_date/);
});

test("só extrai metadados e descarta preço, total e favorecido", () => {
  assert.deepEqual(
    parsePurchaseReceiptMetadata({
      ...metadata,
      unit_value: "9.00",
      total: "900.00",
      supplier_id: "outro-fornecedor",
      party_id: "outro-favorecido",
    }),
    metadata,
  );
});

test("mantém série opcional e valida série informada como texto", () => {
  assert.deepEqual(
    parsePurchaseReceiptMetadata({ ...metadata, nf_series: undefined }),
    { ...metadata, nf_series: null },
  );
  assert.throws(() => parsePurchaseReceiptMetadata({ ...metadata, nf_series: 1 }), /nf_series/);
});
