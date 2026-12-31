import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { buildPaymentReceiptReport } from "../src/modules/reports/payment-receipts.report.js";
import { PaymentReceiptReportService } from "../src/modules/reports/payment-receipts.service.js";
import type { PaymentReceiptFact, PaymentReceiptHeld, PaymentReceiptQuery, PaymentReceiptSource } from "../src/modules/reports/payment-receipts.types.js";
import { createReportRouter } from "../src/modules/reports/report.routes.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { parsePaymentReceiptFilters } from "../src/modules/reports/report.validators.js";

// B-LEG-M13-05c — recebimentos e repasses por destinatário: classificação, somas, portas e arquivo.
// A consulta ao livro (cancelada, três organizações, pátio, regra trocada) está em leg-m13-05-payment-receipts-db.test.ts.

const tenantId = randomUUID(), userId = randomUUID(), yardId = randomUUID();
const PERIOD = { from: "2026-06-01", to: "2026-06-30" };
const PAGE = { limit: 50, offset: 0 };

function fact(overrides: Partial<PaymentReceiptFact> = {}): PaymentReceiptFact {
  return {
    id: randomUUID(), paymentId: "pagamento-pix", partKind: "RULE", partStatus: "CALCULATED", holdReason: null, amount: "93.00", creditedAmount: null,
    confirmedOn: null, refundedAmount: "0.00", recipientId: randomUUID(), recipientName: "Sócio Um", recipientKind: "YARD", issuedOn: "2026-06-01",
    paidOn: "2026-06-02", vehiclePlate: "ABC1D23", removalDocumentNumber: "DRV-1", branchId: randomUUID(), branchName: "Filial", yardId, yardName: "Pátio Norte",
    paymentMethod: "pix", currency: "BRL", grossAmount: "105.00", gatewayFee: "2.50", invoiceTax: "5.00", municipalTax: "2.00", ...overrides,
  };
}
const credited = { partStatus: "SETTLED", confirmedOn: "2026-06-03" } as const;
const residual = (overrides: Partial<PaymentReceiptFact> = {}) => fact({ partKind: "RESIDUAL", amount: "7.00", recipientName: "Organização", recipientKind: "ORGANIZATION", ...overrides });
const margin = (overrides: Partial<PaymentReceiptFact> = {}) => fact({ partKind: "PLATFORM_MARGIN", amount: "2.50", recipientName: "Plataforma", recipientKind: "PLATFORM", ...overrides });
const hold = (overrides: Partial<PaymentReceiptFact> = {}) => fact({ partKind: "HOLD", partStatus: "DUE", holdReason: "PENDING_ACCOUNT", ...overrides });
const build = (facts: PaymentReceiptFact[], held: PaymentReceiptHeld[] = [], status?: Parameters<typeof buildPaymentReceiptReport>[1]["status"]) =>
  buildPaymentReceiptReport({ facts, held }, { status, readPersonal: true });

const actor = (permissions: ReportActor["permissions"] = ["reports:read", "reports:money:read", "reports:export", "parties:read_personal"]): ReportActor =>
  ({ tenantId, userId, permissions, roles: ["manager"], explicitPermissions: false });
const organizationScope = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

function sourceOf(facts: PaymentReceiptFact[], held: PaymentReceiptHeld[] = []) {
  const queries: PaymentReceiptQuery[] = [];
  const audits: Array<{ tenantId: string; actorUserId: string; metadata: Readonly<Record<string, string | number>> }> = [];
  const source: PaymentReceiptSource = {
    async read(query) { queries.push(query); return { facts, held }; },
    async recordExport(tenant, actorUserId, metadata) { audits.push({ tenantId: tenant, actorUserId, metadata }); },
  };
  return { source, queries, audits };
}

test("T-RC-01 PIX, cartão e forma não identificada somam separados", () => {
  const { totals } = build([fact(), fact({ paymentId: "cartao", paymentMethod: "credit_card", amount: "50.00" }), residual({ paymentId: "cartao", paymentMethod: "credit_card" }), fact({ paymentId: "outra", paymentMethod: null, amount: "1.00" })]);
  assert.deepEqual(totals.byMethod, [{ key: "credit_card", count: 2, amount: "57.00" }, { key: "pix", count: 1, amount: "93.00" }, { key: null, count: 1, amount: "1.00" }]);
});

