import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { buildFiscalDailySummary, fiscalDailyWindow } from "../src/modules/fiscal/fiscal-document-daily.js";
import { createFiscalRouter } from "../src/modules/fiscal/fiscal.routes.js";
import { FiscalDocumentService, getMemoryFiscalDocumentRepositoryForTests, resetFiscalDocumentRuntimeForTests } from "../src/modules/fiscal/fiscal-document.service.js";
import { createMemoryFiscalService, resetFiscalRuntimeForTests } from "../src/modules/fiscal/fiscal.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";

const tenantId = randomUUID(), yardId = randomUUID(), otherYardId = randomUUID();
const actor = { tenantId, userId: randomUUID(), roles: [], permissions: ["fiscal_documents:read"] };
const period = { issued_from: "2026-12-01T03:00:00.000Z", issued_to: "2026-12-04T02:59:59.999Z" };

function seed(fields: { tenant?: string; yard?: string; status?: string; amount: string; at: string | null; archived?: boolean; name?: string }) {
  getMemoryFiscalDocumentRepositoryForTests().seedDocumentForTests({
    id: randomUUID(), tenantId: fields.tenant ?? tenantId, processId: randomUUID(), yardId: fields.yard ?? yardId, chargeId: randomUUID(),
    documentType: "NFSE", status: fields.status ?? "CONFIRMED", totalAmount: fields.amount, currency: "BRL",
    recipientRole: "OWNER", recipientSnapshot: { displayName: fields.name ?? "Tomador Exemplo" }, serviceSnapshot: {},
    issuedAt: fields.at ? new Date(fields.at) : null, archivedAt: fields.archived ? new Date() : null, createdAt: new Date(), updatedAt: new Date(),
  } as never);
}

function service(yardIds: readonly string[] | null) {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  return new FiscalDocumentService(
    getMemoryFiscalDocumentRepositoryForTests(), createMemoryFiscalService(), getMemoryProcessPartyRoleRepositoryForTests(),
    { assertAccess: async () => {}, resolveAccessScope: async () => ({ organizationWide: yardIds === null, yardIds: new Set(yardIds ?? []) }) } as never,
  );
}

test("T-04f rascunhos e notas com envio incerto entram em Todos e Em Processamento", async () => {
  const fiscal = service([yardId]);
  seed({ amount: "2.00", at: null, status: "DRAFT" });
  seed({ amount: "3.00", at: null, status: "UNKNOWN" });
  seed({ amount: "5.00", at: null, status: "PROCESSING" });
  seed({ amount: "7.00", at: null, status: "CONFIRMED" });

  const all = await fiscal.listFiscalDocuments(actor, {});
  assert.equal(all.pagination.totalItems, 4);
  assert.equal(all.totalAmountCents, 1700);
  assert.equal(all.summary.byStatus.PROCESSING, 3);
  assert.equal(all.summary.byStatus.DRAFT, 0);
  assert.equal(all.summary.byStatus.UNKNOWN, 0);
  assert.deepEqual(all.items.map((note) => note.status).sort(),
    ["CONFIRMED", "PROCESSING", "PROCESSING", "PROCESSING"]);

  const filters = { status: "PROCESSING" };
  const filtered = await fiscal.listFiscalDocuments(actor, filters);
  const report = await fiscal.reportFiscalDocuments(actor, filters);
  assert.deepEqual(filtered.items.map((note) => note.id).sort(),
    all.items.filter((note) => note.status === "PROCESSING").map((note) => note.id).sort());
  assert.equal(filtered.pagination.totalItems, 3);
  assert.equal(filtered.totalAmountCents, 1000);
  assert.deepEqual(filtered.filteredSummary.byStatus.PROCESSING, { count: 3, totalAmount: "10.00" });
  assert.deepEqual(report.items.map((note) => note.id), filtered.items.map((note) => note.id));
  assert.equal(report.totalAmountCents, filtered.totalAmountCents);
});

test("T-09 emissões por dia: dia civil de São Paulo, zero contado e período anterior do mesmo tamanho", async () => {
  const daily = service([yardId]);
  seed({ amount: "10.10", at: "2026-12-01T03:00:00.000Z" });
  seed({ amount: "0.20", at: "2026-12-02T02:59:59.999Z" }); // 01/12 às 23:59 em São Paulo
  seed({ amount: "5.00", at: "2026-12-04T02:59:59.999Z" });
  seed({ amount: "7.00", at: "2026-12-01T02:59:59.999Z" }); // 30/11, período anterior
  seed({ amount: "9.00", at: "2026-11-28T02:59:59.999Z" }); // 27/11, fora dos dois
  seed({ amount: "100.00", at: "2026-12-04T03:00:00.000Z" });
  seed({ amount: "200.00", at: null });
  seed({ amount: "300.00", at: "2026-12-02T12:00:00.000Z", archived: true });
  seed({ amount: "400.00", at: "2026-12-02T12:00:00.000Z", yard: otherYardId });
  seed({ amount: "500.00", at: "2026-12-02T12:00:00.000Z", tenant: randomUUID() });
  assert.deepEqual(await daily.dailyFiscalDocuments(actor, period), {
    from: "2026-12-01", to: "2026-12-03",
    days: [{ date: "2026-12-01", count: 2, amountCents: 1030 }, { date: "2026-12-02", count: 0, amountCents: 0 }, { date: "2026-12-03", count: 1, amountCents: 500 }],
    totalItems: 3, totalAmountCents: 1530,
    previous: { from: "2026-11-28", to: "2026-11-30", totalItems: 1, totalAmountCents: 700 },
  });
  const list = await daily.listFiscalDocuments(actor, period);
  assert.deepEqual([list.pagination.totalItems, list.totalAmountCents], [3, 1530], "o gráfico soma o que a lista soma");
});

