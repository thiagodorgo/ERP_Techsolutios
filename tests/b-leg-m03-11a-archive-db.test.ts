import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createLegacyArchiveService, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { parseLegacyArchiveListInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { createPrismaM08PeopleTarget } from "../src/modules/legacy-import/importers/m08-prisma.target.js";
import { canonicalJson } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { M03ArchiveSource } from "../src/modules/legacy-import/importers/m03.import.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES, type M03SourceTable } from "../src/modules/legacy-import/importers/m03.js";

const url = process.env.DATABASE_URL;
const client = url ? createPrismaClient(url) : undefined;
const tenants: string[] = [];
let role: Promise<EphemeralRole> | undefined;
const appRole = () => role ??= createEphemeralRole(client!, url!);

after(async () => {
  if (!client) return;
  try {
    for (const tenantId of tenants) {
      const where = { tenant_id: tenantId };
      await client.historicalLink.deleteMany({ where });
      await client.legacyRecordMap.deleteMany({ where });
      await client.legacyImportIssue.deleteMany({ where });
      await client.historicalRecord.deleteMany({ where });
      await client.legacyImportBatch.deleteMany({ where });
      await client.yard.deleteMany({ where });
      await client.branch.deleteMany({ where });
      await client.user.deleteMany({ where });
      await client.tenant.delete({ where: { id: tenantId } });
    }
  } finally {
    try { if (role) await (await role).drop(); } finally { await client.$disconnect(); }
  }
});

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const [table, column, description, usage] = line.split(";");
    return { itemId: table + "." + column, description, usage };
  });
const columns = compileLegacyColumnPlan(readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  }));
const tables = [...new Set(columns.map((column) => column.table))].map((name) => ({
  name, keyColumns: [], rows: [],
}));

function row(table: M03SourceTable, values: Record<string, unknown>) {
  return { ...Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith(table + "."))
    .map(({ itemId }) => [itemId.split(".")[1], null])), ...values };
}

async function setup(rows: M03ArchiveSource["rows"]) {
  const suffix = randomUUID();
  const tenant = await client!.tenant.create({ data: { name: "Acervo sintético M03", slug: "m03-f11a-" + suffix } });
  tenants.push(tenant.id);
  const repository = new PrismaLegacyImportRepository((await appRole()).client);
  const runner = new LegacyImportBatchRunner(repository);
  const input: RunLegacyImportInput = {
    tenantId: tenant.id, sourceSystem: "patio_legacy", sourceSnapshot: suffix,
    extractorVersion: "extractor-test", transformerVersion: "transformer-test", dictionaryVersion: "dic-test", scope: "archive",
    columns, tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
    m03Projection: { inventory, rows, manifest: m03Manifest(rows) },
  };
  return { runner, input, repository, tenantId: tenant.id };
}

test("M03 archive replay preserves one historical row and one source map", { skip: !url }, async () => {
  const h = await setup({ itens_planilha: [row("itens_planilha", { it_id: "1", it_descricao: "Diária sintética" })] });
  const batch = await h.runner.run(h.input);
  const replay = await h.runner.run({ ...h.input, existingBatchId: batch.id });
  assert.equal(replay.rows_read, 1n);
  assert.equal(replay.rows_written, 1n);
  assert.equal(await client!.historicalRecord.count({ where: { tenant_id: h.tenantId, source_table: "itens_planilha" } }), 1);
  assert.equal(await client!.legacyRecordMap.count({ where: { tenant_id: h.tenantId, source_table: "itens_planilha", source_key: "1" } }), 1);
});

test("M03 removes card security codes and retains only masked card numbers across import outputs", { skip: !url }, async () => {
  const pan = ["4111", "1111", "1111", "1111"].join("");
  const h = await setup({ conta_corrente: [row("conta_corrente", {
    cc_id: "2", cc_status_nome: "Pendente", cc_json: JSON.stringify({ card: { number: pan, cvv: 473 } }),
    cc_cart_token: "synthetic-token",
  })] });
  await h.runner.run(h.input);
  const stored = await client!.historicalRecord.findFirstOrThrow({ where: { tenant_id: h.tenantId, source_table: "conta_corrente" } });
  const payload = stored.payload as Record<string, unknown>;
  assert.equal(payload.card_last4 === "************1111", true, "card_last4 precisa conter somente a máscara esperada");
  for (const key of ["cc_json", "cc_cart_num", "cc_cart_token"]) assert.equal(Object.hasOwn(payload, key), false);
  assert.equal(JSON.stringify(payload).includes(pan), false);
  assert.equal(JSON.stringify(payload).includes("473"), false);
  assert.equal(JSON.stringify(payload).includes("synthetic-token"), false);
});