test("T-RC-02 pátio, organização e margem são linhas próprias do mesmo pagamento", () => {
  const report = build([fact(), residual(), margin()]);
  assert.deepEqual(report.items.map(({ partKind, recipientName, amount }) => [partKind, recipientName, amount]), [
    ["RULE", "Sócio Um", "93.00"], ["RESIDUAL", "Organização", "7.00"], ["PLATFORM_MARGIN", "Plataforma", "2.50"],
  ]);
  assert.deepEqual([report.totals.parts, report.totals.payments, report.totals.amount, report.totals.platformMargin], [3, 1, "102.50", "2.50"]);
});

test("T-RC-03 valor retido é devido, nunca recebido; liberado espera a confirmação", () => {
  const report = build([hold({ amount: "27.90" }), hold({ amount: "18.60", partStatus: "RELEASED" })]);
  assert.deepEqual(report.items.map(({ status, receivedAmount, pendingAmount }) => [status, receivedAmount, pendingAmount]), [["RETAINED", "0.00", "27.90"], ["RELEASED", "0.00", "18.60"]]);
  assert.deepEqual([report.totals.received, report.totals.retained, report.totals.toPay], ["0.00", "27.90", "18.60"]);
});

test("T-RC-04 pagamento parcial não tem distribuição e aparece só como valor não distribuído", () => {
  const report = build([], [{ currency: "BRL", count: 1, amount: "40.00" }]);
  assert.deepEqual([report.items, report.totals.amount, report.totals.received, report.totals.payments], [[], "0.00", "0.00", 0]);
  assert.deepEqual(report.heldPayments, { count: 1, amount: "40.00" });
});

test("T-RC-05 cada destinatário só fica recebido com o próprio crédito confirmado", () => {
  const report = build([fact({ ...credited, creditedAmount: "93.00" }), residual({ partStatus: "SENT" }), margin()]);
  assert.deepEqual(report.items.map(({ status, receivedAmount, pendingAmount, confirmedOn }) => [status, receivedAmount, pendingAmount, confirmedOn]), [
    ["RECEIVED", "93.00", "0.00", "2026-06-03"], ["SENT", "0.00", "7.00", null], ["PLATFORM_MARGIN", "0.00", "0.00", null],
  ]);
  // A marca de quitada sem o crédito gravado não basta: situação desconhecida derruba o relatório em vez de somar errado.
  assert.throws(() => build([fact({ partStatus: "SETTLED" })]), /Unexpected payout part status/);
});

test("T-RC-07 estorno reduz cada parte pelo que foi devolvido dela", () => {
  const partial = build([fact({ ...credited, creditedAmount: "93.00", refundedAmount: "46.50" }), residual({ ...credited, creditedAmount: "7.00", refundedAmount: "3.50" }), margin()]);
  assert.deepEqual([partial.totals.received, partial.totals.refunded, partial.totals.platformMargin], ["50.00", "50.00", "2.50"]);
  const whole = build([fact({ ...credited, creditedAmount: "93.00", refundedAmount: "93.00" }), hold({ amount: "10.00", refundedAmount: "10.00", partStatus: "CANCELLED" })]);
  assert.deepEqual(whole.items.map(({ status, receivedAmount, pendingAmount }) => [status, receivedAmount, pendingAmount]), [["REFUNDED", "0.00", "0.00"], ["REFUNDED", "0.00", "0.00"]]);
});

test("T-RC-08 imposto, tarifa e total cobrado entram uma vez por pagamento", () => {
  const { totals } = build([fact(), residual(), margin(), fact({ paymentId: "outro" }), residual({ paymentId: "outro" })]);
  assert.deepEqual([totals.payments, totals.gross, totals.gatewayFee, totals.invoiceTax, totals.municipalTax], [2, "210.00", "5.00", "10.00", "4.00"]);
});

