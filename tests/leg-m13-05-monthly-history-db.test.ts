import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import {
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import {
  composeMonthlyAuthorityCustody,
  matchesPreviousAgreement,
  readMonthlyAuthorityHistory,
} from "../src/modules/reports/monthly-authority.history.js";

const zone = "America/Sao_Paulo";
const november = { month: "2026-11", dateMode: "both" } as const;
const sourceSystem = LEGACY_ARCHIVE_SOURCE_SYSTEM;

async function seedCatalog(db: PrismaClient) {
  const tenant_id = randomUUID();
  await db.tenant.create({ data: { id: tenant_id, slug: `history-${tenant_id}`, name: "Acervo sintético" } });
  return withTenantRls(db, tenant_id, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id, code: "F1", name: "Filial" } });
    const yard = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "A", address: "Rua A" } });
    const otherYard = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "B", address: "Rua B" } });
    const root = await tx.authorityUnit.create({ data: { tenant_id, kind: "ORGAO", name: "Órgão" } });
    const unit = await tx.authorityUnit.create({ data: {
      tenant_id, kind: "DELEGACIA", name: "Unidade", parent_unit_id: root.id,
    } });
    const sibling = await tx.authorityUnit.create({ data: {
      tenant_id, kind: "DELEGACIA", name: "Irmã", parent_unit_id: root.id,
    } });
    const vehicleType = await tx.vehicleType.create({ data: { tenant_id, name: "Passeio", category: "CAR" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
    const batch = await tx.legacyImportBatch.create({ data: {
      tenant_id, source_snapshot: "history", extractor_version: "1", transformer_version: "1",
      dictionary_version: "1", scope: "organization", state: "done",
    } });
    const user = await tx.user.create({ data: { tenant_id, name: "Leitor", email: `${tenant_id}@example.test`, status: "active" } });
    await tx.userAccessScope.create({ data: {
      tenant_id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
    } });
    const map = (source_table: string, source_key: string, target_model: string, target_id: string) => ({
      tenant_id, source_system: sourceSystem, source_table, source_key, source_key_normalized: source_key,
      target_model, target_id, relation_type: "1:1", import_batch_id: batch.id,
    });
    await tx.legacyRecordMap.createMany({ data: [
      map("patios", "1", "Yard", yard.id), map("patios", "2", "Yard", otherYard.id),
      map("uop", "1", "AuthorityUnit", unit.id), map("uop", "2", "AuthorityUnit", sibling.id),
      map("uop", "3", "AuthorityUnit", unit.id), map("uop", "3", "AuthorityUnit", sibling.id),
      map("tipo_veiculo_empresa", "1", "VehicleType", vehicleType.id),
    ] });
    const actor = { tenantId: tenant_id, userId: user.id, email: user.email, roles: [], authType: "jwt" } as const;
    return { tenantId: tenant_id, branch, yard, otherYard, root, unit, sibling, vehicleType, profile, actor, map };
  });
}

type Catalog = Awaited<ReturnType<typeof seedCatalog>>;
type CardOptions = {
  payload?: Prisma.InputJsonObject;
  recordClass?: string;
  processId?: string;
  loadProcessId?: string;
};

async function card(tx: Prisma.TransactionClient, catalog: Catalog, sourceKey: string, options: CardOptions = {}) {
  const record = await tx.historicalRecord.create({ data: {
    tenant_id: catalog.tenantId, branch_id: catalog.branch.id, source_system: sourceSystem,
    source_table: "veiculos", source_key: sourceKey, business_date: null,
    record_class: options.recordClass ?? "historical", period_state: "historical",
    payload_schema_version: "veiculos@2",
    payload: {
      ve_id: sourceKey, ve_empresa: "1", ve_patio: "001", ve_uop: 1, ve_tipo_veiculo: "1",
      ve_apagado: "N", ve_data_entrada: "2026-11-03", ve_data_saida: "2026-11-05",
      ve_veic_placa: "ABC1D23", ve_drv: "000123", ve_prop_end: "fora da projeção",
      ...options.payload,
    },
  } });
  if (options.processId !== undefined) {
    await tx.historicalLink.create({ data: {
      tenant_id: catalog.tenantId, historical_record_id: record.id, target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
      target_entity_id: options.processId, relation: PROMOTION_LINK_RELATION, match_confidence: "exact",
    } });
  }
  if (options.loadProcessId !== undefined) {
    await tx.legacyRecordMap.create({ data: catalog.map("veiculos", sourceKey, "ImpoundProcess", options.loadProcessId) });
  }
  return record.id;
}

