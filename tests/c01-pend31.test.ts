import assert from "node:assert/strict";
import test from "node:test";
import { findIssueReplay, type ScopedNfseIssue } from "../src/modules/fiscal/fiscal-nfse-issue.js";
import type { FiscalDocument, FiscalDocumentStatus } from "../src/modules/fiscal/fiscal-document.types.js";
import { summarizeCappedCharges, type ChargeDueContext } from "../src/modules/charging/charge.due.js";
import { stockCappedDueCents, stockIntegralDueCents } from "../src/modules/charging/charge.stock.js";
import { publicDueCents } from "../src/modules/charging/charge.service.js";
import { summarizeExitDebt } from "../src/modules/impound/impound-exit-authorization.js";
import { saleDebtSnapshot } from "../src/modules/auction/auction.repository.js";
import type { AccrualContext, ProcessCharge } from "../src/modules/charging/charge.types.js";

test("C01-FISCAL: bruto antigo somente confirmado; líquido continua válido nos estados em andamento", async () => {
  const input = {
    actor: { tenantId: "tenant", userId: "actor" }, processId: "process", chargeId: "charge",
    attempt: { clientActionId: "action", recipientRole: "OWNER", reissue: false },
    assertYard: async () => {}, findRecipient: async () => ({ partyId: "party" }),
  } as ScopedNfseIssue;
  const original = {
    tenantId: "tenant", actorId: "actor", processId: "process", chargeId: "charge",
    clientActionId: "action", documentType: "NFSE", recipientRole: "OWNER",
    recipientSnapshot: { role: "OWNER", partyId: "party" },
    serviceSnapshot: { chargeKind: "ADDITIONAL", chargeServiceCatalogId: "service" },
    issueIdentityVersion: 2, issueReissue: false, dpsId: "dps", yardId: "yard",
    totalAmount: "150.00", currency: "BRL", status: "CONFIRMED",
  } as FiscalDocument;
  const load = async () => ({ totalAmount: "120.00", grossTotalAmount: "150.00", currency: "BRL",
    kind: "ADDITIONAL", fiscalOrigin: { kind: "ADDITIONAL" as const, serviceCatalogId: "service", tariffId: null, billingMode: null } });
  const before = JSON.stringify(original);
  for (const recovery of [false, true]) {
    assert.equal(await findIssueReplay(input, original, recovery, load), original);
    for (const status of ["PROCESSING", "UNKNOWN", "REJECTED", "CANCELLED"] as FiscalDocumentStatus[]) {
      const document = { ...original, status };
      await assert.rejects(findIssueReplay(input, document, recovery, load), { reason: "idempotency_conflict" }, status);
      const net = { ...document, totalAmount: "120.00" };
      assert.equal(await findIssueReplay(input, net, recovery, load), net);
    }
  }
  assert.equal(JSON.stringify(original), before, "replay não altera o documento congelado");
});

test("C01-TETO: vinte dias legados reduzem as vagas ERP; ajuste da sobra não contamina os leitores", () => {
  const entry = new Date("2026-01-01T03:00:00Z");
  const now = new Date("2026-07-02T03:00:00Z");
  const context: ChargeDueContext = {
    enteredAt: entry, timezone: "America/Sao_Paulo", model: "CALENDAR", cap: "SIX_MONTHS",
    suspensions: [], legacyBilledThrough: "2026-01-20", frozenAt: now,
  };
  const line = (id: string, kind: ProcessCharge["kind"], totalAmount: string): ProcessCharge => ({
    id, tenantId: "tenant", processId: "process", kind, totalAmount, quantity: "1.00",
    unitAmount: totalAmount, currency: "BRL", createdAt: entry, updatedAt: entry,
  });
  // 161 diárias ERP + 20 antigas: a última ERP sobra; 160 x 10 + adicional de 3 = 1603.
  const book = Array.from({ length: 161 }, (_, index) => ({
    ...line(`daily-${index}`, "DAILY", "10.00"), periodSeq: index + 1,
    refDate: new Date(entry.getTime() + (index + 20) * 86_400_000).toISOString().slice(0, 10),
  })) as ProcessCharge[];
  book.push({ ...line("discount", "ADJUSTMENT", "-2.00"), adjustmentOfChargeId: "daily-160" });
  book.push(line("extra", "ADDITIONAL", "3.00"));
  const before = JSON.stringify(book);
  assert.equal(summarizeCappedCharges(context, book, now).dueCents, 160300);
  assert.equal(publicDueCents(book, context, now), 160300);
  assert.equal(stockIntegralDueCents(book, context, now), 160300);
  assert.equal(stockCappedDueCents(book, 180, context, now), 160300);
  assert.equal(summarizeExitDebt(book, false, context, now).openAmount, "1603.00");
  assert.equal(saleDebtSnapshot(context as AccrualContext, book, now), "1603.00");
  assert.equal(JSON.stringify(book), before, "leitores preservam o livro");
});
