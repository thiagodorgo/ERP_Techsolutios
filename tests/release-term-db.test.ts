import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { buildPrismaReleaseTermReaders, ReleaseService } from "../src/modules/release/release.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertYardFixturePhase, historicalYardFixture, runHistoricalYardFixture } from "./helpers/yard-branch-f10-drill.js";

const url = process.env.DATABASE_URL;
const A = "00000613-0001-4000-8000-000000000001";
const B = "00000613-0001-4000-8000-000000000002";
const C = "00000613-0001-4000-8000-000000000003";
const IDS = [A, B, C] as const;

if (!url) {
  test("F2a termo DB requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let service: ReleaseService;
  let processService: ImpoundService;
  const rows: Array<{ tenantId: string; userId: string; processId: string; yardId: string; branchId: string }> = [];

  async function clearOwn(): Promise<void> {
    await admin.impoundRelease.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.user.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [...IDS] } } });
  }

  before(async () => {
    await assertYardFixturePhase(admin);
    await clearOwn();
    for (const [index, tenantId] of IDS.entries()) {
      const letter = "abc"[index]!;
      await admin.tenant.create({ data: { id: tenantId, name: `Organização fictícia ${letter}`, slug: `leg-imp-f2-0001-${letter}` } });
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Usuário fictício ${letter}`, email: `f2a-term-${letter}@example.invalid` } });
      const profile = await admin.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name: `Perfil fictício ${letter}`, scope: "PUBLIC_AGREEMENT", owner_notif_days: 5,
        notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
      } });
      for (const suffix of index === 0 ? ["P1", "P2"] : ["P1"]) {
        const branchId = await insertFilialSql(admin, tenantId);
        const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: `Pátio ${letter}-${suffix}`, address: `Rua ${letter}-${suffix}`, address_city: "Cidade", address_state: "SP" } });
        const process = await admin.impoundProcess.create({ data: {
          tenant_id: tenantId, profile_id: profile.id, yard_id: yard.id,
          origin_authority: `Autoridade ${letter}`, vehicle_plate: `${letter.toUpperCase()}-${suffix}`,
          vehicle_chassis: `CHASSIS_${letter}_${suffix}`, owner_name: `OWNER_${letter}_${suffix}`,
          status: "RELEASE_IN_PROGRESS", entered_at: new Date("2026-01-01T01:00:00.000Z"),
          regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
          regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
          regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
        } });
        await admin.impoundRelease.create({ data: { tenant_id: tenantId, process_id: process.id, kind: "STANDARD", status: "IN_PROGRESS", recipient_name: `RECIPIENT_${letter}_${suffix}`, recipient_document: "98765432100" } });
        rows.push({ tenantId, userId: user.id, processId: process.id, yardId: yard.id, branchId });
      }
    }
    if (historicalYardFixture) {
      const changed = await admin.$executeRaw`UPDATE yards SET branch_id = NULL WHERE tenant_id = ${A}::uuid AND id = ${rows[0]!.yardId}::uuid`;
      assert.equal(changed, 1);
    }
    await admin.userAccessScope.create({ data: { tenant_id: A, user_id: rows[0]!.userId, scope_type: "YARD", yard_id: rows[0]!.yardId, created_by: rows[0]!.userId, updated_by: rows[0]!.userId } });
    await admin.userAccessScope.create({ data: { tenant_id: B, user_id: rows[2]!.userId, scope_type: "ORGANIZATION", created_by: rows[2]!.userId, updated_by: rows[2]!.userId } });
    role = await createEphemeralRole(admin, url);
    const impound = new RlsPrismaImpoundRepository(role.client);
    const scopes = new RlsUserAccessScopeRepository(role.client);
    service = new ReleaseService(new RlsPrismaReleaseRepository(role.client), impound, (async () => undefined) as never, (async () => undefined) as never, undefined, buildPrismaReleaseTermReaders(role.client));
    processService = new ImpoundService(impound, undefined, scopes);
  });

  after(async () => {
    try { if (role) await role.drop(); await clearOwn(); }
    finally { await admin.$disconnect(); }
  });

  const actor = () => ({ tenantId: A, userId: rows[0]!.userId, roles: ["legacy_yard_operator"], permissions: ["impound:read", "release:process"] });
  const term = (row: (typeof rows)[number]) => service.getTerm(actor(), row.processId);
  const process = (row: (typeof rows)[number]) => processService.get(actor(), row.processId);
  const is404 = (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404;

  test("T-db-00: papel real sem bypass e Postgres 16", async () => {
    const roleFlags = await role!.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
    assert.deepEqual(roleFlags, [{ rolsuper: false, rolbypassrls: false }]);
    const version = await role!.client.$queryRawUnsafe<Array<{ n: number }>>("SELECT current_setting('server_version_num')::int AS n");
    assert.ok(version[0]!.n >= 160000 && version[0]!.n < 170000);
  });

  test("T-db-01: outra organização não revela sentinelas sob RLS", async () => {
    // Sub da B no contexto A: o portão tenant do serviço continua obrigatório mesmo com alçada B existente.
    const cross = await service.getTerm({ ...actor(), userId: rows[2]!.userId }, rows[2]!.processId)
      .then((data) => ({ status: 200, data }), (error: { statusCode: number }) => ({ status: error.statusCode, data: null }));
    for (const sentinel of ["B-P1", "CHASSIS_b_P1", "OWNER_b_P1", "RECIPIENT_b_P1"]) {
      assert.equal(JSON.stringify(cross.data).includes(sentinel), false, sentinel);
    }
    assert.equal(cross.status, 404);
    const ownB = await service.getTerm({ ...actor(), tenantId: B, userId: rows[2]!.userId }, rows[2]!.processId);
    assert.equal(ownB.vehicle.plate, "B-P1");
  });

  test("T-db-02: alçada real de P1 veda P2 e grant de P2 libera", async () => {
    assert.equal((await term(rows[0]!)).vehicle.plate, "A-P1");
    const denied = await term(rows[1]!).then((data) => ({ status: 200, data }), (error: { statusCode: number }) => ({ status: error.statusCode, data: null }));
    for (const sentinel of ["A-P2", "CHASSIS_a_P2", "OWNER_a_P2", "RECIPIENT_a_P2"]) {
      assert.equal(JSON.stringify(denied.data).includes(sentinel), false, sentinel);
    }
    assert.equal(denied.status, 404);
    await admin.userAccessScope.create({ data: { tenant_id: A, user_id: rows[0]!.userId, scope_type: "YARD", yard_id: rows[1]!.yardId, created_by: rows[0]!.userId, updated_by: rows[0]!.userId } });
    assert.equal((await term(rows[1]!)).vehicle.plate, "A-P2");
  });

  test("T-db-03: termo e detalhe do processo tomam a mesma decisão", async () => {
    for (const row of [rows[0]!, rows[1]!]) {
      assert.equal((await term(row)).vehicle.plate, (await process(row)).vehiclePlate);
    }
    await admin.userAccessScope.deleteMany({ where: { tenant_id: A, user_id: rows[0]!.userId, yard_id: rows[1]!.yardId } });
    try {
      await assert.rejects(() => term(rows[1]!), is404);
      await assert.rejects(() => process(rows[1]!), is404);
    } finally {
      await admin.userAccessScope.create({ data: { tenant_id: A, user_id: rows[0]!.userId, scope_type: "YARD", yard_id: rows[1]!.yardId, created_by: rows[0]!.userId, updated_by: rows[0]!.userId } });
    }
    await assert.rejects(() => term(rows[2]!), is404);
    await assert.rejects(() => process(rows[2]!), is404);
  });

  test("release term prefers current Party phone and falls back to recipient snapshot", async () => {
    const row = rows[0]!;
    await admin.impoundRelease.updateMany({ where: { tenant_id: A, process_id: row.processId }, data: { recipient_phone: "11988887777" } });
    assert.equal((await term(row)).recipient.phone, "11988887777", "sem pessoa do cadastro, vale o retrato");
    const party = await admin.party.create({ data: { tenant_id: A, kind: "PERSON", display_name: "Retirante", document_type: "NONE", identity_confidence: "PROVISIONAL" } });
    await admin.partyContact.create({ data: { tenant_id: A, party_id: party.id, kind: "PHONE", source: "test", phone: "11999990011" } });
    try {
      await admin.impoundRelease.updateMany({ where: { tenant_id: A, process_id: row.processId }, data: { recipient_party_id: party.id } });
      assert.equal((await term(row)).recipient.phone, "11999990011", "com contato corrente, vale o do cadastro");
    } finally {
      await admin.impoundRelease.updateMany({ where: { tenant_id: A, process_id: row.processId }, data: { recipient_party_id: null, recipient_phone: null } });
      await admin.partyContact.deleteMany({ where: { tenant_id: A, party_id: party.id } });
      await admin.party.delete({ where: { id: party.id } });
    }
  });

  if (historicalYardFixture) {
    test("T-db-04: pátio sem filial produz cabeçalho YARD sob RLS", async () => {
      const got = await term(rows[0]!);
      assert.equal(got.letterhead.source, "YARD");
      assert.equal(got.letterhead.hasLogo, false);
      assert.equal(got.vehicle.plate, "A-P1");
      assert.equal(got.yard.city, "Cidade");
    });

    test("T-db-06: no prefixo histórico, o título vem do pátio sem filial", async () => {
      const row = rows[0]!;
      const where = { tenant_id: A, id: row.yardId };
      const yard = await admin.yard.findFirstOrThrow({ where, select: { branch_id: true } });
      assert.equal(yard.branch_id, null);
      assert.equal((await term(row)).titleVariant, "DEFAULT");
      await admin.yard.updateMany({ where, data: { term_template: "PRF" } });
      assert.equal((await term(row)).titleVariant, "PRF", "pátio sem filial");
    });
  } else {
    test("T-db-06: no schema final, o título segue a filial do pátio", async () => {
      const row = rows[0]!;
      const where = { tenant_id: A, id: row.yardId };
      const branch = await admin.branch.create({ data: { tenant_id: A, name: "Filial fictícia", code: "F2D-DB-06", term_template: "PRF" } });
      try {
        assert.equal((await term(row)).titleVariant, "DEFAULT");
        await admin.yard.updateMany({ where, data: { branch_id: branch.id } });
        assert.equal((await term(row)).titleVariant, "PRF", "filial PRF, pátio comum");
        await admin.branch.updateMany({ where: { tenant_id: A, id: branch.id }, data: { term_template: "DEFAULT" } });
        await admin.yard.updateMany({ where, data: { term_template: "PRF" } });
        assert.equal((await term(row)).titleVariant, "DEFAULT", "filial comum, pátio PRF: vale a filial");
      } finally {
        await admin.yard.updateMany({ where, data: { branch_id: row.branchId, term_template: "DEFAULT" } });
        await admin.branch.deleteMany({ where: { tenant_id: A, id: branch.id } });
      }
    });

    test("T-db-04/06: preserva o termo de pátio sem filial no prefixo histórico", { timeout: 900_000 }, async (t) => {
      t.diagnostic(await runHistoricalYardFixture(url, import.meta.url));
    });
  }
}
