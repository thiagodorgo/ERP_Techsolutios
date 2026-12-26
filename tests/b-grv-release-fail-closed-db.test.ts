import "dotenv/config";

import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { buildPrismaReleaseTermReaders, ReleaseService } from "../src/modules/release/release.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
const A = "0000cc31-0001-4000-8000-000000000001";
const B = "0000cc31-0001-4000-8000-000000000002";
const C = "0000cc31-0001-4000-8000-000000000003";
const IDS = [A, B, C] as const;

if (!url) {
  test("GRV-REL db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let service: ReleaseService;
  const rows: Array<{ tenantId: string; userId: string; processId: string; yardId: string }> = [];

  async function clearOwn(): Promise<void> {
    // checks são Restrict→release: apagar antes das liberações.
    await admin.releaseRequirementCheck.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.impoundRelease.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.user.deleteMany({ where: { tenant_id: { in: [...IDS] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [...IDS] } } });
  }

  before(async () => {
    await clearOwn();
    for (const [index, tenantId] of IDS.entries()) {
      const letter = "abc"[index]!;
      await admin.tenant.create({ data: { id: tenantId, name: `Organização GRV ${letter}`, slug: `grv-rel-fc-0001-${letter}` } });
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Usuário GRV ${letter}`, email: `grv-rel-fc-${letter}@example.invalid` } });
      const profile = await admin.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name: `Perfil GRV ${letter}`, scope: "PUBLIC_AGREEMENT", owner_notif_days: 5,
        notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
      } });
      const branchId = await insertFilialSql(admin, tenantId);
      for (const suffix of index === 0 ? ["P1", "P2"] : ["P1"]) {
        const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: `Pátio GRV ${letter}-${suffix}`, address: `Rua GRV ${letter}-${suffix}`, address_city: "Cidade", address_state: "SP" } });
        const process = await admin.impoundProcess.create({ data: {
          tenant_id: tenantId, profile_id: profile.id, yard_id: yard.id,
          origin_authority: `Autoridade ${letter}`, vehicle_plate: `${letter.toUpperCase()}-${suffix}`,
          vehicle_chassis: `CHASSIS_GRV_${letter}_${suffix}`, owner_name: `OWNER_GRV_${letter}_${suffix}`,
          status: "RELEASE_IN_PROGRESS", entered_at: new Date("2026-02-01T01:00:00.000Z"),
          regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
          regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
          regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
        } });
        await admin.impoundRelease.create({ data: { tenant_id: tenantId, process_id: process.id, kind: "STANDARD", status: "IN_PROGRESS", recipient_name: `RECIPIENT_GRV_${letter}_${suffix}`, recipient_document: "98765432100" } });
        rows.push({ tenantId, userId: user.id, processId: process.id, yardId: yard.id });
      }
    }
    // Ator A: alçada YARD somente do P1 (P2 fica fora do recorte, mesma organização). Ator B: ORGANIZATION.
    await admin.userAccessScope.create({ data: { tenant_id: A, user_id: rows[0]!.userId, scope_type: "YARD", yard_id: rows[0]!.yardId, created_by: rows[0]!.userId, updated_by: rows[0]!.userId } });
    await admin.userAccessScope.create({ data: { tenant_id: B, user_id: rows[2]!.userId, scope_type: "ORGANIZATION", created_by: rows[2]!.userId, updated_by: rows[2]!.userId } });
    // O recorte snapshot do checklist é criado no start; seed direto prepara o requisito não-automático dos write de GRV-REL-03.
    for (const target of [rows[0]!, rows[2]!]) {
      const rel = await admin.impoundRelease.findFirst({ where: { tenant_id: target.tenantId, process_id: target.processId } });
      assert.ok(rel, "release seed missing");
      await admin.releaseRequirementCheck.create({ data: { tenant_id: target.tenantId, release_id: rel.id, code: "DEBTS_SETTLED", label: "Débitos quitados", required: true, satisfied: false } });
    }
    role = await createEphemeralRole(admin, url);
    const impound = new RlsPrismaImpoundRepository(role.client);
    service = new ReleaseService(new RlsPrismaReleaseRepository(role.client), impound, (async () => undefined) as never, (async () => undefined) as never, undefined, buildPrismaReleaseTermReaders(role.client));
  });

  after(async () => {
    try { if (role) await role.drop(); await clearOwn(); }
    finally { await admin.$disconnect(); }
  });

  const actorA = () => ({ tenantId: A, userId: rows[0]!.userId, roles: ["legacy_yard_operator"], permissions: ["impound:read", "release:process"] });
  const actorB = () => ({ tenantId: B, userId: rows[2]!.userId, roles: ["legacy_yard_operator"], permissions: ["impound:read", "release:process"] });
  const is404 = (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404;
  const capture = <T>(p: Promise<T>) => p.then(
    (data) => ({ status: 200, data }),
    (error: { statusCode?: number }) => ({ status: error?.statusCode ?? 500, data: null }),
  );

  const releaseFingerprint = (r: {
    id: string; status: string; released_at: Date | null; authority_reference: string | null;
    authority_note: string | null; recipient_name: string | null; recipient_document: string | null;
    settled_total: unknown;
  }) => ({
    id: r.id, status: r.status, released_at: r.released_at, authority_reference: r.authority_reference,
    authority_note: r.authority_note, recipient_name: r.recipient_name, recipient_document: r.recipient_document,
    settled_total: r.settled_total?.toString() ?? null,
  });

  test("T-db-00: papel real sem bypass e Postgres 16", async () => {
    const roleFlags = await role!.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
    assert.deepEqual(roleFlags, [{ rolsuper: false, rolbypassrls: false }]);
    const version = await role!.client.$queryRawUnsafe<Array<{ n: number }>>("SELECT current_setting('server_version_num')::int AS n");
    assert.ok(version[0]!.n >= 160000 && version[0]!.n < 170000);
  });

  test("GRV-REL-02: três organizações e dois pátios recebem 404 e banco alheio fica intacto", async () => {
    // Alçada real YARD-A-P1: P2 (mesma organização) e B/C (outras organizações) ficam fora do recorte.
    assert.equal((await service.get(actorA(), rows[0]!.processId)).release.processId, rows[0]!.processId);
    const denied = [rows[1]!, rows[2]!, rows[3]!];
    const before = await Promise.all(denied.map(async (row) => {
      const rel = await admin.impoundRelease.findFirst({ where: { tenant_id: row.tenantId, process_id: row.processId } });
      assert.ok(rel, "release seed missing");
      return releaseFingerprint(rel);
    }));
    const checkFingerprint = (c: { release_id: string; code: string; satisfied: boolean }) => ({ release_id: c.release_id, code: c.code, satisfied: c.satisfied });
    const beforeChecks = await admin.releaseRequirementCheck.findMany({ where: { tenant_id: { in: [...IDS] }, release_id: { in: before.map((f) => f.id) } }, orderBy: { release_id: "asc" } });
    const beforeCheckFp = beforeChecks.map(checkFingerprint);

    for (const row of denied) {
      const read = await capture(service.get(actorA(), row.processId));
      assert.equal(read.status, 404);
      assert.equal(read.data, null);
      const write = await capture(service.setRequirement(actorA(), row.processId, { code: "DEBTS_SETTLED", satisfied: true }));
      assert.equal(write.status, 404);
      assert.equal(write.data, null);
      const term = await capture(service.getTerm(actorA(), row.processId));
      assert.equal(term.status, 404);
      assert.equal(term.data, null);
    }

    const after = await Promise.all(denied.map(async (row) => {
      const rel = await admin.impoundRelease.findFirst({ where: { tenant_id: row.tenantId, process_id: row.processId } });
      assert.ok(rel, "release seed missing");
      return releaseFingerprint(rel);
    }));
    assert.deepEqual(after, before);

    // Nenhum checklist dos processos recusados foi alterado pelas escritas vedadas.
    const afterChecks = await admin.releaseRequirementCheck.findMany({ where: { tenant_id: { in: [...IDS] }, release_id: { in: before.map((f) => f.id) } }, orderBy: { release_id: "asc" } });
    assert.deepEqual(afterChecks.map(checkFingerprint), beforeCheckFp);

    // O próprio processo continua legível: nenhum dano colateral.
    assert.equal((await service.get(actorA(), rows[0]!.processId)).release.processId, rows[0]!.processId);
  });

  test("GRV-REL-03: ator compatível mantém leitura, escrita e termo sem mudança de DTO", async () => {
    // Ator A (YARD P1) — leitura, escrita e termo no próprio processo.
    const view = await service.get(actorA(), rows[0]!.processId);
    assert.equal(view.release.status, "IN_PROGRESS");
    assert.equal(view.release.processId, rows[0]!.processId);
    assert.equal(view.release.recipientName, "RECIPIENT_GRV_a_P1");
    const check = await service.setRequirement(actorA(), rows[0]!.processId, { code: "DEBTS_SETTLED", satisfied: true });
    assert.equal(check.code, "DEBTS_SETTLED");
    assert.equal(check.satisfied, true);
    const term = await service.getTerm(actorA(), rows[0]!.processId);
    assert.equal(term.vehicle.plate, "A-P1");
    assert.equal(term.letterhead.source, "YARD");
    assert.equal(term.recipient.name, "RECIPIENT_GRV_a_P1");

    // Ator B (ORGANIZATION) — mesma intenção, outra organização, sem mudança de contrato.
    const viewB = await service.get(actorB(), rows[2]!.processId);
    assert.equal(viewB.release.status, "IN_PROGRESS");
    assert.equal(viewB.release.recipientName, "RECIPIENT_GRV_b_P1");
    const checkB = await service.setRequirement(actorB(), rows[2]!.processId, { code: "DEBTS_SETTLED", satisfied: true });
    assert.equal(checkB.code, "DEBTS_SETTLED");
    const termB = await service.getTerm(actorB(), rows[2]!.processId);
    assert.equal(termB.vehicle.plate, "B-P1");
    assert.equal(termB.letterhead.source, "YARD");
  });
}