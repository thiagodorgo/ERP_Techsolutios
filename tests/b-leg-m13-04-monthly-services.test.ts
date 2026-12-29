import test from "node:test";
import assert from "node:assert/strict";
import { billingChargeFixture, billingProcessFixture } from "./helpers/billing-facts.js";
import { parseBillingReportQuery } from "../src/modules/reports/billing/billing.validators.js";
import { projectBillingPaymentEvents, type BillingSettlementEvent } from "../src/modules/reports/billing/billing-payment.js";

test("diárias mensais exigem competência válida e derivam a janela civil", () => {
  assert.deepEqual(parseBillingReportQuery({ view: "monthly_dailies", competence: "2024-02" }), { view: "monthly_dailies", competence: "2024-02", from: "2024-02-01", to: "2024-02-29" });
  assert.throws(() => parseBillingReportQuery({ view: "monthly_dailies", competence: "2024-13" }), /INVALID_BILLING_QUERY/);
});

test("serviços exigem UUID do catálogo e janela válida", () => {
  const id = "145f9842-a039-4b25-8715-f94501f2bb89";
  const result = parseBillingReportQuery({ view: "services", from: "2026-01-01", to: "2026-01-31", service_catalog_id: id });
  assert.equal(result.view, "services");
  assert.equal((result as { serviceCatalogId?: string }).serviceCatalogId, id);
  assert.throws(() => parseBillingReportQuery({ view: "services", from: "2026-01-01", to: "2026-01-31", service_catalog_id: "bad" }), /INVALID_BILLING_QUERY/);
});

