import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaChequeRepository } from "../src/modules/cheques/cheque-prisma.repository.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import {
  RlsPrismaAccountReader, RlsPrismaFinancialEntryRepository, RlsPrismaFinancialYardAccess,
} from "../src/modules/financial-entries/financial-entry-prisma.repository.js";
import { FinancialEntryService, reverseEntryInUnit } from "../src/modules/financial-entries/financial-entry.service.js";
import { RlsPrismaFinancialSettlementRepository } from "../src/modules/financial-entries/financial-settlement-prisma.repository.js";
import { toFinancialTitleDto, toFinancialTitleListDto } from "../src/modules/financial-titles/financial-title.dto.js";
import { PrismaFinancialTitleLaunchRepository } from "../src/modules/financial-titles/financial-title-launch-prisma.repository.js";
import {
  RlsPrismaFinancialPeriodCloseRepository, RlsPrismaFinancialTitleRepository,
} from "../src/modules/financial-titles/financial-title-prisma.repository.js";
import { FinancialTitleService } from "../src/modules/financial-titles/financial-title.service.js";
import { createFinancialUowContextForTx, PrismaFinancialUnitOfWork } from "../src/modules/financial-uow/financial-uow-prisma.js";
import {
  applyLegacyM04Finance, LEGACY_M04_PAIR_CLAIM_ACTOR_ID, M04OriginClaimConflict, m04CheckpointOf,
  type M04ProveSource, type M04ResolvedMoney, type M04SourceRow,
} from "../src/modules/legacy-import/importers/m04.import.js";
import { legacyM04OriginActionId, legacyM04PairOrigin, legacyM04RowOrigin } from "../src/modules/legacy-import/importers/m04.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LegacyImportInProgressError } from "../src/modules/legacy-import/legacy-import-lease.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { loadLegacyFinance } from "../scripts/legacy-import/load.mjs";
import { createLegacyM04SourceProver } from "../src/modules/legacy-import/importers/m04-source-proof.js";
import { createPrismaLegacyImportRepositoryWithYards } from "../src/modules/legacy-import/importers/yard-persistence.js";
import { sumLegacyM04ByTable } from "../src/modules/legacy-import/importers/m04.js";
import { M04_FINANCIAL_REPORT_CONTRACT, m04ReportDecimalToCents } from "../src/modules/legacy-import/m04-financial-report.contract.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { FINANCIAL_VIEW_PROFILES, type FinancialReportFilters, type FinancialReportView } from "../src/modules/reports/report.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import {
  buildApplicationName, captureSettled, expectAllFulfilled, expectRejected,
  waitForOwnBlockedOrSettled, withApplicationName,
} from "./helpers/pg-barrier.js";

async function createMoneyFixture(t: TestContext) {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "backend-postgres deve fornecer DATABASE_URL");
  const admin = createPrismaClient(url);
  let roleUrl: string | undefined;
  const role = await createEphemeralRole(admin, url, (connection) => {
    roleUrl = connection;
    return createPrismaClient(connection);
  });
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
    ...(origin.table === "conta_corrente" && {
      pairParty: { table: "pessoas", sourceKey: "cliente" },
      settlementProof: { author: { table: "usuarios", sourceKey: "autor-7" }, paymentMethod: "pix" },
    }),
    ...(origin.sourceKey === "open" && source.ct_valor === "150,00" && {
      revisionProof: {
        id: batch.sourceSnapshot === "retificacao-concorrente" ? "comprovante-distinto" : "retificacao-confirmada-1",
        previousCents: "12512",
      },
    }),
    ...(["receive", "pay", "overpay", "report-receive", "report-pay"].includes(origin.sourceKey) && {
      settlementProof: { author: { table: "usuarios", sourceKey: "autor-7" }, paymentMethod: "pix" },
    }),
    ...(origin.sourceKey === "sem-autor" && { settlementProof: { paymentMethod: "pix" } }),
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
  // ps_nome_pessoa é "sempre vazia" no inventário: preenchida, vira espera e não representa um split válido.
  rows.patio_split = [{ sourceKey: "split-arquivado", row: { ps_nome_pessoa: null } }];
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
  const loadBlocked = async (userId: string, fixture: RunLegacyImportInput) => {
    await assert.rejects(service.run(actor(userId), fixture), /legacy_import_blocking_issues_open/);
    const batch = await admin.legacyImportBatch.findFirstOrThrow({
      where: { ...where, source_snapshot: fixture.sourceSnapshot },
    });
    assert.equal(batch.state, "failed");
    return batch;
  };
  const snapshot = () => Promise.all([
    admin.financialTitleLaunch.findMany({ where, orderBy: { id: "asc" } }),
    admin.financialTitle.findMany({ where, orderBy: { id: "asc" } }),
    admin.financialEntry.findMany({ where, orderBy: { id: "asc" } }),
    admin.legacyRecordMap.findMany({
      where: { ...where, target_model: { in: ["FinancialEntry", "FinancialTitle"] } }, orderBy: { id: "asc" },
    }),
  ]);
  return { admin, role, roleUrl, id, tenantId, where, operator, replayOperator, historicalAuthor, account, customer,
    inputBase, input, inventory, rows, row, changeRow, actor, prove, repository, service, countsBefore, loadBlocked, snapshot };
}

test("T-29/T-33: falhas após acervo, mapa, título, entrada e cursor revertem a unidade real", async (t) => {
  const { admin, role, where, operator, input, rows, row, actor, prove, countsBefore } = await createMoneyFixture(t);
  const initial = await countsBefore();
  const onlyPayment = { ...rows, contas: [row("receive", "R", true)] };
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

test("T-57/T-67: conflito financeiro reverte a unidade e reaproveita a espera", async (t) => {
  const { admin, role, where, operator, replayOperator, input, rows, row, actor, prove, countsBefore } =
    await createMoneyFixture(t);
  const initial = await countsBefore();
  const onlyPayment = { ...rows, contas: [row("receive", "R", true)] };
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
  await t.test("T-57: erro ao gravar a espera não confirma retenção nem preserva escrita parcial", async () => {
    const expected = new Error("synthetic_m04_hold_write_failure");
    const faultClient = conflictClient.$extends({ query: { legacyImportIssue: { async create({ args, query }) {
      const result = await query(args);
      if (args.data.reason === "m04_destino_previo_sem_claim") throw expected;
      return result;
    } } } });
    const faultRepository = new PrismaLegacyImportRepository(faultClient as unknown as PrismaClient,
      undefined, undefined, undefined, undefined, undefined, prove);
    const faultService = new LegacyImportService(new LegacyImportBatchRunner(faultRepository));
    const sourceSnapshot = "rejected-hold-write";
    await assert.rejects(faultService.run(actor(replayOperator.id), { ...conflictInput, sourceSnapshot }), { message: expected.message });
    const failedBatch = await admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot: sourceSnapshot } });
    assert.equal(failedBatch.rows_read, 0n);
    assert.equal(m04CheckpointOf(failedBatch.checkpoint)?.nextUnitIndex, 0);
    assert.equal(failedBatch.state, "failed");
    assert.equal(await admin.legacyImportIssue.count({ where: { ...where, import_batch_id: failedBatch.id } }), 0);
    assert.deepEqual(await countsBefore(), initial);
  });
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
  await t.test("T-57/T-67: dois envelopes do mesmo retrato reaproveitam uma espera aberta", async () => {
    const beforeReplay = await countsBefore();
    const retry = await new LegacyImportService(conflictRunner).run(actor(replayOperator.id), {
      ...conflictInput, sourceSnapshot: "fingerprint-conflict-triage-replay",
    });
    assert.notEqual(retry.id, paused.id);
    assert.equal(retry.state, "paused");
    assert.equal(retry.rows_read, 0n);
    assert.equal(m04CheckpointOf(retry.checkpoint)?.nextUnitIndex, 0);
    assert.deepEqual(await admin.legacyImportIssue.findMany({ where: {
      ...where, reason: "m04_destino_previo_sem_claim", state: "open",
    } }), retained);
    assert.deepEqual(await countsBefore(), beforeReplay);
  });
});

