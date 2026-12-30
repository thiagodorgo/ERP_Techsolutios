import assert from "node:assert/strict";
import test from "node:test";
import { pastedReceiptRows, receiptRowReason, submitReceiptImport } from "../src/modules/patios/auction/auction-receipt-import.service";

test("AR em massa lê colunas de planilha e datas de negócio sem calcular valores", () => {
  assert.deepEqual(pastedReceiptRows("ABC1D23\tAR-1\t20/12/2026\tEntregue\nXYZ9K88;AR-2;2026-12-21;Outro;Documento apresentado"), [
    { plate: "ABC1D23", ar_number: "AR-1", returned_at: "2026-12-20T12:00:00-03:00", result: "DELIVERED", note: "" },
    { plate: "XYZ9K88", ar_number: "AR-2", returned_at: "2026-12-21T12:00:00-03:00", result: "OTHER", note: "Documento apresentado" },
  ]);
  assert.match(receiptRowReason("receipt_return_differs"), /Já existe outro retorno/);
});

test("o cliente preserva o identificador do envio e lê a espera motivada", async () => {
  const original = globalThis.fetch;
  const sent: unknown[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.match(String(input), /\/auction-receipt-imports$/);
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ data: { id: "lote-1", clientActionId: "ato-1", createdAt: "2026-12-22T15:00:00Z", rows: [{ line: 1, plate: "ABC1D23", arNumber: "AR-1", returnedAt: "2026-12-20T15:00:00Z", result: "DELIVERED", note: "", status: "WAITING", reason: "receipt_not_matched", processId: "não deve ir para a tela" }] } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const rows = pastedReceiptRows("ABC1D23;AR-1;20/12/2026;Entregue");
    const first = await submitReceiptImport({}, "ato-1", rows);
    const second = await submitReceiptImport({}, "ato-1", rows);
    assert.deepEqual(first, second);
    assert.deepEqual(sent, [{ client_action_id: "ato-1", rows }, { client_action_id: "ato-1", rows }]);
    assert.equal(first.rows[0].status, "WAITING");
    assert.equal(Reflect.get(first.rows[0], "processId"), undefined);
  } finally { globalThis.fetch = original; }
});
