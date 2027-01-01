import assert from "node:assert/strict";
import test from "node:test";
import { mountMovements } from "../src/modules/financial-cash-sessions/yard-cash-movements.js";

test("movimento descreve somente a saída do balcão; saída financeira continua anônima", async () => {
  const base = { at: new Date("2026-12-25T12:00:00Z"), yardId: "yard", method: "cash", amountCents: -1000n, createdBy: "author", kind: "other_out", inDrawer: true, paidOn: null, processId: null, receiptId: null, processYardId: null, plate: null, model: null };
  const tx = {
    sumDayByMethod: async () => new Map(),
    sumDayByPerson: async () => [],
    findDayRows: async () => ({ total: 2, rows: [
      { ...base, id: "counter", cashOutRequestId: "request", cashOutKind: "withdrawal", destination: "Banco" },
      { ...base, id: "finance" },
    ] }),
    findUserNames: async () => new Map([["author", "Operador"]]),
  };
  const result = await mountMovements(tx as never, { tenantId: "tenant", userId: "user", roles: [], permissions: [] }, { organizationWide: true, yardIds: [] }, { day: "2026-12-25", start: new Date("2026-12-25T03:00:00Z"), end: new Date("2026-12-26T03:00:00Z"), limit: 20, offset: 0 });
  const [counter, finance] = result.items;
  assert.equal(counter?.receivedBy, "Operador");
  assert.equal((counter as { destination?: string }).destination, "Banco");
  assert.equal((counter as { cashOutKind?: string }).cashOutKind, "withdrawal");
  assert.equal(finance?.receivedBy, null);
  assert.equal((finance as { destination?: string }).destination, undefined);
});

test("consulta do detalhe usa a coluna real receipt_id do pedido", async () => {
  const { PrismaFinancialCashSessionUow } = await import("../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js");
  let sql = "";
  const tx = { $executeRaw: async () => 1, $queryRaw: async (parts: TemplateStringsArray) => { sql = parts.join("?"); return []; } };
  const client = { $transaction: async (work: (inner: typeof tx) => Promise<unknown>) => work(tx) };
  await new PrismaFinancialCashSessionUow(client as never).run("tenant", (ctx) => ctx.findReceiptRows("tenant", "session", 10, 0));
  assert.match(sql, /cor\.receipt_id::text AS cash_out_receipt_id/);
  assert.doesNotMatch(sql, /cor\.receipt_file_id|cor\.receipt_attachment_id/);
});
