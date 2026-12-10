import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { PrismaLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros-prisma.repository.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

const actor = randomUUID();
const branch = randomUUID();
const authority = randomUUID();
const now = new Date("2026-12-10T12:00:00Z");

async function seedPrismaContext(db: PrismaClient) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await db.tenant.create({ data: { name: `05C prisma ${suffix}`, slug: `05c-prisma-${suffix}` } });
  const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Usuário sintético", email: `u-${suffix}@example.test` } });
  const branchX = await db.branch.create({ data: { tenant_id: tenant.id, name: `Filial X ${suffix}`, code: `FX-${suffix}` } });
  const branchY = await db.branch.create({ data: { tenant_id: tenant.id, name: `Filial Y ${suffix}`, code: `FY-${suffix}` } });
  const yardX = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branchX.id, name: `Pátio X ${suffix}`, address: "Endereço sintético X" } });
  const yardY = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branchY.id, name: `Pátio Y ${suffix}`, address: "Endereço sintético Y" } });
  const authorityX = await db.authorityUnit.create({ data: { tenant_id: tenant.id, kind: "ORGAO", name: `Órgão X ${suffix}` } });
  const authorityY = await db.authorityUnit.create({ data: { tenant_id: tenant.id, kind: "ORGAO", name: `Órgão Y ${suffix}` } });
  const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: `Perfil ${suffix}`, scope: "PUBLIC_AGREEMENT" } });
  const workOrderX = await db.workOrder.create({ data: { tenant_id: tenant.id, code: `OS-X-${suffix}`, title: "OS sintética X", authority_unit_id: authorityX.id } });
  const workOrderY = await db.workOrder.create({ data: { tenant_id: tenant.id, code: `OS-Y-${suffix}`, title: "OS sintética Y", authority_unit_id: authorityY.id } });
  const workOrderWrongAuthority = await db.workOrder.create({ data: { tenant_id: tenant.id, code: `OS-YX-${suffix}`, title: "OS sintética Y na filial X", authority_unit_id: authorityY.id } });
  const processData = {
    tenant_id: tenant.id,
    profile_id: profile.id,
    origin_authority: "Autoridade sintética",
    vehicle_unidentified: true,
    unidentified_reason: "Teste",
    regime_scope: "PUBLIC_AGREEMENT",
    regime_owner_notif_days: 10,
    regime_notice_edict_day: 30,
    regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15,
    regime_daily_model: "ROLLING_24H",
    regime_daily_cap: "SIX_MONTHS",
    regime_release_requirements: [],
  } as const;
  const processX = await db.impoundProcess.create({ data: { ...processData, yard_id: yardX.id, service_order_id: workOrderX.id } });
  const processY = await db.impoundProcess.create({ data: { ...processData, yard_id: yardY.id, service_order_id: workOrderY.id } });
  const processWrongAuthority = await db.impoundProcess.create({ data: { ...processData, yard_id: yardX.id, service_order_id: workOrderWrongAuthority.id } });
  const edictX = await db.auctionEdict.create({ data: { tenant_id: tenant.id, process_id: processX.id, round_number: 1 } });
  const edictY = await db.auctionEdict.create({ data: { tenant_id: tenant.id, process_id: processY.id, round_number: 1 } });
  return { tenant, user, branchX, branchY, authorityX, authorityY, processX, processY, processWrongAuthority, edictX, edictY };
}

async function attachStoredArtifact(db: PrismaClient, tenantId: string, entityType: string, entityId: string) {
  return db.attachment.create({
    data: { tenant_id: tenantId, entity_type: entityType, entity_id: entityId, file_url: `test://${randomUUID()}`, status: "stored", metadata: {} },
  });
}

async function auctioneer(repo: InMemoryLetterCadastrosRepository, tenantId: string, name: string) {
  return repo.createAuctioneer({ tenantId, branchId: branch, name, registrationNumber: `REG-${name}`, status: "ACTIVE", actorUserId: actor });
}

test("loadAuctioneerForEdict resolve o vínculo do tenant+edital e falha fechado sem vínculo", async () => {
  const repo = new InMemoryLetterCadastrosRepository();
  const tenantA = randomUUID(); const tenantB = randomUUID(); const edictA = randomUUID(); const edictB = randomUUID();
  const a = await auctioneer(repo, tenantA, "A"); const b = await auctioneer(repo, tenantB, "B");
  await repo.assignAuctioneerToEdict(tenantA, edictA, a.id, actor);
  await repo.assignAuctioneerToEdict(tenantB, edictB, b.id, actor);
  assert.deepEqual(await repo.loadAuctioneerForEdict(tenantA, edictA), { name: "A", registrationNumber: "REG-A" });
  assert.deepEqual(await repo.loadAuctioneerForEdict(tenantB, edictB), { name: "B", registrationNumber: "REG-B" });
  assert.equal(await repo.loadAuctioneerForEdict(tenantA, edictB), undefined);
  assert.equal(await repo.loadAuctioneerForEdict(tenantB, edictA), undefined);
});

