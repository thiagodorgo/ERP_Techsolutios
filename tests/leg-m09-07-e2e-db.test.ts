// B-LEG-M09-07 fatia 07c — ponta a ponta do chamado importado até a liberação (e a revogação append-only),
// o isolamento entre organizações (T-07B-06),
// mais o recibo final de prontidão da virada M09 (T-07C-01..06, critério A-12).
// Tudo com serviços e rotas reais: LegacyImportBatchRunner + PrismaLegacyImportRepository no import;
// rotas HTTP de impound/charging/release (sessão real com JWT) no fluxo operacional; reconcileLegacySnapshot
// e evaluateM09CutoverReadiness no recibo. Sem dublê de repositório: o que é semeado fora do fluxo é só o
// de-para aprovado da importação (record maps) e o cadastro de base, como no ensaio 07b.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { ensurePermission } from "./helpers/db-permissions.js";
import { diaryApi, diaryApprover, diaryTestOrg } from "./helpers/diaria-perfil-db.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { JPEG_BYTES, PDF_BYTES } from "./helpers/upload-fixtures.js";
import { desmontarSessaoReal, montarSessaoReal, novoUsuario } from "./helpers/users-seg-desativado-sessao.js";
import { withTenantRls } from "../src/database/rls.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyM09ColumnPlan } from "../src/modules/legacy-import/importers/m09.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { transformLegacyRow, type LegacySourceRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { evaluateM09CutoverReadiness, type M09CutoverReadinessInput } from "../src/modules/legacy-import/m09-cutover-readiness.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";

type Call = Awaited<ReturnType<typeof diaryApi>>;
type Reply = Awaited<ReturnType<Call>>;
type Projection = NonNullable<RunLegacyImportInput["m09Projection"]>;
type Fixture = Required<Pick<Projection, "atendimentoRows" | "atendimentoSeguradoraRows" | "autoridadeRows" |
  "departamentoRows" | "motoristaRows" | "reboqueRows" | "veiculoRows" | "veiculoAutorizadoRows" | "userRows">> & {
  testRows: LegacySourceRow[];
};

const fixture: Fixture = JSON.parse(readFileSync(new URL("./fixtures/leg-m09-07-e2e.json", import.meta.url), "utf8"));
const { testRows, ...projectionRows } = fixture;
const sourceSystem = "m09-synthetic";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const organizationRef = digest("synthetic-m09-organization");
const identity = {
  sourceSnapshot: digest(fixture),
  scope: "archive" as const,
  extractorVersion: "m09-synthetic-extractor@1",
  transformerVersion: "m09-synthetic-transformer@1",
  dictionaryVersion: "m09-synthetic-dictionary@1",
  sourceOrganizationMapVersion: "m09-synthetic-mapping@1",
};

function inventory(module: "m09" | "m14") {
  return readFileSync(new URL(`../docs/migracao-legado/inventario-esquema-${module}.csv`, import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , , description, , usage] = line.split(";");
      return { itemId: itemId!, description: description!, usage: usage! };
    });
}

const coreColumns = compileLegacyColumnPlan(inventory("m14"));
const m09Inventory = inventory("m09");
const m09Columns = compileLegacyM09ColumnPlan(m09Inventory);

const sources = [
  { table: "atendimento", key: "at_id", rows: fixture.atendimentoRows },
  { table: "atendimento_seguradora", key: "at_id", rows: fixture.atendimentoSeguradoraRows },
  { table: "autoridades", key: "au_id", rows: fixture.autoridadeRows },
  { table: "departamentos", key: "dt_id", rows: fixture.departamentoRows },
  { table: "motoristas", key: "mt_id", rows: fixture.motoristaRows },
  { table: "reboques", key: "rb_id", rows: fixture.reboqueRows },
  { table: "veiculos", key: "ve_id", rows: fixture.veiculoRows },
  { table: "veiculos_autorizados", key: "va_id", rows: fixture.veiculoAutorizadoRows },
] as const;

function completeRows(table: string, rows: readonly LegacySourceRow[]) {
  const defaults = Object.fromEntries(m09Columns.filter((column) => column.table === table).map(({ column }) => [column, null]));
  return rows.map((row) => ({ ...defaults, ...row }));
}

type ImportSeeds = {
  actorUserId: string; branchId: string; yardId: string; unitId: string;
  supplierId: string; partyId: string; vehicleWorkId: string;
};

/** Semeia o de-para aprovado (record maps) e o acervo prévio das tabelas com outro dono (veiculos*). */
async function seedImport(db: PrismaClient, tenantId: string, seeds: ImportSeeds) {
  const repository = new PrismaLegacyImportRepository(db);
  const where = { tenant_id: tenantId };
  const prerequisite = await repository.createBatch(tenantId, identity);
  const seedMap = (sourceTable: string, sourceKey: string, targetModel: string, targetId: string) =>
    repository.putRecordMap(tenantId, { sourceSystem, sourceTable, sourceKey, targetModel, targetId,
      relationType: "1:1", importBatchId: prerequisite.id });
  await seedMap("uop", "5", "AuthorityUnit", seeds.unitId);
  await seedMap("auto_socorro", "26", "Supplier", seeds.supplierId);
  await seedMap("motoristas", "1", "Party", seeds.partyId);
  await seedMap("veiculos", "1", "WorkOrder", seeds.vehicleWorkId);
  await seedMap("usuarios", "1", "User", seeds.actorUserId);

  // Reproduz as entradas de acervo do dono (B-LEG-M08) antes das projeções M09, como no ensaio 07b.
  let rowsRead = 0n;
  for (const [index, { table, key, rows }] of sources.slice(-2).entries()) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table]!;
    const columns = schema.payloadFields.map((column) => ({
      itemId: `${table}.${column}`, description: "", usage: "", table, column,
      destination: column === key ? "record_map" as const : "historical_record" as const,
    }));
    const records = rows.map((row) => transformLegacyRow({ sourceSystem, table, keyColumns: [key], columns }, {
      ...Object.fromEntries(columns.map(({ column }) => [column, null])), ...row,
    } as LegacySourceRow).record);
    rowsRead += BigInt(records.length);
    await repository.commitTable(tenantId, { ...identity, batchId: prerequisite.id, table,
      nextTableIndex: index + 1, records, issues: [], counters: {
        rowsRead, rowsWritten: rowsRead, rowsHeld: 0n, rowsSkippedStructureOnly: 0n,
      } });
  }

  const tables = [...new Set(coreColumns.map(({ table }) => table))].sort((left, right) =>
    left === "teste" ? -1 : right === "teste" ? 1 : left.localeCompare(right)).map((name) => {
    const columns = coreColumns.filter(({ table }) => table === name);
    return { name, keyColumns: [name === "teste" ? "te_id" : columns[0]!.column], rows: name === "teste"
      ? testRows.map((row) => ({ ...Object.fromEntries(columns.map(({ column }) => [column, null])), ...row })) : [] };
  });
  const input: RunLegacyImportInput = {
    ...identity, sourceSystem, tenantId, actorUserId: seeds.actorUserId, columns: coreColumns, tables,
    manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
    sourceOrganizationMap: { "8": seeds.branchId },
    m09Projection: {
      ...projectionRows, inventory: m09Inventory, towDriverYardMap: { "1": seeds.yardId },
      atendimentoRows: completeRows("atendimento", fixture.atendimentoRows),
      atendimentoSeguradoraRows: completeRows("atendimento_seguradora", fixture.atendimentoSeguradoraRows),
      autoridadeRows: completeRows("autoridades", fixture.autoridadeRows),
      departamentoRows: completeRows("departamentos", fixture.departamentoRows),
      motoristaRows: completeRows("motoristas", fixture.motoristaRows),
      reboqueRows: completeRows("reboques", fixture.reboqueRows),
    },
  };
  return { repository, runner: new LegacyImportBatchRunner(repository), input, prerequisite };
}