test("T-RC-09 as situações fecham a soma ao centavo, também acima do inteiro seguro", () => {
  const report = build([
    fact({ ...credited, creditedAmount: "90071992547409.93", amount: "90071992547409.93", refundedAmount: "0.02" }), fact({ amount: "0.10" }), fact({ amount: "0.20" }),
    residual({ partStatus: "SENT" }), hold({ amount: "27.90", refundedAmount: "0.90" }), margin(),
  ]);
  const { amount, received, toPay, retained, refunded, platformMargin } = report.totals;
  assert.deepEqual([amount, received, toPay, retained, refunded, platformMargin], ["90071992547447.63", "90071992547409.91", "7.30", "27.00", "0.92", "2.50"]);
  assert.throws(() => build([fact(), fact({ currency: "USD" })]), { statusCode: 409 });
});

test("T-RC-10 filtros fechados: período obrigatório, situação recalcula os totais e o alcance vem só do ator", async () => {
  const recipientId = randomUUID();
  assert.deepEqual(parsePaymentReceiptFilters({ ...PERIOD, yard_id: yardId, recipient_id: recipientId, method: "pix", status: "RECEIVED", limit: "10" }),
    { ...PERIOD, yardId, recipientId, method: "pix", status: "RECEIVED" });
  for (const query of [{}, { from: PERIOD.from }, { from: "2026-06-31", to: "2026-07-01" }, { from: PERIOD.to, to: PERIOD.from }, { from: "2024-01-01", to: "2026-01-01" },
    { ...PERIOD, method: "dinheiro" }, { ...PERIOD, status: "PAGO" }, { ...PERIOD, recipient_id: "x" }, { ...PERIOD, tenant_id: tenantId }, { ...PERIOD, unitIds: "x" }]) {
    assert.throws(() => parsePaymentReceiptFilters(query), { statusCode: 400 }, JSON.stringify(query));
  }

  const facts = [fact({ ...credited, creditedAmount: "93.00" }), residual(), hold({ paymentId: "outro", amount: "20.00" })];
  const { totals, items } = build(facts, [], "RETAINED");
  assert.deepEqual([items.length, totals.amount, totals.payments, totals.received], [1, "20.00", 1, "0.00"]);

  const { source, queries } = sourceOf(facts);
  const yards = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardId }, { scope_type: "TEAM", team_id: randomUUID() }] };
  const other = randomUUID();
  const page = await new PaymentReceiptReportService(source, yards).list(actor(), { ...PERIOD, yardId: other }, { limit: 1, offset: 1 });
  assert.deepEqual([queries[0]?.tenantId, queries[0]?.yardIds, queries[0]?.yardId], [tenantId, [yardId], other], "o filtro não substitui o alcance");
  assert.deepEqual([page.items.length, page.total, page.totals.parts], [1, 3, 3], "os totais são do conjunto, não da página");
  await new PaymentReceiptReportService(source, { listByUserForTenant: async () => [] }).list(actor(), PERIOD, PAGE);
  assert.deepEqual(queries[1]?.yardIds, [], "sem alcance gravado, nada");
  await new PaymentReceiptReportService(source, organizationScope).list(actor(), PERIOD, PAGE);
  assert.equal(queries[2] && "yardIds" in queries[2], false);
});

test("T-RC-11 o arquivo tem as mesmas linhas e os mesmos totais da lista, sem fórmula", async () => {
  const facts = [fact({ ...credited, creditedAmount: "93.00", recipientName: "=SOMA(A1)" }), residual(), margin(), hold({ paymentId: "outro", amount: "20.00", recipientId: null, recipientName: null, recipientKind: null, holdReason: "NO_RULE" })];
  const { source, audits } = sourceOf(facts, [{ currency: "BRL", count: 1, amount: "40.00" }]);
  const service = new PaymentReceiptReportService(source, organizationScope);
  const list = await service.list(actor(), PERIOD, PAGE);

  const csv = await service.requestExport(actor(), PERIOD, "csv");
  assert.equal(csv.status, 200);
  const lines = csv.file!.body.toString("utf8").replace("\ufeff", "").split("\r\n").map((line) => line.split(";"));
  const value = lines[0]!.indexOf("Valor");
  assert.deepEqual(lines.slice(1, 5).map((line) => line[value]), list.items.map((item) => item.amount));
  assert.equal(lines[1]![lines[0]!.indexOf("Destinatário")], "'=SOMA(A1)");
  assert.equal(lines[4]![lines[0]!.indexOf("Motivo da retenção")], "Sem regra de repasse");
  assert.deepEqual(Object.fromEntries(lines.slice(5).map((line) => [line[0], line[value]])), {
    TOTAL: list.totals.amount, Recebido: list.totals.received, "A repassar": list.totals.toPay, Retido: list.totals.retained, Devolvido: list.totals.refunded,
    "Margem da plataforma": list.totals.platformMargin, "Total cobrado": list.totals.gross, Tarifa: list.totals.gatewayFee, "Imposto da nota": list.totals.invoiceTax,
    "Imposto municipal": list.totals.municipalTax, "Pago e ainda não distribuído": "40.00",
  });
  const xlsx = await service.requestExport(actor(), { ...PERIOD, method: "pix" }, "xlsx");
  assert.equal(readXlsx(xlsx.file!.body).rows.length, lines.length);
  assert.deepEqual(audits.map(({ metadata }) => metadata), [
    { report: "payment_receipts", format: "csv", ...PERIOD, record_count: 4 }, { report: "payment_receipts", format: "xlsx", ...PERIOD, record_count: 4, method: "pix" },
  ]);
});