test("M03 holds two malformed amounts and imports the valid row", { skip: !url }, async () => {
  const h = await setup({ conta_corrente: [
    row("conta_corrente", { cc_id: "1", cc_saldo: "1.234,56" }),
    row("conta_corrente", { cc_id: "2", cc_saldo: "1.234" }),
    row("conta_corrente", { cc_id: "3", cc_saldo: JSON.parse("9007199254740993") }),
    row("conta_corrente", { cc_id: "4", cc_saldo: 1234.56 }),
    row("conta_corrente", { cc_id: "5", cc_saldo: "1234.56" }),
  ] });
  await assert.rejects(h.runner.run(h.input), /legacy_import_blocking_issues_open/);
  const scope = { tenant_id: h.tenantId, source_table: "conta_corrente" };
  const issues = await client!.legacyImportIssue.findMany({ where: { ...scope, issue_code: "MONEY_UNEXPLAINED" } });
  assert.equal(new Set(issues.map(({ source_key_ref }) => source_key_ref)).size, 4);
  const records = await client!.historicalRecord.findMany({ where: scope, orderBy: { source_key: "asc" } });
  assert.equal(records.length, 5);
  assert.equal((records[4]!.payload as Record<string, unknown>).cc_saldo, "123456");
  const batch = await client!.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: h.tenantId } });
  assert.equal(batch.rows_read, 5n);
  assert.equal(batch.rows_written, 1n);
  assert.equal(batch.rows_held, 4n);
  await assert.rejects(h.runner.run({ ...h.input, existingBatchId: batch.id }), /legacy_import_blocking_issues_open/);
  assert.equal(await client!.historicalRecord.count({ where: scope }), 5);
});

test("M03 holds a safe value from a formerly empty field and continues the batch", { skip: !url }, async () => {
  const h = await setup({ conta_corrente: [
    row("conta_corrente", { cc_id: "1", cc_pix_id: "referencia-sintetica", cc_cart_token: "token-sintetico" }),
    row("conta_corrente", { cc_id: "2", cc_saldo: "12.50" }),
  ] });
  await assert.rejects(h.runner.run(h.input), /legacy_import_blocking_issues_open/);
  const batch = await client!.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: h.tenantId } });
  await assert.rejects(h.runner.run({ ...h.input, existingBatchId: batch.id }), /legacy_import_blocking_issues_open/);
  const records = await client!.historicalRecord.findMany({ where: { tenant_id: h.tenantId }, orderBy: { source_key: "asc" } });
  assert.equal(records.length, 2);
  assert.equal((records[0]!.payload as Record<string, unknown>).cc_pix_id, "referencia-sintetica");
  assert.equal(JSON.stringify(records[0]!.payload).includes("token-sintetico"), false);
  assert.equal(batch.rows_held, 1n);
});

test("M03 archive route error rolls back archive map issue and checkpoint", { skip: !url }, async () => {
  const h = await setup({ conta_corrente: [
    row("conta_corrente", { cc_id: "1", cc_cart_token: "synthetic-token" }),
    row("conta_corrente", { cc_id: "2" }),
  ] });
  const commit = h.repository.projectM03Archive.bind(h.repository);
  h.repository.projectM03Archive = (tenantId, input, lease) => commit(tenantId, {
    ...input,
    page: input.page.map((entry, i) => i === 0 ? entry : ({
      ...entry,
      issues: [{
        sourceTable: "conta_corrente", sourceKeyRef: "a".repeat(64), issueCode: "CREDENTIAL_REMOVED",
        severity: "invalid-control" as "review", reason: "Sentinela sintética de rollback",
      }],
    })),
  }, lease);
  const service = new LegacyImportService(h.runner);
  await assert.rejects(service.run({
    ...financialActor(h.tenantId), roles: ["platform_admin"], permissions: ["platform:legacy-import:run"],
  }, h.input), /legacy_import_issues_severity_check|23514|check constraint/i);
  const where = { tenant_id: h.tenantId };
  assert.equal(await client!.historicalRecord.count({ where }), 0);
  assert.equal(await client!.legacyRecordMap.count({ where }), 0);
  assert.equal(await client!.legacyImportIssue.count({ where }), 0);
  const batch = await client!.legacyImportBatch.findFirstOrThrow({ where });
  assert.equal("m03" in (batch.checkpoint as Record<string, unknown>), false);
  assert.equal(batch.rows_read, 0n);
});

