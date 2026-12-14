// B-LEG-M13-03 F1b — T-F1b-04/06 (-db): o filtro yard_id do estoque é aplicado SOBRE o conjunto que o
// repositório já autorizou (filial OU pátio), sob RLS real (papel NOSUPERUSER NOBYPASSRLS). Ator com
// grant só de filial filtra o pátio da própria filial; pátio de outra filial, de outra organização e
// inexistente respondem de forma IDÊNTICA e sem item/agregado alheio. Só dado fictício.
import "dotenv/config";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

const TENANT_A = "0d130301-0000-4000-8000-0000000000a1";
const TENANT_B = "0d130301-0000-4000-8000-0000000000b1";
const IDS = [TENANT_A, TENANT_B];
const PROFILE = (t: string): string => `0d130301-0001-4000-8000-${t.slice(-12)}`;
const BRANCH_A1 = "0d130301-0002-4000-8000-0000000000a1";
const BRANCH_A2 = "0d130301-0002-4000-8000-0000000000a2";
const BRANCH_B1 = "0d130301-0002-4000-8000-0000000000b1";
const YARD_A1 = "0d130301-0003-4000-8000-0000000000a1";
const YARD_A2 = "0d130301-0003-4000-8000-0000000000a2";
const YARD_B1 = "0d130301-0003-4000-8000-0000000000b1";
const YARD_INEXISTENTE = "0d130301-0003-4000-8000-0000000000ff";
const PROC_A1 = "0d130301-0004-4000-8000-0000000000a1";
const PROC_A2 = "0d130301-0004-4000-8000-0000000000a2";
const PROC_B1 = "0d130301-0004-4000-8000-0000000000b1";
const NOW_DB = new Date("2026-07-04T12:00:00.000Z");
const ENTERED = new Date("2026-01-05T12:00:00.000Z");