test("T-RC-11 arquivo grande vira pedido em segundo plano, só de quem pediu e no mesmo alcance", async () => {
  const { source, audits } = sourceOf([fact(), residual()]);
  let scope: Array<{ scope_type: string; yard_id?: string }> = [{ scope_type: "ORGANIZATION" }];
  let run: (() => Promise<void>) | undefined;
  const service = new PaymentReceiptReportService(source, { listByUserForTenant: async () => scope }, undefined, { schedule(task) { run = task; } }, 1);
  const { status, jobId } = await service.requestExport(actor(), PERIOD, "csv");
  assert.equal(status, 202);
  assert.ok(jobId && run);
  assert.deepEqual([(await service.getExport(actor(), jobId)).status, audits.length], [202, 0]);
  await run();
  assert.deepEqual([(await service.getExport(actor(), jobId)).file?.rowCount, audits.length], [2, 1]);
  await assert.rejects(service.getExport({ ...actor(), userId: randomUUID() }, jobId), { statusCode: 404 });
  await assert.rejects(service.getExport({ ...actor(), tenantId: randomUUID() }, jobId), { statusCode: 404 });
  await assert.rejects(service.getExport(actor(["reports:read", "reports:money:read", "reports:export"]), jobId), { statusCode: 404 }, "perdeu a leitura de nomes");
  scope = [{ scope_type: "YARD", yard_id: yardId }];
  await assert.rejects(service.getExport(actor(), jobId), { statusCode: 404 }, "perdeu o alcance");
});