async function live(tx: Prisma.TransactionClient, catalog: Catalog, code: string, options: {
  unitId?: string;
  yardId?: string;
  exit?: boolean;
  enteredAt?: Date | null;
} = {}) {
  const tenant_id = catalog.tenantId;
  const yard_id = options.yardId ?? catalog.yard.id;
  const order = options.enteredAt === null ? null : await tx.workOrder.create({ data: {
    tenant_id, yard_id, authority_unit_id: options.unitId ?? catalog.unit.id, code, title: code,
  } });
  const profile = catalog.profile;
  const process = await tx.impoundProcess.create({ data: {
    tenant_id, yard_id, branch_id: catalog.branch.id, profile_id: profile.id, origin_authority: "Orgão sintético",
    service_order_id: order?.id, entered_at: options.enteredAt === undefined ? new Date("2026-11-03T03:00:00Z") : options.enteredAt,
    status: options.enteredAt === null ? "CLOSED" : options.exit ? "RELEASED" : "ACTIVE_CUSTODY",
    vehicle_type_id: catalog.vehicleType.id, vehicle_plate: "ABC1D23",
    regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
    regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
    regime_auction_edict_business_days: profile.auction_edict_business_days, regime_daily_model: profile.daily_model,
    regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
  } });
  if (options.exit) {
    await tx.processExit.create({ data: {
      tenant_id, process_id: process.id, kind: "OTHER_DESTINATION",
      destination_type: "OTHER", destination_label: "Destino sintético", created_by: catalog.actor.userId,
      exit_at: new Date("2026-11-05T03:00:00Z"), recorded_at: new Date("2026-11-05T03:00:00Z"),
    } });
  }
  return process.id;
}

function count(recolhidos: number, liberados: number, emPatio: number) {
  return { recolhidos, liberados, emPatio };
}