test("T-23/T-30/T-49/T-50/T-58/T-64: contas e baixas atravessam a unidade real e preservam IDs entre operadores", async (t) => {
  const { admin, role, id, tenantId, where, operator, replayOperator, historicalAuthor, account,
    input, inventory, rows, row, changeRow, actor, service, loadBlocked, snapshot, countsBefore } = await createMoneyFixture(t);
  await admin.financialPeriodClose.create({
    data: { ...where, period: "2020-03", status: "closed", closed_by: operator.id, closed_at: new Date() },
  });
  const resolveBlockingFixtureHolds = async () => {
    const issues = new PrismaLegacyImportIssueRepository(role.client);
    for (const { id } of await admin.legacyImportIssue.findMany({ where: { ...where, state: "open", severity: "blocking" } })) {
      const resolved = await issues.resolveIssue(tenantId, id, {
        actorUserId: operator.id, state: "resolved", resolutionNote: "Cenário sintético encerrado após conferência.",
        canReconcilePayouts: false,
      });
      assert.equal(resolved.state, "resolved");
    }
  };
  const firstBatch = await loadBlocked(operator.id, input);
  const before = await snapshot();
  const [launches, titles, entries, maps] = before;
  assert.equal(launches.length, 3);
  assert.equal(titles.length, 3);
  assert.equal(entries.length, 2);
  assert.equal(maps.length, 5);
  assert.deepEqual([...new Set(maps.map(({ source_key }) => source_key))].sort(), ["open", "pay", "receive"]);
  await t.test("T-22/T-31: conta encerrada e split antigo ficam no acervo sem efeito no financeiro", async () => {
    for (const [table, sourceKey, original] of [
      ["contas", "historical", { ct_valor: "125,12" }],
      ["patio_split", "split-arquivado", {}],
    ] as const) {
      const sourceTable = `m04fin__${table}`;
      const links = await admin.legacyRecordMap.findMany({
        where: { ...where, source_system: input.sourceSystem, source_table: sourceTable, source_key: sourceKey },
        select: { target_model: true, target_id: true },
      });
      assert.deepEqual(links.map(({ target_model }) => target_model).sort(),
        table === "contas" ? ["HistoricalRecord", "M04TerminalAccount"] : ["HistoricalRecord"], table);
      const archive = links.find(({ target_model }) => target_model === "HistoricalRecord");
      assert.ok(archive);
      const record = await admin.historicalRecord.findUniqueOrThrow({ where: {
        tenant_id_id: { ...where, id: archive.target_id },
      } });
      assert.equal(record.record_class, "historical", table);
      assert.equal(record.source_table, sourceTable);
      for (const [field, expected] of Object.entries(original)) {
        assert.equal((record.payload as Record<string, unknown>)[field], expected, field);
      }
      if (table === "patio_split") assert.deepEqual(record.payload, {}, "coluna estrutural não entra na prova");
    }
    // Contagens da organização inteira também detectam efeitos sem mapa de origem.
    assert.deepEqual([launches.length, titles.length, entries.length], [3, 3, 2]);
  });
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
  await t.test("M04: o gravador de reconciliação persiste os agregados do lote uma vez", async () => {
    const reconciliation = new PrismaLegacyReconciliationRepository(role.client);
    const writer = new LegacyReconciliationService(reconciliation);
    const descriptors = readFileSync(new URL("../docs/migracao-legado/entradas-saidas-m04.csv", import.meta.url), "utf8")
      .trimEnd().split(/\r?\n/).slice(1).map((line) => {
        const [id, , , description] = line.split(";");
        return { id: id!, description: description! };
      });
    const map = maps.find(({ source_key, target_model }) => source_key === "receive" && target_model === "FinancialEntry");
    const entry = entries.find(({ id }) => id === map?.target_id);
    assert.ok(entry);
    const origin = legacyM04RowOrigin("contas", "receive", input.sourceSystem);
    const expected = { origin, effect: "settlement", account: account.id, month: "2020-02", status: "paid", currency: "BRL", cents: "12512" } as const;
    const observed = { ...expected, account: entry.account_id, month: entry.competencia, currency: entry.currency,
      cents: m04ReportDecimalToCents(entry.amount.toFixed(2)).toString() };
    // Prova do armazenamento, com a baixa nominal do lote. A matriz integral é dos ensaios de G.
    const evidence = { inventory, entries: descriptors, source: [], target: [], money: { source: [expected], target: [observed] } };
    const report = await writer.generateM04(tenantId, operator.id, firstBatch.id, evidence);
    const stored = await reconciliation.list(tenantId, firstBatch.id);
    assert.equal(report.status, "blocked");
    assert.equal(report.money.status, "ready");
    assert.deepEqual(stored.map(({ dimension }) => dimension).sort(), ["money", "parity"]);
    assert.ok(stored.every(({ integrity_sha256 }) => integrity_sha256 === report.integritySha256));
    await writer.generateM04(tenantId, replayOperator.id, firstBatch.id, evidence);
    assert.deepEqual(await reconciliation.list(tenantId, firstBatch.id), stored);
  });
  await loadBlocked(replayOperator.id, { ...input, sourceSnapshot: "segundo", transformerVersion: "dois" });
  assert.deepEqual(await snapshot(), before);
  await resolveBlockingFixtureHolds();
  await t.test("T-53/T-54: seguradora e custo somente históricos, sem espera nem efeito financeiro", async () => {
    const archiveRows = {
      ...rows, contas: [],
      atendimento_seguradora: [{ sourceKey: "seguro-historico", row: { at_valor_cliente: "19,50" } }],
      veiculos_custo: [{ sourceKey: "custo-historico", row: {
        vc_id: "88", vc_id_veic: null, vc_valor: "12,00", vc_apagado: "N",
      } }],
    };
    const load = {
      ...input, sourceSnapshot: "seguro-custo-historicos",
      m04Projection: { ...input.m04Projection, rows: archiveRows, reconciliation: true,
        manifest: { ...input.m04Projection.manifest, contas: 0, atendimento_seguradora: 1, veiculos_custo: 1 } },
    } satisfies RunLegacyImportInput;
    const batch = await service.run(actor(operator.id), load);
    assert.equal(batch.state, "done");
    assert.equal(batch.rows_held, 0n);
    const archived = await admin.historicalRecord.findMany({
      where: { ...where, import_batch_id: batch.id,
        source_table: { in: ["m04fin__atendimento_seguradora", "m04fin__veiculos_custo"] } },
      orderBy: { source_table: "asc" },
    });
    assert.equal(archived.length, 2);
    assert.ok(archived.every(({ record_class }) => record_class === "historical"));
    assert.deepEqual(archived.map(({ payload }) => {
      const original = payload as Record<string, string>;
      return original.at_valor_cliente ?? original.vc_valor;
    }), ["19,50", "12,00"]);
    assert.deepEqual(await snapshot(), before, "histórico não modifica títulos, entradas ou lançamentos");
    const counts = await countsBefore();
    await service.run(actor(replayOperator.id), load);
    assert.deepEqual(await countsBefore(), counts, "replay não duplica acervo nem mapas");
    assert.deepEqual(await snapshot(), before);
  });
  await t.test("gateway antigo pago arquiva as duas partes sem recriar caixa", async () => {
    const pair = { patioSourceKey: "gateway-patio", gestorSourceKey: "gateway-gestor" };
    const archiveRows = {
      ...rows, contas: [], conta_corrente: [
        { sourceKey: pair.patioSourceKey, pair, row: { cc_status_cod: "3", cc_valor: "70,00" } },
        { sourceKey: pair.gestorSourceKey, pair, row: { cc_status_cod: "3", cc_valor: "30,00" } },
      ],
    };
    const batch = await service.run(actor(operator.id), {
      ...input, sourceSnapshot: "gateway-antigo-pago",
      m04Projection: {
        ...input.m04Projection, rows: archiveRows, reconciliation: true,
        manifest: { ...input.m04Projection.manifest, contas: 0, conta_corrente: 2 },
      },
    });
    assert.equal(batch.state, "done");
    assert.equal(batch.rows_held, 0n);
    const archived = await admin.historicalRecord.findMany({
      where: { ...where, import_batch_id: batch.id, source_table: "m04fin__conta_corrente" },
    });
    assert.deepEqual(archived.map(({ payload }) => (payload as { cc_valor: string }).cc_valor).sort(), ["30,00", "70,00"]);
    assert.deepEqual(await snapshot(), before);
  });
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
  const competingCorrection = await loadBlocked(replayOperator.id, {
    ...correction, sourceSnapshot: "retificacao-concorrente",
  });
  assert.equal(competingCorrection.rows_held, 1n, "T-62: comprovante concorrente fica retido");
  assert.deepEqual(await admin.legacyImportIssue.findMany({
    where: { ...where, import_batch_id: competingCorrection.id },
    select: { reason: true },
  }), [{ reason: "m04_predecessor_superado" }]);
  await resolveBlockingFixtureHolds();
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
});