function m03Manifest(rows: M03ArchiveSource["rows"]): M03ArchiveSource["manifest"] {
  return Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [table, rows[table]?.length ?? 0])) as M03ArchiveSource["manifest"];
}

function financialActor(tenantId: string): AuthenticatedActor {
  return {
    tenantId, userId: randomUUID(), roles: ["finance"],
    permissions: ["legacy_archive:read", "legacy_archive:read_financial"], explicitPermissions: true,
  };
}

async function insertYardMapping(h: Awaited<ReturnType<typeof setup>>, sourceKey: string) {
  const branch = await client!.branch.create({
    data: { tenant_id: h.tenantId, name: "Filial sintética", code: randomUUID(), kind: "FILIAL" },
  });
  const yard = await client!.yard.create({
    data: { tenant_id: h.tenantId, branch_id: branch.id, name: "Pátio sintético", address: "Endereço sintético" },
  });
  const mappingBatch = await h.repository.createBatch(h.tenantId, h.input);
  await h.repository.putRecordMap(h.tenantId, {
    sourceSystem: h.input.sourceSystem, sourceTable: "patios", sourceKey,
    importBatchId: mappingBatch.id, targetModel: "Yard", targetId: yard.id, relationType: "1:1",
  });
  return yard.id;
}

test("M03 archive runs as NOSUPERUSER NOBYPASSRLS and isolates tenants", { skip: !url }, async () => {
  const a = await setup({ itens_planilha: [row("itens_planilha", { it_id: "8", it_descricao: "Origem sintética A" })] });
  const b = await setup({ itens_planilha: [row("itens_planilha", { it_id: "8", it_descricao: "Origem sintética B" })] });
  const effectiveClient = (await appRole()).client;
  const [roleAttributes] = await effectiveClient.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(roleAttributes, { rolsuper: false, rolbypassrls: false });
  await a.runner.run(a.input);
  await b.runner.run(b.input);
  const repository = new PrismaLegacyArchiveReadRepository(effectiveClient);
  const filters = { screen: "yard", sourceTable: "itens_planilha", limit: 10 } as const;
  const scope = { organizationWide: true, branchIds: [] };
  const pageA = await repository.list(a.tenantId, filters, scope);
  const pageB = await repository.list(b.tenantId, filters, scope);
  assert.equal(pageA.total, 1);
  assert.equal(pageB.total, 1);
  assert.notEqual(pageA.records[0]!.id, pageB.records[0]!.id);
  const production = await createLegacyArchiveService(effectiveClient);
  await assert.rejects(production.get(financialActor(b.tenantId), pageA.records[0]!.id, filters), { statusCode: 404 });
});