test("T-MO-06/08/09/10: composição mensal com acervo persistido", async (t) => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL do Postgres 16 migrado é obrigatória");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { PrismaMonthlyAuthorityRepository } = await import("../src/modules/reports/monthly-authority.repository.js");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const repository = new PrismaMonthlyAuthorityRepository(db, async () => zone);
  const a = await seedCatalog(db);
  for (const org of [await seedCatalog(db), await seedCatalog(db)]) {
    await withTenantRls(db, org.tenantId, (tx) => card(tx, org, "1"));
  }
  const ids = await withTenantRls(db, a.tenantId, async (tx) => {
    const closed = await card(tx, a, "1", { payload: { ve_trans_conv_ant: "S" } });
    const stock = await card(tx, a, "2", { payload: { ve_trans_conv_ant: "N", ve_data_saida: "2026-12-01" } });
    const exitOnly = await card(tx, a, "3", { payload: { ve_data_entrada: "2026-10-31", ve_hora_saida: "23:58:59" } });
    await card(tx, a, "4", { recordClass: "test" });
    await card(tx, a, "14", { recordClass: "structure_only" });
    await card(tx, a, "5", { payload: { ve_apagado: null } });
    await card(tx, a, "6", { payload: { ve_apagado: "S" } });
    await card(tx, a, "7", { payload: { ve_uop: 2 } });
    await card(tx, a, "8", { payload: { ve_uop: 99 } });
    await card(tx, a, "9", { payload: { ve_uop: 3 } });
    await card(tx, a, "10", { payload: { ve_patio: 2 } });
    await card(tx, a, "11", { payload: { ve_patio: 99 } });
    await card(tx, a, "12", { payload: { ve_tipo_veiculo: 99 } });
    await card(tx, a, "13", { payload: { ve_data_entrada: "0000-00-00", ve_data_saida: "2026-11-31" } });

    const promoted = await live(tx, a, "promoted", { exit: true });
    const promotedHistory = await card(tx, a, "21", { processId: promoted, loadProcessId: promoted,
      payload: { ve_trans_conv_ant: "S" } });
    const loaded = await live(tx, a, "loaded");
    const loadedHistory = await card(tx, a, "22", { loadProcessId: loaded,
      payload: { ve_trans_conv_ant: "N", ve_data_saida: "2026-12-01" } });
    const unknown = await live(tx, a, "unknown", { exit: true, enteredAt: new Date("2026-10-31T03:00:00Z") });
    const unknownHistory = await card(tx, a, "25", { processId: unknown,
      payload: { ve_trans_conv_ant: "?", ve_data_entrada: "2026-10-31" } });
    const inaccessible = await live(tx, a, "inaccessible", { unitId: a.sibling.id, yardId: a.otherYard.id });
    const inaccessibleHistory = await card(tx, a, "23", { processId: inaccessible });
    const ambiguousTarget = await live(tx, a, "ambiguous", { yardId: a.otherYard.id });
    const ambiguousHistory = await card(tx, a, "24", { processId: randomUUID(), loadProcessId: ambiguousTarget });
    return { closed, stock, exitOnly, promoted, promotedHistory, loaded, loadedHistory, unknown, unknownHistory, inaccessibleHistory, ambiguousHistory };
  });

  const filters = { ...november, authorityUnitId: a.unit.id, yardId: a.yard.id, vehicleTypeId: a.vehicleType.id };
  const context = { credentialId: randomUUID(), credKey: "sintetica", ip: "127.0.0.1", unitIds: [a.unit.id] };
  const expected = [ids.closed, ids.stock, ids.exitOnly, ids.promoted, ids.loaded, ids.unknown];

  await t.test("T-MO-06: E/S/T, competência civil e contagens canônicas antes da paginação", async () => {
    const both = await repository.readPortal(a.tenantId, context, filters);
    assert.deepEqual(both.rows.map(({ processId }) => processId).sort(), [...expected].sort());
    assert.deepEqual(both.totals, count(4, 4, 2));
    assert.equal(both.rows.find(({ processId }) => processId === ids.exitOnly)?.position.exit?.at.toISOString(),
      "2026-11-06T02:58:59.000Z");
    for (const [dateMode, total] of [["entry", 4], ["exit", 4], ["both", 6]] as const) {
      const page = await repository.readPortal(a.tenantId, context, { ...filters, dateMode }, { offset: 1, limit: 1 });
      assert.equal(page.total, total);
      assert.equal(page.rows.length, 1);
      assert.deepEqual(page.totals, both.totals);
    }
  });

  await t.test("T-MO-06: marcador explícito nos dois braços, linhas e três contagens", async () => {
    const liveIds = new Set<string>([ids.promoted, ids.loaded, ids.unknown]);
    for (const [marker, expectedIds, totals] of [
      [undefined, expected, count(4, 4, 2)],
      [true, [ids.closed, ids.promoted], count(2, 2, 0)],
      [false, [ids.stock, ids.loaded], count(2, 0, 2)],
    ] as const) {
      const result = await repository.readPortal(a.tenantId, context, {
        ...filters, transferredFromPreviousAgreement: marker,
      });
      assert.deepEqual(result.rows.map(({ processId }) => processId).sort(), [...expectedIds].sort());
      assert.deepEqual(result.totals, totals);
      assert.equal(result.rows.filter(({ processId }) => liveIds.has(processId)).length, marker === undefined ? 3 : 1);
      assert.equal(result.rows.filter(({ processId }) => !liveIds.has(processId)).length, marker === undefined ? 3 : 1);
    }
  });

  await t.test("T-MO-08/09 (M-MO-07): pátio, unidade, catálogo e organizações", async () => {
    const { authorityUnitId: _explicitUnit, ...implicitUnit } = filters;
    const result = await repository.readPortal(a.tenantId, context, implicitUnit);
    assert.deepEqual(result.rows.map(({ processId }) => processId).sort(), [...expected].sort());
    assert.deepEqual(result.totals, count(4, 4, 2));
    const descendants = await repository.readConsole(a.actor, { ...filters, authorityUnitId: a.root.id });
    assert.equal(descendants.total, 7);
    assert.equal((await repository.readPortal(a.tenantId, context, { ...filters, authorityUnitId: a.sibling.id })).total, 0);
    assert.equal((await repository.readPortal(a.tenantId, { ...context, unitIds: [] }, filters)).total, 0);
  });

  await t.test("T-MO-10 (M-MO-10): dois processos da mesma placa e baixa própria do promovido", async () => {
    const result = await repository.readPortal(a.tenantId, context, filters);
    assert.equal(result.total, 6);
    assert.equal(result.rows.some(({ processId }) => processId === ids.promotedHistory || processId === ids.loadedHistory), false);
    assert.equal(result.history.find(({ identity }) => identity.recordId === ids.promotedHistory)?.promotedProcessId, ids.promoted);
    assert.equal(result.history.find(({ identity }) => identity.recordId === ids.loadedHistory)?.promotedProcessId, ids.loaded);
    assert.equal(result.history.find(({ identity }) => identity.recordId === ids.unknownHistory)?.transferredFromPreviousAgreement, null);
    assert.equal(result.history.some(({ identity }) => identity.recordId === ids.inaccessibleHistory
      || identity.recordId === ids.ambiguousHistory), false);
    const closed = result.history.find(({ identity }) => identity.recordId === ids.closed);
    assert.equal(closed?.identity.companyKey, "1");
    assert.equal(closed?.vehicle.drv, "000123");
    assert.equal(closed?.vehicle.plate, "ABC1D23");
    assert.doesNotMatch(JSON.stringify(closed), /fora da projeção/);
  });
  await t.test("T-MO-10: carga encerrada sem entrada nativa conserva a data factual", async () => {
    const isolated = await seedCatalog(db);
    const { processId, recordId } = await withTenantRls(db, isolated.tenantId, async (tx) => {
      const processId = await live(tx, isolated, "encerrado-de-carga", { enteredAt: null });
      const recordId = await card(tx, isolated, "1", { loadProcessId: processId,
        payload: { ve_data_entrada: "2026-10-31", ve_status: 6 } });
      return { processId, recordId };
    });
    const result = await repository.readPortal(isolated.tenantId, { ...context, unitIds: [isolated.unit.id] }, {
      ...november, dateMode: "exit", yardId: isolated.yard.id,
    });
    assert.deepEqual(result.rows.map((row) => [row.processId, row.historicalRecordId]), [[processId, recordId]]);
    assert.deepEqual(result.totals, count(0, 1, 0));
    assert.equal(result.history[0]?.promotedProcessId, processId);
    assert.equal(result.history[0]?.vehicle.status, "Retirado pelo Proprietário");
  });
});