test("assignment by-edict é idempotente e um por edital", async () => {
  const repo = new InMemoryLetterCadastrosRepository(); const tenant = randomUUID(); const edict = randomUUID();
  const first = await auctioneer(repo, tenant, "Primeiro"); const second = await auctioneer(repo, tenant, "Segundo");
  await repo.assignAuctioneerToEdict(tenant, edict, first.id, actor);
  await repo.assignAuctioneerToEdict(tenant, edict, first.id, actor);
  assert.equal((await repo.loadAuctioneerForEdict(tenant, edict))?.name, "Primeiro");
  await repo.assignAuctioneerToEdict(tenant, edict, second.id, actor);
  assert.equal((await repo.loadAuctioneerForEdict(tenant, edict))?.name, "Segundo");
});

test("loadValidSignatories valida status, emissor, org, documento e data", async () => {
  const repo = new InMemoryLetterCadastrosRepository(); const tenant = randomUUID(); const other = randomUUID(); const process = randomUUID();
  repo.registerIssuerContextForTests(tenant, process, { branchId: branch, authorityUnitId: authority });
  const base = { branchId: branch, documentType: "NOTIFICATION_LETTER" as const, position: "Cargo", registrationNumber: null, functionalCard: null, validFrom: new Date("2026-01-01Z"), validUntil: new Date("2026-12-31Z"), actorUserId: actor };
  await repo.createSignatory({ ...base, tenantId: tenant, authorityUnitId: authority, signatoryRole: "AUTHORITY", fullName: "Válido", attachmentId: randomUUID(), status: "ACTIVE" });
  await repo.createSignatory({ ...base, tenantId: tenant, authorityUnitId: randomUUID(), signatoryRole: "AUTHORITY", fullName: "Órgão errado", attachmentId: randomUUID(), status: "ACTIVE" });
  await repo.createSignatory({ ...base, tenantId: tenant, authorityUnitId: null, signatoryRole: "REPRESENTATIVE", fullName: "Sem artefato", attachmentId: null, status: "ACTIVE" });
  await repo.createSignatory({ ...base, tenantId: other, authorityUnitId: authority, signatoryRole: "AUTHORITY", fullName: "Outro tenant", attachmentId: randomUUID(), status: "ACTIVE" });
  await repo.createSignatory({ ...base, tenantId: tenant, authorityUnitId: null, signatoryRole: "REPRESENTATIVE", fullName: "Expirado", attachmentId: randomUUID(), status: "EXPIRED" });
  const value = await repo.loadValidSignatories(tenant, process, "NOTIFICATION_LETTER", now);
  assert.equal(value.authority?.fullName, "Válido"); assert.equal(value.representative, undefined);
});

test("loadAuthoritySeal casa authorityUnitId do processo + organização + status/validade", async () => {
  const repo = new InMemoryLetterCadastrosRepository(); const tenant = randomUUID(); const process = randomUUID();
  repo.registerIssuerContextForTests(tenant, process, { branchId: branch, authorityUnitId: authority });
  const base = { tenantId: tenant, branchId: branch, attachmentId: randomUUID(), status: "ACTIVE" as const, authorizedFrom: new Date("2026-01-01Z"), authorizedUntil: null, actorUserId: actor };
  await repo.createSeal({ ...base, authorityUnitId: randomUUID() });
  const expected = await repo.createSeal({ ...base, authorityUnitId: authority });
  assert.equal((await repo.loadAuthoritySeal(tenant, process, now))?.id, expected.id);
  assert.equal(await repo.loadAuthoritySeal(randomUUID(), process, now), undefined);
});

test("T-05C-11b geometria do timbre persiste no mapeamento Prisma", async () => {
  const source = await import("../src/modules/branches/branch-prisma.repository.js");
  assert.equal(typeof source.RlsPrismaBranchRepository, "function");
  const text = (await import("node:fs/promises")).readFile(new URL("../src/modules/branches/branch-prisma.repository.ts", import.meta.url), "utf8");
  assert.match(await text, /letterheadGeometry:\s*record\.letterhead_geometry/);
});

