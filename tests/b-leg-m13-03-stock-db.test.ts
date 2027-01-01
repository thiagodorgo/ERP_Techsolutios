// B-LEG-M13-03 F1 — testes -db do estoque em custódia: T-isol-db (RLS real sob papel NOSUPERUSER
// NOBYPASSRLS, Emenda C747 F9a via createEphemeralRole), allowlist de caso judicial no recorte
// fora_do_estoque e T-perf (Emenda C747 F4: ≥ 100.000 linhas de encargo, ≥ 1.000 processos,
// elapsed < 10 s, conjunto+totais em ≤ 2 consultas, independente de limit/offset). Só dado fictício.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

const TENANT_A = "0d130300-0000-4000-8000-0000000000a1";
const TENANT_B = "0d130300-0000-4000-8000-0000000000b1";
const TENANT_P = "0d130300-0000-4000-8000-0000000000c1";
const IDS = [TENANT_A, TENANT_B, TENANT_P];
const PROFILE = (t: string): string => `0d130300-0001-4000-8000-${t.slice(-12)}`;
const YARD = (t: string): string => `0d130300-0002-4000-8000-${t.slice(-12)}`;
const PROC_A1 = "0d130300-0003-4000-8000-0000000000a1";
const PROC_A_RESTRICTED = "0d130300-0003-4000-8000-0000000000a2";
const PROC_B1 = "0d130300-0003-4000-8000-0000000000b1";
const RESTR_A1 = "0d130300-0004-4000-8000-0000000000a1";
// Instante FIXO das leituras: dias determinístico (SP sem DST desde 2019; entrada 05/01/2026 12:00Z).
const NOW_DB = new Date("2026-07-04T12:00:00.000Z");
const ENTERED = new Date("2026-01-05T12:00:00.000Z");
const PERF_PROCESS_COUNT = 1_200;
const PERF_CHARGES_PER_PROCESS = 100;

const actorA: ReportActor = {
  tenantId: TENANT_A,
  userId: "0d130300-0000-4000-8000-0000000000u1",
  roles: ["manager"],
  permissions: ["reports:read", "reports:money:read"],
  explicitPermissions: true,
};