// Exercita a composição com as linhas que o leitor entrega depois dos filtros SQL.
test("M-MO-10 composição focal: preserva a chave da ficha e uma linha por processo", async () => {
  const window = { from: new Date("2026-11-01T03:00:00Z"), toExclusive: new Date("2026-12-01T03:00:00Z") };
  const request = { tenantId: "tenant", window, timeZone: zone, allowedYardIds: ["yard"], unitIds: ["unit"], filters: {} };
  const source = {
    source_system: sourceSystem, yard_id: "yard", yard_name: "Pátio", unit_id: "unit", unit_name: "Unidade",
    vehicle_type_id: null, vehicle_type_name: null,
    entry_date: "2026-10-31", entry_time: null, exit_date: "2026-11-05", exit_time: "23:58:59",
    open_custody: false, source_fields: { companyKey: 7, plate: "ABC1D23", drv: "000123", brand: { invalid: "private" } },
  };
  const tx = { $queryRaw: async () => [
    { ...source, record_id: "archive", source_key: "1", promoted_process_id: "live", explicit_marker: true },
    { ...source, record_id: "distinct", source_key: "2", promoted_process_id: null, explicit_marker: null,
      entry_date: "2026-11-05", entry_time: "16:00", exit_time: null },
  ] } as unknown as Prisma.TransactionClient;
  const history = await readMonthlyAuthorityHistory(tx, request, ["live"]);
  const [linked, distinct] = history;
  assert.equal(linked?.identity.companyKey, "7");
  assert.equal(linked?.vehicle.brand, null);
  assert.equal(linked?.vehicle.drv, "000123");
  assert.equal(linked?.position.exit?.at.toISOString(), "2026-11-06T02:58:59.000Z");
  assert.ok(linked && distinct);
  assert.equal(distinct.position.liberado, true);
  assert.equal(linked.identity.recordId, "archive");
  assert.equal(linked.promotedProcessId, "live");
  const rows = composeMonthlyAuthorityCustody([{ processId: "live", position: linked.position }], history);
  assert.deepEqual(rows.map(({ processId }) => processId), ["live", "distinct"]);
  assert.deepEqual(rows.filter((row) => matchesPreviousAgreement(row, true)).map(({ processId }) => processId), ["live"]);
  assert.equal(rows.filter((row) => matchesPreviousAgreement(row, false)).length, 0);
  assert.equal(rows.filter((row) => matchesPreviousAgreement(row, undefined)).length, 2);
});


