import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import express, { type NextFunction, type Request, type Response } from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AttachmentRepository } from "../src/modules/attachments/attachment.repository.js";
import { PrismaAttachmentRepository } from "../src/modules/attachments/attachment-prisma.repository.js";
import { PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { RlsPrismaBranchRepository } from "../src/modules/branches/branch-prisma.repository.js";
import { createBranchRouter } from "../src/modules/branches/branch.routes.js";
import { BranchService } from "../src/modules/branches/branch.service.js";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { PrismaLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros-prisma.repository.js";
import { createLetterCadastrosRouter } from "../src/modules/letter-cadastros/letter-cadastros.routes.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

const actor = randomUUID();
const branch = randomUUID();
const authority = randomUUID();
const now = new Date("2026-12-10T12:00:00Z");

function routeHeaders(tenantId: string, userId: string, role: string): Record<string, string> {
  return { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role };
}

async function withTestApp(testApp: express.Express, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = testApp.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  try { await run(`http://127.0.0.1:${port}`); }
  finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

async function withLetterCadastrosServer(service: LetterCadastrosService, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const testApp = express();
  testApp.use(express.json());
  testApp.use("/api/v1", createLetterCadastrosRouter(async () => service));
  testApp.use((_error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    response.status(500).json({ error: { code: "INTERNAL_ERROR", reason: "injected_audit_failure" } });
  });
  await withTestApp(testApp, run);
}

async function withBranchServer(service: BranchService, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const testApp = express();
  testApp.use(express.json());
  testApp.use("/api/v1", createBranchRouter(async () => service));
  await withTestApp(testApp, run);
}

async function requestJson(baseUrl: string, route: string, headers: Record<string, string>, method = "GET", body?: unknown) {
  const response = await fetch(`${baseUrl}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as unknown : undefined };
}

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

test("T-05C-11b geometria do timbre persiste pela rota com Postgres: default, GET, lista e PATCH inválido atômico", async () => {
  assert.ok(process.env.DATABASE_URL, "T-05C-11b exige PostgreSQL");
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const seeded = await seedPrismaContext(db);
    const h = routeHeaders(seeded.tenant.id, seeded.user.id, "tenant_admin");
    const service = new BranchService(new RlsPrismaBranchRepository(db));
    await withBranchServer(service, async (baseUrl) => {
      const created = await requestJson(baseUrl, "/api/v1/branches", h, "POST", { ...FILIAL_COMPLETA, name: "Filial timbre", code: `TIM-${randomUUID().slice(0, 8)}` });
      assert.equal(created.status, 201);
      const item = (created.body as { data: { id: string; letterheadGeometry: string } }).data;
      assert.equal(item.letterheadGeometry, "letterhead_70x70_120x70");
      assert.equal((await db.branch.findUniqueOrThrow({ where: { id: item.id } })).letterhead_geometry, "letterhead_70x70_120x70");

      const valid = await requestJson(baseUrl, `/api/v1/branches/${item.id}`, h, "PATCH", { letterhead_geometry: "letterhead_270x99" });
      assert.equal(valid.status, 200);
      assert.equal((valid.body as { data: { letterheadGeometry: string } }).data.letterheadGeometry, "letterhead_270x99");
      const detail = await requestJson(baseUrl, `/api/v1/branches/${item.id}`, h);
      assert.equal(detail.status, 200);
      assert.equal((detail.body as { data: { letterheadGeometry: string } }).data.letterheadGeometry, "letterhead_270x99");
      const list = await requestJson(baseUrl, "/api/v1/branches", h);
      assert.equal(list.status, 200);
      const listed = (list.body as { items: Array<{ id: string; letterheadGeometry: string }> }).items.find((entry) => entry.id === item.id);
      assert.equal(listed?.letterheadGeometry, "letterhead_270x99");

      const invalid = await requestJson(baseUrl, `/api/v1/branches/${item.id}`, h, "PATCH", { letterhead_geometry: "livre" });
      assert.equal(invalid.status, 422);
      assert.equal((await db.branch.findUniqueOrThrow({ where: { id: item.id } })).letterhead_geometry, "letterhead_270x99");
    });
  } finally {
    await db.$disconnect();
  }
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
  test("T-05C-A3 assignAuctioneer devolve 404 indistinguível para edital ausente/de outra organização e grava apenas para edital da organização", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    try {
      const seededA = await seedPrismaContext(db);
      const seededB = await seedPrismaContext(db);
      const repo = new PrismaLetterCadastrosRepository(db);
      const service = new LetterCadastrosService(repo, undefined, async () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]));
      const auctioneerA = await repo.createAuctioneer({
        tenantId: seededA.tenant.id,
        branchId: seededA.branchX.id,
        name: "Leiloeiro A3",
        registrationNumber: null,
        status: "ACTIVE",
        actorUserId: seededA.user.id,
      });
      const headers = routeHeaders(seededA.tenant.id, seededA.user.id, "tenant_admin");
      const snapshot = async () => ({
        assignments: await db.auctionEdictOfficialAuctioneer.count({ where: { tenant_id: seededA.tenant.id } }),
        audits: await db.auditLog.count({
          where: {
            tenant_id: seededA.tenant.id,
            entity: "auction_edict_official_auctioneer",
            action: "official_auctioneer.assigned",
          },
        }),
      });
      const before = await snapshot();
      const assignmentBody = (edictId: string) => ({
        auction_edict_id: edictId,
        official_auctioneer_id: auctioneerA.id,
      });

      await withLetterCadastrosServer(service, async (baseUrl) => {
        const route = "/api/v1/letter-cadastros/auctioneers/assignments/by-edict";
        const missing = await requestJson(baseUrl, route, headers, "PUT", assignmentBody(randomUUID()));
        assert.equal(missing.status, 404);
        assert.deepEqual(missing.body, {
          error: {
            code: "LETTER_CADASTROS_NOT_FOUND",
            reason: "not_found",
            message: "Official letter record was not found.",
          },
        });
        assert.deepEqual(await snapshot(), before);

        const foreign = await requestJson(baseUrl, route, headers, "PUT", assignmentBody(seededB.edictX.id));
        assert.equal(foreign.status, 404);
        assert.deepEqual(foreign.body, missing.body);
        assert.deepEqual(await snapshot(), before);

        const own = await requestJson(baseUrl, route, headers, "PUT", assignmentBody(seededA.edictX.id));
        assert.equal(own.status, 200);
        assert.equal(await db.auctionEdictOfficialAuctioneer.count({
          where: {
            tenant_id: seededA.tenant.id,
            auction_edict_id: seededA.edictX.id,
            official_auctioneer_id: auctioneerA.id,
          },
        }), 1);
        assert.deepEqual(await snapshot(), { assignments: before.assignments + 1, audits: before.audits + 1 });
      });
    } finally {
      await db.$disconnect();
    }
  });

  test("T-05C-14 vínculo de artefato rejeita tenant/tipo/cadastro/status, POST direto e falha fechado na carta", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    try {
      const seeded = await seedPrismaContext(db);
      const otherSeed = await seedPrismaContext(db);
      const repo = new PrismaLetterCadastrosRepository(db);
      const attachments = new PrismaAttachmentRepository(db);
      const service = new LetterCadastrosService(repo, attachments, async () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]));
      const base = { tenantId: seeded.tenant.id, branchId: seeded.branchX.id, authorityUnitId: seeded.authorityX.id, signatoryRole: "AUTHORITY" as const, documentType: "NOTIFICATION_LETTER" as const, position: "Cargo", registrationNumber: null, functionalCard: null, attachmentId: null, status: "ACTIVE" as const, validFrom: new Date("2026-01-01Z"), validUntil: new Date("2027-12-31Z"), actorUserId: seeded.user.id };
      const signatory = await repo.createSignatory({ ...base, fullName: "Signatário alvo" });
      const h = routeHeaders(seeded.tenant.id, seeded.user.id, "tenant_admin");
      const otherRecord = await attachStoredArtifact(db, seeded.tenant.id, "official_signatory_signature", randomUUID());
      const otherType = await attachStoredArtifact(db, seeded.tenant.id, "branch", signatory.id);
      const otherTenant = await attachStoredArtifact(db, otherSeed.tenant.id, "official_signatory_signature", signatory.id);
      const pending = await db.attachment.create({ data: { tenant_id: seeded.tenant.id, entity_type: "official_signatory_signature", entity_id: signatory.id, file_url: `test://${randomUUID()}`, status: "pending_review", metadata: {} } });

      await withLetterCadastrosServer(service, async (baseUrl) => {
        for (const item of [
          { attachmentId: otherRecord.id, status: 422 },
          { attachmentId: otherType.id, status: 422 },
          { attachmentId: otherTenant.id, status: 404 },
          { attachmentId: pending.id, status: 409 },
        ]) {
          const response = await requestJson(baseUrl, `/api/v1/letter-cadastros/signatories/${signatory.id}`, h, "PATCH", { attachment_id: item.attachmentId });
          assert.equal(response.status, item.status);
          assert.equal((await db.officialSignatory.findUniqueOrThrow({ where: { id: signatory.id } })).attachment_id, null);
        }

        const beforePost = await db.officialSignatory.count({ where: { tenant_id: seeded.tenant.id } });
        const invalidPost = await requestJson(baseUrl, "/api/v1/letter-cadastros/signatories", h, "POST", { branch_id: seeded.branchX.id, authority_unit_id: seeded.authorityX.id, signatory_role: "AUTHORITY", full_name: "POST com artefato", position: "Cargo", valid_from: "2026-01-01T00:00:00.000Z", valid_until: "2027-12-31T23:59:59.999Z", attachment_id: otherRecord.id });
        assert.equal(invalidPost.status, 422);
        assert.equal(await db.officialSignatory.count({ where: { tenant_id: seeded.tenant.id } }), beforePost);

        const validDeleted = await attachStoredArtifact(db, seeded.tenant.id, "official_signatory_signature", signatory.id);
        assert.equal((await requestJson(baseUrl, `/api/v1/letter-cadastros/signatories/${signatory.id}`, h, "PATCH", { attachment_id: validDeleted.id })).status, 200);
        assert.equal((await service.loadValidSignatories(seeded.tenant.id, seeded.processX.id, "NOTIFICATION_LETTER", now)).authority?.id, signatory.id);
        await db.attachment.update({ where: { id: validDeleted.id }, data: { deleted_at: new Date() } });
        assert.deepEqual(await service.loadValidSignatories(seeded.tenant.id, seeded.processX.id, "NOTIFICATION_LETTER", now), {});

        const swappedSignatory = await repo.createSignatory({ ...base, authorityUnitId: null, signatoryRole: "REPRESENTATIVE", fullName: "Signatário trocado" });
        const swappedAttachment = await attachStoredArtifact(db, seeded.tenant.id, "official_signatory_signature", swappedSignatory.id);
        assert.equal((await requestJson(baseUrl, `/api/v1/letter-cadastros/signatories/${swappedSignatory.id}`, h, "PATCH", { attachment_id: swappedAttachment.id })).status, 200);
        await db.attachment.update({ where: { id: swappedAttachment.id }, data: { entity_id: randomUUID() } });
        assert.deepEqual(await service.loadValidSignatories(seeded.tenant.id, seeded.processX.id, "NOTIFICATION_LETTER", now), {});
      });
    } finally {
      await db.$disconnect();
    }
  });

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

  test("T-05C-12 falha da auditoria pela rota desfaz POST leiloeiro, POST signatário e PATCH signatário", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const fn = `m0805c_fail_audit_${suffix}`;
    const trigger = `m0805c_fail_audit_trg_${suffix}`;
    let armed = false;
    try {
      const seeded = await seedPrismaContext(db);
      const repo = new PrismaLetterCadastrosRepository(db);
      const service = new LetterCadastrosService(repo, new PrismaAttachmentRepository(db), async () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]), undefined, new PrismaAuthorityUnitRepository(db));
      const existing = await repo.createSignatory({ tenantId: seeded.tenant.id, branchId: seeded.branchX.id, authorityUnitId: seeded.authorityX.id, signatoryRole: "AUTHORITY", documentType: "NOTIFICATION_LETTER", fullName: "Antes da falha", position: "Cargo", registrationNumber: null, functionalCard: null, attachmentId: null, status: "ACTIVE", validFrom: new Date("2026-01-01Z"), validUntil: new Date("2027-12-31Z"), actorUserId: seeded.user.id });
      const entities = ["official_auctioneer", "official_signatory", "official_authority_seal", "auction_edict_official_auctioneer"];
      const snapshot = async () => ({
        auctioneers: await db.officialAuctioneer.count({ where: { tenant_id: seeded.tenant.id } }),
        signatories: await db.officialSignatory.count({ where: { tenant_id: seeded.tenant.id } }),
        seals: await db.officialAuthoritySeal.count({ where: { tenant_id: seeded.tenant.id } }),
        assignments: await db.auctionEdictOfficialAuctioneer.count({ where: { tenant_id: seeded.tenant.id } }),
        audits: await db.auditLog.count({ where: { tenant_id: seeded.tenant.id, entity: { in: entities } } }),
        existingName: (await db.officialSignatory.findUniqueOrThrow({ where: { id: existing.id } })).full_name,
      });
      const before = await snapshot();
      await db.$executeRawUnsafe(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit failure'; END $$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.tenant_id = '${seeded.tenant.id}'::uuid AND NEW.entity IN ('official_auctioneer','official_signatory','official_authority_seal','auction_edict_official_auctioneer')) EXECUTE FUNCTION ${fn}()`);
      armed = true;
      const h = routeHeaders(seeded.tenant.id, seeded.user.id, "tenant_admin");
      const auctioneerBody = { branch_id: seeded.branchX.id, name: "Leiloeiro atômico", registration_number: "REG-05C" };
      const signatoryBody = { branch_id: seeded.branchY.id, authority_unit_id: seeded.authorityY.id, signatory_role: "AUTHORITY", full_name: "Signatário atômico", position: "Cargo", valid_from: "2026-01-01T00:00:00.000Z", valid_until: "2027-12-31T23:59:59.999Z" };
      await withLetterCadastrosServer(service, async (baseUrl) => {
        const failedCalls = [
          () => requestJson(baseUrl, "/api/v1/letter-cadastros/auctioneers", h, "POST", auctioneerBody),
          () => requestJson(baseUrl, "/api/v1/letter-cadastros/signatories", h, "POST", signatoryBody),
          () => requestJson(baseUrl, `/api/v1/letter-cadastros/signatories/${existing.id}`, h, "PATCH", { full_name: "Depois da falha" }),
        ];
        for (const call of failedCalls) {
          const response = await call();
          assert.equal(response.status, 400, `falha opaca de driver deve seguir o contrato público vigente: ${JSON.stringify(response.body)}`);
          assert.deepEqual(response.body, { error: { code: "BAD_REQUEST", reason: "invalid_request", message: "Invalid request." } });
          assert.deepEqual(await snapshot(), before);
        }

        await db.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON audit_logs`);
        await db.$executeRawUnsafe(`DROP FUNCTION ${fn}()`);
        armed = false;
        assert.equal((await requestJson(baseUrl, "/api/v1/letter-cadastros/auctioneers", h, "POST", auctioneerBody)).status, 201);
        assert.equal((await requestJson(baseUrl, "/api/v1/letter-cadastros/signatories", h, "POST", signatoryBody)).status, 201);
        assert.equal((await requestJson(baseUrl, `/api/v1/letter-cadastros/signatories/${existing.id}`, h, "PATCH", { full_name: "Depois sem falha" })).status, 200);
      });
    } finally {
      if (armed) {
        await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON audit_logs`);
        await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
      }
      await db.$disconnect();
    }
  });
}