const actorA: ReportActor = { tenantId: TENANT_A, userId: "0d130301-0000-4000-8000-0000000000e1", roles: ["manager"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true };
const page = { limit: 50, offset: 0 };

if (!url) {
  test("B-LEG-M13-03 F1b escopo DB requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;

  async function clearOwn(): Promise<void> {
    await admin.processCharge.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.tenant.deleteMany({ where: { id: { in: IDS } } });
  }

  async function seedTenant(tenantId: string, suffix: string, branchId: string, yardId: string, extra?: { branchId: string; yardId: string }): Promise<void> {
    await admin.tenant.create({ data: { id: tenantId, name: `Organização fictícia ${suffix}`, slug: `leg-m13-03-f1b-${suffix}` } });
    await admin.jurisdictionProfile.create({ data: {
      id: PROFILE(tenantId), tenant_id: tenantId, name: `Perfil fictício ${suffix}`, scope: "PUBLIC_AGREEMENT",
      owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
      daily_model: "CALENDAR", daily_cap: "SIX_MONTHS", release_requirements: [],
    } });
    for (const [bId, yId, tag] of [[branchId, yardId, suffix], ...(extra ? [[extra.branchId, extra.yardId, `${suffix}2`]] : [])] as Array<[string, string, string]>) {
      await admin.branch.create({ data: { id: bId, tenant_id: tenantId, name: `Filial fictícia ${tag}`, code: `F-${tag}` } });
      await admin.yard.create({ data: { id: yId, tenant_id: tenantId, branch_id: bId, name: `Pátio fictício ${tag}`, address: `Rua ${tag}`, address_city: "Cidade", address_state: "SP" } });
    }
  }

  async function seedProcess(tenantId: string, processId: string, yardId: string, plate: string, total: string): Promise<void> {
    await admin.impoundProcess.create({ data: {
      id: processId, tenant_id: tenantId, profile_id: PROFILE(tenantId), yard_id: yardId,
      origin_authority: "Autoridade fictícia", vehicle_plate: plate, vehicle_brand: "Marca fictícia",
      vehicle_model: "Modelo fictício", status: "ACTIVE_CUSTODY", entered_at: ENTERED,
      regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
      regime_daily_model: "CALENDAR", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
    } });
    await admin.processCharge.create({ data: {
      id: processId.replace("-0004-", "-0005-"), tenant_id: tenantId, process_id: processId, kind: "REMOVAL",
      quantity: "1", unit_amount: total, total_amount: total, currency: "BRL",
    } });
  }

  before(async () => {
    await clearOwn();
    await seedTenant(TENANT_A, "a", BRANCH_A1, YARD_A1, { branchId: BRANCH_A2, yardId: YARD_A2 });
    await seedTenant(TENANT_B, "b", BRANCH_B1, YARD_B1);
    await seedProcess(TENANT_A, PROC_A1, YARD_A1, "FIA1", "100.00");
    await seedProcess(TENANT_A, PROC_A2, YARD_A2, "FIA2", "200.00");
    await seedProcess(TENANT_B, PROC_B1, YARD_B1, "BSENTINEL", "999.00");
    role = await createEphemeralRole(admin, url);
  });

  after(async () => {
    if (role) await role.drop();
    await clearOwn();
    await admin.$disconnect();
  });

  const soFilialA1 = { async listByUserForTenant() { return [{ scope_type: "BRANCH" as const, branch_id: BRANCH_A1 }]; } };

  test("T-F1b-04-db — yard_id fora do escopo não vaza: filial concedida só enxerga o pátio dela; ator de outra organização vê vazio", async () => {
    assert.ok(role, "papel efêmero criado");
    const service = new ReportService(new PrismaReportRepository(role!.client), soFilialA1);
    const semFiltro = await service.listStock(actorA, { recorte: "estoque" }, page, NOW_DB);
    assert.deepEqual(semFiltro.items.map((item) => item.processId), [PROC_A1], "escopo de filial: só a filial A1");
    assert.equal(semFiltro.totalIntegral, "100.00");
    const alheio = await service.listStock(actorA, { recorte: "estoque", yardId: YARD_A2 }, page, NOW_DB);
    assert.equal(alheio.total, 0);
    assert.equal(alheio.totalIntegral, "0.00");
    assert.equal(alheio.over30.count, 0);
    const bruto = JSON.stringify(alheio);
    assert.ok(!bruto.includes(PROC_A2) && !bruto.includes("FIA2") && !bruto.includes("200.00"));
    // Ator B (RLS de organização) com yard_id de A: vazio, sem processo nem agregado de A.
    const serviceB = new ReportService(new PrismaReportRepository(role!.client));
    const doB = await serviceB.listStock({ ...actorA, tenantId: TENANT_B }, { recorte: "estoque", yardId: YARD_A1 }, page, NOW_DB);
    assert.equal(doB.total, 0);
    assert.ok(!JSON.stringify(doB).includes("FIA1"));
    const proprioB = await serviceB.listStock({ ...actorA, tenantId: TENANT_B }, { recorte: "estoque" }, page, NOW_DB);
    assert.deepEqual(proprioB.items.map((item) => item.processId), [PROC_B1]);
    assert.ok(!JSON.stringify(proprioB).includes("FIA"));
  });

  test("T-F1b-06-db — grant só de filial filtra o pátio da própria filial; pátio de outra filial, de outra organização e inexistente são indistinguíveis", async () => {
    assert.ok(role, "papel efêmero criado");
    const service = new ReportService(new PrismaReportRepository(role!.client), soFilialA1);
    const proprio = await service.listStock(actorA, { recorte: "estoque", yardId: YARD_A1 }, page, NOW_DB);
    assert.deepEqual(proprio.items.map((item) => item.processId), [PROC_A1], "pátio da própria filial passa (união filial/pátio, não só yardIds)");
    assert.equal(proprio.totalIntegral, "100.00");
    assert.equal(proprio.over30.count, 1);
    const outraFilial = await service.listStock(actorA, { recorte: "estoque", yardId: YARD_A2 }, page, NOW_DB);
    const outraOrg = await service.listStock(actorA, { recorte: "estoque", yardId: YARD_B1 }, page, NOW_DB);
    const inexistente = await service.listStock(actorA, { recorte: "estoque", yardId: YARD_INEXISTENTE }, page, NOW_DB);
    assert.deepEqual(outraFilial, inexistente, "outra filial = inexistente");
    assert.deepEqual(outraOrg, inexistente, "outra organização = inexistente");
    assert.equal(inexistente.total, 0);
    assert.ok(!JSON.stringify([outraFilial, outraOrg, inexistente]).includes("BSENTINEL"));
    // fail-closed: lista de escopo vazia ⇒ nada, mesmo com yard_id do próprio pátio.
    const semEscopo = new ReportService(new PrismaReportRepository(role!.client), { async listByUserForTenant() { return []; } });
    assert.equal((await semEscopo.listStock(actorA, { recorte: "estoque", yardId: YARD_A1 }, page, NOW_DB)).total, 0);
  });
}