test("T-MO-04/05: o marcador legado de saída ausente preserva custódia comprovada no corte", async () => {
  const window = { from: new Date("2026-11-01T03:00:00Z"), toExclusive: new Date("2026-12-01T03:00:00Z") };
  const request = { tenantId: "tenant", window, timeZone: zone, allowedYardIds: ["yard"], unitIds: undefined, filters: {} };
  const source = {
    source_system: sourceSystem, yard_id: "yard", yard_name: "Pátio", unit_id: null, unit_name: null,
    vehicle_type_id: null, vehicle_type_name: null, promoted_process_id: null, explicit_marker: null,
    entry_date: "2026-11-05", entry_time: "16:00", exit_time: null,
    open_custody: true, source_fields: {},
  };
  const tx = { $queryRaw: async () => [
    { ...source, record_id: "sentinela", source_key: "1", exit_date: "0000-00-00" },
    { ...source, record_id: "ausente", source_key: "2", exit_date: null },
    { ...source, record_id: "invalida", source_key: "3", exit_date: "2026-11-31" },
    { ...source, record_id: "saida", source_key: "4", exit_date: "2026-11-20" },
    { ...source, record_id: "encerrada", source_key: "5", exit_date: "0000-00-00", open_custody: false },
    { ...source, record_id: "sentinela-com-hora", source_key: "6", exit_date: "0000-00-00 00:00:00" },
  ] } as unknown as Prisma.TransactionClient;

  const history = await readMonthlyAuthorityHistory(tx, request, []);
  const rows = composeMonthlyAuthorityCustody([], history);
  const stock = rows.filter(({ position }) => position.inYardId !== null).map(({ processId }) => processId);
  assert.deepEqual(stock, ["sentinela", "ausente", "sentinela-com-hora"]);
  assert.deepEqual(rows.filter(({ position }) => position.liberado).map(({ processId }) => processId), ["saida"]);
});