if (!url) {
  test("B-LEG-M13-03 estoque DB requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;

  async function clearOwn(): Promise<void> {
    await admin.processCharge.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.processLegalRestriction.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.tenant.deleteMany({ where: { id: { in: IDS } } });
  }

  async function seedTenant(tenantId: string, slugSuffix: string): Promise<void> {
    await admin.tenant.create({ data: { id: tenantId, name: `Organização fictícia ${slugSuffix}`, slug: `leg-m13-03-${slugSuffix}` } });
    await admin.jurisdictionProfile.create({ data: {
      id: PROFILE(tenantId), tenant_id: tenantId, name: `Perfil fictício ${slugSuffix}`, scope: "PUBLIC_AGREEMENT",
      owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
      daily_model: "CALENDAR", daily_cap: "SIX_MONTHS", release_requirements: [],
    } });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
    await admin.yard.create({ data: {
      id: YARD(tenantId), tenant_id: tenantId, branch_id: branchId, name: `Pátio fictício ${slugSuffix}`, address: `Rua ${slugSuffix}`,
      address_city: "Cidade", address_state: "SP",
    } });
  }

  async function seedProcess(tenantId: string, processId: string, plate: string, status: string): Promise<void> {
    await admin.impoundProcess.create({ data: {
      id: processId, tenant_id: tenantId, profile_id: PROFILE(tenantId), yard_id: YARD(tenantId),
      origin_authority: "Autoridade fictícia", vehicle_plate: plate, vehicle_brand: "Marca fictícia",
      vehicle_model: "Modelo fictício", status, entered_at: ENTERED,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "CALENDAR", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
  }

  async function seedCharge(tenantId: string, chargeId: string, processId: string, kind: string, total: string, periodSeq?: number): Promise<void> {
    await admin.processCharge.create({ data: {
      id: chargeId, tenant_id: tenantId, process_id: processId, kind,
      ...(periodSeq === undefined ? {} : { period_seq: periodSeq, ref_date: new Date(Date.UTC(2026, 0, 5 + periodSeq)) }),
      quantity: "1", unit_amount: total, total_amount: total, currency: "BRL",
    } });
  }

  before(async () => {
    await clearOwn();
    await seedTenant(TENANT_A, "a");
    await seedTenant(TENANT_B, "b");
    await seedProcess(TENANT_A, PROC_A1, "FICA1", "ACTIVE_CUSTODY");
    await seedProcess(TENANT_A, PROC_A_RESTRICTED, "RESTR-A", "ACTIVE_CUSTODY");
    await seedProcess(TENANT_B, PROC_B1, "BSENTINEL", "ACTIVE_CUSTODY");
    await admin.processLegalRestriction.create({ data: {
      id: RESTR_A1, tenant_id: TENANT_A, process_id: PROC_A_RESTRICTED, type: "THEFT",
      reason: "Motivo fictício", origin: "MANUAL", valid_from: new Date("2026-01-01T12:00:00.000Z"),
      valid_to: null, case_number: "CASE-SENTINEL-A-DO-NOT-LEAK",
    } });
    // A1: REMOVAL 100,00 + DAILY×2 10,00 → integral e capped 120,00 · B1: REMOVAL 999,00 (sentinela).
    await seedCharge(TENANT_A, "0d130300-0005-4000-8000-0000000000a1", PROC_A1, "REMOVAL", "100.00");
    await seedCharge(TENANT_A, "0d130300-0005-4000-8000-0000000000a2", PROC_A1, "DAILY", "10.00", 1);
    await seedCharge(TENANT_A, "0d130300-0005-4000-8000-0000000000a3", PROC_A1, "DAILY", "10.00", 2);
    await seedCharge(TENANT_A, "0d130300-0005-4000-8000-0000000000a4", PROC_A_RESTRICTED, "REMOVAL", "555.00");
    await seedCharge(TENANT_B, "0d130300-0005-4000-8000-0000000000b1", PROC_B1, "REMOVAL", "999.00");
    role = await createEphemeralRole(admin, url);
  });

  after(async () => {
    if (role) await role.drop();
    await clearOwn();
    await admin.$disconnect();
  });

  test("T-isol-db — sob papel NOSUPERUSER NOBYPASSRLS a soma do estoque não cruza tenant (RLS real)", async () => {
    assert.ok(role, "papel efêmero criado");
    const repository = new PrismaReportRepository(role!.client);
    const leituraA = await repository.listStock({ tenantId: TENANT_A, recorte: "estoque", now: NOW_DB });
    assert.deepEqual(leituraA.processes.map((row) => row.processId), [PROC_A1]);
    const brutoA = JSON.stringify(leituraA.processes);
    assert.ok(!brutoA.includes("BSENTINEL"), "sentinela do tenant B nunca aparece na leitura de A");

    const serviceA = new ReportService(repository);
    const resultadoA = await serviceA.listStock(actorA, { recorte: "estoque" }, { limit: 50, offset: 0 }, NOW_DB);
    assert.equal(resultadoA.total, 1);
    assert.equal(resultadoA.totalIntegral, "120.00");
    assert.equal(resultadoA.totalCapped, "120.00");
    assert.equal(resultadoA.items[0]!.integralDue, "120.00");
    assert.equal(resultadoA.items[0]!.days, 181, "datas locais 05/01..04/07/2026 em America/Sao_Paulo");

    const leituraB = await repository.listStock({ tenantId: TENANT_B, recorte: "estoque", now: NOW_DB });
    assert.deepEqual(leituraB.processes.map((row) => row.processId), [PROC_B1]);
    const serviceB = new ReportService(repository);
    const resultadoB = await serviceB.listStock({ ...actorA, tenantId: TENANT_B }, { recorte: "estoque" }, { limit: 50, offset: 0 }, NOW_DB);
    assert.equal(resultadoB.totalIntegral, "999.00", "cada organização soma só as próprias linhas");
    assert.ok(!JSON.stringify(resultadoB).includes("FICA1"));
  });

  test("T-isol-db/allowlist — recorte fora_do_estoque não vaza caso judicial da restrição", async () => {
    assert.ok(role, "papel efêmero criado");
    const service = new ReportService(new PrismaReportRepository(role!.client));
    const fora = await service.listStock(actorA, { recorte: "fora_do_estoque" }, { limit: 50, offset: 0 }, NOW_DB);
    assert.deepEqual(fora.items.map((item) => item.processId), [PROC_A_RESTRICTED]);
    assert.equal(fora.items[0]!.hasActiveExclusion, true);
    assert.equal(fora.total, 0);
    assert.equal(fora.totalIntegral, "0.00");
    assert.equal(fora.totalCapped, "0.00");
    assert.ok(!("integralDue" in fora.items[0]!));
    const bruto = JSON.stringify(fora);
    assert.ok(!bruto.includes("CASE-SENTINEL-A-DO-NOT-LEAK"), "case_number nunca aparece");
    assert.ok(!bruto.includes("case_number") && !bruto.includes("caseNumber"));
    assert.ok(!bruto.includes(TENANT_A), "tenant_id nunca aparece");
  });

  test("T-TETO-DB: estoque usa o teto do processo e os dias recebidos no legado", async () => {
    const processId = randomUUID();
    const batchId = randomUUID();
    await seedProcess(TENANT_A, processId, "TETO123", "ACTIVE_CUSTODY");
    const charges = Array.from({ length: 181 }, (_, index) => ({
      id: randomUUID(), tenant_id: TENANT_A, process_id: processId, kind: "DAILY",
      period_seq: index + 1, ref_date: new Date(Date.UTC(2026, 0, 5 + index)),
      quantity: "1.00", unit_amount: "10.00", total_amount: "10.00", currency: "BRL",
    }));
    try {
      await admin.processCharge.createMany({ data: charges });
      await admin.processCharge.create({ data: {
        tenant_id: TENANT_A, process_id: processId, kind: "ADJUSTMENT", quantity: "1.00",
        unit_amount: "2.00", total_amount: "-2.00", currency: "BRL", description: "Desconto autorizado",
        adjustment_of_charge_id: charges[180]!.id,
      } });
      const service = new ReportService(new PrismaReportRepository(admin));
      const read = async () => (await service.listStock(actorA, { recorte: "estoque" }, { limit: 50, offset: 0 }, NOW_DB)).items.find((item) => item.processId === processId)!;
      assert.equal((await read()).integralDue, "1800.00");
      assert.equal((await read()).cappedDue, "1800.00");
      await admin.legacyImportBatch.create({ data: {
        id: batchId, tenant_id: TENANT_A, source_snapshot: processId, extractor_version: "1",
        transformer_version: "1", dictionary_version: "1", scope: "archive",
      } });
      await admin.legacyRecordMap.create({ data: {
        tenant_id: TENANT_A, source_system: "patio_legacy", source_table: "veiculos", source_key: processId,
        source_key_normalized: processId, target_model: "ImpoundProcess", target_id: processId,
        relation_type: "1:1", import_batch_id: batchId,
      } });
      await admin.legacyBilledPeriodCheck.create({ data: {
        tenant_id: TENANT_A, impound_process_id: processId, status: "confirmed", checked_by: randomUUID(),
        legacy_billed_through: new Date("2026-01-24T00:00:00Z"), other_charges: "none", other_charge_ids: [],
      } });
      const before = await admin.processCharge.findMany({ where: { tenant_id: TENANT_A, process_id: processId }, orderBy: { id: "asc" } });
      assert.equal((await read()).integralDue, "1600.00");
      assert.equal((await read()).cappedDue, "1600.00");
      assert.deepEqual(await admin.processCharge.findMany({ where: { tenant_id: TENANT_A, process_id: processId }, orderBy: { id: "asc" } }), before);
    } finally {
      await admin.legacyBilledPeriodCheck.deleteMany({ where: { tenant_id: TENANT_A, impound_process_id: processId } });
      await admin.legacyRecordMap.deleteMany({ where: { tenant_id: TENANT_A, target_id: processId } });
      await admin.legacyImportBatch.deleteMany({ where: { tenant_id: TENANT_A, id: batchId } });
      await admin.processCharge.deleteMany({ where: { tenant_id: TENANT_A, process_id: processId } });
      await admin.impoundProcess.deleteMany({ where: { tenant_id: TENANT_A, id: processId } });
    }
  });

  test("T-perf — 120 mil linhas de encargo: ≤ 2 consultas, totais do conjunto e página em < 10 s", async () => {
    await seedTenant(TENANT_P, "p");
    // Massa sintética por SQL de conjunto (≥ 1.000 processos, ≥ 100.000 linhas de encargo — F4).
    await admin.$executeRaw`
      INSERT INTO impound_processes (id, tenant_id, profile_id, yard_id, origin_authority, vehicle_plate,
        status, entered_at, regime_scope, regime_owner_notif_days, regime_notice_edict_day,
        regime_auction_eligible_day, regime_auction_edict_business_days, regime_daily_model,
        regime_daily_cap, regime_release_requirements, created_at, updated_at)
      SELECT ('0d130300-0010-4000-8000-' || lpad(i::text, 12, '0'))::uuid, ${TENANT_P}::uuid,
        ${PROFILE(TENANT_P)}::uuid, ${YARD(TENANT_P)}::uuid, 'Autoridade fictícia', 'PERF' || i,
        'ACTIVE_CUSTODY', ${ENTERED}, 'PUBLIC_AGREEMENT', 5, 10, 60, 15, 'CALENDAR', 'SIX_MONTHS',
        '[]'::jsonb, now(), now()
      FROM generate_series(1, ${PERF_PROCESS_COUNT}) AS i
    `;
    await admin.$executeRaw`
      INSERT INTO process_charges (id, tenant_id, process_id, kind, period_seq, ref_date, quantity,
        unit_amount, total_amount, currency, created_at, updated_at)
      SELECT ('0d130300-0011-4000-8000-' || lpad(((i - 1) * ${PERF_CHARGES_PER_PROCESS} + j)::text, 12, '0'))::uuid,
        ${TENANT_P}::uuid, ('0d130300-0010-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
        'DAILY', j, DATE '2026-01-05' + (j - 1), 1, 10, 10, 'BRL', now(), now()
      FROM generate_series(1, ${PERF_PROCESS_COUNT}) AS i, generate_series(1, ${PERF_CHARGES_PER_PROCESS}) AS j
    `;
    const linhas = await admin.processCharge.count({ where: { tenant_id: TENANT_P } });
    assert.ok(linhas >= 100_000, `massa sintética tem ${linhas} linhas (≥ 100.000)`);
    assert.ok(PERF_PROCESS_COUNT >= 1_000, "≥ 1.000 processos");

    const repository = new PrismaReportRepository(admin);
    const consulta = await repository.listStock({ tenantId: TENANT_P, recorte: "estoque", now: NOW_DB });
    assert.equal(consulta.processes.length, PERF_PROCESS_COUNT);
    assert.ok(consulta.queryCount <= 2, `conjunto resolvido em ${consulta.queryCount} consultas (≤ 2)`);

    const actorP = { ...actorA, tenantId: TENANT_P };
    const service = new ReportService(repository);
    const startedAt = performance.now();
    const primeira = await service.listStock(actorP, { recorte: "estoque" }, { limit: 50, offset: 0 }, NOW_DB);
    const elapsedMs = performance.now() - startedAt;
    assert.ok(elapsedMs < 10_000, `consulta paginada levou ${elapsedMs.toFixed(0)} ms (< 10.000)`);
    assert.equal(primeira.items.length, 50);
    assert.equal(primeira.total, PERF_PROCESS_COUNT);
    // 1.200 processos × 100 diárias × 10,00 = 1.200.000,00 — totais do CONJUNTO, não da página (M3).
    assert.equal(primeira.totalIntegral, "1200000.00");
    assert.equal(primeira.totalCapped, "1200000.00");

    const doMeio = await service.listStock(actorP, { recorte: "estoque" }, { limit: 50, offset: 600 }, NOW_DB);
    assert.equal(doMeio.totalIntegral, primeira.totalIntegral, "totais independem de limit/offset");
    assert.equal(doMeio.totalCapped, primeira.totalCapped);
    assert.equal(doMeio.items.length, 50);
    assert.notDeepEqual(doMeio.items.map((item) => item.processId), primeira.items.map((item) => item.processId));

    const segunda = await repository.listStock({ tenantId: TENANT_P, recorte: "estoque", now: NOW_DB });
    assert.ok(segunda.queryCount <= 2, `segunda chamada também ≤ 2 consultas (${segunda.queryCount})`);
  });
}