test("vínculo do artefato valida entidade, tenant e status antes do PATCH", async () => {
  const tenantId = randomUUID(); const recordId = randomUUID(); const attachmentId = randomUUID();
  const attachment = { id: attachmentId, tenantId, entityType: "official_signatory_signature", entityId: randomUUID(), status: "stored" };
  const attachments = { findById: async (tenant: string, id: string) => tenant === tenantId && id === attachmentId ? attachment : undefined } as unknown as AttachmentRepository;
  const service = new LetterCadastrosService(new InMemoryLetterCadastrosRepository(), attachments);
  await assert.rejects(() => service.assertArtifactBelongsToRecord(tenantId, attachmentId, "official_signatory_signature", recordId), (error: unknown) => {
    assert.equal((error as { statusCode?: number }).statusCode, 422); assert.equal((error as { reason?: string }).reason, "artifact_entity_mismatch"); return true;
  });
  await assert.rejects(() => service.assertArtifactBelongsToRecord(randomUUID(), attachmentId, "official_signatory_signature", recordId), (error: unknown) => {
    assert.equal((error as { statusCode?: number }).statusCode, 404); return true;
  });
  const repository = new InMemoryLetterCadastrosRepository(); const processId = randomUUID();
  repository.registerIssuerContextForTests(tenantId, processId, { branchId: branch, authorityUnitId: authority });
  await repository.createSignatory({ tenantId, branchId: branch, authorityUnitId: authority, signatoryRole: "AUTHORITY", documentType: "NOTIFICATION_LETTER", fullName: "Fonte", position: "Cargo", registrationNumber: null, functionalCard: null, attachmentId, status: "ACTIVE", validFrom: new Date("2026-01-01Z"), validUntil: new Date("2026-12-31Z"), actorUserId: actor });
  const port = new LetterCadastrosService(repository, attachments);
  assert.deepEqual(await port.loadValidSignatories(tenantId, processId, "NOTIFICATION_LETTER", now), {});
});

