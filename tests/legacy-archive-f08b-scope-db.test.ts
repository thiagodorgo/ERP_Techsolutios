import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { env } from "../src/config/env.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { legacyArchiveSelectionHash } from "../src/modules/legacy-archive/legacy-archive.audit.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { PrismaLegacyArchivePromotionRepository } from "../src/modules/legacy-archive/legacy-archive-promotion.repository.js";
import { LegacyArchivePromotionService } from "../src/modules/legacy-archive/legacy-archive-promotion.service.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { parseLegacyArchiveListInput } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { RlsPrismaApprovalRepository } from "../src/modules/work-orders/approval-prisma.repository.js";
import { ApprovalService } from "../src/modules/work-orders/approval.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { promotionHttpBody } from "./legacy-archive-promotion-test-support.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "T-F08b-DB exige DATABASE_URL do backend-postgres.");

const sources = ["patios", "patio_split", "itens_planilha_setor_split"] as const;
const noPath = { screen: "yard", sourceTable: "conferencia_evidencia" } as const;
const readPermissions = ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_financial", "legacy_archive:read_media", "legacy_archive:export"] as const;
const bytes = Buffer.from("Anexo sintético");
const store = new InMemoryCoreSaasStore();
const core = new CoreSaasRegistry(store);
const tenant = store.saveTenant({
  id: randomUUID(), name: "Acervo sintético F08b", status: "active", modules: ["patios"], createdAt: new Date(),
});
const where = { tenant_id: tenant.id };
const mail = () => randomUUID() + "@example.invalid";
const actor = () => {
  const user = store.saveUser({
    id: randomUUID(), tenantId: tenant.id, name: "Operador sintético", email: mail(), roles: ["tenant_admin"],
    status: "active", branchIds: [], teams: [], createdAt: new Date(),
  });
  return { tenantId: tenant.id, userId: user.id, email: user.email, roles: user.roles, permissions: readPermissions };
};
const a1 = actor();
const a2 = actor();
const organization = actor();
const noGrant = actor();

let admin: PrismaClient;
let role: EphemeralRole | undefined;
let fixture: Awaited<ReturnType<typeof seed>>;

before(async () => {
  admin = createPrismaClient(url);
  role = await createEphemeralRole(admin, url);
  const [posture] = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  fixture = await seed(role.client);
});

after(async () => {
  if (!admin) return;
  try {
    await admin.auditLog.deleteMany({ where });
    await admin.operationalApproval.deleteMany({ where });
    await admin.historicalAttachment.deleteMany({ where });
    await admin.historicalLink.deleteMany({ where });
    await admin.historicalRecord.deleteMany({ where });
    await admin.legacyImportBatch.deleteMany({ where });
    await admin.userAccessScope.deleteMany({ where });
    await admin.yard.deleteMany({ where });
    await admin.branch.deleteMany({ where });
    await admin.user.deleteMany({ where });
    await admin.tenant.deleteMany({ where: { id: tenant.id } });
  } finally {
    try { await role?.drop(); } finally { await admin.$disconnect(); }
  }
});