test("financial archive remains readable without secret fields or external effects", { skip: !url }, async () => {
  const h = await setup({ plataforma: [row("plataforma", { pl_id: "6", pl_nome: "Legado sintético", pl_secretkey: "key-synthetic" })] });
  await h.runner.run(h.input);
  const repository = new PrismaLegacyArchiveReadRepository((await appRole()).client);
  const service = new LegacyArchiveService(repository, undefined, undefined, undefined, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const page = await service.list(financialActor(h.tenantId), { screen: "yard", sourceTable: "plataforma", limit: 10 });
  assert.equal(page.total, 1);
  assert.equal(page.records[0]?.payload.pl_nome, "Legado sintético");
  assert.equal(page.records[0]?.payload.pl_secretkey, "credencial removida");
  assert.equal(JSON.stringify(page.records).includes("key-synthetic"), false);
  assert.equal(await client!.historicalAttachment.count({ where: { tenant_id: h.tenantId } }), 0);
});

test("M03 financial archive reads only the actor yards and answers one 404 elsewhere", { skip: !url }, async () => {
  const h = await setup({ patios_planilha: [
    row("patios_planilha", { pap_id: "1", pap_patio: "legacy-a", pap_descricao: "Tarifa A" }),
    row("patios_planilha", { pap_id: "2", pap_patio: "legacy-b", pap_descricao: "Tarifa B" }),
    row("patios_planilha", { pap_id: "3", pap_patio: "legacy-a", pap_descricao: "Tarifa A segunda" }),
  ] });
  const yardA = await insertYardMapping(h, "legacy-a");
  await insertYardMapping(h, "legacy-b");
  await h.runner.run(h.input);
  const repository = new PrismaLegacyArchiveReadRepository((await appRole()).client);
  const service = new LegacyArchiveService(repository, undefined, undefined, undefined, {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardA }],
  });
  const actor = financialActor(h.tenantId);
  const filter = { screen: "yard", sourceTable: "patios_planilha", limit: 1 } as const;
  const page = await service.list(actor, filter);
  assert.equal(page.total, 2);
  assert.ok(page.nextCursor);
  const second = await service.list(actor, parseLegacyArchiveListInput({
    screen: "yard", source_table: "patios_planilha", limit: "1", cursor: page.nextCursor,
  }));
  assert.equal(second.total, 2);
  assert.equal(second.nextCursor, null);
  assert.deepEqual([...page.records, ...second.records].map((record) => record.payload.pap_descricao).sort(), ["Tarifa A", "Tarifa A segunda"]);
  const own = await service.get(actor, page.records[0]!.id, filter);
  assert.equal(own.payload.pap_descricao, page.records[0]!.payload.pap_descricao);
  const other = await client!.historicalRecord.findFirstOrThrow({
    where: { tenant_id: h.tenantId, source_table: "patios_planilha", source_key: "2" },
  });
  for (const id of [other.id, randomUUID()]) {
    await assert.rejects(service.get(actor, id, filter), { statusCode: 404, code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found" });
  }
  const summary = await service.summary(actor, { screen: "yard" });
  assert.equal(summary.sources.find(({ key }) => key === "patios_planilha")?.total, 2);
  assert.equal(summary.sources.some(({ key }) => key === "itens_planilha"), false);
});

test("M14 and M03 compose one physical row across module slices", { skip: !url }, async () => {
  const h = await setup({
    conta_corrente: [row("conta_corrente", { cc_id: "9", cc_saldo: "1.25" })],
    itens_planilha: [row("itens_planilha", { it_id: "10", it_descricao: "Descrição m03" })],
  });
  const input = withSharedCoreRows(h.input);
  const batch = await h.runner.run(input);
  const replay = await h.runner.run({ ...input, existingBatchId: batch.id });
  assert.equal(replay.rows_read, 2n);
  const stored = await client!.historicalRecord.findMany({ where: { tenant_id: h.tenantId }, orderBy: { source_table: "asc" } });
  assert.equal(stored.length, 2);
  assert.equal((stored[0]!.payload as Record<string, unknown>).cc_plataforma, "55");
  assert.equal((stored[0]!.payload as Record<string, unknown>).cc_saldo, "125");
  assert.equal((stored[1]!.payload as Record<string, unknown>).it_franquia, "90");
  assert.equal((stored[1]!.payload as Record<string, unknown>).it_descricao, "Descrição m03");
});

test("M03 preserves version one and rejects conflicting shared rows atomically", { skip: !url }, async () => {
  const h = await setup({ itens_planilha: [row("itens_planilha", { it_id: "10", it_descricao: "Complemento" })] });
  const input = withSharedCoreRows(h.input, false);
  const priorInput = { ...input, m03Projection: undefined };
  await h.runner.run(priorInput);
  const saved = await client!.historicalRecord.findFirstOrThrow({ where: { tenant_id: h.tenantId } });
  await client!.historicalRecord.update({ where: { id: saved.id }, data: { payload_schema_version: "itens_planilha@1" } });
  const archive = new LegacyArchiveService(new PrismaLegacyArchiveReadRepository((await appRole()).client), undefined, undefined, undefined, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const old = await archive.get(financialActor(h.tenantId), saved.id, { screen: "yard", sourceTable: "itens_planilha" });
  assert.equal(old.payloadSchemaVersion, "itens_planilha@1");
  await h.runner.run(input);
  const completed = await client!.historicalRecord.findUniqueOrThrow({ where: { id: saved.id } });
  assert.equal((completed.payload as Record<string, unknown>).it_descricao, "Complemento");
  const conflictRows = { itens_planilha: [row("itens_planilha", { it_id: "10", it_descricao: "Divergente" })] };
  await assert.rejects(h.runner.run({ ...input, m03Projection: { inventory, rows: conflictRows, manifest: m03Manifest(conflictRows) } }), /legacy_m03_payload_conflict/);
  const afterConflict = await client!.historicalRecord.findUniqueOrThrow({ where: { id: saved.id } });
  assert.deepEqual(afterConflict, completed);
});

function withSharedCoreRows(input: RunLegacyImportInput, includeCurrentAccount = true): RunLegacyImportInput {
  const tables = input.tables.map((table) => {
    const core = table.name === "conta_corrente" && includeCurrentAccount
      ? { key: "cc_id", id: "9", business: { cc_plataforma: "0.55" } }
      : table.name === "itens_planilha" ? { key: "it_id", id: "10", business: { it_franquia: "0.90" } } : null;
    if (!core) return table;
    const base = Object.fromEntries(columns.filter((column) => column.table === table.name).map(({ column }) => [column, null]));
    // A PK física acompanha a fatia como metadado, inclusive quando o M14 não possui a coluna.
    return { ...table, keyColumns: [core.key], rows: [{ ...base, ...core.business, [core.key]: core.id }] };
  });
  return { ...input, tables, manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])) };
}

