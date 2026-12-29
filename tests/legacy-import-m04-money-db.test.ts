import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { M04OriginClaimConflict, m04CheckpointOf, type M04ProveSource, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { sumLegacyM04ByTable } from "../src/modules/legacy-import/importers/m04.js";
import { M04_FINANCIAL_REPORT_CONTRACT, m04ReportDecimalToCents } from "../src/modules/legacy-import/m04-financial-report.contract.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { FINANCIAL_VIEW_PROFILES, type FinancialReportFilters, type FinancialReportView } from "../src/modules/reports/report.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

test("T-23/T-30/T-49/T-50/T-58/T-64: contas e baixas atravessam a unidade real e preservam IDs entre operadores", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "backend-postgres deve fornecer DATABASE_URL");
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  t.after(async () => {
    try { await role.drop(); } finally { await admin.$disconnect(); }
  });
  const id = randomUUID();
  const tenant = await admin.tenant.create({ data: { id, name: "Dinheiro M04 sintético", slug: "m04-c-" + id } });
  const tenantId = tenant.id;
  const where = { tenant_id: tenantId };
  const makeUser = (label: string) => admin.user.create({
    data: { ...where, name: label, email: randomUUID() + "@example.invalid" },
  });
  const [operator, replayOperator, historicalAuthor, account, customer, supplier] = await Promise.all([
    makeUser("Importação"), makeUser("Replay"), makeUser("Autoria histórica"),
    admin.financialAccount.create({ data: { ...where, name: "Conta M04 sintética", kind: "bank", opening_balance: 500 } }),
    admin.customer.create({ data: { ...where, name: "Cliente sintético" } }),
    admin.supplier.create({ data: { ...where, name: "Fornecedor sintético" } }),
  ]);
  const inputBase = {
    tenantId, sourceSystem: "m04-money-synthetic", sourceSnapshot: "mapas",
    extractorVersion: "fixture", transformerVersion: "fixture", dictionaryVersion: "fixture",
    scope: "finance", columns: [], tables: [], manifest: {},
  } satisfies RunLegacyImportInput;
  const prove: M04ProveSource = ({ origin, row: source, batch }) => ({
    accountState: { state: origin.sourceKey === "historical" ? "closed" : "open", isTest: origin.sourceKey === "test-marker" },
    accountProducer: { table: "bancos", sourceKey: "001" },
    ...(origin.sourceKey === "open" && source.ct_valor === "150,00" && {
      revisionProof: {
        id: batch.sourceSnapshot === "retificacao-concorrente" ? "comprovante-distinto" : "retificacao-confirmada-1",
        previousCents: "12512",
      },
    }),
    ...(["receive", "pay", "overpay", "report-receive", "report-pay"].includes(origin.sourceKey) && {
      settlementProof: { author: { table: "usuarios", sourceKey: "autor-7" }, paymentMethod: "pix" },
    }),
  });
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, prove);
  const seedBatch = await repository.createBatch(tenantId, inputBase);
  for (const [table, key, model, targetId] of [
    ["bancos", "001", "FinancialAccount", account.id],
    ["pessoas", "cliente", "Customer", customer.id],
    ["pessoas", "fornecedor", "Supplier", supplier.id],
    ["usuarios", "autor-7", "User", historicalAuthor.id],
  ]) {
    await admin.legacyRecordMap.create({ data: {
      ...where, source_system: inputBase.sourceSystem, source_table: table!, source_key: key!,
      source_key_normalized: key!, target_model: model!, target_id: targetId!,
      relation_type: "1:1", import_batch_id: seedBatch.id,
    } });
  }
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , origin, description, , usage] = line.split(";");
      return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
    });
  const tables = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];
  const rows: Record<string, M04SourceRow[]> = Object.fromEntries(tables.map((table) => [table, []]));
  const row = (sourceKey: string, direction: "R" | "P", settle: boolean) => ({
    sourceKey,
    row: {
      ct_id: sourceKey, ct_banco: "001", ct_cliente_forn: direction === "R" ? "cliente" : "fornecedor",
      ct_receber_pagar: direction, ct_valor: "125,12", ct_emissao: "2020-01-01", ct_vencto: "2020-02-01",
      ...(settle && { ct_pagto: "2020-02-01", ct_valorpago: "125,12", ct_baixado_por: "autor-7" }),
    },
  });
  const changeRow = (key: string, patch: M04SourceRow["row"], settle = false) => {
    const original = row(key, "R", settle);
    return { ...original, row: { ...original.row, ...patch } };
  };
  rows.contas = [
    row("open", "R", false), row("receive", "R", true), row("pay", "P", true),
    row("historical", "R", false), row("test-marker", "R", false),
    changeRow("overpay", { ct_valorpago: "125,13" }, true),
    changeRow("closed-period", { ct_emissao: "2020-03-01", ct_vencto: "2020-04-01" }),
    changeRow("above-binary-precision", { ct_valor: "90071992547409,93" }),
    row("no-author-proof", "R", true),
  ];
  await admin.financialPeriodClose.create({
    data: { ...where, period: "2020-03", status: "closed", closed_by: operator.id, closed_at: new Date() },
  });
  const input = {
    ...inputBase, sourceSnapshot: "primeiro",
    m04Projection: {
      financialMoney: true, inventory, rows,
      manifest: Object.fromEntries(tables.map((table) => [table, rows[table]!.length])),
    },
  } satisfies RunLegacyImportInput;
  const actor = (userId: string): AuthenticatedActor => ({
    tenantId, userId, roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], explicitPermissions: true,
  });
  const service = new LegacyImportService(new LegacyImportBatchRunner(repository));
  const countsBefore = async () => Promise.all([
    admin.financialTitleLaunch.count({ where }), admin.financialTitle.count({ where }),
    admin.financialTitleChange.count({ where }), admin.financialEntry.count({ where }),
    admin.historicalRecord.count({ where }), admin.legacyRecordMap.count({ where }),
  ]);
  const initial = await countsBefore();
  const onlyPayment = { ...rows, contas: [row("receive", "R", true)] };
  await t.test("T-29/T-33: falhas após acervo, mapa, título, entrada e cursor revertem a unidade real", async () => {
    for (const stage of ["archive", "map", "title", "entry", "cursor"] as const) {
      const error = new Error("synthetic_m04_after_" + stage);
      const faultClient = role.client.$extends({ query: {
        historicalRecord: { async create({ args, query }) {
          const result = await query(args);
          if (stage === "archive") throw error;
          return result;
        } },
        legacyRecordMap: { async create({ args, query }) {
          const result = await query(args);
          if (stage === "map" && args.data.target_model === "HistoricalRecord") throw error;
          return result;
        } },
        financialTitle: { async create({ args, query }) {
          const result = await query(args);
          if (stage === "title") throw error;
          return result;
        } },
        financialEntry: { async create({ args, query }) {
          const result = await query(args);
          if (stage === "entry") throw error;
          return result;
        } },
        legacyImportBatch: { async update({ args, query }) {
          const result = await query(args);
          if (stage === "cursor" && args.data.state === "running"
            && m04CheckpointOf(args.data.checkpoint)?.nextUnitIndex === 1) throw error;
          return result;
        } },
      } });
      const faultRepository = new PrismaLegacyImportRepository(faultClient as unknown as PrismaClient,
        undefined, undefined, undefined, undefined, undefined, prove);
      const sourceSnapshot = "rollback-" + stage;
      await assert.rejects(new LegacyImportService(new LegacyImportBatchRunner(faultRepository)).run(actor(operator.id), {
        ...input, sourceSnapshot,
        m04Projection: { ...input.m04Projection, rows: onlyPayment, manifest: { ...input.m04Projection.manifest, contas: 1 } },
      }), { message: error.message });
      assert.deepEqual(await countsBefore(), initial, stage);
      const failedBatch = await admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot: sourceSnapshot } });
      assert.equal(failedBatch.rows_read, 0n, stage);
      assert.equal(m04CheckpointOf(failedBatch.checkpoint)?.nextUnitIndex, 0, stage);
      assert.equal(await admin.legacyImportIssue.count({ where: { ...where, import_batch_id: failedBatch.id } }), 0, stage);
    }
  });
  const conflictClient = role.client.$extends({ query: { financialTitle: { async create({ args, query }) {
    await query(args);
    throw new M04OriginClaimConflict();
  } } } });
  const conflictRepository = new PrismaLegacyImportRepository(conflictClient as unknown as PrismaClient,
    undefined, undefined, undefined, undefined, undefined, prove);
  const conflictRunner = new LegacyImportBatchRunner(conflictRepository);
  const conflictInput = {
    ...input, sourceSnapshot: "fingerprint-conflict",
    m04Projection: { ...input.m04Projection, rows: onlyPayment, manifest: { ...input.m04Projection.manifest, contas: 1 } },
  };
  await assert.rejects(conflictRunner.run(conflictInput, actor(operator.id)), M04OriginClaimConflict);
  assert.deepEqual(await countsBefore(), initial, "T-57: runner reverte a tentativa antes de devolver o conflito");
  const paused = await new LegacyImportService(conflictRunner).run(actor(replayOperator.id), {
    ...conflictInput, sourceSnapshot: "fingerprint-conflict-triage",
  });
  assert.equal(paused.state, "paused");
  assert.equal(paused.rows_read, 0n);
  assert.equal(m04CheckpointOf(paused.checkpoint)?.nextUnitIndex, 0);
  const retained = await admin.legacyImportIssue.findMany({ where: { ...where, import_batch_id: paused.id } });
  assert.equal(retained.length, 1);
  assert.equal(retained[0]?.issue_code, "MONEY_UNEXPLAINED");
  assert.equal(retained[0]?.created_by, replayOperator.id);
  assert.deepEqual((await countsBefore()).slice(0, 4), initial.slice(0, 4));
  await service.run(actor(operator.id), input);
  const snapshot = () => Promise.all([
    admin.financialTitleLaunch.findMany({ where, orderBy: { id: "asc" } }),
    admin.financialTitle.findMany({ where, orderBy: { id: "asc" } }),
    admin.financialEntry.findMany({ where, orderBy: { id: "asc" } }),
    admin.legacyRecordMap.findMany({
      where: { ...where, target_model: { in: ["FinancialEntry", "FinancialTitle"] } }, orderBy: { id: "asc" },
    }),
  ]);
  const before = await snapshot();
  const [launches, titles, entries, maps] = before;
  assert.equal(launches.length, 3);
  assert.equal(titles.length, 3);
  assert.equal(entries.length, 2);
  assert.equal(maps.length, 5);
  assert.deepEqual([...new Set(maps.map(({ source_key }) => source_key))].sort(), ["open", "pay", "receive"]);
  const holds = await admin.legacyImportIssue.findMany({ where, select: { reason: true } });
  for (const reason of ["sobrepagamento", "periodo_fechado", "valor_invalido", "linha_de_teste", "autor_baixa_ausente"]) {
    assert.ok(holds.some((hold) => hold.reason === "m04_" + reason), reason);
  }
  const archivedAccount = async (key: string, reason: string) => {
    const sourceTable = "m04fin__contas";
    const links = await admin.legacyRecordMap.findMany({
      where: { ...where, source_system: input.sourceSystem, source_table: sourceTable, source_key: key },
    });
    assert.equal(links.length, 1);
    const link = links[0]!;
    assert.equal(link.target_model, "HistoricalRecord");
    const record = await admin.historicalRecord.findUniqueOrThrow({
      where: { tenant_id_id: { ...where, id: link.target_id } },
    });
    const issues = await admin.legacyImportIssue.findMany({
      where: { ...where, source_table: sourceTable,
        source_key_ref: legacyIssueKeyRef(input.sourceSystem, sourceTable, record.source_key) },
      select: { reason: true, issue_code: true },
    });
    assert.deepEqual(issues.map(({ reason }) => reason), [reason]);
    assert.equal(record.record_class, "historical");
    return { table: "contas", amount: (record.payload as { ct_valor: string }).ct_valor,
      isTest: issues.some(({ issue_code }) => issue_code === "TEST_ROW") };
  };
  await t.test("T-26/T-27: acervo e total histórico preservam centavos e excluem linha de teste", async () => {
    const huge = await archivedAccount("above-binary-precision", "m04_valor_invalido");
    const testRecord = await archivedAccount("test-marker", "m04_linha_de_teste");
    assert.deepEqual(huge, { table: "contas", amount: "90071992547409,93", isTest: false });
    assert.deepEqual(testRecord, { table: "contas", amount: "125,12", isTest: true });
    assert.deepEqual(sumLegacyM04ByTable([huge, testRecord]), { contas: "9007199254740993" });
  });
  await t.test("T-28: período fechado conserva apenas acervo e espera para a origem", async () => {
    assert.deepEqual(await archivedAccount("closed-period", "m04_periodo_fechado"),
      { table: "contas", amount: "125,12", isTest: false });
    assert.deepEqual(await admin.financialPeriodClose.findMany({
      where: { ...where, period: "2020-03" }, select: { status: true, closed_by: true },
    }), [{ status: "closed", closed_by: operator.id }]);
  });
  assert.deepEqual(entries.map(({ direction }) => direction).sort(), ["in", "out"]);
  assert.ok(entries.every((entry) => entry.created_by === historicalAuthor.id && entry.account_id === account.id
    && entry.amount.toFixed(2) === "125.12" && titles.some((title) => title.id === entry.title_id)));
  await service.run(actor(replayOperator.id), { ...input, sourceSnapshot: "segundo", transformerVersion: "dois" });
  assert.deepEqual(await snapshot(), before);
  const neighbor = await admin.tenant.create({ data: { name: "Vizinha sintética", slug: "m04-neighbor-" + id } });
  const neighborAccount = await admin.financialAccount.create({
    data: { tenant_id: neighbor.id, name: "Conta vizinha sintética", kind: "bank", opening_balance: 900 },
  });
  const correctedRows = { ...rows, contas: [changeRow("open", { ct_valor: "150,00" })] };
  const correction = {
    ...input, sourceSnapshot: "retificacao-confirmada-1",
    m04Projection: { ...input.m04Projection, rows: correctedRows, manifest: { ...input.m04Projection.manifest, contas: 1 } },
  };
  await service.run(actor(operator.id), correction);
  const titleMap = maps.find(({ source_key, target_model }) => source_key === "open" && target_model === "FinancialTitle");
  assert.ok(titleMap);
  const target = await admin.financialTitle.findFirstOrThrow({ where: { ...where, id: titleMap.target_id } });
  assert.equal(target.amount.toFixed(2), "150.00", "T-62: correção preserva o destino e atualiza o valor");
  const changes = await admin.financialTitleChange.findMany({ where: { ...where, title_id: target.id, kind: "updated" } });
  assert.equal(changes.length, 1);
  assert.deepEqual((changes[0]!.changes as { amount: unknown }).amount, { from: 125.12, to: 150, deltaCents: "2488" });
  const revisionLink = await admin.legacyRecordMap.findFirst({ where: {
    ...where, target_model: "FinancialTitleChange", target_id: changes[0]!.id,
  } });
  assert.ok(revisionLink);
  const competingCorrection = await service.run(actor(replayOperator.id), {
    ...correction, sourceSnapshot: "retificacao-concorrente",
  });
  assert.equal(competingCorrection.rows_held, 1n, "T-62: comprovante concorrente fica retido");
  assert.deepEqual(await admin.legacyImportIssue.findMany({
    where: { ...where, import_batch_id: competingCorrection.id },
    select: { reason: true },
  }), [{ reason: "m04_predecessor_superado" }]);
  const confirmedReplay = await service.run(actor(replayOperator.id), {
    ...correction, sourceSnapshot: "replay-da-retificacao",
  });
  assert.equal(confirmedReplay.rows_held, 0n);
  assert.equal(await admin.financialTitleChange.count({ where: { ...where, title_id: target.id, kind: "updated" } }), 1);
  const [finalLaunches, finalTitles, finalEntries] = await snapshot();
  assert.deepEqual(finalLaunches, launches);
  assert.deepEqual(finalEntries, entries);
  assert.deepEqual(finalTitles.map(({ id }) => id), titles.map(({ id }) => id));
  assert.deepEqual(await admin.financialAccount.findUniqueOrThrow({ where: { id: neighborAccount.id } }), neighborAccount);
  assert.equal(await admin.financialTitle.count({ where: { tenant_id: neighbor.id } }), 0);
  assert.equal(await admin.financialEntry.count({ where: { tenant_id: neighbor.id } }), 0);
  const exactRows = { ...rows, contas: [row(" 7", "R", false), row("7", "R", false)] };
  const exactInput = {
    ...input, sourceSnapshot: "chaves-exatas",
    m04Projection: { ...input.m04Projection, rows: exactRows, manifest: { ...input.m04Projection.manifest, contas: 2 } },
  };
  await service.run(actor(operator.id), exactInput);
  const exactMaps = () => admin.legacyRecordMap.findMany({
    where: { ...where, target_model: "FinancialTitle", source_key: { in: [" 7", "7"] } },
    orderBy: { source_key: "asc" },
  });
  const exactBeforeReplay = await exactMaps();
  assert.equal(exactBeforeReplay.length, 2);
  assert.equal(new Set(exactBeforeReplay.map(({ source_key_normalized }) => source_key_normalized)).size, 1);
  assert.equal(new Set(exactBeforeReplay.map(({ target_id }) => target_id)).size, 2, "T-52: o auxiliar não identifica o título");
  await service.run(actor(replayOperator.id), { ...exactInput, sourceSnapshot: "chaves-exatas-replay" });
  assert.deepEqual(await exactMaps(), exactBeforeReplay);

  await t.test("T-19/T-20/T-21: quatro vistas leem o gravador com precisão, filtros e confirmação de lote", async () => {
    const reportRow = (key: string, direction: "P" | "R", settled: boolean, amount: string) =>
      changeRow(key, {
        ct_cliente_forn: direction === "R" ? "cliente" : "fornecedor",
        ct_receber_pagar: direction, ct_valor: amount, ct_emissao: "2022-01-03",
        ct_vencto: "2022-03-11",
        ...(settled ? { ct_pagto: "2022-04-12", ct_valorpago: amount } : {}),
      }, settled);
    const reportRows = { ...rows, contas: [
      reportRow("report-open-r", "R", false, "450,17"),
      reportRow("report-open-p", "P", false, "550,27"),
      reportRow("report-receive", "R", true, "650,37"),
      reportRow("report-pay", "P", true, "750,47"),
      // Esta entrada não pode efetivar caixa nem gerar um segundo título.
      changeRow("report-held", {
        ct_emissao: "2022-01-03", ct_vencto: "2022-03-11", ct_valor: "999999999999,99",
      }),
    ] };
    const published = await service.run(actor(operator.id), {
      ...input, sourceSnapshot: "contrato-quatro-vistas",
      m04Projection: { ...input.m04Projection, rows: reportRows, manifest: { ...input.m04Projection.manifest, contas: 5 } },
    });
    assert.equal(published.state, "done");
    const publishedMaps = await admin.legacyRecordMap.findMany({
      where: { ...where, import_batch_id: published.id, target_model: "FinancialTitle" },
      select: { source_key: true, target_id: true },
    });
    assert.equal(publishedMaps.length, 4);

    const repository = new PrismaReportRepository(role.client);
    const reporting = new ReportService(repository);
    const viewer = { ...actor(operator.id), permissions: ["reports:read", "reports:export"] };
    const filtersFor = (view: FinancialReportView): FinancialReportFilters => {
      const paid = M04_FINANCIAL_REPORT_CONTRACT.views[view].paid;
      return {
        view, dateType: paid ? "payment" : "due",
        from: new Date(paid ? "2022-04-12" : "2022-03-11"),
        toExclusive: new Date(paid ? "2022-04-13" : "2022-03-12"),
      };
    };
    const list = (view: FinancialReportView) => reporting.listFinancialTitles(viewer, filtersFor(view), { limit: 10, offset: 0 });
    const cases = [
      { view: "receivable_open", key: "report-open-r", cents: 45017n, amount: "450.17" },
      { view: "payable_open", key: "report-open-p", cents: 55027n, amount: "550.27" },
      { view: "receivable_paid", key: "report-receive", cents: 65037n, amount: "650.37" },
      { view: "payable_paid", key: "report-pay", cents: 75047n, amount: "750.47" },
    ] as const;
    for (const { view, key, cents, amount } of cases) {
      const page = await list(view);
      const target = publishedMaps.find(({ source_key }) => source_key === key);
      assert.ok(target);
      const paid = M04_FINANCIAL_REPORT_CONTRACT.views[view].paid;
      const title = await admin.financialTitle.findUniqueOrThrow({
        where: { tenant_id_id: { ...where, id: target.target_id } },
        select: { amount: true, paid_amount: true },
      });
      assert.equal(m04ReportDecimalToCents((paid ? title.paid_amount : title.amount).toFixed(2)), cents);
      assert.deepEqual(page.items, []);
      assert.equal(page.total, 0);
      assert.equal(page.pendingReviewCount, 1);
      assert.equal(paid ? page.totalPaidAmount : page.totalAmount, "0.00");
      for (const format of ["csv", "xlsx"] as const) {
        const exported = await reporting.requestExport(viewer, filtersFor(view), format);
        assert.ok(exported.status === 200);
        assert.equal(exported.file.rowCount, page.total);
        const content = exported.file.body.toString("utf8");
        assert.match(content, /Pendentes de conferência: 1/);
        assert.ok(!content.includes(amount));
        if (format === "csv") {
          assert.ok(content.split("\r\n").at(-1)?.split(";").includes("0.00"));
        }
      }
    }

    const scopeSpec = { tenantId, ...filtersFor("receivable_open"), generatedAt: new Date(),
      profile: FINANCIAL_VIEW_PROFILES.receivable_open, allowedYardIds: [] };
    const excludedByScope = await repository.listFinancialTitles({ ...scopeSpec, spec: scopeSpec, limit: 10, offset: 0 });
    assert.equal(excludedByScope.total, 0);
    assert.equal(excludedByScope.pendingReviewCount, 0);

    const missingBatch = { tenant_id_id: { ...where, id: published.id } };
    await admin.legacyImportBatch.update({ where: missingBatch, data: { state: "running" } });
    try {
      const pending = await list("receivable_open");
      assert.equal(pending.total, 0);
      assert.equal(pending.totalAmount, "0.00");
      assert.equal(pending.pendingReviewCount, 1);
    } finally {
      await admin.legacyImportBatch.update({ where: missingBatch, data: { state: "done" } });
    }

    const evidenceMap = await admin.legacyRecordMap.findFirstOrThrow({
      where: { ...where, import_batch_id: published.id, target_model: "HistoricalRecord", source_key: "report-open-r" },
    });
    const evidence = { tenant_id_id: { ...where, id: evidenceMap.target_id } };
    await admin.historicalRecord.update({ where: evidence, data: { payload_schema_version: "m04_fin_contas@99" } });
    try {
      const pending = await list("receivable_open");
      assert.equal(pending.totalAmount, "0.00");
      assert.equal(pending.pendingReviewCount, 1);
    } finally {
      await admin.historicalRecord.update({ where: evidence, data: { payload_schema_version: "m04_fin_contas@1" } });
    }
    const nominalMap = await admin.legacyRecordMap.findFirstOrThrow({
      where: { ...where, import_batch_id: published.id, target_model: "FinancialTitle", source_key: "report-open-r" },
    });
    const nominalKey = { tenant_id_id: { ...where, id: nominalMap.id } };
    await admin.legacyRecordMap.update({ where: nominalKey, data: { relation_type: "1:N" } });
    try {
      const pending = await list("receivable_open");
      assert.equal(pending.totalAmount, "0.00");
      assert.equal(pending.pendingReviewCount, 1);
    } finally {
      await admin.legacyRecordMap.update({ where: nominalKey, data: { relation_type: "1:1" } });
    }
    const operationallyDone = await list("receivable_open");
    assert.equal(operationallyDone.totalAmount, "0.00");
    assert.equal(operationallyDone.pendingReviewCount, 1);

    const failedReadClient = role.client.$extends({ query: { $queryRaw() {
      throw new Error("synthetic_m04_report_read_failure");
    } } });
    const failedReports = new ReportService(new PrismaReportRepository(failedReadClient as unknown as PrismaClient));
    const filters = filtersFor("receivable_open");
    await assert.rejects(failedReports.listFinancialTitles(viewer, filters, { limit: 10, offset: 0 }),
      /synthetic_m04_report_read_failure/);
    await assert.rejects(failedReports.requestExport(viewer, filters, "csv"), /synthetic_m04_report_read_failure/);

  });
});