test("T-RC-14 as portas exigem as três permissões e a resposta só tem campos permitidos", async (t) => {
  const secret = { payment_account_ref: "conta-opaca", tenant_id: tenantId, credit_ref: "credito-interno" };
  const { source } = sourceOf([{ ...fact({ ...credited, creditedAmount: "93.00" }), ...secret }, residual()]);
  const service = new PaymentReceiptReportService(source, organizationScope);
  const app = express();
  app.use("/api/v1", createReportRouter(undefined, undefined, undefined, undefined, undefined, { resolvePaymentReceiptService: async () => service }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/payment-receipts`;
  const query = `?from=${PERIOD.from}&to=${PERIOD.to}`;
  const call = (path: string, permissions: string) => fetch(root + path, { headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": permissions } });

  assert.equal((await call(query, "reports:read")).status, 403);
  assert.equal((await call(query, "reports:money:read")).status, 403);
  for (const path of [`/export${query}`, `/exports/${randomUUID()}`]) assert.equal((await call(path, "reports:read,reports:money:read")).status, 403, path);
  assert.equal((await call(`${query}&tenant_id=${tenantId}`, "reports:read,reports:money:read")).status, 400);

  const response = await call(query, "reports:read,reports:money:read");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const text = await response.text();
  for (const value of Object.values(secret)) assert.equal(text.includes(value), false);
  const { data } = JSON.parse(text);
  assert.deepEqual(Object.keys(data).sort(), ["heldPayments", "items", "limit", "offset", "period", "total", "totals"]);
  assert.deepEqual(Object.keys(data.items[0]).sort(), [
    "amount", "branchId", "branchName", "confirmedOn", "currency", "holdReason", "id", "issuedOn", "origin", "paidOn", "partKind", "paymentId", "paymentMethod", "pendingAmount",
    "receivedAmount", "recipientId", "recipientKind", "recipientName", "refundedAmount", "removalDocumentNumber", "status", "vehiclePlate", "yardId", "yardName",
  ]);
  assert.deepEqual(data.items.map((item: { recipientName: string }) => item.recipientName), ["S. U.", "Organização"], "sem a leitura de dados pessoais, o nome do sócio sai mascarado");

  const file = await call(`/export${query}&format=csv`, "reports:read,reports:money:read,reports:export");
  assert.deepEqual([file.status, file.headers.get("content-type"), file.headers.get("x-content-type-options")], [200, "text/csv; charset=utf-8", "nosniff"]);
  assert.equal((await file.text()).includes("Sócio Um"), false);
});


test("T-RC-15 a conta da plataforma é recusada pela identidade nas três portas, mesmo com todas as permissões", async (t) => {
  const { source, queries, audits } = sourceOf([fact()]);
  const service = new PaymentReceiptReportService(source, organizationScope);
  const app = express();
  app.use("/api/v1", createReportRouter(undefined, undefined, undefined, undefined, undefined, { resolvePaymentReceiptService: async () => service }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/payment-receipts`;
  const query = `?from=${PERIOD.from}&to=${PERIOD.to}`;
  const call = (path: string, role: string) => fetch(root + path, { headers: {
    "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role, "x-permissions": "reports:read,reports:money:read,reports:export",
  } });

  for (const role of ["super_admin", "platform_admin"]) {
    for (const path of [query, `/export${query}&format=csv`, `/exports/${randomUUID()}`]) {
      const refused = await call(path, role);
      const body = await refused.json() as { error?: { reason?: string } };
      assert.deepEqual([refused.status, body.error?.reason], [403, "platform_identity_forbidden"], `${role} ${path}`);
    }
  }
  assert.deepEqual([queries.length, audits.length], [0, 0], "a recusa vem antes de qualquer leitura");
  assert.equal((await call(query, "manager")).status, 200, "com as mesmas permissões, quem é da organização lê");
});

test("T-RC-PLACA filtros aceitam placa parcial e forma não identificada sem ampliar o contrato", () => {
  assert.deepEqual(parsePaymentReceiptFilters({ ...PERIOD, search: " abc-1d23 ", method: "unknown" }), { ...PERIOD, search: "ABC1D23", method: "unknown" });
  assert.deepEqual(parsePaymentReceiptFilters({ ...PERIOD, search: "abc" }), { ...PERIOD, search: "ABC" });
  for (const search of ["%", "_", " ", ["ABC"], "A".repeat(121)]) {
    assert.throws(() => parsePaymentReceiptFilters({ ...PERIOD, search }), { statusCode: 400 });
  }
});

test("T-RC-PLACA-SQL os três conjuntos usam placa e forma antes de totalizar", async () => {
  const { PrismaPaymentReceiptSource } = await import("../src/modules/reports/payment-receipts.repository.js");
  const queries: import("@prisma/client").Prisma.Sql[] = [];
  const tx = { $executeRaw: async () => 0, $queryRaw: async (sql: import("@prisma/client").Prisma.Sql) => { queries.push(sql); return []; } };
  const client = { $transaction: async (work: (value: typeof tx) => Promise<unknown>) => work(tx) };
  const source = new PrismaPaymentReceiptSource(client as unknown as import("@prisma/client").PrismaClient);
  await source.read({ ...PERIOD, tenantId, search: "ABC1", method: "unknown", yardIds: [yardId] });
  assert.equal(queries.length, 3);
  for (const sql of queries) {
    assert.match(sql.text, /p\."vehicle_plate".*ILIKE/);
    if (sql.text.includes('FROM "impound_manual_settlements"')) {
      assert.match(sql.text, /s\."payment_method" IS NULL/);
    } else {
      assert.match(sql.text, /paid_by\."method" IS NULL/);
    }
    assert.ok(sql.values.includes("%ABC1%"));
    assert.ok(sql.values.includes(tenantId));
    assert.ok(!sql.values.includes("unknown"), "sentinela não é uma forma gravada");
  }
});


test("T-BAL-01 balcão e on-line conservam origem e centavos na lista e nas duas exportações", async () => {
  const { buildPaymentReceiptsExport } = await import("../src/modules/reports/payment-receipts.export.js");
  const counter = fact({ id: "counter-act", paymentId: "counter-act", partKind: "COUNTER", origin: "counter", amount: "0.10", creditedAmount: "0.10", partStatus: "SETTLED", paymentMethod: "cash", grossAmount: "0.10", gatewayFee: "0.00", invoiceTax: "0.00", municipalTax: "0.00" });
  const online = fact({ id: "online-part", paymentId: "online-act", amount: "0.20", creditedAmount: "0.20", partStatus: "SETTLED", grossAmount: "0.20" });
  const report = build([counter, online]);
  assert.deepEqual(report.items.map((item) => item.origin), ["counter", "online"]);
  assert.equal(report.totals.amount, "0.30");
  assert.equal(report.totals.received, "0.30");
  const csv = buildPaymentReceiptsExport("csv", report, PERIOD).body.toString("utf8");
  assert.match(csv, /Balcão/);
  assert.match(csv, /On-line/);
  assert.match(csv, /Dinheiro/);
  for (const format of ["csv", "xlsx"] as const) {
    const file = buildPaymentReceiptsExport(format, report, PERIOD);
    const rows = format === "csv" ? file.body.toString("utf8").replace(/^\uFEFF/, "").split("\r\n").map((line) => line.split(";")) : readXlsx(file.body).rows.map((row) => row.cells.map((cell) => cell.text));
    const valueIndex = rows[0]!.indexOf("Valor");
    assert.equal(rows.find((row) => row[0] === "TOTAL")?.[valueIndex], report.totals.amount);
    assert.equal(file.rowCount, 2);
  }
});

test("T-BAL-02 consulta balcão uma vez na mesma transação e limita fatos antes de devolver totais", async () => {
  const { PrismaPaymentReceiptSource } = await import("../src/modules/reports/payment-receipts.repository.js");
  const queries: string[] = [];
  const counter = fact({ id: "counter-act", paymentId: "counter-act", partKind: "COUNTER", origin: "counter", amount: "10.01", creditedAmount: "10.01", partStatus: "SETTLED" });
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (sql: { text: string }) => {
      queries.push(sql.text);
      return sql.text.includes('FROM "impound_manual_settlements"') ? [counter] : [];
    },
  };
  const client = { $transaction: async (work: (tx: unknown) => unknown) => work(tx) };
  const source = new PrismaPaymentReceiptSource(client as never);
  const dataset = await source.read({ ...PERIOD, tenantId, yardIds: [yardId] });
  assert.deepEqual(dataset.facts.map((item) => item.id), ["counter-act"]);
  assert.equal(queries.length, 3, "número fixo de consultas, independente das linhas");
  const sql = queries.find((query) => query.includes('FROM "impound_manual_settlements"'))!;
  assert.match(sql, /LIMIT/);
});

test("T-BAL-03 formas reais do balcão são filtros aceitos", () => {
  for (const method of ["cash", "card", "transfer", "check"]) {
    assert.equal(parsePaymentReceiptFilters({ ...PERIOD, method }).method, method);
  }
});

test("T-BAL-04 limite de consulta recusa conjunto incompleto em vez de publicar total truncado", async () => {
  const { PrismaPaymentReceiptSource, PAYMENT_RECEIPT_FACT_LIMIT } = await import("../src/modules/reports/payment-receipts.repository.js");
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (sql: { text: string }) => sql.text.includes('FROM "impound_manual_settlements"') ? Array.from({ length: PAYMENT_RECEIPT_FACT_LIMIT + 1 }, () => fact()) : [],
  };
  const client = { $transaction: async (work: (tx: unknown) => unknown) => work(tx) };
  await assert.rejects(new PrismaPaymentReceiptSource(client as never).read({ ...PERIOD, tenantId }), { statusCode: 422, reason: "payment_receipts_too_large" });
});

