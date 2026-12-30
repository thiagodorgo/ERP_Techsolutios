import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { getMemoryAuctionAccountingStoreForTests } from "../src/modules/auction/auction-accounting.memory.js";
import type { AuctionAccountingReceipt } from "../src/modules/auction/auction-accounting.types.js";
import { InMemoryPatiosDashboardRepository } from "../src/modules/patios-dashboard/patios-dashboard.repository.js";
import type { ProcessCharge } from "../src/modules/charging/charge.types.js";
import { chargeUnpaidCents } from "../src/modules/charging/charge.repository.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";

test("gfimleilb: painel reconstrói créditos por cobrança antes do corte e elimina pendência quitada", async () => {
  const tenantId = randomUUID(), processId = randomUUID(), chargeId = randomUUID();
  const store = getMemoryAuctionAccountingStoreForTests();
  const charge = { id: chargeId, tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "100.00", totalAmount: "100.00", paidAmount: "100.00", currency: "BRL", createdAt: new Date("2026-11-01T12:00Z"), updatedAt: new Date("2026-11-01T12:00Z"), settledAt: new Date("2026-11-02T12:00Z") } satisfies ProcessCharge;
  const receipt = async (recordedAt: string, amountCents: number) => {
    const row: AuctionAccountingReceipt = { id: randomUUID(), tenantId, processId, saleId: randomUUID(), clientActionId: randomUUID(), fingerprint: "a".repeat(64), statementReference: randomUUID(), actorId: randomUUID(), receivedAt: "2026-11-02T12:00:00Z", recordedAt, receivedCents: amountCents, debtBeforeCents: 10000, remainingDebtCents: 10000 - amountCents, currency: "BRL", accountId: randomUUID(), titleId: randomUUID(), entryId: randomUUID(), allocations: [{ chargeId, amountCents }], note: null };
    await store.insert(row);
  };
  await receipt("2026-11-03T12:00:00Z", 2000);
  await receipt("2026-11-04T12:00:00Z", 3000);
  await receipt("2026-11-05T12:00:00Z", 5000);
  // Outra organização/processo/cobrança jamais participa da soma.
  const first = (await store.list(tenantId, processId))[0]!;
  await store.insert({ ...first, id: randomUUID(), tenantId: randomUUID(), recordedAt: "2026-11-01T12:00:00Z" });
  await store.insert({ ...first, id: randomUUID(), clientActionId: randomUUID(), processId: randomUUID(), recordedAt: "2026-11-01T12:00:00Z" });
  await store.insert({ ...first, id: randomUUID(), clientActionId: randomUUID(), statementReference: randomUUID(), allocations: [{ chargeId: randomUUID(), amountCents: 5000 }], recordedAt: "2026-11-01T12:00:00Z" });
  for (const settled of [false, true]) {
    const repo = new InMemoryPatiosDashboardRepository(
    { listProcesses: async () => ({ items: [{ id: processId, tenantId, status: "ACTIVE_CUSTODY", enteredAt: charge.createdAt }] }), listEvents: async () => [], listLegalRestrictions: async () => [] } as any,
    {} as any, {} as any, undefined, undefined, { listCharges: async () => [{ ...charge, settledAt: settled ? charge.settledAt : undefined }] } as any,
  );
  for (const [cutoff, expected] of [["2026-11-03T12:00:00Z", "100.00"], ["2026-11-04T00:00:00Z", "80.00"], ["2026-11-05T12:00:00Z", "50.00"], ["2026-11-06T00:00:00Z", "0.00"]]) {
    const result = await repo.getStatistics({ tenantId, startDate: "2026-11-01", endDate: "2026-11-30", start: new Date("2026-11-01T00:00Z"), endExclusive: new Date("2026-12-01T00:00Z"), cutoff: new Date(cutoff!) });
    assert.equal(result.analyticalList[0]?.debts, expected, cutoff);
    const pending = await repo.getStatistics({ tenantId, startDate: "2026-11-01", endDate: "2026-11-30", start: new Date("2026-11-01T00:00Z"), endExclusive: new Date("2026-12-01T00:00Z"), cutoff: new Date(cutoff!), indicator: "financial_pending" });
    assert.equal(pending.analyticalList.length, expected === "0.00" ? 0 : 1, cutoff);
  }
  }
});

test("gfimleilb: estoque projeta paid_amount e calcula somente o saldo", async () => {
  const tenantId = randomUUID(), processId = randomUUID();
  const now = new Date("2026-11-01T12:00:00Z");
  const queries: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (sql: TemplateStringsArray) => {
      const text = sql.join("?");
      queries.push(text);
      return text.includes("FROM process_charges")
        ? [{ id: randomUUID(), tenant_id: tenantId, process_id: processId, kind: "REMOVAL", quantity: "1.00", unit_amount: "100.00", total_amount: "100.00", paid_amount: "33.33", currency: "BRL", period_seq: null, adjustment_of_charge_id: null, settled_at: null, created_at: now, updated_at: now }]
        : [{ process_id: processId, entered_at: now, regime_daily_model: "CALENDAR", regime_daily_cap: "SIX_MONTHS", suspensions: [] }];
    },
  };
  const client = { $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx) };
  const result = await new PrismaReportRepository(client as any).listStock({ tenantId, recorte: "estoque", now });
  assert.match(queries[1]!, /\bpaid_amount\b/, "Q2 precisa ler o crédito real");
  const book = result.chargesByProcess.get(processId)!;
  assert.equal(book[0]!.paidAmount, "33.33");
  assert.equal(chargeUnpaidCents(book[0]!, book), 6667);
});