test("M03 final checkpoint resumes without counting a page twice", { skip: !url }, async () => {
  const h = await setup({ itens_planilha: [row("itens_planilha", { it_id: "1", it_descricao: "Descrição sintética" })] });
  const count = h.repository.countOpenBlockingIssues.bind(h.repository);
  h.repository.countOpenBlockingIssues = async () => { throw new Error("interrupcao_sintetica_no_fecho"); };
  await assert.rejects(h.runner.run(h.input), /interrupcao_sintetica_no_fecho/);
  const before = await client!.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: h.tenantId } });
  h.repository.countOpenBlockingIssues = count;
  const resumed = await h.runner.run({ ...h.input, existingBatchId: before.id });
  const replay = await h.runner.run({ ...h.input, existingBatchId: before.id });
  assert.equal(resumed.rows_read, 1n);
  assert.equal(replay.rows_read, 1n);
  assert.deepEqual(replay.checkpoint, resumed.checkpoint);
  assert.equal(await client!.historicalRecord.count({ where: { tenant_id: h.tenantId } }), 1);
});

test("M03 resumes twenty thousand vehicle items at the last committed key", { skip: !url }, async (t) => {
  const items = Array.from({ length: 20_000 }, (_, index) => row("veiculos_itens", {
    vei_id: String(index + 1).padStart(5, "0"), vei_id_veic: "1", vei_descricao: "Item sintético", vei_valtotal: "1.05",
  }));
  const h = await setup({ veiculos: [row("veiculos", { ve_id: "1", ve_patio: "legacy-y" })], veiculos_itens: items });
  await insertYardMapping(h, "legacy-y");
  const write = h.repository.projectM03Archive.bind(h.repository);
  let pages = 0;
  let largestPage = 0;
  h.repository.projectM03Archive = (tenantId, input, lease) => {
    largestPage = Math.max(largestPage, input.page.length);
    if (++pages === 4) {
      const bad = input.page.map((entry, index) => index === 10 ? {
        ...entry, record: { ...entry.record, recordMaps: [{ sourceTable: "veiculos_itens", sourceKey: "", relationType: "1:1" as const }] },
      } : entry);
      return write(tenantId, { ...input, page: bad }, lease);
    }
    return write(tenantId, input, lease);
  };
  await assert.rejects(h.runner.run(h.input), { reason: "source_key_required" });
  const before = await client!.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: h.tenantId, state: "failed" } });
  const count = await client!.historicalRecord.count({ where: { tenant_id: h.tenantId, source_table: "veiculos_itens" } });
  assert.equal(count, 200);
  const start = performance.now();
  const after = await h.runner.run({ ...h.input, existingBatchId: before.id });
  assert.equal(largestPage, 100);
  assert.equal(after.rows_read, 20_001n);
  assert.equal(after.rows_written, 20_001n);
  assert.equal(await client!.historicalRecord.count({ where: { tenant_id: h.tenantId, source_table: "veiculos_itens" } }), 20_000);
  assert.equal(pages, 202);
  t.diagnostic(`Retomada: ${Math.round(performance.now() - start)} ms, ${pages} páginas tentadas, maior página ${largestPage}.`);
});