test("T-04b-06: serviços selecionam UUID e somam apenas a alocação recebida", async () => {
  const { PrismaBillingSource } = await import("../src/modules/reports/billing/billing.repository.js");
  const selectedId = "145f9842-a039-4b25-8715-f94501f2bb89";
  const neighborId = "145f9842-a039-4b25-8715-f94501f2bb88";
  const absentId = "145f9842-a039-4b25-8715-f94501f2bb87";
  const requests: string[] = [];
  const allocations = [
    { processId: "p", chargeId: "charge-p", serviceId: selectedId, amount: "15.00", quantity: "0.10" },
    { processId: "q", chargeId: "charge-q", serviceId: selectedId, amount: "11.00", quantity: "0.20" },
    { processId: "p", chargeId: "charge-other", serviceId: neighborId, amount: "30.00", quantity: "1.00" },
  ];
  const tx = {
    $executeRaw: async () => 1,
    impoundManualSettlement: {
      async findMany(args: { where: { tenant_id: string; process: { yard_id: unknown } }; select: { lines: { where: { charge: { service_catalog_id: string } } } } }) {
        assert.equal(args.where.tenant_id, "org");
        assert.deepEqual(args.where.process.yard_id, { in: ["y"] });
        const serviceId = args.select.lines.where.charge.service_catalog_id;
        requests.push(serviceId);
        return allocations.filter((allocation) => allocation.serviceId === serviceId).map((allocation) => ({
          id: `receipt-${allocation.processId}`,
          process_id: allocation.processId,
          amount: { toFixed: () => "35.00" },
          paid_at: new Date("2026-01-05T12:00:00Z"),
          receipt_snapshot: { currency: "BRL" },
          reversal: null,
          process: billingProcessFixture("y", null, allocation.processId === "p" ? 1 : 0),
          lines: [{
            charge_id: allocation.chargeId, amount: { toFixed: () => allocation.amount },
            charge: { ...billingChargeFixture("35.00"), quantity: allocation.quantity },
          }],
        }));
      },
    },
  };
  const client = { $transaction: async (work: (arg: typeof tx) => unknown) => work(tx) };
  const scope = { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set(["y"]), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const source = new PrismaBillingSource(client as never);
  const query = (serviceCatalogId: string) => ({ view: "services" as const, from: "2026-01-01", to: "2026-01-31", serviceCatalogId });
  const result = await source.list("org", scope, query(selectedId));
  const empty = await source.list("org", scope, query(absentId));
  assert.deepEqual(requests, [selectedId, absentId]);
  assert.deepEqual(result.map(({ processId, amount }) => [processId, amount]), [["p", "15.00"], ["q", "11.00"]]);
  assert.deepEqual(result.map(({ serviceQuantityFact, quantity }) => [serviceQuantityFact, quantity]), [
    [{ receiptId: "receipt-p", chargeId: "charge-p" }, "0.10"],
    [{ receiptId: "receipt-q", chargeId: "charge-q" }, "0.20"],
  ]);
  assert.deepEqual(result.map((row) => row.adjusted), [true, false]);
  assert.deepEqual(empty, []);
});

test("T-04b-08: diária e serviço usam o mesmo total e ordem na página, no CSV e no XLSX", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const { readXlsx } = await import("../src/modules/auction/auction-result-xlsx.js");
  const reads: { tenant: string; yards: string[]; query: unknown }[] = [];
  const service = new BillingReportService({
    async list(tenant: string, scope: { yardIds: ReadonlySet<string> }, query: unknown) {
      reads.push({ tenant, yards: [...scope.yardIds], query });
      return [
        { processId: "p", yardId: "y", amount: "10.13", currency: "BRL" },
        { processId: "q", yardId: "y", amount: "20.47", currency: "BRL" },
      ];
    },
    async listMonthlySeries() { return []; },
    async recordExport() {},
  }, { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: "y" }]; } });
  const actor = { tenantId: "org", userId: "u", roles: ["finance"] };
  for (const input of [
    { view: "monthly_dailies", competence: "2026-02" },
    { view: "services", from: "2026-01-01", to: "2026-01-31", service_catalog_id: "145f9842-a039-4b25-8715-f94501f2bb89" },
  ]) {
    const query = parseBillingReportQuery(input);
    const report = await service.list(actor, query);
    const exported = await service.requestExport(actor, query, "csv");
    assert.equal(exported.status, 200);
    assert.ok(exported.file);
    const csvLines = exported.file.body.toString("utf8").trim().split("\r\n");
    assert.deepEqual(csvLines.slice(1, -1).map((line) => line.split(",")[0]), report.items.map((item) => `"${item.processId}"`));
    assert.equal(report.totals.total, "30.60");
    assert.equal(csvLines.at(-1)?.split(",")[12], `"${report.totals.total}"`);
    if (query.view === "monthly_dailies") {
      assert.equal("quantity" in report.totals, false);
      assert.equal(csvLines[0].split(",").at(-1), '"Valor"');
    }

    const xlsx = await service.requestExport(actor, query, "xlsx");
    assert.equal(xlsx.status, 200);
    assert.ok(xlsx.file);
    assert.equal(xlsx.file.contentType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    assert.equal(xlsx.file.rowCount, report.items.length);
    const rows = readXlsx(xlsx.file.body).rows;
    const cell = (row: typeof rows[number], column: string) => row.cells.find((entry) => entry.column === column)?.text;
    assert.equal(rows.length, report.items.length + 2);
    assert.deepEqual(rows.slice(1, -1).map((row) => [cell(row, "A"), cell(row, "M")]), report.items.map((item) => [item.processId, item.amount]));
    assert.equal(cell(rows[rows.length - 1], "A"), "Total");
    assert.equal(cell(rows[rows.length - 1], "M"), report.totals.total);
    assert.deepEqual(reads.splice(0), Array.from({ length: 3 }, () => ({ tenant: "org", yards: ["y"], query })));
  }
});

test("T-04b-08: Serviços soma quantidades congeladas do conjunto, uma vez por encargo", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const { readXlsx } = await import("../src/modules/auction/auction-result-xlsx.js");
  const paidAt = new Date("2026-01-05T12:00:00Z");
  const first = {
    processId: "p", yardId: "y", amount: "15.00", currency: "BRL", paidAt, reversalAt: null,
    details: { quantity: "0.10", unitAmount: "350.00", serviceQuantityFact: { chargeId: "charge-a", receiptId: "receipt-a" } },
  };
  const second = {
    ...first, processId: "q",
    details: { quantity: "0.20", unitAmount: "175.00", serviceQuantityFact: { chargeId: "charge-b", receiptId: "receipt-b" } },
  };
  const rows = projectBillingPaymentEvents([
    first,
    { ...first, amount: "5.00" },
    second,
    { ...second, amount: "-2.00", details: { chargeType: "ADJUSTMENT" } },
    { ...second, amount: "0.00", details: { serviceQuantityFact: { chargeId: "charge-missing", receiptId: "receipt-b" } } },
  ], new Date("2026-01-01T03:00:00Z"), new Date("2026-02-01T03:00:00Z"));
  const service = new BillingReportService({ async list() { return rows; }, async recordExport() {} },
    { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: "y" }]; } });
  const actor = { tenantId: "org", userId: "u", roles: ["finance"] };
  const query = parseBillingReportQuery({ view: "services", from: "2026-01-01", to: "2026-01-31", service_catalog_id: "145f9842-a039-4b25-8715-f94501f2bb89" });

  const page = await service.list(actor, query, { limit: 1, offset: 1 });
  assert.equal(page.totals.quantity, "0.30");
  assert.equal(page.totals.total, "33.00");
  assert.equal(page.total, 2);
  assert.deepEqual(page.items.map((row) => row.processId), ["q"]);
  assert.ok(page.items[0].lines?.every((row) => !("serviceQuantityFact" in row)));

  const csv = await service.requestExport(actor, query, "csv");
  assert.equal(csv.status, 200);
  assert.ok(csv.file);
  assert.match(csv.file.body.toString(), /"Valor","Quantidade"\r\n/);
  assert.match(csv.file.body.toString(), /"33\.00","0\.30"\r\n$/);
  const xlsx = await service.requestExport(actor, query, "xlsx");
  assert.equal(xlsx.status, 200);
  assert.ok(xlsx.file);
  const last = readXlsx(xlsx.file.body).rows.at(-1);
  assert.equal(last?.cells.find((cell) => cell.column === "N")?.text, "0.30");
});