test("T-09 emissões por dia: seguem a situação, a busca e as arquivadas da lista", async () => {
  const daily = service(null);
  seed({ amount: "1.00", at: "2026-12-02T12:00:00.000Z" });
  seed({ amount: "2.00", at: "2026-12-02T12:00:00.000Z", status: "UNKNOWN" });
  seed({ amount: "4.00", at: "2026-12-02T12:00:00.000Z", yard: otherYardId, name: "Oficina Modelo" });
  seed({ amount: "8.00", at: "2026-12-02T12:00:00.000Z", archived: true });
  const total = async (query: object, who = actor) => (await daily.dailyFiscalDocuments(who, { ...period, ...query })).totalAmountCents;
  assert.equal(await total({}), 700);
  assert.equal(await total({ status: "PROCESSING" }), 200);
  assert.equal(await total({ yard_id: otherYardId }), 400);
  assert.equal(await total({ archived: "true" }), 800);
  assert.equal(await total({ q: "oficina" }), 0, "sem leitura pessoal o nome não é buscado");
  assert.equal(await total({ q: "oficina" }, { ...actor, permissions: [...actor.permissions, "parties:read_personal"] }), 400);
});

test("T-09 emissões por dia: 30 dias por padrão, teto de 92 e escopo vazio sem nenhuma nota", async () => {
  const window = fiscalDailyWindow({}, new Date("2026-12-29T02:00:00.000Z"))!;
  assert.deepEqual([window.from, window.to, window.previousFrom], ["2026-11-29", "2026-12-28", "2026-10-30"]);
  assert.equal(buildFiscalDailySummary(window, []).days.length, 30);
  const daily = service([]);
  seed({ amount: "10.00", at: "2026-12-02T12:00:00.000Z" });
  assert.equal((await daily.dailyFiscalDocuments(actor, period)).totalItems, 0);
  const days = async (to: string) => (await daily.dailyFiscalDocuments(actor, { issued_from: "2026-09-01T03:00:00.000Z", issued_to: to })).days.length;
  assert.equal(await days("2026-12-02T02:59:59.999Z"), 92);
  await assert.rejects(() => days("2026-12-03T02:59:59.999Z"), (error: { statusCode?: number; reason?: string }) => error.statusCode === 422 && error.reason === "daily_period_too_long");
  await assert.rejects(() => daily.dailyFiscalDocuments(actor, { issued_from: period.issued_from }), (error: { reason?: string }) => error.reason === "list_query_invalid");
});

test("T-09 rota: exige ler notas e a tela, não vira busca por id e não fica em cache", async () => {
  const express = (await import("express")).default;
  const app = express();
  let permissions = ["fiscal_documents:read"], denied: string[] = [];
  const daily = service(null);
  seed({ amount: "10.10", at: "2026-12-01T12:00:00.000Z" });
  app.use((request, _response, next) => { request.actor = { userId: actor.userId, tenantId, roles: ["auditor"], authType: "jwt" } as never; next(); });
  app.use("/api/v1", createFiscalRouter(async () => ({} as never), async () => daily, async () => ({ roles: ["auditor"] as never, permissions: permissions as never, deniedPermissions: denied as never })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/api/v1/fiscal/documents/daily-summary?${new URLSearchParams(period)}`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual((await response.json() as { data: unknown }).data, {
      from: "2026-12-01", to: "2026-12-03", total_items: 1, total_amount_cents: 1010,
      days: [{ date: "2026-12-01", total_items: 1, total_amount_cents: 1010 }, { date: "2026-12-02", total_items: 0, total_amount_cents: 0 }, { date: "2026-12-03", total_items: 0, total_amount_cents: 0 }],
      previous: { from: "2026-11-28", to: "2026-11-30", total_items: 0, total_amount_cents: 0 },
    });
    denied = ["screen:finance.fiscalDocuments"];
    assert.equal((await fetch(url)).status, 403);
    denied = []; permissions = [];
    assert.equal((await fetch(url)).status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