test("M03 commits a shared page cursor and its counters once", { skip: !url }, async () => {
  const h = await setup({
    conta_corrente: [row("conta_corrente", { cc_id: "1", cc_saldo: "1.10" })],
    itens_planilha: [row("itens_planilha", { it_id: "2", it_descricao: "Segundo registro" })],
    plataforma: [row("plataforma", { pl_id: "3", pl_nome: "Terceiro registro" })],
  });
  const write = h.repository.projectM03Archive.bind(h.repository);
  let rejected = 0;
  h.repository.projectM03Archive = async (tenantId, input, lease) => {
    if (input.complete) return write(tenantId, input, lease);
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    const submit = async () => {
      await ready;
      return write(tenantId, input, lease);
    };
    const pending = [submit(), submit()];
    release();
    const results = await Promise.allSettled(pending);
    const accepted = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected");
    assert.equal(accepted.length, 1);
    assert.equal(refused.length, 1);
    assert.match(String(refused[0]!.reason), /legacy_m03_cursor_conflict/);
    rejected++;
    return accepted[0]!.value;
  };
  const result = await h.runner.run(h.input);
  assert.equal(rejected, 2);
  assert.equal(result.rows_read, 3n);
  assert.equal(result.rows_written, 3n);
  assert.equal(await client!.historicalRecord.count({ where: { tenant_id: h.tenantId } }), 3);
  const checkpoint = result.checkpoint as { m03: { complete: boolean; lastKey: string; totals: { read: number } } };
  assert.equal(checkpoint.m03.complete, true);
  assert.equal(checkpoint.m03.lastKey, "3");
  assert.equal(checkpoint.m03.totals.read, 3);
});

test("M03 and the M08 writer preserve one physical archive in both orders", { skip: !url }, async () => {
  for (const m03First of [false, true]) {
    const h = await setup({
      plataforma_pessoa: [row("plataforma_pessoa", {
        pp_id: "5", pp_id_pessoa: "7", pp_id_plataforma: "2", pp_id_pessoanaplataforma: "m03-ref",
      })],
      veiculos: [row("veiculos", { ve_id: "10", ve_pagador_nome: "Pagador sintético" })],
    });
    const branch = await client!.branch.create({
      data: { tenant_id: h.tenantId, name: "Filial M08 sintética", code: randomUUID() },
    });
    const user = await client!.user.create({
      data: { tenant_id: h.tenantId, name: "Operador sintético", email: randomUUID() + "@example.invalid" },
    });
    const batch = await h.repository.createBatch(h.tenantId, h.input);
    const writeM08 = async () => {
      const target = await createPrismaM08PeopleTarget((await appRole()).client, {
        actor: { ...financialActor(h.tenantId), userId: user.id },
        importBatchId: batch.id,
        accessScopeReader: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
      });
      const payload = { pp_id: "5", pp_id_pessoa: "7", pp_tipo_pessoa: "F" };
      await target.runTable("plataforma_pessoa", {}, (writer) => writer.archive({
        sourceSystem: h.input.sourceSystem, sourceTable: "plataforma_pessoa", sourceKey: "5",
        recordClass: "historical", periodState: "undetermined", businessDate: null,
        payload, payloadSchemaVersion: "plataforma_pessoa@1",
        integritySha256: createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex"),
        attachments: [], recordMaps: [],
      }));
      const vehicle = { ve_id: "10", ve_veic_placa: "SINTETICA" };
      await target.runTable("veiculos", { branchId: branch.id }, (writer) => writer.archive({
        sourceSystem: h.input.sourceSystem, sourceTable: "veiculos", sourceKey: "10",
        recordClass: "historical", periodState: "closed", businessDate: null, branchId: branch.id,
        payload: vehicle, payloadSchemaVersion: "veiculos@2",
        integritySha256: createHash("sha256").update(canonicalJson(vehicle), "utf8").digest("hex"),
        attachments: [], recordMaps: [],
      }));
    };
    if (m03First) {
      await h.runner.run(h.input);
      await writeM08();
    } else {
      await writeM08();
      await h.runner.run(h.input);
    }
    await writeM08();
    const where = { tenant_id: h.tenantId, source_table: "plataforma_pessoa", source_key: "5" };
    const [saved] = await client!.historicalRecord.findMany({ where });
    assert.ok(saved);
    assert.deepEqual(saved.payload, {
      pp_id: "5", pp_id_pessoa: "7", pp_id_plataforma: "2", pp_id_pessoanaplataforma: "m03-ref", pp_tipo_pessoa: "F",
    });
    assert.equal(await client!.historicalRecord.count({ where }), 1);
    assert.equal(await client!.legacyRecordMap.count({ where: { ...where, target_model: "HistoricalRecord" } }), 1);
    const vehicle = await client!.historicalRecord.findFirstOrThrow({
      where: { tenant_id: h.tenantId, source_table: "veiculos", source_key: "10" },
    });
    assert.equal(vehicle.branch_id, branch.id);
    assert.equal(vehicle.period_state, "closed");
    assert.equal((vehicle.payload as Record<string, unknown>).ve_veic_placa, "SINTETICA");
    assert.equal((vehicle.payload as Record<string, unknown>).ve_pagador_nome, "Pagador sintético");
  }
});