test("Serviços aplica estorno na sua janela e conta a nova baixa do mesmo encargo", async () => {
  const { buildBillingReport } = await import("../src/modules/reports/billing/billing.report.js");
  const original = {
    processId: "p", yardId: "y", amount: "15.00", currency: "BRL",
    paidAt: new Date("2026-01-05T12:00:00Z"), reversalAt: new Date("2026-02-05T12:00:00Z"),
    details: { quantity: "1.25", serviceQuantityFact: { chargeId: "charge-a", receiptId: "receipt-a" } },
  };
  const project = (from: string, to: string, events: readonly BillingSettlementEvent[] = [original]) =>
    buildBillingReport(projectBillingPaymentEvents(events, new Date(from), new Date(to)), undefined, { view: "services" }).totals;
  assert.equal(project("2026-01-01", "2026-02-01").quantity, "1.25");
  const reversal = project("2026-02-01", "2026-03-01");
  assert.equal(reversal.quantity, "-1.25");
  assert.equal(reversal.total, "-15.00");
  assert.equal(project("2026-01-01", "2026-03-01").quantity, "0.00");
  const repayment = {
    ...original, paidAt: original.reversalAt, reversalAt: null,
    details: { ...original.details, serviceQuantityFact: { chargeId: "charge-a", receiptId: "receipt-b" } },
  };
  assert.equal(project("2026-01-01", "2026-03-01", [original, repayment, repayment]).quantity, "1.25");
});