async function seed(client: PrismaClient) {
  await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: "f08b-" + randomUUID() } });
  await admin.user.createMany({
    data: [a1, a2, organization, noGrant].map(({ userId }) => ({
      ...where, id: userId, name: "Operador sintético", email: mail(),
    })),
  });
  const branch = await admin.branch.create({
    data: { ...where, name: "Filial X", code: randomUUID(), kind: "FILIAL" },
  });
  const createYard = (name: string) =>
    admin.yard.create({ data: { ...where, branch_id: branch.id, name, address: "Endereço sintético" } });
  const yardA1 = await createYard("Pátio A1");
  const yardA2 = await createYard("Pátio A2");
  await admin.userAccessScope.createMany({ data: [
    { ...where, user_id: a1.userId, scope_type: "YARD", yard_id: yardA1.id, created_by: organization.userId, updated_by: organization.userId },
    { ...where, user_id: a2.userId, scope_type: "YARD", yard_id: yardA2.id, created_by: organization.userId, updated_by: organization.userId },
    { ...where, user_id: organization.userId, scope_type: "ORGANIZATION", created_by: organization.userId, updated_by: organization.userId },
  ] });

  const batch = await admin.legacyImportBatch.create({ data: {
    ...where, source_snapshot: "f08b", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
  } });
  const createRecord = async (source: string, key: string, yardId?: string, date = "2025-02-01") => {
    const record = await admin.historicalRecord.create({ data: {
      ...where, source_system: "patio_legacy", source_table: source, source_key: key,
      branch_id: branch.id, import_batch_id: batch.id,
      record_class: "historical", period_state: "closed", business_date: new Date(date),
      payload: {}, payload_schema_version: source + "@1",
    } });
    if (yardId) await admin.historicalLink.create({ data: {
      ...where, import_batch_id: batch.id, historical_record_id: record.id, target_entity_id: yardId,
      target_entity_type: "Yard", relation: "record_yard", match_confidence: "exact",
    } });
    return record.id;
  };
  const linked = new Map<string, string>();
  for (const source of sources) linked.set(source, await createRecord(source, "ligado", yardA2.id));
  const earlier = await createRecord("patios", "anterior", yardA2.id, "2025-01-01");
  const unlinked = await createRecord("patios", "sem-vinculo", undefined, "2025-03-01");
  const unproved = await createRecord(noPath.sourceTable, "sem-caminho");
  const vehicle = await createRecord("veiculos", "veiculo", yardA2.id);
  const privateRecord = await createRecord("m04fin__patios", "privado", yardA2.id);
  const attachment = await admin.historicalAttachment.create({ data: {
    ...where, historical_record_id: linked.get("patios")!, import_batch_id: batch.id,
    source_system: "patio_legacy", source_table: "patios", source_key: "ligado", source_column: "sintetico", piece_role: "pdf", kind: "pdf", status: "stored",
    storage_provider: "local", storage_key: tenant.id + "/archive/synthetic.pdf",
    checksum_sha256: createHash("sha256").update(bytes).digest("hex"), size_bytes: BigInt(bytes.length),
    integrity_verified_at: new Date("2025-01-01"), content_check_approved_at: new Date("2025-01-01"),
  } });

  const repository = new PrismaLegacyArchiveReadRepository(client);
  const accessScopes = new RlsUserAccessScopeRepository(client);
  const approvals = new ApprovalService(new RlsPrismaApprovalRepository(client));
  const archive = new LegacyArchiveService(
    repository, async () => approvals, async () => ({ body: bytes }), undefined, accessScopes,
  );
  const promotion = new LegacyArchivePromotionService(
    repository, new PrismaLegacyArchivePromotionRepository(client), async () => approvals, accessScopes,
  );
  return { archive, promotion, linked, earlier, unlinked, unproved, vehicle, privateRecord, attachment, yardA1 };
}