/** Partições/reconciliação/recibo de um ensaio, a partir das linhas reais gravadas pelo import. */
async function measureRun(db: PrismaClient, tenantId: string, batchId: string, prerequisiteId: string, elapsedMs: number) {
  const where = { tenant_id: tenantId };
  const sourceTables = sources.map(({ table }) => table);
  const history = await db.historicalRecord.findMany({ where: {
    ...where, source_system: sourceSystem, source_table: { in: sourceTables }, import_batch_id: { in: [batchId, prerequisiteId] },
  } });
  const issues = await db.legacyImportIssue.findMany({ where: { ...where, import_batch_id: batchId } });
  const maps = await db.legacyRecordMap.findMany({ where: {
    ...where, source_system: sourceSystem, source_table: { in: sourceTables }, import_batch_id: { in: [batchId, prerequisiteId] },
  } });
  assert.equal(issues.filter((issue) => issue.state === "open" && issue.severity === "blocking").length, 0,
    "a fixture E2E é limpa: nenhuma espera aberta");

  const partitions = sources.flatMap(({ table, key, rows }) => {
    const allKeys = rows.map((row) => String(row[key]));
    const groups = table === "atendimento"
      ? [{ state: "open", sourceKeys: ["1"] }, { state: "completed", sourceKeys: ["2"] }]
      : [{ state: "source", sourceKeys: allKeys }];
    assert.deepEqual(groups.flatMap(({ sourceKeys }) => sourceKeys).sort(), allKeys.sort());
    const tableArchived = history.filter((row) => row.source_table === table);
    return groups.map(({ state, sourceKeys }, index) => {
      const archived = tableArchived.filter((row) => sourceKeys.includes(row.source_key));
      const liveKeys = new Set(maps.filter((map) => map.source_table === table &&
        sourceKeys.includes(map.source_key)).map((map) => map.source_key));
      return { organizationRef, table, state, read: sourceKeys.length, preserved: archived.length, held: 0,
        structureOnly: 0, unexpected: index === 0 ? tableArchived.filter((row) => !allKeys.includes(row.source_key)).length : 0,
        live: liveKeys.size };
    });
  });
  const tables = sources.map(({ table, key, rows }) => {
    const archived = history.filter((row) => row.source_table === table).map((row) => row.source_key);
    return { sourceTable: table, sourceKeys: rows.map((row) => String(row[key])),
      preservedKeys: archived.filter((sourceKey) => rows.some((row) => String(row[key]) === sourceKey)),
      heldKeys: [], structureOnlyKeys: [] };
  });
  const reconciliationInput = { batchId, tables, money: [], fiscal: [], media: [], parity: [] };
  const reconciliation = reconcileLegacySnapshot(reconciliationInput);
  const issueCodes = [...new Set(issues.map((issue) => issue.issue_code))].sort();
  const blockerCodes = [
    ...reconciliation.blockers.map(({ code }) => code),
    ...(partitions.some((row) => row.state === "completed" && row.live > 0) ? ["M09_COMPLETED_LIVE_TARGET"] : []),
  ].sort();
  const outcomeSha256 = digest([partitions, issueCodes, blockerCodes, reconciliation.counts,
    tables.map(({ sourceTable, sourceKeys, preservedKeys }) => [sourceTable, sourceKeys, preservedKeys.sort()]),
    maps.map(({ source_table, source_key, target_model }) => JSON.stringify([source_table, source_key, target_model])).sort()]);
  const receipt = {
    version: "m09_rehearsal@1", executionRef: digest(["execution", tenantId, batchId]), batchRef: digest(["batch", batchId]),
    snapshotSha256: identity.sourceSnapshot, scopeSha256: digest(identity.scope), extractorVersion: identity.extractorVersion,
    transformerVersion: identity.transformerVersion, dictionaryVersion: identity.dictionaryVersion,
    mappingVersion: identity.sourceOrganizationMapVersion, elapsedMs, outcomeSha256,
    status: blockerCodes.length === 0 ? "ready" as const : "blocked" as const, partitions, issueCodes, blockerCodes,
  };
  return { receipt, reconciliation, reconciliationInput, history, maps, issues };
}

/** Tudo o que a importação grava para uma organização, linha por linha: qualquer toque alheio aparece na comparação. */
async function importedState(db: PrismaClient, tenantId: string) {
  const query = { where: { tenant_id: tenantId }, orderBy: { id: "asc" as const } };
  return {
    batches: await db.legacyImportBatch.findMany(query),
    history: await db.historicalRecord.findMany(query),
    maps: await db.legacyRecordMap.findMany(query),
    issues: await db.legacyImportIssue.findMany(query),
    workOrders: await db.workOrder.findMany(query),
    vehicles: await db.providerVehicle.findMany(query),
    drivers: await db.towDriver.findMany(query),
    dispatchEvents: await db.fieldDispatchEvent.findMany(query),
  };
}

async function cleanupSecondTenant(db: PrismaClient, tenantId: string) {
  const where = { tenant_id: tenantId };
  await db.auditLog.deleteMany({ where });
  await db.legacyImportIssue.deleteMany({ where });
  await db.legacyRecordMap.deleteMany({ where });
  await db.historicalRecord.deleteMany({ where });
  await db.legacyImportBatch.deleteMany({ where });
  await db.fieldDispatchEvent.deleteMany({ where });
  await db.fieldDispatch.deleteMany({ where });
  await db.workOrder.deleteMany({ where });
  await db.authorityCredential.deleteMany({ where });
  await db.authorityUnit.deleteMany({ where });
  await db.towDriver.deleteMany({ where });
  await db.providerVehicle.deleteMany({ where });
  await db.supplier.deleteMany({ where });
  await db.party.deleteMany({ where });
  await db.yard.deleteMany({ where });
  await db.$executeRaw`DELETE FROM legacy_import_tenant_branch_bindings WHERE tenant_id = ${tenantId}::uuid`;
  await db.branch.deleteMany({ where });
  await db.user.deleteMany({ where });
  await db.tenant.delete({ where: { id: tenantId } });
}