test("T-EST-01 estorno de balcão reduz recebido e total em centavos, inclusive nos dois arquivos", async () => {
  const { buildPaymentReceiptsExport } = await import("../src/modules/reports/payment-receipts.export.js");
  const receipt = fact({ id: "receipt", paymentId: "receipt", origin: "counter", partKind: "COUNTER", amount: "42.17", creditedAmount: "42.17", refundedAmount: "0.00", grossAmount: "42.17" });
  const reversal = fact({ ...receipt, id: "reversal", paymentId: "reversal", partKind: "COUNTER_REVERSAL", amount: "-42.17", creditedAmount: "-42.17", grossAmount: "-42.17", paidOn: "2026-07-01", confirmedOn: "2026-07-01" });
  for (const [facts, expected] of [[[receipt], "42.17"], [[reversal], "-42.17"], [[receipt, reversal], "0.00"]] as [PaymentReceiptFact[], string][]) {
    const report = build(facts);
    assert.equal(report.totals.amount, expected);
    assert.equal(report.totals.received, expected);
    assert.equal(report.totals.gross, expected);
    assert.equal(report.totals.toPay, "0.00");
    for (const format of ["csv", "xlsx"] as const) {
      const file = buildPaymentReceiptsExport(format, report, PERIOD);
      const rows = format === "csv" ? file.body.toString("utf8").replace(/^\uFEFF/, "").split("\r\n").map((line) => line.split(";")) : readXlsx(file.body).rows.map((row) => row.cells.map((cell) => cell.text));
      const value = rows[0]!.indexOf("Valor");
      assert.equal(rows.find((row) => row[0] === "TOTAL")?.[value], expected);
      assert.equal(rows.find((row) => row[0] === "Recebido")?.[value], expected);
      if (facts.includes(reversal)) assert.ok(rows.some((row) => row.includes("Estorno de balcão")));
    }
  }
});