test("T-F08b-DB/read, repo, summary-misto, a1-not-a2, no-path-org-only, no-grant e filter: um recorte em todas as leituras", async () => {
  const { archive, linked, earlier, unlinked, unproved, attachment } = fixture;
  const notFound = { statusCode: 404, code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found" };
  const summaries = new Map<string, Awaited<ReturnType<typeof archive.summary>>>();
  for (const user of [a1, a2, organization, noGrant]) {
    summaries.set(user.userId, await archive.summary(user, { screen: "yard" }));
  }

  for (const sourceTable of sources) {
    const filters = { screen: "yard", sourceTable, limit: 1 } as const;
    const id = linked.get(sourceTable)!;
    for (const user of [a1, noGrant]) {
      assert.deepEqual(await archive.list(user, filters), { records: [], nextCursor: null, total: 0 });
      assert.equal(summaries.get(user.userId)!.sources.find(({ key }) => key === sourceTable)?.total, 0);
      await assert.rejects(archive.get(user, id, filters), notFound);
    }
    for (const user of [a2, organization]) {
      const page = await archive.list(user, filters);
      const expectedTotal = sourceTable === "patios" ? (user === a2 ? 2 : 3) : 1;
      assert.equal(page.total, expectedTotal, sourceTable);
      assert.equal(summaries.get(user.userId)!.sources.find(({ key }) => key === sourceTable)?.total, page.total);
      assert.equal((await archive.get(user, id, filters)).id, id);
    }
  }

  const filters = { screen: "yard", sourceTable: "patios", limit: 1 } as const;
  const first = await archive.list(a2, filters);
  assert.equal(first.records[0]?.id, linked.get("patios"));
  assert.ok(first.nextCursor);
  const second = await archive.list(a2, parseLegacyArchiveListInput({
    screen: "yard", source_table: "patios", limit: "1", cursor: first.nextCursor,
  }));
  assert.equal(second.total, 2);
  assert.equal(second.nextCursor, null);
  assert.deepEqual(second.records.map((row) => row.id), [earlier]);
  const dated = {
    ...filters, periodState: "closed", recordClass: "historical",
    businessDateFrom: new Date("2025-02-01"), businessDateTo: new Date("2025-04-01"),
  };
  assert.deepEqual(await archive.list(a1, dated), { records: [], nextCursor: null, total: 0 });
  assert.equal((await archive.list(a2, dated)).total, 1);
  await assert.rejects(archive.get(a2, unlinked, filters), notFound);
  assert.equal((await archive.get(organization, unlinked, filters)).id, unlinked);

  assert.deepEqual(await archive.list(a1, { ...noPath, limit: 1 }), { records: [], nextCursor: null, total: 0 });
  assert.equal(summaries.get(a1.userId)!.sources.some(({ key }) => key === noPath.sourceTable), false);
  await assert.rejects(archive.get(a1, unproved, noPath), notFound);
  assert.equal((await archive.get(organization, unproved, noPath)).id, unproved);
  assert.equal(summaries.get(organization.userId)!.sources.find(({ key }) => key === noPath.sourceTable)?.total, 1);

  const patioId = linked.get("patios")!;
  await assert.rejects(archive.listAttachments(a1, patioId, filters), notFound);
  await assert.rejects(archive.downloadAttachment(a1, patioId, attachment.id, filters), notFound);
  assert.deepEqual(await archive.requestExportApproval(a1, filters, "Consulta sintética"), { approval: null, recordCount: 0 });
  assert.deepEqual(await archive.export(a1, filters), { records: [], approvalId: null });
  for (const [user, ids] of [[a2, [patioId, earlier]], [organization, [unlinked, patioId, earlier]]] as const) {
    assert.equal((await archive.listAttachments(user, patioId, filters))[0]?.id, attachment.id);
    assert.deepEqual((await archive.downloadAttachment(user, patioId, attachment.id, filters)).body, bytes);
    const exportFilters = { screen: "yard", sourceTable: "patios" } as const;
    const approval = await admin.operationalApproval.create({ data: {
      ...where, entity_type: "legacy_archive_export", entity_id: legacyArchiveSelectionHash(exportFilters, ids),
      status: "approved", requested_by_user_id: user.userId, pending_reason: "Consulta sintética",
      decided_by_user_id: a1.userId, decided_at: new Date(),
    } });
    assert.deepEqual((await archive.export(user, exportFilters, approval.id)).records.map((row) => row.id), ids);
  }
});

test("T-F08b-DB/promotion: P-M0408-PATIOS-B-CONTA e R6 devolvem o corpo do ausente sem mudar estado", async () => {
  const persistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyArchivePromotionService: async () => fixture.promotion });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/v1";
    const approvalId = randomUUID();
    const missing = randomUUID();
    const state = () => Promise.all([
      admin.operationalApproval.findMany({ where, orderBy: { id: "asc" } }),
      admin.impoundProcess.findMany({ where, orderBy: { id: "asc" } }),
      admin.historicalLink.findMany({ where, orderBy: { id: "asc" } }),
      admin.auditLog.findMany({ where, orderBy: { id: "asc" } }),
    ]);
    const before = await state();
    const tokens = new Map(await Promise.all([a1, a2, organization].map(async (user) => [
      user.userId,
      await signAccessToken({ user_id: user.userId, tenant_id: tenant.id, email: user.email, roles: user.roles }),
    ] as const)));
    async function send(execute: boolean, user: typeof a1, recordId: string, yardId?: string, motivo?: string) {
      const body = promotionHttpBody({ recordId, motivo, target: { yard_id: yardId } });
      const path = execute ? "/legacy-archive/records/" + recordId + "/promotions" : "/approvals/legacy-archive-promotions";
      const res = await fetch(base + path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + tokens.get(user.userId) },
        body: JSON.stringify({ ...body, approval_id: approvalId }),
      });
      return { status: res.status, body: await res.json() };
    }

    for (const execute of [false, true]) {
      for (const [yardId, motivo, status] of [[fixture.yardA1.id, undefined, 404], [undefined, undefined, 404], [fixture.yardA1.id, " ", 400]] as const) {
        const absent = await send(execute, a1, missing, yardId, motivo);
        assert.equal(absent.status, status);
        for (const id of [fixture.linked.get("patios")!, fixture.vehicle, fixture.privateRecord]) {
          assert.deepEqual(await send(execute, a1, id, yardId, motivo), absent);
        }
      }
      const missingOrg = await send(execute, organization, missing, fixture.yardA1.id);
      assert.equal(missingOrg.status, 404);
      assert.deepEqual(await send(execute, organization, fixture.privateRecord, fixture.yardA1.id), missingOrg);
      const visible = await send(execute, a2, fixture.linked.get("patios")!);
      assert.equal(visible.status, 422);
      assert.equal(visible.body.error.reason, "source_not_promotable");
    }
    assert.deepEqual(await state(), before);
  } finally {
    env.CORE_SAAS_PERSISTENCE = persistence;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