test("T-19/T-20/T-21: quatro vistas leem o gravador com precisão, filtros e confirmação de lote", async (t) => {
  const { admin, role, tenantId, where, operator, input, rows, changeRow, actor, loadBlocked } =
    await createMoneyFixture(t);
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
  const published = await loadBlocked(operator.id, {
    ...input, sourceSnapshot: "contrato-quatro-vistas",
    m04Projection: {
      ...input.m04Projection, reconciliation: true, rows: reportRows,
      manifest: { ...input.m04Projection.manifest, contas: 5 },
    },
  });
  const reconciliation = await new PrismaLegacyReconciliationRepository(role.client).list(tenantId, published.id);
  const money = reconciliation.find(({ dimension }) => dimension === "money");
  assert.equal(money?.status, "blocked");
  const data = (money?.result as { data: {
    targetEffects: number; totals: { targetCents: string }[];
    allocation: { unexplained: number; totals: {
      group: string; sourceCents: string; importedCents: string; historicalCents: string; heldCents: string; differenceCents: string;
    }[] };
  } }).data;
  assert.equal(data.targetEffects, 6, "T-65: a leitura independente vê quatro títulos e duas baixas reais");
  assert.equal(data.totals.reduce((total, row) => total + BigInt(row.targetCents), 0n), 380212n);
  assert.equal(data.allocation.unexplained, 0);
  for (const row of data.allocation.totals) {
    assert.equal(BigInt(row.importedCents) + BigInt(row.historicalCents) + BigInt(row.heldCents), BigInt(row.sourceCents), row.group);
    assert.equal(row.differenceCents, "0");
  }
  assert.equal(data.allocation.totals.reduce((total, row) => total + BigInt(row.importedCents), 0n), 380212n);
  assert.equal(data.allocation.totals.find(({ group }) => group === '["contas","ct_valor"]')?.heldCents, "99999999999999");
  const parity = reconciliation.find(({ dimension }) => dimension === "parity");
  assert.deepEqual((parity?.result as { data?: { retentions?: unknown } })?.data?.retentions,
    [{ reason: "valor_invalido", count: 1 }]);
  const fields = (parity?.result as { data?: {
    fields?: readonly { itemId: string; sourceCount: number; targetCount: number; differences: number }[];
  } })?.data?.fields;
  const amountField = fields?.find(({ itemId }) => itemId === "contas.ct_valor");
  assert.deepEqual([amountField?.sourceCount, amountField?.targetCount, amountField?.differences], [5, 5, 1],
    "quatro títulos conferidos no razão; o valor retido aparece como arquivado, sem equivalência operacional");
  const publishedMaps = await admin.legacyRecordMap.findMany({
    where: { ...where, import_batch_id: published.id, target_model: "FinancialTitle" },
    select: { source_key: true, target_id: true },
  });
  assert.equal(publishedMaps.length, 4);

  const repository = new PrismaReportRepository(role.client);
  const reporting = new ReportService(repository);
  const viewer: AuthenticatedActor = { ...actor(operator.id), permissions: ["reports:read", "reports:export"] };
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

test("T-24/T-25 par Pátio/Gestor disputa o claim real e repete entre operadores", async (pairTest) => {
  const { admin, roleUrl, tenantId, where, operator, replayOperator, historicalAuthor, account, customer,
    inputBase, input, rows, actor, prove, countsBefore, snapshot } = await createMoneyFixture(pairTest);
  const pair = { patioSourceKey: "par-patio", gestorSourceKey: "par-gestor" };
  const accountRows = [pair.patioSourceKey, pair.gestorSourceKey].map((sourceKey) => ({
    sourceKey, pair,
    row: {
      cc_nome_pessoa: "Contraparte sintética", cc_emissao: "2020-01-01", cc_vencto: "2020-02-01",
      cc_valor: "125,12", cc_pago: "S", cc_pagto: "2020-02-01",
    },
  }));
  const before = await countsBefore();
  const pairSnapshot = "par-contas-claim";
  const runPair = (client: PrismaClient, userId: string, items: M04SourceRow[], sourceSnapshot = pairSnapshot) =>
    new LegacyImportBatchRunner(new PrismaLegacyImportRepository(client,
      undefined, undefined, undefined, undefined, undefined, prove)).run({
      ...input, sourceSnapshot,
      m04Projection: {
        ...input.m04Projection, rows: { ...rows, contas: [], conta_corrente: items, patio_split: [] },
        manifest: { ...input.m04Projection.manifest, contas: 0, conta_corrente: items.length, patio_split: 0 },
      },
    }, actor(userId));
  assert.ok(roleUrl);
  const applicationA = buildApplicationName("m04-pair-a");
  const applicationB = buildApplicationName("m04-pair-b");
  const clientA = createPrismaClient(withApplicationName(roleUrl, applicationA), { max: 1 });
  const clientB = createPrismaClient(withApplicationName(roleUrl, applicationB), { max: 1 });
  pairTest.after(async () => {
    await Promise.all([clientA.$disconnect(), clientB.$disconnect()]);
  });

  const session = async (client: PrismaClient, applicationName: string) => {
    const [info] = await client.$queryRaw<Array<{
      pid: number; rolsuper: boolean; rolbypassrls: boolean; application_name: string;
    }>>`
      SELECT pg_backend_pid() AS pid, rolsuper, rolbypassrls, current_setting('application_name') AS application_name
      FROM pg_roles WHERE rolname = current_user
    `;
    assert.ok(info);
    assert.equal(info.rolsuper, false);
    assert.equal(info.rolbypassrls, false);
    assert.equal(info.application_name, applicationName);
    return info.pid;
  };
  const [pidA, pidB] = await Promise.all([session(clientA, applicationA), session(clientB, applicationB)]);
  assert.notEqual(pidA, pidB);
  assert.equal(new Set([operator.id, replayOperator.id, LEGACY_M04_PAIR_CLAIM_ACTOR_ID]).size, 3);

  const origin = legacyM04PairOrigin(
    legacyM04RowOrigin("conta_corrente", pair.patioSourceKey, input.sourceSystem),
    legacyM04RowOrigin("conta_corrente", pair.gestorSourceKey, input.sourceSystem),
  );
  const actionId = legacyM04OriginActionId(origin, "obligation");
  const competingMoney = {
    tenantId, actorUserId: replayOperator.id, origin, sourceSnapshot: pairSnapshot,
    transformerVersion: input.transformerVersion, account, party: customer,
    projection: {
      direction: "receivable", cents: 12512n, accountSourceKey: "001", partySourceKey: "cliente",
      issueDate: "2020-01-01", dueDate: "2020-02-01",
    },
    settlement: { cents: 12512n, paidOn: "2020-02-01", historicalAuthorId: historicalAuthor.id, paymentMethod: "pix" },
  } satisfies M04ResolvedMoney;
  const launches = PrismaFinancialTitleLaunchRepository.prototype;
  const claim = launches.claim;
  const findByKey = launches.findByKey;
  let signalClaim!: () => void;
  const claimed = new Promise<void>((resolve) => { signalClaim = resolve; });
  let releaseClaim!: () => void;
  const released = new Promise<void>((resolve) => { releaseClaim = resolve; });
  const claimedIds: Array<string | undefined> = [];
  const reads: Array<{ key: readonly [string, string, string]; id: string | undefined }> = [];
  const claimCalls: Array<Parameters<typeof claim>[0]> = [];
  pairTest.mock.method(launches, "claim", async function (this: PrismaFinancialTitleLaunchRepository, args: Parameters<typeof claim>[0]) {
    claimCalls.push(args);
    const result = await claim.call(this, args);
    claimedIds.push(result?.id);
    if (claimedIds.length === 1 && result) {
      signalClaim();
      await released;
    }
    return result;
  });
  pairTest.mock.method(launches, "findByKey", async function (
    this: PrismaFinancialTitleLaunchRepository, ...key: Parameters<typeof findByKey>
  ) {
    const result = await findByKey.call(this, ...key);
    reads.push({ key, id: result?.id });
    return result;
  });

  // A concessão por organização serializa runners completos. B concorre no executor financeiro real
  // com a mesma chave, e volta pelo runner normal depois do conflito para reler os mapas de A.
  const firstRun = runPair(clientA, operator.id, accountRows);
  const first = captureSettled(firstRun);
  let contender: Promise<Awaited<ReturnType<typeof applyLegacyM04Finance>>> | undefined;
  try {
    await Promise.race([claimed, first.then((outcome) => {
      expectAllFulfilled([outcome], "A antes da barreira");
      assert.fail("A terminou sem reivindicar o lançamento antes do commit");
    })]);
    contender = withTenantRls(clientB, tenantId, async (tx) => {
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      assert.equal(backend?.pid, pidB);
      return applyLegacyM04Finance(createFinancialUowContextForTx(tx, tenantId), competingMoney, undefined);
    }, { isolationLevel: "ReadCommitted", timeout: 15_000 });
    const blocked = await waitForOwnBlockedOrSettled(admin, {
      applicationName: applicationB, loserPid: pidB, blockedBy: pidA,
      queryFragment: "INSERT INTO financial_title_launches", loser: contender,
      label: "T-25: B aguarda o INSERT da chave reivindicada por A", timeoutMs: 8_000,
    });
    assert.match(blocked, /^bloqueado: INSERT INTO financial_title_launches/i);
  } finally {
    releaseClaim();
    await Promise.allSettled(contender ? [firstRun, contender] : [firstRun]);
  }
  assert.ok(contender);
  assert.ok(expectRejected(await captureSettled(contender), "claim concorrente de B") instanceof M04OriginClaimConflict);
  const firstBatch = await firstRun;
  const after = await countsBefore();
  assert.equal(after[0], before[0]! + 1);
  assert.equal(after[1], before[1]! + 1);
  assert.equal(after[3], before[3]! + 1);
  const maps = await admin.legacyRecordMap.findMany({
    where: {
      ...where, source_system: inputBase.sourceSystem, source_table: "m04fin__conta_corrente",
      source_key: { in: [pair.patioSourceKey, pair.gestorSourceKey] },
      target_model: "FinancialTitle",
    },
  });
  assert.deepEqual(maps.map(({ source_key }) => source_key).sort(), [pair.gestorSourceKey, pair.patioSourceKey]);
  assert.equal(maps[0]?.target_id, maps[1]?.target_id);
  assert.ok(maps.every((map) => map.created_by === operator.id && map.import_batch_id === firstBatch.id));
  const entry = await admin.financialEntry.findFirstOrThrow({ where: { ...where, title_id: maps[0]!.target_id } });
  assert.equal(entry.amount.toString(), "125.12");
  assert.equal(entry.account_id, account.id);
  assert.equal(entry.created_by, historicalAuthor.id);
  const title = await admin.financialTitle.findFirstOrThrow({ where: { ...where, id: maps[0]!.target_id } });
  assert.equal(title.created_by, operator.id);
  assert.equal(title.amount.toFixed(2), "125.12");
  assert.equal(title.paid_amount.toFixed(2), "125.12");
  assert.equal(title.status, "paid");
  assert.equal(title.account_id, account.id);
  assert.equal(title.competencia, "2020-01");
  assert.equal(entry.competencia, "2020-02");
  const launch = await admin.financialTitleLaunch.findFirstOrThrow({ where: { ...where, id: title.launch_id! } });
  assert.equal(launch.created_by, LEGACY_M04_PAIR_CLAIM_ACTOR_ID);
  assert.equal(launch.client_action_id, actionId);
  assert.equal(launch.request_fingerprint, claimCalls[0]?.requestFingerprint);
  assert.equal(entry.client_action_id, legacyM04OriginActionId(origin, "settlement"));
  assert.deepEqual(claimedIds, [launch.id, undefined]);
  assert.equal(claimCalls.length, 2);
  assert.deepEqual(claimCalls[0], claimCalls[1], "A e B disputam o mesmo trio e fingerprint");

  const committed = await snapshot();
  const replayBatch = await runPair(clientB, replayOperator.id, [...accountRows].reverse());
  assert.notEqual(replayBatch.id, firstBatch.id);
  assert.equal(firstBatch.created_by, operator.id);
  assert.equal(replayBatch.created_by, replayOperator.id);
  assert.equal(firstBatch.state, "done");
  assert.equal(replayBatch.state, "done");
  assert.equal(m04CheckpointOf(firstBatch.checkpoint)?.applied, 1);
  assert.equal(m04CheckpointOf(replayBatch.checkpoint)?.replayed, 1);
  assert.equal(replayBatch.rows_held, 0n);
  assert.deepEqual(reads, [
    { key: [tenantId, launch.created_by, actionId], id: undefined },
    { key: [tenantId, launch.created_by, actionId], id: undefined },
    { key: [tenantId, launch.created_by, actionId], id: launch.id },
  ]);
  assert.deepEqual(await countsBefore(), after);
  assert.deepEqual(await snapshot(), committed);
  const sameOperatorReplay = await runPair(clientA, operator.id, accountRows);
  assert.equal(m04CheckpointOf(sameOperatorReplay.checkpoint)?.replayed, 1);
  assert.deepEqual(await snapshot(), committed);

  const concurrent = await Promise.allSettled([
    runPair(clientA, operator.id, accountRows, "par-a"),
    runPair(clientB, replayOperator.id, [...accountRows].reverse(), "par-b"),
  ]);
  for (const [index, result] of concurrent.entries()) {
    if (result.status === "rejected") {
      assert.match(String(result.reason), /lease|already_running|in_progress|LegacyImportInProgressError/i);
    }
    const batch = result.status === "fulfilled" ? result.value : index === 0
      ? await runPair(clientA, operator.id, accountRows, "par-a")
      : await runPair(clientB, replayOperator.id, [...accountRows].reverse(), "par-b");
    assert.equal(batch.state, "done");
    assert.equal(m04CheckpointOf(batch.checkpoint)?.replayed, 1);
  }
  assert.ok(concurrent.some(({ status }) => status === "fulfilled"));
  const replayMaps = await admin.legacyRecordMap.findMany({
    where: { ...where, source_system: inputBase.sourceSystem, source_table: "m04fin__conta_corrente",
      source_key: { in: [pair.patioSourceKey, pair.gestorSourceKey] }, target_model: "FinancialTitle" },
    orderBy: { source_key: "asc" },
  });
  assert.deepEqual(replayMaps, [...maps].sort((a, b) => a.source_key.localeCompare(b.source_key)));
  const entries = await admin.financialEntry.findMany({ where: { ...where, title_id: title.id } });
  assert.deepEqual(entries, [entry]);
  assert.deepEqual(await snapshot(), committed);
  assert.deepEqual(await countsBefore(), after);

  // Use the mapped destination to reach the winner's fingerprint check with a divergent request.
  const persistedUnit = () => Promise.all([
    snapshot(),
    admin.financialTitleChange.findMany({ where, orderBy: { id: "asc" } }),
    admin.historicalRecord.findMany({ where, orderBy: { id: "asc" } }),
    admin.legacyRecordMap.findMany({ where, orderBy: { id: "asc" } }),
    admin.historicalLink.findMany({ where, orderBy: { id: "asc" } }),
    admin.legacyImportIssue.findMany({ where, orderBy: { id: "asc" } }),
    admin.legacyImportBatch.findMany({ where, orderBy: { id: "asc" } }),
  ]);
  const beforeDivergence = await persistedUnit();
  const readsBeforeDivergence = reads.length;
  const divergent = await withTenantRls(clientB, tenantId, (tx) => applyLegacyM04Finance(
    createFinancialUowContextForTx(tx, tenantId),
    { ...competingMoney, projection: { ...competingMoney.projection, issueDate: "2020-01-02" } },
    title.id,
    entry.id,
  ));
  assert.deepEqual(reads.slice(readsBeforeDivergence), [
    { key: [tenantId, launch.created_by, actionId], id: launch.id },
  ]);
  assert.deepEqual(divergent, { kind: "hold", motive: "ajuste_sem_predecessor" });
  assert.equal(claimCalls.length, 2);
  assert.deepEqual(await persistedUnit(), beforeDivergence);

  const indexes = await admin.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND indexname IN (
      'financial_title_launches_actor_action_key', 'financial_entries_title_client_action_active_key', 'legacy_record_maps_origin_target_key'
    )
  `;
  assert.deepEqual(Object.fromEntries(indexes.map(({ indexname, indexdef }) =>
    [indexname, indexdef.replace(/\s+/g, " ").trim()])), {
    legacy_record_maps_origin_target_key:
      "CREATE UNIQUE INDEX legacy_record_maps_origin_target_key ON public.legacy_record_maps USING btree (tenant_id, source_system, source_table, source_key, target_model, target_id)",
    financial_title_launches_actor_action_key:
      "CREATE UNIQUE INDEX financial_title_launches_actor_action_key ON public.financial_title_launches USING btree (tenant_id, created_by, client_action_id)",
    financial_entries_title_client_action_active_key:
      "CREATE UNIQUE INDEX financial_entries_title_client_action_active_key ON public.financial_entries USING btree (tenant_id, title_id, client_action_id) WHERE ((client_action_id IS NOT NULL) AND (deleted_at IS NULL))",
  });
});

test("T-25: duas cargas pela entrada completa disputam o mesmo lote", { timeout: 30_000 }, async (t) => {
  const { admin, repository, service, tenantId, where, operator, replayOperator,
    input, rows, row, actor, countsBefore } = await createMoneyFixture(t);
  const before = await countsBefore();
  const fixture = {
    ...input, sourceSnapshot: "carga-simultanea-mesmo-lote",
    m04Projection: {
      ...input.m04Projection, rows: { ...rows, contas: [row("receive", "R", true)], patio_split: [] },
      manifest: { ...input.m04Projection.manifest, contas: 1, patio_split: 0 },
    },
  } satisfies RunLegacyImportInput;
  const project = repository.projectM04Batch.bind(repository);
  let enter!: (batchId: string) => void;
  let release!: () => void;
  const entered = new Promise<string>((resolve) => { enter = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  let firstProjectionPending = true;
  const firstProjection = t.mock.method(repository, "projectM04Batch", async (...args: Parameters<typeof project>) => {
    if (firstProjectionPending) {
      firstProjectionPending = false;
      enter(args[1].importBatchId);
      await released;
    }
    return project(...args);
  });
  const first = service.run(actor(operator.id), fixture);
  let batchId: string;
  try {
    batchId = await Promise.race([entered, first.then(() => {
      throw new Error("A primeira carga terminou antes da barreira de projeção");
    })]);
    await assert.rejects(service.run(actor(replayOperator.id), { ...fixture, existingBatchId: batchId }),
      LegacyImportInProgressError);
    assert.equal(firstProjection.mock.callCount(), 1);
    assert.deepEqual(await countsBefore(), before);
  } finally {
    release();
    await Promise.allSettled([first]);
  }

  const result = await first;
  assert.equal(result.id, batchId);
  assert.equal(result.updated_by, operator.id);
  assert.equal(result.state, "done");
  assert.equal(m04CheckpointOf(result.checkpoint)?.applied, 1);
  assert.equal(await admin.legacyImportBatch.count({ where: { ...where, source_snapshot: fixture.sourceSnapshot } }), 1);
  assert.equal(await admin.legacyImportTenantLease.count({ where: { tenant_id: tenantId } }), 0);
  const after = await countsBefore();
  assert.equal(after[0], before[0]! + 1);
  assert.equal(after[1], before[1]! + 1);
  assert.equal(after[3], before[3]! + 1);
});

test("G1: a carga publica no Postgres todas as baixas de uma origem", async (t) => {
  const { admin, role, repository, service, tenantId, where, operator, input, rows, changeRow, actor } =
    await createMoneyFixture(t);
  const project = repository.projectM04Batch.bind(repository);
  t.mock.method(repository, "projectM04Batch", async (...args: Parameters<typeof project>) => {
    const batch = await project(...args);
    const first = await admin.financialEntry.findFirstOrThrow({ where });
    await admin.financialEntry.create({
      data: {
        ...where, account_id: first.account_id, title_id: first.title_id, yard_id: first.yard_id,
        direction: first.direction, amount: first.amount, currency: first.currency, payment_method: first.payment_method,
        occurred_at: first.occurred_at, competencia: first.competencia, created_by: first.created_by,
        client_action_id: "baixa-extra-sintetica",
      },
    });
    return batch;
  });
  const batch = await service.run(actor(operator.id), {
    ...input, sourceSnapshot: "reconciliacao-duas-baixas",
    m04Projection: {
      ...input.m04Projection, reconciliation: true,
      rows: { ...rows, contas: [changeRow("receive", { ct_valor: "100,00", ct_valorpago: "100,00" }, true)], patio_split: [] },
      manifest: { ...input.m04Projection.manifest, contas: 1, patio_split: 0 },
    },
  });
  const stored = await new PrismaLegacyReconciliationRepository(role.client).list(tenantId, batch.id);
  const report = stored.find(({ dimension }) => dimension === "money");
  assert.equal(report?.status, "blocked");
  const { data } = report?.result as { data: {
    totals: { group: string; sourceCount: number; targetCount: number;
      sourceCents: string; targetCents: string; differenceCents: string }[];
  } };
  const settlement = data.totals.find(({ group }) => JSON.parse(group).at(-1) === "settlement");
  assert.deepEqual(settlement && [
    settlement.sourceCount, settlement.targetCount, settlement.sourceCents, settlement.targetCents, settlement.differenceCents,
  ], [1, 2, "10000", "20000", "10000"]);
});

test("G1: a carga publica baixa líquida zero após estorno pelo serviço do razão", async (t) => {
  const { admin, role, repository, service, tenantId, where, operator, input, rows, changeRow, actor } =
    await createMoneyFixture(t);
  await concederOrganizacao(role.client, tenantId, operator.id);
  const entries = new RlsPrismaFinancialEntryRepository(role.client);
  const periods = new RlsPrismaFinancialPeriodCloseRepository(role.client);
  const accounts = new RlsPrismaAccountReader(role.client);
  const titles = new FinancialTitleService(new RlsPrismaFinancialTitleRepository(role.client), periods,
    async (orgId, accountId) => Boolean(await accounts.findAccount(orgId, accountId)));
  const ledger = new FinancialEntryService(entries, periods, accounts, async () => titles,
    async () => new PrismaFinancialUnitOfWork(role.client),
    async () => new RlsPrismaChequeRepository(role.client),
    { yardAccess: new RlsPrismaFinancialYardAccess(role.client) });
  const project = repository.projectM04Batch.bind(repository);
  t.mock.method(repository, "projectM04Batch", async (...args: Parameters<typeof project>) => {
    const batch = await project(...args);
    const payment = await admin.financialEntry.findFirstOrThrow({ where: { ...where, title_id: { not: null } } });
    assert.ok(payment.title_id);
    const ledgerActor = {
      tenantId, userId: operator.id, roles: ["tenant_admin"],
      permissions: ["financial_entries:reverse", "financial_receivables:read"],
    } as const;
    const counter = await ledger.reverse(ledgerActor, payment.id);
    assert.equal(counter.reversalOf, payment.id);
    assert.equal(counter.titleId, undefined);
    await assert.rejects(ledger.reverse(ledgerActor, counter.id), { reason: "reversal_pair_immutable" });
    const title = await admin.financialTitle.findFirstOrThrow({ where: { ...where, id: payment.title_id } });
    assert.equal(title.status, "open");
    return batch;
  });
  const batch = await service.run(actor(operator.id), {
    ...input, sourceSnapshot: "reconciliacao-baixa-estornada",
    m04Projection: {
      ...input.m04Projection, reconciliation: true,
      rows: { ...rows, contas: [changeRow("receive", { ct_valor: "100,00", ct_valorpago: "100,00" }, true)], patio_split: [] },
      manifest: { ...input.m04Projection.manifest, contas: 1, patio_split: 0 },
    },
  });
  const stored = await new PrismaLegacyReconciliationRepository(role.client).list(tenantId, batch.id);
  const report = stored.find(({ dimension }) => dimension === "money");
  assert.equal(report?.status, "blocked");
  const { data } = report?.result as { data: ReturnType<typeof import("../src/modules/legacy-import/reconciliation.engine.js").reconcileM04Money> };
  const settlement = data.totals.find(({ group }) => JSON.parse(group).at(-1) === "settlement");
  assert.deepEqual(settlement && [
    settlement.sourceCount, settlement.targetCount, settlement.sourceCents, settlement.targetCents, settlement.differenceCents,
  ], [1, 0, "10000", "0", "-10000"]);
});

test("D-DONO-3012: cada conta tem um destino, a paga sem autor entra sem autor e a lista sai no relatório", async (t) => {
  const { admin, role, tenantId, where, operator, replayOperator, input, rows, row, changeRow, loadBlocked, snapshot } = await createMoneyFixture(t);
  const paid = { ct_quitado: "S" };
  const contas = [
    row("open", "R", false), changeRow("sem-autor", { ...paid, ct_baixado_por: null }, true),
    changeRow("apagada", { ct_apagado: "S", ct_valor: "7,01" }), changeRow("apagada-sem-valor", { ct_apagado: "S", ct_valor: null }), changeRow("cancelada", { ...paid, ct_canc: "S", ct_banco: null }, true),
    changeRow("sem-banco-paga", { ...paid, ct_banco: null }, true),
    changeRow("sem-banco-teste", { ct_banco: null, ct_status_nome: "Pagamento Pendente de teste" }),
    changeRow("sem-banco-aberta", { ct_banco: null, ct_valor: "3,33" }),
    changeRow("overpay", { ct_valorpago: "125,13" }, true),
    // Só o banco sabe que falta o cadastro da pessoa: a conta sai da obrigação prevista e entra na lista.
    changeRow("pessoa-ausente", { ct_cliente_forn: "não carregada" }),
  ];
  const load = (userId: string, sourceSnapshot: string) => loadBlocked(userId, { ...input, sourceSnapshot, m04Projection: {
    ...input.m04Projection, reconciliation: true, rows: { ...rows, contas }, manifest: { ...input.m04Projection.manifest, contas: contas.length },
  } });
  const first = await load(operator.id, "destinos");
  const [, titles, entries] = await snapshot();
  assert.deepEqual(titles.map(({ status }) => status).sort(), ["open", "paid"]);
  assert.deepEqual(entries.map(({ amount, created_by, updated_by }) => [amount.toFixed(2), created_by, updated_by]), [["125.12", null, null]]);
  const report = async (batchId: string) => {
    const saved = await new PrismaLegacyReconciliationRepository(role.client).list(tenantId, batchId);
    return (saved.find(({ dimension }) => dimension === "money")?.result as { data: { accounts: unknown; allocation: { unexplained: number } } }).data;
  };
  const { accounts, allocation } = await report(first.id);
  assert.equal(allocation.unexplained, 0);
  assert.deepEqual(accounts, {
    balanced: true,
    totals: {
      source: { count: 10, cents: "88618", withoutValue: 1 }, obligation: { count: 2, cents: "25024", withoutValue: 0 },
      history: { count: 5, cents: "38237", withoutValue: 1 }, review: { count: 3, cents: "25357", withoutValue: 0 },
    },
    review: [
      { sourceKey: "overpay", cents: "12512", motives: ["sobrepagamento"] },
      { sourceKey: "pessoa-ausente", cents: "12512", motives: ["par_incompleto"] },
      { sourceKey: "sem-banco-aberta", cents: "333", motives: ["par_incompleto"] },
    ],
    historyWithoutValue: ["apagada-sem-valor"],
  });
  assert.equal(await admin.legacyImportIssue.count({ where: { ...where, state: "open" } }), 3, "o histórico não deixa pendência");
  const before = await snapshot();
  const second = await load(replayOperator.id, "destinos-de-novo");
  assert.deepEqual(await snapshot(), before, "carregar de novo não duplica nem altera dinheiro");
  assert.deepEqual((await report(second.id)).accounts, accounts);
});

test("B-LEG-M04-08: com a prova do extrator a carga grava o que se comprova, e o lote fecha depois da lista decidida", async (t) => {
  const { admin, role, tenantId, where, operator, input, rows, changeRow, actor, snapshot } = await createMoneyFixture(t);
  const viva = { ct_canc: "N", ct_apagado: "N", ct_quitado: "N", ct_tipdoc: "0" };
  const paga = { ...viva, ct_quitado: "S" };
  const contas = [
    changeRow("aberta", viva), changeRow("paga-pix", { ...paga, ct_tipdoc: "55" }, true),
    changeRow("paga-sem-autor", { ...paga, ct_tipdoc: "51", ct_baixado_por: null }, true),
    changeRow("paga-fatura", { ...paga, ct_tipdoc: "58" }, true), changeRow("paga-sem-forma", paga, true),
    changeRow("banco-zero", { ...viva, ct_banco: "0" }),
  ];
  const bancos = [{ sourceKey: "001", row: { bc_id: "001", bc_apagado: "N" } }];
  const documentTypes = [["51", "Dinheiro"], ["55", "PIX"], ["58", "Fatura"]].map(([dc_id, dc_descricao]) => ({ dc_id, dc_descricao, dc_apagado: "N" }));
  const prover = createLegacyM04SourceProver({ accounts: bancos.map(({ row }) => row), documentTypes });
  const service = new LegacyImportService(new LegacyImportBatchRunner(createPrismaLegacyImportRepositoryWithYards(role.client, undefined, undefined, prover)));
  const load = (sourceSnapshot: string, given = contas, existingBatchId?: string) => service.run(actor(operator.id), {
    ...input, sourceSnapshot, ...(existingBatchId && { existingBatchId }), m04Projection: {
      ...input.m04Projection, reconciliation: true, rows: { ...rows, bancos, contas: given, patio_split: [] },
      manifest: { ...input.m04Projection.manifest, bancos: 1, contas: given.length, patio_split: 0 },
    },
  });
  const batchOf = (source_snapshot: string) => admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot } });
  const accountsOf = async (batchId: string) => {
    const saved = await new PrismaLegacyReconciliationRepository(role.client).list(tenantId, batchId);
    const money = saved.find(({ dimension }) => dimension === "money")?.result as { data: { accounts: {
      balanced: boolean; totals: Record<string, { count: number }>; review: { sourceKey: string; motives: string[] }[];
    } } };
    const { balanced, totals, review } = money.data.accounts;
    return { balanced, obrigacao: totals.obligation!.count, lista: review.map(({ sourceKey, motives }) => [sourceKey, ...motives]) };
  };
  const decideList = async () => {
    const issues = new PrismaLegacyImportIssueRepository(role.client);
    for (const { id } of await admin.legacyImportIssue.findMany({ where: { ...where, state: "open" } })) {
      await issues.resolveIssue(tenantId, id, {
        actorUserId: operator.id, state: "resolved", resolutionNote: "Conferida à mão (sintético).", canReconcilePayouts: false,
      });
    }
  };

  await assert.rejects(load("prova-real"), /legacy_import_blocking_issues_open/);
  const first = await batchOf("prova-real");
  assert.equal(first.state, "failed");
  const lista = [
    ["banco-zero", "conta_bancaria_a_confirmar"], ["paga-fatura", "forma_pagamento_a_confirmar"], ["paga-sem-forma", "forma_pagamento_a_confirmar"],
  ];
  assert.deepEqual(await accountsOf(first.id), { balanced: true, obrigacao: 3, lista });
  const before = await snapshot();
  const [, titles, entries] = before;
  assert.deepEqual(titles.map(({ status }) => status).sort(), ["open", "paid", "paid"]);
  assert.deepEqual(entries.map(({ payment_method, created_by }) => [payment_method, created_by === null]).sort(), [["cash", true], ["pix", false]]);

  await t.test("a lista decidida fecha o mesmo lote, sem criar dinheiro", async () => {
    await decideList();
    const closed = await load("prova-real", contas, first.id);
    assert.deepEqual([closed.id, closed.state], [first.id, "done"]);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await accountsOf(first.id), { balanced: true, obrigacao: 3, lista });
  });
  await t.test("retrato novo com a mesma conta sem conserto abre a espera de novo; a consertada entra uma vez", async () => {
    const consertada = contas.map((conta) => conta.sourceKey === "paga-fatura" ? changeRow("paga-fatura", { ...paga, ct_tipdoc: "55" }, true) : conta);
    await assert.rejects(load("prova-real-2", consertada), /legacy_import_blocking_issues_open/);
    assert.deepEqual(await accountsOf((await batchOf("prova-real-2")).id), { balanced: true, obrigacao: 4, lista: [lista[0], lista[2]] });
    assert.equal((await snapshot())[1].length, 4);
  });
});

test("D-DONO-3012: a quitada a menor entra quitada, o caixa recebe só o pago e a diferença tem origem própria", async (t) => {
  const { admin, role, tenantId, where, operator, historicalAuthor, input, rows, changeRow, actor, snapshot } = await createMoneyFixture(t);
  const paga = { ct_canc: "N", ct_apagado: "N", ct_quitado: "S", ct_tipdoc: "55", ct_valorpago: "100,00" };
  const contas = [
    changeRow("a-menor", paga, true), changeRow("a-menor-sem-autor", { ...paga, ct_baixado_por: null }, true),
    changeRow("inteira", { ...paga, ct_valorpago: "125,12" }, true), changeRow("aberta-em-parte", { ...paga, ct_quitado: "N" }, true),
    changeRow("a-menor-sem-forma", { ...paga, ct_tipdoc: "58" }, true), changeRow("a-menor-sem-banco", { ...paga, ct_banco: "0" }, true),
  ];
  const bancos = [{ sourceKey: "001", row: { bc_id: "001", bc_apagado: "N" } }];
  const prover = createLegacyM04SourceProver({ accounts: bancos.map(({ row }) => row), documentTypes: [["55", "PIX"], ["58", "Fatura"]]
    .map(([dc_id, dc_descricao]) => ({ dc_id, dc_descricao, dc_apagado: "N" })) });
  const service = new LegacyImportService(new LegacyImportBatchRunner(createPrismaLegacyImportRepositoryWithYards(role.client, undefined, undefined, prover)));
  const load = (sourceSnapshot: string) => service.run(actor(operator.id), { ...input, sourceSnapshot, m04Projection: {
    ...input.m04Projection, reconciliation: true, rows: { ...rows, bancos, contas, patio_split: [] },
    manifest: { ...input.m04Projection.manifest, bancos: 1, contas: contas.length, patio_split: 0 },
  } });
  const differences = () => admin.financialTitleAbatement.findMany({ where, orderBy: { id: "asc" } });
  await assert.rejects(load("a-menor-1"), /legacy_import_blocking_issues_open/);
  const accounts = (await new PrismaLegacyReconciliationRepository(role.client).list(tenantId,
    (await admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot: "a-menor-1" } })).id))
    .find(({ dimension }) => dimension === "money")?.result as { data: { accounts: { balanced: boolean; review: { sourceKey: string; motives: string[] }[] } } };
  assert.deepEqual([accounts.data.accounts.balanced, accounts.data.accounts.review.map(({ sourceKey, motives }) => [sourceKey, ...motives])], [true, [
    ["a-menor-sem-banco", "conta_bancaria_a_confirmar"], ["a-menor-sem-forma", "forma_pagamento_a_confirmar"],
  ]]);
  const [, titles, entries] = await snapshot();
  assert.deepEqual(titles.map((title) => [title.status, title.paid_amount.toFixed(2), title.abatement_amount.toFixed(2)]).sort(), [
    ["paid", "100.00", "25.12"], ["paid", "100.00", "25.12"], ["paid", "125.12", "0.00"], ["partially_paid", "100.00", "0.00"],
  ]);
  assert.equal(entries.reduce((sum, entry) => sum + Math.round(Number(entry.amount) * 100), 0), 42512, "caixa = pago");
  const recorded = await differences();
  assert.deepEqual(recorded.map((row) => [row.origin, row.amount.toFixed(2), row.reason, row.created_by]).sort(), [
    ["legacy", "25.12", "Diferença do sistema antigo", historicalAuthor.id], ["legacy", "25.12", "Diferença do sistema antigo", null],
  ].sort());

  await t.test("a recarga não duplica título, caixa nem diferença", async () => {
    const before = await snapshot();
    await assert.rejects(load("a-menor-2"), /legacy_import_blocking_issues_open/);
    assert.deepEqual([await snapshot(), await differences()], [before, recorded]);
  });

  await t.test("as leituras separam a diferença do abatimento, e o estorno não a reabre", async () => {
    const titlesRepository = new RlsPrismaFinancialTitleRepository(role.client);
    for (const search of [undefined, "Cliente"]) {
      const page = await titlesRepository.list({ tenantId, includeDeleted: false, limit: 50, offset: 0, ...(search && { search }) });
      assert.deepEqual(toFinancialTitleListDto(page).items.map((title) => [title.abatementAmount, title.legacyDifferenceAmount ?? 0, title.openBalanceCents]).sort(), [
        [0, 0, 0], [0, 0, 2512], [0, 25.12, 0], [0, 25.12, 0],
      ]);
    }
    const settlements = await new RlsPrismaFinancialSettlementRepository(role.client).list({ tenantId, view: "received", limit: 50, offset: 0 });
    assert.deepEqual(settlements.items.map((item) => [item.abatementCents, item.legacyDifference ?? false, item.authorMissing ?? false]).sort(), [
      [0, false, false], [0, false, false], [2512, true, false], [2512, true, true],
    ]);
    const uow = new PrismaFinancialUnitOfWork(role.client);
    // Repetir a situação devolve o título com a diferença separada, igual à consulta por id.
    await admin.userAccessScope.create({ data: { ...where, user_id: operator.id, scope_type: "ORGANIZATION", created_by: operator.id, updated_by: operator.id } });
    const accountReader = new RlsPrismaAccountReader(role.client);
    const titleService = new FinancialTitleService(titlesRepository, new RlsPrismaFinancialPeriodCloseRepository(role.client),
      async (orgId, accountId) => Boolean(await accountReader.findAccount(orgId, accountId)), async () => uow);
    const titleActor = { tenantId, userId: operator.id, roles: ["finance"], permissions: ["financial_receivables:read", "financial_receivables:update", "financial_payables:read", "financial_payables:update"] };
    for (const { title_id } of recorded) {
      const answer = toFinancialTitleDto(await titleService.changeStatus(titleActor as never, title_id, { status: "paid" }));
      const read = toFinancialTitleDto(await titleService.get(titleActor as never, title_id));
      for (const title of [answer, read]) assert.deepEqual([title.abatementAmount, "legacyDifferenceAmount" in title && title.legacyDifferenceAmount], [0, 25.12]);
    }
    for (const { settlement_entry_id } of recorded) {
      await assert.rejects(uow.run(tenantId, (ctx) => reverseEntryInUnit(ctx, {
        tenantId, userId: operator.id, entryId: settlement_entry_id, occurredAt: new Date("2026-12-30T12:00:00Z"), competencia: "2026-12",
      })), { reason: "legacy_difference_immutable" });
    }
    assert.equal((await admin.financialEntry.count({ where: { ...where, reversal_of: { not: null } } })), 0);
  });

  await t.test("o banco recusa autor vazio na origem normal, origem desconhecida e desfazer com a origem do sistema antigo", async () => {
    const [row] = recorded;
    const [free] = entries.filter(({ id }) => !recorded.some(({ settlement_entry_id }) => settlement_entry_id === id));
    const data = { ...where, title_id: free!.title_id!, settlement_entry_id: free!.id, amount: 1, reason: "Teste sintético" };
    await assert.rejects(admin.financialTitleAbatement.create({ data }), /financial_title_abatements_author_check/);
    await assert.rejects(admin.financialTitleAbatement.create({ data: { ...data, origin: "outra", created_by: operator.id } }), /origin_check/);
    await assert.rejects(admin.financialTitleAbatement.create({ data: { ...data, origin: "legacy", reverses_abatement_id: row!.id } }), /origin_check/);
    assert.equal((await differences()).length, 2);
  });
});

test("ficha de complemento: a conta bancária e a pessoa nascem antes do dinheiro, e repetir a carga não duplica", async (t) => {
  const { admin, role, where, operator, input, rows, actor, snapshot } = await createMoneyFixture(t);
  const conta = (ct_id: string, change: Record<string, string | null> = {}): M04SourceRow => ({ sourceKey: ct_id, row: {
    ct_id, ct_empresa: "1", ct_banco: "7", ct_cliente_forn: "81", ct_receber_pagar: "R", ct_valor: "125,12", ct_emissao: "2020-01-01", ct_vencto: "2020-02-01",
    ct_quitado: "S", ct_pagto: "2020-02-01", ct_valorpago: "125,12", ct_canc: "N", ct_apagado: "N", ct_tipdoc: "55", ...change,
  } });
  const contas = [conta("1"), conta("2", { ct_receber_pagar: "P", ct_cliente_forn: "82" }), conta("3", { ct_banco: "8" })];
  const bancos = ["7", "8"].map((bc_id) => ({ sourceKey: bc_id, row: { bc_id, bc_empresa: "1", bc_apagado: "N", bc_descricao: `Conta sintética ${bc_id}` } }));
  const pessoas = ["81", "82"].map((pe_id) => ({ sourceKey: pe_id, row: {
    pe_id, pe_empresa: "1", pe_razao: `Pessoa sintética ${pe_id}`, pe_ativo: "", pe_apagado: "N", pe_email: `p${pe_id}@example.invalid`,
  } }));
  const load = (sourceSnapshot: string, sheet?: unknown, change: object = {}) => loadLegacyFinance(role.client, actor(operator.id), {
    ...input, sourceSnapshot, ...change, m04Projection: {
      ...input.m04Projection, rows: { ...rows, bancos, pessoas, contas, patio_split: [] },
      manifest: { ...input.m04Projection.manifest, bancos: 2, pessoas: 2, contas: 3, patio_split: 0 },
    },
  }, { sourceSnapshot, rows: [{ dc_id: "55", dc_descricao: "PIX", dc_apagado: "N" }] }, {
    partyRoles: { sourceSnapshot, rows: [{ pe_id: "81", pe_cliente: "S", pe_fornecedor: "N" }, { pe_id: "82", pe_cliente: "N", pe_fornecedor: "S" }] },
    yards: { sourceSnapshot, rows: [["5", "1", "N"], ["6", "2", "N"], ["9", "2", "N"]].map(([pa_id, pa_empresa, pa_apagado]) => ({ pa_id, pa_empresa, pa_apagado })) },
    ...(sheet !== undefined && { sheet: { version: 1, sourceSnapshot, ...(sheet as object) } }),
  });
  const yard = await admin.yard.create({ data: { ...where, branch_id: await insertFilialSql(admin, input.tenantId), name: "Pátio sintético", address: "Endereço sintético" } });
  const links = () => admin.supplierAccessScope.findMany({ where, orderBy: { id: "asc" } });
  const mapYard = () => admin.legacyImportBatch.findFirstOrThrow({ where }).then(({ id }) => admin.legacyRecordMap.create({ data: {
    ...where, source_system: input.sourceSystem, source_table: "patios", source_key: "5", source_key_normalized: "5",
    target_model: "Yard", target_id: yard.id, relation_type: "1:1", import_batch_id: id,
  } }));
  const registries = () => Promise.all([
    admin.financialAccount.findMany({ where: { ...where, name: { contains: "sintética" } }, orderBy: { id: "asc" } }),
    admin.customer.findMany({ where, orderBy: { id: "asc" } }), admin.supplier.findMany({ where, orderBy: { id: "asc" } }),
  ]);
  const empty = await snapshot();
  const none = await registries();
  await assert.rejects(load("sem-ficha"), /legacy_import_blocking_issues_open/);
  assert.deepEqual(await snapshot(), empty, "sem a ficha nenhum dinheiro entra");
  assert.deepEqual(await registries(), none, "e nenhum cadastro nasce pela metade");

  const sheet = {
    accounts: [{ legacyKey: "7", fill: { kind: "bank", bankName: "Banco Sintético", agency: "0001", accountNumber: "12345-6" } }],
    people: [{ legacyKey: "81", fill: { document: "529.982.247-25" } }, { legacyKey: "82", fill: { document: "11.222.333/0001-81" } }],
  };
  await assert.rejects(load("sem-patio", sheet), /legacy_import_blocking_issues_open/);
  assert.deepEqual([(await registries())[2], await links()], [none[2], []], "o pátio provado ainda não existe no sistema: o fornecedor espera");
  assert.equal((await snapshot())[1].length, 1, "e a conta dele também");
  await mapYard();
  await assert.rejects(load("com-ficha", sheet), /legacy_import_blocking_issues_open/, "a conta do banco 8, sem ficha, segue na lista");
  const [, titles, entries] = await snapshot();
  assert.deepEqual(titles.map(({ status, amount }) => [status, amount.toString()]), [["paid", "125.12"], ["paid", "125.12"]]);
  const [accounts, customers, suppliers] = await registries();
  const created = accounts.find(({ bank_name }) => bank_name === "Banco Sintético");
  assert.deepEqual([created?.kind, created?.agency, created?.account_number], ["bank", "0001", "12345-6"]);
  assert.deepEqual(entries.map(({ account_id }) => account_id), [created?.id, created?.id]);
  assert.deepEqual([customers.length - none[1].length, suppliers.length - none[2].length], [1, 1]);
  const linked = await links();
  const newborn = suppliers.find(({ id }) => !none[2].some((old) => old.id === id));
  assert.deepEqual(linked.map(({ supplier_id, scope_type, yard_id, is_active, created_by }) => [supplier_id, scope_type, yard_id, is_active, created_by]),
    [[newborn?.id, "YARD", yard.id, true, operator.id]], "o fornecedor nasce com o pátio das contas dele");
  assert.equal(await admin.auditLog.count({ where: { ...where, action: "supplier.access_scopes_reconciled", entity_id: newborn!.id } }), 1);

  const before = await snapshot();
  await assert.rejects(load("com-ficha-2", sheet), /legacy_import_blocking_issues_open/);
  assert.deepEqual((await snapshot()).slice(0, 3), before.slice(0, 3), "a recarga não cria dinheiro");
  assert.deepEqual(await registries(), [accounts, customers, suppliers], "nem cadastro");
  assert.deepEqual(await links(), linked, "nem vínculo");
});

test("documento ilegível corrigido na ficha: a pessoa nasce com o novo, e o antigo fica como procedência só no de-para da carga", async (t) => {
  const { admin, role, where, operator, input, rows, actor, snapshot } = await createMoneyFixture(t);
  const antigo = "529.982.247-2X";
  const contas = [{ sourceKey: "1", row: {
    ct_id: "1", ct_empresa: "1", ct_banco: "7", ct_cliente_forn: "81", ct_receber_pagar: "R", ct_valor: "125,12", ct_emissao: "2020-01-01", ct_vencto: "2020-02-01",
    ct_quitado: "N", ct_canc: "N", ct_apagado: "N", ct_tipdoc: "55",
  } }];
  const bancos = [{ sourceKey: "7", row: { bc_id: "7", bc_empresa: "1", bc_apagado: "N", bc_descricao: "Caixa sintético" } }];
  const pessoas = [{ sourceKey: "81", row: { pe_id: "81", pe_empresa: "1", pe_razao: "Cliente corrigido", pe_ativo: "", pe_apagado: "N", pe_cpfcnpj: antigo, pe_email: "p81@example.invalid" } }];
  const load = (sourceSnapshot: string, fill: object) => loadLegacyFinance(role.client, actor(operator.id), {
    ...input, sourceSnapshot, m04Projection: {
      ...input.m04Projection, rows: { ...rows, bancos, pessoas, contas, patio_split: [] },
      manifest: { ...input.m04Projection.manifest, bancos: 1, pessoas: 1, contas: 1, patio_split: 0 },
    },
  }, { sourceSnapshot, rows: [{ dc_id: "55", dc_descricao: "PIX", dc_apagado: "N" }] }, {
    partyRoles: { sourceSnapshot, rows: [{ pe_id: "81", pe_cliente: "S", pe_fornecedor: "N" }] }, yards: { sourceSnapshot, rows: [] },
    sheet: { version: 1, sourceSnapshot, people: [{ legacyKey: "81", fill }], accounts: [{ legacyKey: "7", fill: { kind: "cash" } }] },
  });
  const pessoasNovas = () => admin.customer.findMany({ where: { ...where, name: "Cliente corrigido" } });
  const procedencia = () => admin.legacyRecordMap.findMany({ where: { ...where, source_table: "pessoas.pe_cpfcnpj" } });
  const document = "529.982.247-25";
  await assert.rejects(load("sem-confirmar", { document }), /legacy_import_blocking_issues_open/);
  assert.deepEqual([await pessoasNovas(), await procedencia()], [[], []], "sem confirmação nada se troca");
  await assert.rejects(load("confirmada", { document, confirmDocumentChange: "sim" }), /legacy_import_blocking_issues_open/, "a pendência anterior espera a decisão");
  const [nova, ...outras] = await pessoasNovas();
  assert.deepEqual([nova?.document, outras.length, (await snapshot())[1].length], ["52998224725", 0, 1]);
  const guardada = await procedencia();
  assert.deepEqual(guardada.map(({ source_key, target_model, target_id, relation_type, created_by }) => [source_key, target_model, target_id, relation_type, created_by]),
    [[antigo, "Customer", nova!.id, "1:1", operator.id]]);
  await assert.rejects(load("confirmada-2", { document, confirmDocumentChange: "sim" }), /legacy_import_blocking_issues_open/);
  assert.deepEqual([await pessoasNovas(), await procedencia(), (await snapshot())[1].length], [[nova], guardada, 1], "a recarga não duplica");
  const espalhado = JSON.stringify([await admin.historicalRecord.findMany({ where }), await admin.legacyImportIssue.findMany({ where }), await admin.auditLog.findMany({ where }), nova]);
  assert.equal(espalhado.includes(antigo), false, "o valor antigo não vai a acervo, lista, auditoria nem cadastro");
});

test("fornecedor sem pátio provado nasce na filial do de-para aprovado; sem de-para espera, e repetir não duplica", async (t) => {
  const { admin, role, where, operator, input, rows, actor, snapshot } = await createMoneyFixture(t);
  const centro = await insertFilialSql(admin, input.tenantId);
  const norte = await insertFilialSql(admin, input.tenantId);
  const parada = await insertFilialSql(admin, input.tenantId, { status: "inactive" });
  const outra = await admin.tenant.create({ data: { name: "Outra organização sintética", slug: "m04-f-" + randomUUID() } });
  const alheia = await insertFilialSql(admin, outra.id);
  const conta = (ct_id: string, ct_empresa: string) => ({ sourceKey: ct_id, row: {
    ct_id, ct_empresa, ct_banco: "7", ct_cliente_forn: "82", ct_receber_pagar: "P", ct_valor: "125,12", ct_emissao: "2020-01-01", ct_vencto: "2020-02-01",
    ct_quitado: "N", ct_canc: "N", ct_apagado: "N", ct_tipdoc: "55",
  } });
  const bancos = [{ sourceKey: "7", row: { bc_id: "7", bc_empresa: "1", bc_apagado: "N", bc_descricao: "Caixa sintético" } }];
  const pessoas = [{ sourceKey: "82", row: { pe_id: "82", pe_empresa: "1", pe_razao: "Fornecedor da filial", pe_ativo: "", pe_apagado: "N",
    pe_cpfcnpj: "11.222.333/0001-81", pe_email: "p82@example.invalid" } }];
  const load = (sourceSnapshot: string, change: object = {}) => loadLegacyFinance(role.client, actor(operator.id), {
    ...input, sourceSnapshot, ...change, m04Projection: {
      ...input.m04Projection, rows: { ...rows, bancos, pessoas, contas: [conta("1", "1"), conta("2", "2")], patio_split: [] },
      manifest: { ...input.m04Projection.manifest, bancos: 1, pessoas: 1, contas: 2, patio_split: 0 },
    },
  }, { sourceSnapshot, rows: [{ dc_id: "55", dc_descricao: "PIX", dc_apagado: "N" }] }, {
    partyRoles: { sourceSnapshot, rows: [{ pe_id: "82", pe_cliente: "N", pe_fornecedor: "S" }] }, yards: { sourceSnapshot, rows: [] },
    sheet: { version: 1, sourceSnapshot, people: [], accounts: [{ legacyKey: "7", fill: { kind: "cash" } }] },
  });
  const mapa = (um: string, dois: string) => ({ sourceOrganizationMapVersion: "v1", sourceOrganizationMap: { 1: um, 2: dois } });
  const state = async () => [await admin.supplier.count({ where: { ...where, name: "Fornecedor da filial" } }), await admin.supplierAccessScope.count({ where }), (await snapshot())[1].length];
  const vazio = await state();
  await assert.rejects(load("sem-mapa"), /legacy_import_blocking_issues_open/);
  for (const [destino, motivo] of [[alheia, /branch_outside_tenant/], [parada, /branch_inactive/]] as const) await assert.rejects(load("filial-ruim", mapa(destino, destino)), motivo);
  await assert.rejects(load("duas-filiais", mapa(centro, norte)), /branch_map_multiple_targets/, "a organização carrega o sistema antigo numa filial só");
  assert.deepEqual(await state(), vazio, "sem de-para bom nada nasce");

  // A pendência da carga sem de-para segue aberta até ser decidida na lista: o lote não fecha, mas o que se comprova entra.
  await assert.rejects(load("com-mapa", mapa(centro, centro)), /legacy_import_blocking_issues_open/);
  assert.deepEqual(await state(), [vazio[0]! + 1, vazio[1]! + 1, vazio[2]! + 2], "duas empresas da mesma filial dão um vínculo, e as duas contas entram");
  const links = await admin.supplierAccessScope.findMany({ where });
  assert.deepEqual(links.map(({ scope_type, branch_id, yard_id, is_active, created_by }) => [scope_type, branch_id, yard_id, is_active, created_by]), [["BRANCH", centro, null, true, operator.id]]);
  const audits = await admin.auditLog.findMany({ where: { ...where, action: "supplier.access_scopes_reconciled", entity_id: links[0]!.supplier_id } });
  assert.deepEqual(audits.map(({ metadata }) => metadata), [{ activated: 1, deactivated: 0 }]);
  await assert.rejects(load("com-mapa-2", mapa(centro, centro)), /legacy_import_blocking_issues_open/);
  assert.deepEqual(await admin.supplierAccessScope.findMany({ where }), links, "a recarga não cria vínculo");
  assert.equal((await state())[2], vazio[2]! + 2, "nem dinheiro");
  await assert.rejects(load("outra-filial", mapa(norte, norte)), /branch_binding_mismatch/, "a primeira carga fixou a filial da organização");
});