test("T-04b-07: o alcance efetivo do administrador antigo chega igual à lista, à exportação e ao download", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const { ExportJobStore } = await import("../src/modules/reports/report.export-jobs.js");
  const yardA = "aaaaaaaa-0000-4000-8000-00000000000a";
  const yardB = "bbbbbbbb-0000-4000-8000-00000000000b";
  const yardAntigo = "cccccccc-0000-4000-8000-00000000000c";
  // Administrador antigo: o alcance CRU (linhas persistidas) é só o pátio velho; o EFETIVO (regra do
  // administrador sem alcance gravado, user-access-scope.repository.ts:33-34) é a empresa inteira.
  const scopes = {
    async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardAntigo }]; },
    async readEffectiveReachForTenant() {
      return { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
    },
  };
  const rows = [
    { processId: "p1", yardId: yardA, amount: "10.00", currency: "BRL", date: "2026-02-01" },
    { processId: "p2", yardId: yardB, amount: "20.00", currency: "BRL", date: "2026-02-02" },
  ];
  const recebidos: { kind: string; organizationWide: boolean; yards: string[] }[] = [];
  const fonte = (kind: string) => (_tenantId: string, scope: { organizationWide: boolean; yardIds: ReadonlySet<string> }) => {
    recebidos.push({ kind, organizationWide: scope.organizationWide, yards: [...scope.yardIds].sort() });
  };
  const source = {
    async list(tenantId: string, scope: { organizationWide: boolean; yardIds: ReadonlySet<string> }) {
      fonte("list")(tenantId, scope);
      return rows;
    },
    async listMonthlySeries(tenantId: string, scope: { organizationWide: boolean; yardIds: ReadonlySet<string> }) {
      fonte("series")(tenantId, scope);
      return [];
    },
    async recordExport() {},
  };
  const scheduled: Promise<void>[] = [];
  const service = new BillingReportService(source, scopes, new ExportJobStore(), { schedule: (task) => { scheduled.push(task()); } }, 0);
  const actor = { tenantId: "org", userId: "admin-antigo", roles: ["tenant_admin"] };
  const query = parseBillingReportQuery({ view: "monthly_dailies", competence: "2026-02" });

  // Lista: o alcance efetivo chega à fonte de prova e libera pátios fora do alcance cru.
  const report = await service.list(actor, query);
  assert.deepEqual(report.items.map((item) => item.processId), ["p1", "p2"]);
  assert.equal(report.totals.total, "30.00");

  // Exportação acima do limite vira job; o download confirma porque a chave do job é calculada
  // com o MESMO alcance efetivo no enfileiramento e na leitura.
  const requested = await service.requestExport(actor, query, "csv");
  assert.equal(requested.status, 202);
  const jobId = (requested as { jobId?: string }).jobId!;
  await Promise.all(scheduled);
  const downloaded = await service.getExport(actor, jobId);
  assert.equal(downloaded.status, 200);
  const csvLines = (downloaded as { file?: { body: Buffer } }).file!.body.toString("utf8").trim().split("\r\n");
  assert.deepEqual(csvLines.slice(1, -1).map((line) => line.split(",")[0]), report.items.map((item) => `"${item.processId}"`));
  assert.ok(csvLines.at(-1)?.endsWith(`"${report.totals.total}"`));

  // Controle: recorte explícito de pátio mantém lista e CSV recortados, com o alcance efetivo.
  const recorte = parseBillingReportQuery({ view: "monthly_dailies", competence: "2026-02", yard_id: yardA });
  const reportRecorte = await service.list(actor, recorte);
  assert.deepEqual(reportRecorte.items.map((item) => item.processId), ["p1"]);
  assert.equal(reportRecorte.totals.total, "10.00");
  const exportRecorte = await service.requestExport(actor, recorte, "csv");
  assert.equal(exportRecorte.status, 202);
  await Promise.all(scheduled);
  const downloadRecorte = await service.getExport(actor, (exportRecorte as { jobId?: string }).jobId!);
  assert.equal(downloadRecorte.status, 200);
  const csvRecorte = (downloadRecorte as { file?: { body: Buffer } }).file!.body.toString("utf8").trim().split("\r\n");
  assert.deepEqual(csvRecorte.slice(1, -1).map((line) => line.split(",")[0]), ['"p1"']);
  assert.ok(csvRecorte.at(-1)?.endsWith('"10.00"'));

  // A fonte de prova recebeu o alcance EFETIVO em toda chamada — nunca o cru (só o pátio antigo).
  assert.ok(recebidos.length >= 4, `esperava >= 4 leituras de alcance, vieram ${recebidos.length}`);
  for (const entrada of recebidos) {
    assert.equal(entrada.organizationWide, true, `a fonte recebeu alcance cru em ${entrada.kind}`);
    assert.deepEqual(entrada.yards, [], `a fonte recebeu alcance cru em ${entrada.kind}`);
  }
});

test("T-H2 Serviços mantém o valor vivo e mostra a revisão no mesmo XLSX", async () => {
  const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
  const { readXlsx } = await import("../src/modules/auction/auction-result-xlsx.js");
  const service = new BillingReportService({
    async list() { return [{ processId: "vivo", yardId: "y", amount: "15.00", currency: "BRL", date: "2026-01-05" }]; },
    async countHistoricalServicesForReview() { return 2; },
    async listPaymentSeries() { return [{ competence: "2026-01", total: "15.00" }]; },
    async recordExport() {},
  }, { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: "y" }]; } });
  const actor = { tenantId: "org", userId: "u", roles: ["finance"] };
  const query = parseBillingReportQuery({
    view: "services", from: "2026-01-01", to: "2026-01-31", service_catalog_id: "145f9842-a039-4b25-8715-f94501f2bb89",
  });
  const report = await service.list(actor, query, { offset: 0, limit: 1 });
  assert.equal(report.totals.total, "15.00");
  assert.equal(report.pendingReviewCount, 2);
  assert.deepEqual(report.series12Months, [{ competence: "2026-01", total: "15.00" }]);
  assert.deepEqual(report.items.map(({ processId }) => processId), ["vivo"]);
  const result = await service.requestExport(actor, query, "xlsx");
  assert.ok(result.file);
  const cells = readXlsx(result.file.body).rows.flatMap((row) => row.cells.map(({ text }) => text));
  assert.equal(cells.some((value) => value.includes("Registros: 2")), true, "o XLSX informa os dois itens em revisão");
  assert.ok(cells.includes("15.00"));
});