if (process.env.DATABASE_URL) {
  test("loadAuctioneerForEdict resolve o vínculo do tenant+edital e falha fechado sem vínculo (Prisma)", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    try {
      const seeded = await seedPrismaContext(db);
      const repo = new PrismaLetterCadastrosRepository(db);
      const first = await repo.createAuctioneer({ tenantId: seeded.tenant.id, branchId: seeded.branchX.id, name: "Leiloeiro X", registrationNumber: "REG-X", status: "ACTIVE", actorUserId: seeded.user.id });
      const second = await repo.createAuctioneer({ tenantId: seeded.tenant.id, branchId: seeded.branchY.id, name: "Leiloeiro Y", registrationNumber: "REG-Y", status: "ACTIVE", actorUserId: seeded.user.id });
      await repo.assignAuctioneerToEdict(seeded.tenant.id, seeded.edictX.id, first.id, seeded.user.id);
      await repo.assignAuctioneerToEdict(seeded.tenant.id, seeded.edictY.id, second.id, seeded.user.id);
      assert.deepEqual(await repo.loadAuctioneerForEdict(seeded.tenant.id, seeded.edictX.id), { name: "Leiloeiro X", registrationNumber: "REG-X" });
      assert.deepEqual(await repo.loadAuctioneerForEdict(seeded.tenant.id, seeded.edictY.id), { name: "Leiloeiro Y", registrationNumber: "REG-Y" });
      assert.equal(await repo.loadAuctioneerForEdict(seeded.tenant.id, randomUUID()), undefined);
    } finally {
      await db.$disconnect();
    }
  });

  test("assignment by-edict é idempotente e um por edital (Prisma)", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    try {
      const seeded = await seedPrismaContext(db);
      const repo = new PrismaLetterCadastrosRepository(db);
      const first = await repo.createAuctioneer({ tenantId: seeded.tenant.id, branchId: seeded.branchX.id, name: "Primeiro", registrationNumber: null, status: "ACTIVE", actorUserId: seeded.user.id });
      const second = await repo.createAuctioneer({ tenantId: seeded.tenant.id, branchId: seeded.branchX.id, name: "Segundo", registrationNumber: null, status: "ACTIVE", actorUserId: seeded.user.id });
      await repo.assignAuctioneerToEdict(seeded.tenant.id, seeded.edictX.id, first.id, seeded.user.id);
      await repo.assignAuctioneerToEdict(seeded.tenant.id, seeded.edictX.id, first.id, seeded.user.id);
      assert.equal((await repo.loadAuctioneerForEdict(seeded.tenant.id, seeded.edictX.id))?.name, "Primeiro");
      await repo.assignAuctioneerToEdict(seeded.tenant.id, seeded.edictX.id, second.id, seeded.user.id);
      assert.equal((await repo.loadAuctioneerForEdict(seeded.tenant.id, seeded.edictX.id))?.name, "Segundo");
      assert.equal(await db.auctionEdictOfficialAuctioneer.count({ where: { tenant_id: seeded.tenant.id, auction_edict_id: seeded.edictX.id } }), 1);
    } finally {
      await db.$disconnect();
    }
  });

  test("loadValidSignatories valida status, emissor, org, documento e data (Prisma)", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    try {
      const seeded = await seedPrismaContext(db);
      const repo = new PrismaLetterCadastrosRepository(db);
      const base = { documentType: "NOTIFICATION_LETTER" as const, position: "Cargo", registrationNumber: null, functionalCard: null, validFrom: new Date("2026-01-01Z"), validUntil: new Date("2026-12-31Z"), actorUserId: seeded.user.id };
      const active = await repo.createSignatory({ ...base, tenantId: seeded.tenant.id, branchId: seeded.branchX.id, authorityUnitId: seeded.authorityX.id, signatoryRole: "AUTHORITY", fullName: "Autoridade X", attachmentId: null, status: "ACTIVE" });
      const activeAttachment = await attachStoredArtifact(db, seeded.tenant.id, "official_signatory_signature", active.id);
      await repo.updateSignatory(seeded.tenant.id, active.id, { attachmentId: activeAttachment.id }, seeded.user.id);
      const expired = await repo.createSignatory({ ...base, tenantId: seeded.tenant.id, branchId: seeded.branchY.id, authorityUnitId: seeded.authorityY.id, signatoryRole: "AUTHORITY", fullName: "Autoridade expirada", attachmentId: null, status: "EXPIRED" });
      const expiredAttachment = await attachStoredArtifact(db, seeded.tenant.id, "official_signatory_signature", expired.id);
      await repo.updateSignatory(seeded.tenant.id, expired.id, { attachmentId: expiredAttachment.id }, seeded.user.id);
      assert.equal((await repo.loadValidSignatories(seeded.tenant.id, seeded.processX.id, "NOTIFICATION_LETTER", now)).authority?.fullName, "Autoridade X");
      assert.deepEqual(await repo.loadValidSignatories(seeded.tenant.id, seeded.processY.id, "NOTIFICATION_LETTER", now), {});
      assert.deepEqual(await repo.loadValidSignatories(seeded.tenant.id, seeded.processWrongAuthority.id, "NOTIFICATION_LETTER", now), {});
    } finally {
      await db.$disconnect();
    }
  });

  test("loadAuthoritySeal casa authorityUnitId do processo + organização + status/validade (Prisma)", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    try {
      const seeded = await seedPrismaContext(db);
      const repo = new PrismaLetterCadastrosRepository(db);
      const correct = await repo.createSeal({ tenantId: seeded.tenant.id, branchId: seeded.branchX.id, authorityUnitId: seeded.authorityX.id, attachmentId: null, status: "ACTIVE", authorizedFrom: new Date("2026-01-01Z"), authorizedUntil: null, actorUserId: seeded.user.id });
      const correctAttachment = await attachStoredArtifact(db, seeded.tenant.id, "official_authority_seal", correct.id);
      await repo.updateSeal(seeded.tenant.id, correct.id, { attachmentId: correctAttachment.id }, seeded.user.id);
      const wrong = await repo.createSeal({ tenantId: seeded.tenant.id, branchId: seeded.branchY.id, authorityUnitId: seeded.authorityX.id, attachmentId: null, status: "ACTIVE", authorizedFrom: new Date("2026-01-01Z"), authorizedUntil: null, actorUserId: seeded.user.id });
      const wrongAttachment = await attachStoredArtifact(db, seeded.tenant.id, "official_authority_seal", wrong.id);
      await repo.updateSeal(seeded.tenant.id, wrong.id, { attachmentId: wrongAttachment.id }, seeded.user.id);
      assert.equal((await repo.loadAuthoritySeal(seeded.tenant.id, seeded.processX.id, now))?.id, correct.id);
      assert.equal(await repo.loadAuthoritySeal(seeded.tenant.id, seeded.processY.id, now), undefined);
    } finally {
      await db.$disconnect();
    }
  });

  test("falha da auditoria desfaz a escrita oficial na mesma transação", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!); const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const tenant = await db.tenant.create({ data: { name: `05C atomic ${suffix}`, slug: `05c-atomic-${suffix}` } });
    const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Usuário sintético", email: `u-${suffix}@example.test` } });
    const fn = `m0805c_fail_audit_${suffix}`; const trigger = `m0805c_fail_audit_trg_${suffix}`;
    try {
      await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id = '${tenant.id}'::uuid AND NEW.entity = 'official_auctioneer' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      const repo = new PrismaLetterCadastrosRepository(db);
      await assert.rejects(() => repo.createAuctioneer({ tenantId: tenant.id, branchId: null, name: "Leiloeiro sintético", registrationNumber: null, status: "ACTIVE", actorUserId: user.id }));
      assert.equal(await db.officialAuctioneer.count({ where: { tenant_id: tenant.id } }), 0);
      assert.equal(await db.auditLog.count({ where: { tenant_id: tenant.id, entity: "official_auctioneer" } }), 0);
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON audit_logs`);
      await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
      await db.$disconnect();
    }
  });
}