test("T-EST-02 limite conta estorno como linha e vale na lista, CSV e XLSX", async () => {
  const { PrismaPaymentReceiptSource } = await import("../src/modules/reports/payment-receipts.repository.js");
  const receipt = fact({ origin: "counter", partKind: "COUNTER", creditedAmount: "42.17", amount: "42.17" });
  const reversal = fact({ origin: "counter", partKind: "COUNTER_REVERSAL", creditedAmount: "-42.17", amount: "-42.17" });
  const rows = [...Array.from({ length: 10_000 }, () => receipt), reversal];
  const tx = { $executeRaw: async () => 1, $queryRaw: async (sql: { text: string }) => sql.text.includes('FROM "impound_manual_settlements"') ? rows : [] };
  const client = { $transaction: async (work: (tx: unknown) => unknown) => work(tx) };
  const service = new PaymentReceiptReportService(new PrismaPaymentReceiptSource(client as never), { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  const actor: ReportActor = { tenantId, userId, roles: ["manager"], permissions: ["reports:read", "reports:money:read", "reports:export"], explicitPermissions: false };
  await assert.rejects(service.list(actor, PERIOD, PAGE), { reason: "payment_receipts_too_large" });
  for (const format of ["csv", "xlsx"] as const) await assert.rejects(service.requestExport(actor, PERIOD, format), { reason: "payment_receipts_too_large" });
});

test("T-EST-03 adaptador da tela conserva centavos negativos e identifica Estorno de balcão", async () => {
  const { adaptReceiptReport } = await import("../frontend/src/modules/payment-receipts/payment-receipts.adapter.js");
  const { PART_LABEL, recipientLabel } = await import("../frontend/src/modules/payment-receipts/payment-receipts.labels.js");
  const report = build([fact({ origin: "counter", partKind: "COUNTER_REVERSAL", amount: "-42.17", creditedAmount: "-42.17", grossAmount: "-42.17", recipientName: null, recipientId: null })]);
  const screen = adaptReceiptReport({ data: { ...report, total: 1, limit: 50, offset: 0 } });
  assert.equal(screen.totals.amount, "-42.17");
  assert.equal(screen.totals.received, "-42.17");
  assert.equal(screen.items[0]!.amount, "-42.17");
  assert.equal(screen.items[0]!.receivedAmount, "-42.17");
  assert.equal(PART_LABEL[screen.items[0]!.part], "Estorno de balcão");
  assert.equal(recipientLabel(screen.items[0]!), "Estorno de balcão");
});