if (!process.env.DATABASE_URL) {
  test("B-LEG-M09-07c e2e -db requer DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {

test("B-LEG-M09-07c · chamado importado chega à custódia e à liberação; recibo final da virada", { timeout: 300_000 }, async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  process.env.CHECKLIST_STORAGE_PROVIDER = "local";
  process.env.CHECKLIST_STORAGE_LOCAL_DIR = mkdtempSync(join(tmpdir(), "m09-07c-e2e-"));
  const [{ configureAttachmentScannerForTests }, { FakeEvidenceScanner }] = await Promise.all([
    import("../src/modules/attachments/attachment.storage.js"),
    import("../src/modules/evidence/evidence-storage.js"),
  ]);
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));

  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "O job backend-postgres fornece a conexão descartável");
  const h = await montarSessaoReal(connection);
  const admin = h.admin;
  const secondTenant = await admin.tenant.create({ data: { name: "Ensaio M09 E2E B", slug: `m09-e2e-b-${randomUUID()}` } });
  try {
    const org = await diaryTestOrg(h, "m09-07c-e2e", "tenant_admin");
    const operator = await diaryApi(h, org);
    const second = await diaryApprover(h, org.tenantId);
    const approver = await diaryApi(h, { ...second, tenantId: org.tenantId });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const accepted = (reply: Reply, status: number): any => {
      assert.equal(reply.status, status, JSON.stringify(reply.json));
      const body = reply.json as { data?: unknown };
      return body.data ?? body;
    };

    // ── cadastro de base pelas rotas reais (o mesmo chão que o fluxo operacional usa) ────────────────
    const branch = accepted(await operator("POST", "/branches", {
      name: "Filial do ensaio", code: "M09C", kind: "FILIAL", cnpj: "11222333000181",
      postalCode: "01000000", street: "Rua Um", city: "São Paulo", state: "SP",
    }), 201);
    const group = accepted(await operator("POST", "/yard-groups", { name: "Grupo do ensaio" }), 201);
    const account = accepted(await operator("POST", "/financial-accounts", {
      name: "Conta do pátio", kind: "bank", currency: "BRL", opening_balance: "0.00",
      bank_name: "Banco de teste", agency: "0001", account_number: "10001",
    }), 201);
    const yard = accepted(await operator("POST", "/yards", {
      name: "Pátio do ensaio", address: "Rua Um, 15, São Paulo", timezone: "America/Sao_Paulo",
      branch_id: branch.id, yard_group_id: group.id, financial_account_id: account.id,
      city_ibge_code: "3550308", zip_code: "01000000",
    }), 201);
    const vehicleType = accepted(await operator("POST", "/vehicle-types", { name: "Automóvel", category: "CAR" }), 201);
    const tariffService = (name: string, base_price: string, service_type: string) => operator("POST", "/service-catalog", {
      name, category: "custodia", service_type, is_vehicle_service: true, pricing_mode: "fixed", base_price,
    });
    const removal = accepted(await tariffService("Remoção do ensaio", "210.00", "reboque"), 201);
    const daily = accepted(await tariffService("Guarda do ensaio", "40.00", "outro"), 201);
    const now = new Date();
    const validFrom = new Date(now.getTime() - 86_400_000).toISOString();
    const table = accepted(await operator("POST", "/price-tables", {
      name: "Tabela do ensaio", currency: "BRL", valid_from: validFrom, scope: "PUBLIC_AGREEMENT",
    }), 201);
    const registerPrice = (service_catalog_id: string, billing_mode: "UNIT" | "DAILY", unit_price: string) =>
      operator("POST", "/tariffs", {
        price_table_id: table.id, service_catalog_id, billing_mode, unit_price, valid_from: validFrom, currency: "BRL", origin: "test",
      });
    const removalPrice = accepted(await registerPrice(removal.id, "UNIT", "210.00"), 201);
    accepted(await registerPrice(daily.id, "DAILY", "40.00"), 201);
    accepted(await operator("PATCH", `/price-tables/${table.id}`, { status: "published" }), 200);
    const profile = accepted(await operator("POST", "/jurisdiction-profiles", {
      name: "Convênio do ensaio", scope: "PUBLIC_AGREEMENT", applies_to_all_yards: true, daily_model: "ROLLING_24H",
      release_requirements: [],
    }), 201);

    // ── import real na organização do fluxo (ensaio A) ───────────────────────────────────────────────
    const unit = await admin.authorityUnit.create({ data: {
      tenant_id: org.tenantId, name: "Unidade do ensaio", kind: "UOP", default_yard_id: yard.id,
    } });
    const supplier = await admin.supplier.create({ data: { tenant_id: org.tenantId, name: "Prestador do ensaio" } });
    const party = await admin.party.create({ data: {
      tenant_id: org.tenantId, kind: "PERSON", display_name: "Guincheiro do ensaio", document_type: "NONE", identity_confidence: "PROVISIONAL",
    } });
    const vehicleWork = await admin.workOrder.create({ data: {
      tenant_id: org.tenantId, code: "M01-E2E", title: "Ordem do processo veicular", status: "open", yard_id: yard.id,
    } });
    const seedsA: ImportSeeds = { actorUserId: org.userId, branchId: branch.id, yardId: yard.id,
      unitId: unit.id, supplierId: supplier.id, partyId: party.id, vehicleWorkId: vehicleWork.id };
    const a = await seedImport(admin, org.tenantId, seedsA);
    const startedA = performance.now();
    const finishedA = await a.runner.run(a.input);
    const elapsedA = Math.round(performance.now() - startedA);
    assert.equal(finishedA.state, "done", "o ensaio A fecha sem espera");
    const measuredA = await measureRun(admin, org.tenantId, finishedA.id, a.prerequisite.id, elapsedA);
    assert.deepEqual(measuredA.receipt.blockerCodes, []);
    assert.equal(measuredA.receipt.status, "ready");
    assert.equal(measuredA.reconciliation.status, "ready");

    // ── T-07C-01 base: o chamado importado existe como OS viva, com os fatos e ids do acervo ─────────
    const callMaps = await a.repository.listRecordMapsBySource(org.tenantId, sourceSystem, "atendimento", "1");
    const woMap = callMaps.find((map) => map.target_model === "WorkOrder");
    assert.ok(woMap, "o de-para do chamado aberto aponta a OS importada");
    const wo = await admin.workOrder.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: woMap.target_id } });
    assert.equal(wo.code, "LEG-CHM-1");
    assert.equal(wo.status, "open");
    assert.equal(wo.yard_id, yard.id, "o pátio vem da unidade autorizada do acervo, sem redigitação");
    assert.equal(wo.authority_unit_id, unit.id, "a unidade vem do de-para uop→AuthorityUnit");
    assert.equal(wo.service_address, "Rua Sintetica, 100");
    assert.equal(wo.occurrence_type, "Sintetica");
    assert.ok(wo.removal_requested_at instanceof Date);
    const dispatchEvent = await admin.fieldDispatchEvent.findFirst({ where: { tenant_id: org.tenantId, work_order_id: wo.id } });
    assert.ok(dispatchEvent, "o despacho nasce da posição importada do motorista");
    assert.equal(dispatchEvent.event_type, "field_dispatch_created");
    assert.equal((dispatchEvent.metadata as Record<string, unknown>).source_table, "atendimento");
    assert.equal((dispatchEvent.metadata as Record<string, unknown>).source_key, "1");
    assert.equal(dispatchEvent.actor_user_id, org.userId, "a conta do motorista vem do de-para usuarios→User");
    const projectedVehicle = await admin.workOrder.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: vehicleWork.id }, select: {
      removal_reason: true, service_city: true, destination_city: true, service_state: true, destination_state: true,
    } });
    assert.deepEqual(projectedVehicle, {
      removal_reason: "Remocao sintetica", service_city: "Origem", destination_city: "Destino", service_state: "SP", destination_state: "PR",
    });

    // ── fluxo operacional real: custódia → liberação → saída ─────────────────────────────────────────
    const opened = accepted(await operator("POST", "/impound-processes", {
      profile_id: profile.id, yard_id: wo.yard_id, vehicle_type_id: vehicleType.id,
      origin_authority: unit.name, vehicle_plate: "LEG1V01", vehicle_brand: "Marca", vehicle_model: "Modelo",
      vehicle_color: "Prata", owner_name: "Proprietário do ensaio", removal_document_number: "ENTRADA-E2E",
      entered_at: now.toISOString(), service_order_id: wo.id,
      charge_items: [{ tariff_id: removalPrice.id, service_catalog_id: removal.id, kind: "REMOVAL", quantity: "1" }],
    }), 201);
    const processId = String((opened as { process?: { id?: string }; id?: string }).process?.id ?? (opened as { id?: string }).id);
    assert.ok(processId);
    const proc = `/impound-processes/${processId}`;
    const processRow = await admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: processId } });
    assert.equal(processRow.service_order_id, wo.id, "a custódia abre sobre a OS importada, sem novo id manual");
    assert.equal(processRow.yard_id, wo.yard_id, "o pátio da custódia é o pátio do chamado importado");

    // recebimento → vistoria → custódia ativa (chegada)
    accepted(await operator("POST", `${proc}/transitions`, { to: "RECEPTION" }), 200);
    accepted(await operator("PUT", `${proc}/inspection`, {
      inspected_at: new Date().toISOString(), expected_draft_revision: "vistoria-nova",
    }), 200);
    const draft = accepted(await operator("GET", `${proc}/inspection`), 200) as { draftRevision: string; requiredSets: string[] };
    let revision = draft.draftRevision;
    for (const field of [
      { bodywork_state: "Sem avarias" }, { paint_state: "Sem riscos" }, { tires_state: "Em bom estado" },
      { internal_objects: "Nenhum" }, { missing_equipment: "Nenhum" },
    ]) {
      const saved = accepted(await operator("PUT", `${proc}/inspection`, { ...field, expected_draft_revision: revision }), 200) as { draftRevision: string };
      revision = saved.draftRevision;
    }
    for (const position of draft.requiredSets) {
      const photo = new FormData();
      photo.set("stage", "ENTRY");
      photo.set("position", position);
      photo.set("client_action_id", randomUUID());
      photo.set("file", new Blob([new Uint8Array(JPEG_BYTES)], { type: "image/jpeg" }), "vistoria.jpg");
      accepted(await operator("POST", `${proc}/inspection/photos`, photo), 201);
    }
    accepted(await operator("POST", `${proc}/inspection/complete`, {}), 200);
    accepted(await operator("POST", `${proc}/reception-documents/confirm`, { paper: ["trv"], version: 0 }), 200);
    const active = accepted(await operator("POST", `${proc}/transitions`, { to: "ACTIVE_CUSTODY" }), 200) as { status: string };
    assert.equal(active.status, "ACTIVE_CUSTODY");

    // ato de liberação: abertura → quitação → autorização → consumação (saída)
    accepted(await operator("POST", `${proc}/release/start`, { ...recipientForStart }), 201);
    const statement = accepted(await operator("GET", `${proc}/charges/statement`), 200) as { balance: string };
    accepted(await operator("POST", `${proc}/charges/settle`, {
      client_action_id: randomUUID(), amount: statement.balance, payment_method: "pix", account_id: account.id,
    }), 200);
    const document = new FormData();
    document.set("file", new Blob([new Uint8Array(PDF_BYTES)], { type: "application/pdf" }), "oficio.pdf");
    document.set("entity_type", "custody_document");
    document.set("entity_id", processId);
    document.set("document_type", "oficio");
    const attachment = accepted(await approver("POST", "/attachments", document), 201) as { id: string };
    accepted(await approver("POST", `${proc}/release/approve`, { authority_reference: "OF-1", document_id: attachment.id }), 200);
    const releaseRow = await admin.impoundRelease.findFirstOrThrow({ where: { tenant_id: org.tenantId, process_id: processId } });
    // A decisão APPROVED é a linha que o portal da autoridade grava e que a revogação aponta (mesmo passo
    // do ensaio mergeado b-leg-m09-05b). A credencial é a que o próprio import criou da linha de autoridade.
    const credential = await admin.authorityCredential.findFirstOrThrow({ where: { tenant_id: org.tenantId } });
    await admin.releaseAuthorityDecision.create({ data: {
      tenant_id: org.tenantId, release_id: releaseRow.id, credential_id: credential.id, decision: "APPROVED", decided_at: new Date(),
    } });
    const latest = accepted(await operator("GET", `${proc}/release`), 200) as { version: string };
    accepted(await operator("POST", `${proc}/release/consume`, { expected_version: latest.version }), 200);
    assert.equal((accepted(await operator("GET", proc), 200) as { status: string }).status, "RELEASED");

    // ── T-07C-02 base: revogação depois da saída — só acrescenta, dinheiro intocado ──────────────────
    const moneyRows = () => admin.$queryRaw`SELECT id, process_id, kind, quantity, unit_amount, total_amount, settled_at FROM process_charges WHERE tenant_id = ${org.tenantId}::uuid ORDER BY id`;
    const decisionRows = () => admin.$queryRaw`SELECT id, release_id, credential_id, decision, reference, note, decided_at FROM release_authority_decisions WHERE tenant_id = ${org.tenantId}::uuid ORDER BY id`;
    const releaseRows = () => admin.$queryRaw`SELECT id, process_id, kind, status, recipient_name, authority_approved_at, authority_approved_by FROM impound_releases WHERE tenant_id = ${org.tenantId}::uuid ORDER BY id`;
    const eventRows = () => admin.$queryRaw`SELECT process_id, seq, type, payload, hash FROM custody_events WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${processId}::uuid ORDER BY seq`;
    const tenantEventCount = () => admin.custodyEvent.count({ where: { tenant_id: org.tenantId } });
    const eventsBefore = tenantEventCount();
    const before = { money: await moneyRows(), decisions: await decisionRows(), releases: await releaseRows(), events: await eventRows() };
    const originBefore = await admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: processId },
      select: { status: true, entered_at: true, frozen_at: true, yard_id: true, vehicle_plate: true } });
    const revoker = await novoUsuario(h, org.tenantId, "m09-revogacao", "manager");
    const managerRole = await admin.role.findFirstOrThrow({ where: { tenant_id: org.tenantId, key: "manager" } });
    for (const key of ["impound:transition", "impound:create"] as const) {
      const permission = await ensurePermission(admin, key);
      await admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: managerRole.id, permission_id: permission.id } },
        create: { role_id: managerRole.id, permission_id: permission.id }, update: {},
      });
    }
    await admin.userAccessScope.create({ data: {
      tenant_id: org.tenantId, user_id: revoker.userId, scope_type: "ORGANIZATION",
      created_by: org.userId, updated_by: org.userId,
    } });
    const revert = await ensurePermission(admin, "release:revert");
    await admin.userPermissionGrant.create({ data: {
      tenant_id: org.tenantId, user_id: revoker.userId, permission_id: revert.id, effect: "allow",
      expires_at: new Date(Date.now() + 3_600_000), reason: "Ensaio de revogação",
      created_by: org.userId, updated_by: org.userId,
    } });
    const revertBody = { reason: "Reanálise do ato", reference: "OF-APROV", client_action_id: randomUUID() };
    const revertOperator = await diaryApi(h, { ...revoker, tenantId: org.tenantId });
    const revertReply = await revertOperator("POST", `${proc}/release/revert`, revertBody);
    const reverted = accepted(revertReply, 200) as { status: string };
    const { returnProcessId } = revertReply.json as { returnProcessId?: string };
    assert.equal(reverted.status, "COMPLETED");
    assert.ok(typeof returnProcessId === "string", "a revogação depois da saída faz nascer o processo de retorno");
    const after = { money: await moneyRows(), decisions: await decisionRows(), releases: await releaseRows(), events: await eventRows() };
    const eventsAfterCount = await tenantEventCount();
    const eventsBeforeCount = await eventsBefore;
    const originAfter = await admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: processId },
      select: { status: true, entered_at: true, frozen_at: true, yard_id: true, vehicle_plate: true } });
    const nextRow = await admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: org.tenantId, id: returnProcessId } });
    const reversals = await admin.$queryRaw<Array<{ id: string; decision: string; actor_user_id: string | null; reason: string; reference: string | null }>>`SELECT id, release_id, reverses_decision_id, decision, actor_user_id, reason, reference FROM release_authority_reversals WHERE tenant_id = ${org.tenantId}::uuid ORDER BY created_at`;
    const chargesOfReturn = await admin.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM process_charges WHERE tenant_id = ${org.tenantId}::uuid AND process_id = ${returnProcessId}::uuid`;
    const withoutReentry = [
      wo.code === "LEG-CHM-1",
      processRow.service_order_id === wo.id,
      processRow.yard_id === wo.yard_id,
      wo.authority_unit_id === unit.id,
      nextRow.yard_id === originBefore.yard_id && nextRow.vehicle_plate === originBefore.vehicle_plate,
    ].every(Boolean);
    const reversalAppendOnly = [
      JSON.stringify(before.decisions) === JSON.stringify(after.decisions),
      JSON.stringify(before.releases) === JSON.stringify(after.releases),
      JSON.stringify(before.money) === JSON.stringify(after.money),
      JSON.stringify((before.events as unknown[]).slice()) === JSON.stringify((after.events as unknown[]).slice(0, (before.events as unknown[]).length)),
      (after.events as unknown[]).length >= (before.events as unknown[]).length,
      reversals.length === 1,
      reversals[0]?.actor_user_id === revoker.userId,
      originAfter.status === "RELEASED",
      String(originAfter.entered_at?.toISOString?.() ?? originAfter.entered_at) === String(originBefore.entered_at?.toISOString?.() ?? originBefore.entered_at),
      (chargesOfReturn as Array<{ n: number }>)[0]!.n === 0,
    ].every(Boolean);

    // ── ensaio B: segundo ambiente descartável, mesmo resultado (o recibo final exige dois) ──────────
    const tenantB = secondTenant.id;
    const actorB = await admin.user.create({ data: { tenant_id: tenantB, name: "Operador B", email: `${randomUUID()}@example.invalid` } });
    const branchB = await admin.branch.create({ data: { tenant_id: tenantB, name: "Filial B", code: "M09B" } });
    const yardB = await admin.yard.create({ data: { tenant_id: tenantB, name: "Pátio B", address: "Endereço B", branch_id: branchB.id } });
    const unitB = await admin.authorityUnit.create({ data: { tenant_id: tenantB, name: "Unidade B", kind: "UOP", default_yard_id: yardB.id } });
    const supplierB = await admin.supplier.create({ data: { tenant_id: tenantB, name: "Prestador B" } });
    const partyB = await admin.party.create({ data: { tenant_id: tenantB, kind: "PERSON", display_name: "Guincheiro B", document_type: "NONE", identity_confidence: "PROVISIONAL" } });
    const vehicleWorkB = await admin.workOrder.create({ data: { tenant_id: tenantB, code: "M01-E2E-B", title: "Ordem B", status: "open", yard_id: yardB.id } });
    const b = await seedImport(admin, tenantB, { actorUserId: actorB.id, branchId: branchB.id, yardId: yardB.id,
      unitId: unitB.id, supplierId: supplierB.id, partyId: partyB.id, vehicleWorkId: vehicleWorkB.id });
    const startedB = performance.now();
    const finishedB = await b.runner.run(b.input);
    const elapsedB = Math.round(performance.now() - startedB);
    assert.equal(finishedB.state, "done", "o ensaio B fecha sem espera");
    const measuredB = await measureRun(admin, tenantB, finishedB.id, b.prerequisite.id, elapsedB);

    // ── recibo final: materiais reais dos dois ensaios + amostra + ponta a ponta ─────────────────────
    const approvedHead = process.env.GITHUB_SHA ?? digest("synthetic-m09-head");
    const expectedIdentity: M09CutoverReadinessInput["identity"] = {
      organizationRef, snapshotSha256: identity.sourceSnapshot, scopeSha256: digest(identity.scope), approvedHead,
      extractorVersion: identity.extractorVersion, transformerVersion: identity.transformerVersion,
      dictionaryVersion: identity.dictionaryVersion, mappingVersion: identity.sourceOrganizationMapVersion,
    };
    const csvLines = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n").trimEnd().split("\n");
    const SHARED = ["veiculos.ve_motivo_chamado", "veiculos.ve_cid_origem", "veiculos.ve_cid_destino",
      "veiculos.ve_uf_origem", "veiculos.ve_uf_destino", "veiculos_autorizados.va_placa_reboque"];
    const censusLines = csvLines("docs/migracao-legado/m09/rastreabilidade.csv");
    assert.equal(censusLines.shift(), "item_id;bloco;como_resolve;evidence_ref;evidence_kind;status");
    const m09Ids = csvLines("docs/migracao-legado/inventario-esquema-m09.csv").slice(1).map((line) => line.split(";")[0]!);
    const censusRows = censusLines.map((line) => {
      const cells = line.split(";");
      assert.equal(cells.length, 6);
      return cells;
    });
    // O controle positivo exercita o contrato com provas sintéticas completas.
    const traceability = censusRows
      .flatMap(([marker, owner]) => {
        const ids = marker!.endsWith(".*") ? [...m09Ids, ...SHARED].filter((id) => id.startsWith(marker!.slice(0, -1))) : [marker!];
        return ids.map((id) => ({
          id, owner: owner!, status: "closed" as const, evidenceKey: digest(`projection ${id}`),
          ...(SHARED.includes(id) ? { archiveEvidenceKey: digest(`archive ${id}`) } : {}),
        }));
      });
    assert.equal(traceability.length, 151, "o censo expandido fecha 151 itens");
    const evidence = traceability.flatMap(({ id, owner, evidenceKey, archiveEvidenceKey }) => {
      const items = [{ key: evidenceKey, itemId: id, owner, approvedHead }];
      if (archiveEvidenceKey) items.push({ key: archiveEvidenceKey, itemId: id, owner: "B-LEG-M08", approvedHead });
      return items;
    });
    const original = measuredA.history.find(({ source_table, source_key }) => source_table === "atendimento" && source_key === "1");
    const historicalMap = await admin.legacyRecordMap.findFirstOrThrow({ where: {
      tenant_id: org.tenantId, source_system: sourceSystem, source_table: "atendimento.at_id", source_key: "1", target_id: original!.id,
    } });
    assert.ok(original?.integrity_sha256);
    const sampleChains = [{
      batchId: finishedA.id,
      originalRef: digest(["snapshot", identity.sourceSnapshot, original!.integrity_sha256]),
      mapRef: digest(["map", woMap!.id]), targetRef: digest(["target", wo.id]), historyRef: digest(["history", original!.id, historicalMap.id]),
    }];
    const full: M09CutoverReadinessInput = {
      identity: expectedIdentity, traceability, evidence,
      rehearsals: [measuredA.receipt, measuredB.receipt].map((receipt, index) => ({
        executionRef: receipt.executionRef, batchId: [finishedA.id, finishedB.id][index]!,
        identity: { ...expectedIdentity, dictionaryVersion: receipt.dictionaryVersion },
        outcomeSha256: receipt.outcomeSha256, partitions: receipt.partitions,
      })),
      reconciliation: measuredA.reconciliation, sampleChains,
      endToEnd: {
        batchId: finishedA.id, callRef: digest(["call", wo.id]), custodyRef: digest(["custody", processId]),
        releaseRef: digest(["release", releaseRow.id]), withoutReentry, reversalAppendOnly,
      },
      pending: [],
    };

    await t.test("chamado importado chega à custódia e liberação sem redigitação", () => {
      assert.equal(withoutReentry, true, "todo elo do fluxo vem de id importado (de-para/OS), nunca de id manual novo");
      assert.equal(processRow.service_order_id, wo.id);
      assert.equal(woMap!.target_id, wo.id);
      assert.equal(dispatchEvent!.actor_user_id, org.userId);
      assert.equal(reverted.status, "COMPLETED", "a liberação foi consumada antes da revogação");
      assert.equal(originBefore.status, "RELEASED");
    });

    await t.test("revogação de liberação é append-only e não duplica dinheiro", () => {
      assert.deepEqual(after.decisions, before.decisions, "o ato original permanece byte a byte");
      assert.deepEqual(after.releases, before.releases, "a liberação original não é reescrita");
      assert.deepEqual(after.money, before.money, "nenhuma cobrança/baixa nova nem duplicada");
      assert.equal(reversals.length, 1, "um ato novo, acrescentado");
      assert.deepEqual(reversals.map(({ decision, actor_user_id, reason, reference }) => ({ decision, actor_user_id, reason, reference })),
        [{ decision: "REVOKED", actor_user_id: revoker.userId, reason: revertBody.reason, reference: revertBody.reference }]);
      assert.deepEqual((after.events as unknown[]).slice(0, (before.events as unknown[]).length), before.events as unknown[],
        "a cadeia de custódia do processo de origem só acrescenta: nada é reescrito");
      assert.ok(eventsAfterCount > eventsBeforeCount || (after.events as unknown[]).length > (before.events as unknown[]).length,
        "o novo evento existe (cadeia de origem avança ou o processo de retorno abre a sua)");
      assert.equal(originAfter.status, "RELEASED", "a saída consumada não é apagada");
      assert.equal(nextRow.origin_process_id, processId, "o novo evento reabre o estado como processo de retorno");
      assert.equal(nextRow.status, "IN_REMOVAL");
      assert.equal((chargesOfReturn as Array<{ n: number }>)[0]!.n, 0, "nenhuma cobrança duplicada no retorno");
      assert.equal(reversalAppendOnly, true);
    });

    await t.test("seguradora permanece apenas no acervo", async () => {
      const seguradora = await admin.historicalRecord.findMany({ where: { tenant_id: org.tenantId, source_table: "atendimento_seguradora" } });
      assert.deepEqual(seguradora.map((row) => row.source_key).sort(), ["1", "2", "3"], "as 3 linhas sintéticas ficam no acervo");
      const liveMaps = await admin.legacyRecordMap.findMany({ where: {
        tenant_id: org.tenantId, source_system: sourceSystem, source_table: "atendimento_seguradora",
      } });
      assert.equal(liveMaps.length, 0, "nenhum alvo vivo nasce de linha de seguradora");
      assert.equal(await admin.workOrder.count({ where: { tenant_id: org.tenantId } }), 2,
        "só a OS do chamado e a OS do de-para veiculos existem; reativar seguradora criaria outra");
      const partition = measuredA.receipt.partitions.find((row) => row.table === "atendimento_seguradora");
      assert.deepEqual(partition && { read: partition.read, live: partition.live }, { read: 3, live: 0 });
    });

    await t.test("linha encerrada permanece histórica", async () => {
      const closed = await admin.historicalRecord.findFirstOrThrow({ where: { tenant_id: org.tenantId, source_table: "atendimento", source_key: "2" } });
      assert.equal((closed.payload as Record<string, unknown>).at_aberto, "N", "o histórico é consultável");
      const liveMaps = await admin.legacyRecordMap.findMany({ where: {
        tenant_id: org.tenantId, source_system: sourceSystem, source_table: "atendimento", source_key: "2",
      } });
      assert.equal(liveMaps.length, 0, "zero despacho/efeito vivo para a linha encerrada");
      assert.equal(await admin.workOrder.count({ where: { tenant_id: org.tenantId, code: "LEG-CHM-2" } }), 0,
        "projetar encerrada como trabalho falharia aqui");
      const partition = measuredA.receipt.partitions.find((row) => row.table === "atendimento" && row.state === "completed");
      assert.deepEqual(partition && { read: partition.read, live: partition.live }, { read: 1, live: 0 });
    });

    await t.test("qualquer evidência faltante mantém recibo blocked", () => {
      const endToEnd = full.endToEnd!;
      const subcases: Array<[string, M09CutoverReadinessInput, string]> = [
        ["censo ausente", { ...full, traceability: [] }, "traceability_set_invalid"],
        ["evidência do acervo trocada", { ...full, evidence: full.evidence.map((item) =>
          item.owner === "B-LEG-M08" ? { ...item, owner: "B-LEG-M09-01" } : item) }, "traceability_evidence_invalid"],
        ["um ensaio só", { ...full, rehearsals: full.rehearsals.slice(0, 1) }, "rehearsals_inconsistent"],
        ["partição de tabela removida", { ...full, rehearsals: full.rehearsals.map((run) =>
          ({ ...run, partitions: run.partitions.filter((row) => row.table !== "reboques") })) }, "partition_invalid"],
        ["reconciliação ausente", { ...full, reconciliation: undefined }, "reconciliation_invalid"],
        ["amostra ausente", { ...full, sampleChains: [] }, "sample_chains_invalid"],
        ["ponta a ponta ausente", { ...full, endToEnd: undefined }, "end_to_end_invalid"],
        ["redigitação no fluxo", { ...full, endToEnd: { ...endToEnd, withoutReentry: false } }, "end_to_end_invalid"],
        ["revogação não append-only", { ...full, endToEnd: { ...endToEnd, reversalAppendOnly: false } }, "end_to_end_invalid"],
        ["lote de outro ensaio", { ...full, endToEnd: { ...endToEnd, batchId: finishedB.id } }, "end_to_end_invalid"],
        ["pendência inventada sem aceite", { ...full, pending: [{ key: digest("held"), table: "reboques", state: "source",
          category: "other" as const, disposition: "accepted" as const, acceptanceRef: digest("x") }] }, "pending_issues_blocking"],
      ];
      const openMarkers = censusRows.filter((row) => row[5] !== "comprovado").map(([marker]) => marker!);
      const openIds = full.traceability.filter(({ id }) => openMarkers.some((marker) =>
        marker.endsWith(".*") ? id.startsWith(marker.slice(0, -1)) : id === marker)).map(({ id }) => id);
      if (openIds.length > 0) {
        const fromOpenCensus = evaluateM09CutoverReadiness({
          ...full,
          evidence: full.evidence.filter(({ itemId }) => !openIds.includes(itemId)),
        });
        assert.equal(fromOpenCensus.status, "blocked");
        assert.ok(fromOpenCensus.blockerCodes.includes("traceability_evidence_invalid"));
        assert.equal(fromOpenCensus.traceability.closed, 151 - openIds.length);
      }

      for (const [label, input, blocker] of subcases) {
        const result = evaluateM09CutoverReadiness(input);
        assert.equal(result.status, "blocked", label);
        assert.ok(result.blockerCodes.includes(blocker as never), `${label}: ${JSON.stringify(result.blockerCodes)}`);
      }
    });

    await t.test("recibo final ready exige toda a cadeia", () => {
      const final = evaluateM09CutoverReadiness(full);
      t.diagnostic(JSON.stringify(final));
      assert.deepEqual(final.blockerCodes, []);
      assert.equal(final.status, "ready");
      assert.deepEqual(final.traceability, { total: 151, closed: 151 });
      assert.deepEqual(final.rehearsals, { total: 2, consistent: true });
      assert.equal(final.sampleChainsClosed, 1);
      assert.equal(final.endToEndClosed, true);
      assert.match(final.reconciliationSha256, /^[a-f0-9]{64}$/);
      assert.match(final.integritySha256, /^[a-f0-9]{64}$/);
      // Vermelho-controle da mutação M9 ("ignorar endToEndClosed=false"): sem a ponta a ponta o recibo
      // reporta endToEndClosed=false e fica blocked; um avaliador que a ignorasse reprova aqui e no T-07C-05.
      const withoutEnd = evaluateM09CutoverReadiness({ ...full, endToEnd: undefined });
      assert.equal(withoutEnd.endToEndClosed, false);
      assert.equal(withoutEnd.status, "blocked");
      assert.ok(withoutEnd.blockerCodes.includes("end_to_end_invalid"));
      assert.deepEqual(evaluateM09CutoverReadiness(full), final, "o recibo é determinístico");
      assert.deepEqual(evaluateM09CutoverReadiness({
        ...full, traceability: [...full.traceability].reverse(), evidence: [...full.evidence].reverse(),
        rehearsals: [...full.rehearsals].reverse().map((run) => ({ ...run, partitions: [...run.partitions].reverse() })),
      }), final, "a ordem das evidências não muda o recibo");
      assert.equal(measuredB.receipt.outcomeSha256, measuredA.receipt.outcomeSha256, "os dois ensaios reais convergem");
      assert.equal(measuredB.reconciliation.status, "ready");
    });

    // T-07B-06: por último, porque acrescenta uma pendência em cada organização e decide a de B.
    await t.test("isolamento A/B vale em leitura e reprocessamento", async () => {
      // Import tardio: estes módulos leem a configuração, que congela em memória se vier antes do modo prisma acima.
      const [{ PrismaLegacyImportIssueRepository }, { LegacyImportIssuesService }] = await Promise.all([
        import("../src/modules/legacy-import/legacy-import-issues-prisma.repository.js"),
        import("../src/modules/legacy-import/legacy-import-issues.service.js"),
      ]);
      const role = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
      assert.deepEqual(role, [{ rolsuper: false, rolbypassrls: false }], "o papel não contorna o isolamento do banco");

      const hold = (tenant_id: string, import_batch_id: string) => admin.legacyImportIssue.create({ data: {
        tenant_id, import_batch_id, source_table: "atendimento", source_key_ref: digest("isolamento A/B"),
        issue_code: "NO_EXIT_DATE", severity: "review", reason: "Registro encerrado sem data de saída preservado para revisão.",
      } });
      const sides = [
        { tenantId: org.tenantId, userId: org.userId, batchId: finishedA.id, input: a.input, hold: await hold(org.tenantId, finishedA.id) },
        { tenantId: tenantB, userId: actorB.id, batchId: finishedB.id, input: b.input, hold: await hold(tenantB, finishedB.id) },
      ];
      const reach = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
      const issues = new LegacyImportIssuesService(new PrismaLegacyImportIssueRepository(h.client), reach, { listYardBranches: async () => [] });
      const actorOf = (side: (typeof sides)[number]) => ({
        tenantId: side.tenantId, userId: side.userId, roles: ["tenant_admin"],
        permissions: ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"],
      }) as unknown as AuthenticatedActor;
      const restricted = new PrismaLegacyImportRepository(h.client);
      const restrictedRunner = new LegacyImportBatchRunner(restricted);
      const ids = (rows: readonly { readonly id: string }[]) => rows.map(({ id }) => id).sort();
      const decision = { state: "resolved" as const, resolutionNote: "Conferido no ensaio" };

      for (const [own, other] of [[sides[0]!, sides[1]!], [sides[1]!, sides[0]!]] as const) {
        const [ownBefore, otherBefore] = [await importedState(admin, own.tenantId), await importedState(admin, other.tenantId)];
        assert.ok(otherBefore.history.length > 0 && otherBefore.maps.length > 0 && otherBefore.workOrders.length > 0);

        // Só o banco: a consulta não cita a organização. Vê tudo o que é próprio e nada do que é alheio.
        const visible = await withTenantRls(h.client, own.tenantId, async (tx) => ({
          batches: (await tx.legacyImportBatch.findMany({ select: { id: true } })).map(({ id }) => id).sort(),
          history: (await tx.historicalRecord.findMany({ select: { id: true } })).map(({ id }) => id).sort(),
          maps: (await tx.legacyRecordMap.findMany({ select: { id: true } })).map(({ id }) => id).sort(),
          issues: (await tx.legacyImportIssue.findMany({ select: { id: true } })).map(({ id }) => id).sort(),
          workOrders: (await tx.workOrder.findMany({ select: { id: true } })).map(({ id }) => id).sort(),
        }));
        assert.deepEqual(visible, { batches: ids(ownBefore.batches), history: ids(ownBefore.history), maps: ids(ownBefore.maps),
          issues: ids(ownBefore.issues), workOrders: ids(ownBefore.workOrders) });
        const touched = await withTenantRls(h.client, own.tenantId, async (tx) => [
          (await tx.legacyImportIssue.updateMany({ where: { id: other.hold.id }, data: { reason: "alterada por outra organização" } })).count,
          (await tx.workOrder.updateMany({ where: { id: otherBefore.workOrders[0]!.id }, data: { title: "alterada por outra organização" } })).count,
          (await tx.legacyRecordMap.deleteMany({ where: { id: otherBefore.maps[0]!.id } })).count,
        ]);
        assert.deepEqual(touched, [0, 0, 0], "o banco não deixa alterar nem apagar o que é alheio");
        await assert.rejects(withTenantRls(h.client, own.tenantId, (tx) => tx.legacyImportIssue.create({ data: {
          tenant_id: other.tenantId, import_batch_id: other.batchId, source_table: "atendimento",
          source_key_ref: digest(["gravação alheia", own.tenantId]), issue_code: "NO_EXIT_DATE", severity: "review", reason: "x",
        } })), /row-level security|42501/i, "o banco recusa gravar em nome de outra organização");

        // Só o filtro do código: a conexão do administrador contorna o banco, e a leitura continua separada.
        for (const repository of [new PrismaLegacyImportRepository(admin), restricted]) {
          assert.equal(await repository.findBatch(own.tenantId, other.batchId), null);
          assert.equal((await repository.findBatch(own.tenantId, own.batchId))?.id, own.batchId);
          const maps = await repository.listRecordMapsBySource(own.tenantId, sourceSystem, "atendimento", "1");
          assert.ok(maps.length > 0);
          assert.ok(maps.every(({ tenant_id }) => tenant_id === own.tenantId), "a mesma chave de origem existe nas duas organizações");
        }

        // Serviço: lista só o próprio e não decide o alheio.
        for (const repository of [new PrismaLegacyImportIssueRepository(admin), new PrismaLegacyImportIssueRepository(h.client)]) {
          const service = new LegacyImportIssuesService(repository, reach, { listYardBranches: async () => [] });
          const listed = (await service.list(actorOf(own), {})).map(({ id }) => id);
          assert.ok(listed.includes(own.hold.id));
          assert.ok(!listed.includes(other.hold.id));
          assert.deepEqual(await service.list(actorOf(own), { batchId: other.batchId }), []);
          await assert.rejects(service.resolve(actorOf(own), other.hold.id, decision), { statusCode: 404, reason: "issue_not_found" });
        }

        // Reprocessamento do lote alheio: recusado antes de qualquer escrita, nos dois lados.
        await assert.rejects(restrictedRunner.run({ ...own.input, existingBatchId: other.batchId }), { message: "legacy_import_batch_not_found" });
        assert.deepEqual(await importedState(admin, own.tenantId), ownBefore);
        assert.deepEqual(await importedState(admin, other.tenantId), otherBefore);
        assert.equal(await admin.auditLog.count({ where: { entity_id: other.hold.id } }), 0, "nenhuma decisão registrada na pendência alheia");
      }

      // B decide a sua pendência e reprocessa o seu lote com o papel restrito: funciona, não duplica e não toca em A.
      const beforeA = await importedState(admin, org.tenantId);
      const beforeB = await importedState(admin, tenantB);
      assert.equal((await issues.resolve(actorOf(sides[1]!), sides[1]!.hold.id, decision)).state, "resolved");
      const replayed = await restrictedRunner.run({ ...b.input, existingBatchId: finishedB.id });
      assert.equal(replayed.state, "done");
      assert.deepEqual(await importedState(admin, org.tenantId), beforeA, "A fica byte a byte como estava");
      const afterB = await importedState(admin, tenantB);
      for (const key of Object.keys(beforeB) as Array<keyof typeof beforeB>) {
        assert.deepEqual(ids(afterB[key]), ids(beforeB[key]), `${key}: o reprocessamento não duplica`);
      }
      assert.equal(afterB.issues.find(({ id }) => id === sides[1]!.hold.id)?.state, "resolved", "o reprocessamento respeita a decisão");
    });
  } finally {
    await cleanupSecondTenant(admin, secondTenant.id).catch(() => undefined);
    await desmontarSessaoReal(h);
  }
});

}
