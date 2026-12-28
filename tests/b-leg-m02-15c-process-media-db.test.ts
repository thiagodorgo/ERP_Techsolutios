import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { HistoricalAttachment, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const PROOF = new Date("2026-10-01T12:00:00Z");
const SOURCE_SYSTEM = "legacy-synthetic";
const COUNTER_COLUMN = "vef_nome_foto_adicional";
const DOCUMENT_COUNTER_COLUMN = "ve_qnt_foto_docto";
const GATES = ["legacy_archive:read", "legacy_archive:read_yard", "impound:read"] as const;
const NOT_FOUND = {
  error: { code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found", message: "Registro não encontrado." },
};

let db: PrismaClient | undefined;
let appRole: EphemeralRole | undefined;
let server: Server | undefined;
let baseUrl: string;
let allowed: string;
let withoutMedia: string;
let otherOrganization: string;
let processId: string;
let otherYardProcessId: string;
let verified: HistoricalAttachment;
let wrongProcess: HistoricalAttachment;
let wrongSource: HistoricalAttachment;
let wrongColumn: HistoricalAttachment;
let unavailable: HistoricalAttachment[];
const objectReads: string[] = [];
const tenants: string[] = [];

before(async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória para a prova HTTP com Postgres.");
  Object.assign(process.env, {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    JWT_SECRET: "dev-only-change-me",
    JWT_EXPIRES_IN: "15m",
    CORE_SAAS_PERSISTENCE: "prisma",
  });
  const admin = createPrismaClient(url);
  db = admin;
  const role = await createEphemeralRole(admin, url);
  appRole = role;
  const client = role.client;
  (globalThis as { prisma?: PrismaClient }).prisma = client;
  const [
    { createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken },
    { LegacyArchiveService }, { PrismaLegacyArchiveReadRepository }, { RlsUserAccessScopeRepository },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/legacy-archive/legacy-archive.service.js"),
    import("../src/modules/legacy-archive/legacy-archive-prisma.repository.js"),
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
  ]);

  const suffix = randomUUID();
  const tenant = await admin.tenant.create({
    data: { name: "Mídia sintética", slug: `media-${suffix}`, modules: ["patios"] },
  });
  const tenantId = tenant.id;
  tenants.push(tenantId);
  const permissions = await Promise.all([...GATES, "legacy_archive:read_media"].map((key) => ensurePermission(admin, key)));

  const seeded = await withTenantRls(admin, tenantId, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial sintética", code: "SINT" } });
    const yard = await tx.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio de teste", address: "Endereço sintético" },
    });
    const otherYard = await tx.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Outro pátio", address: "Endereço sintético" },
    });
    const service = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária sintética" } });
    const profile = await tx.jurisdictionProfile.create({
      data: {
        tenant_id: tenantId, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: service.id,
      },
    });
    const seedProcess = (yardId: string) => tx.impoundProcess.create({
      data: {
        tenant_id: tenantId, profile_id: profile.id, branch_id: branch.id, yard_id: yardId,
        origin_authority: "Autoridade sintética", vehicle_unidentified: true, unidentified_reason: "Em identificação",
        status: "LOTTED", entered_at: PROOF, custody_seq_head: 0,
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
        regime_daily_service_catalog_id: service.id, regime_release_requirements: [],
      },
    });
    const primary = await seedProcess(yard.id);
    const another = await seedProcess(yard.id);
    const outside = await seedProcess(otherYard.id);
    const batch = await tx.legacyImportBatch.create({
      data: {
        tenant_id: tenantId, source_snapshot: suffix, extractor_version: "extractor-v1",
        transformer_version: "transformer-v1", dictionary_version: "dictionary-v1", scope: "archive",
      },
    });
    const seedCounter = (target: string, sourceKey: string, declared: number, found: number,
      sourceTable = "veiculos_fotos", counterColumn = COUNTER_COLUMN) =>
      tx.legacyM02MediaCounter.create({
        data: {
          tenant_id: tenantId, process_id: target, import_batch_id: batch.id,
          source_system: SOURCE_SYSTEM, source_table: sourceTable, source_key: sourceKey,
          counter_column: counterColumn, declared_count: declared, found_count: found,
        },
      });
    await seedCounter(primary.id, "principal", 7, 1);
    await seedCounter(another.id, "outro", 9, 2);
    await seedCounter(primary.id, "documentos", 2, 0, "veiculos", DOCUMENT_COUNTER_COLUMN);

    function seedPiece(
      sourceKey: string,
      patch: Partial<Pick<HistoricalAttachment, "status" | "kind" | "source_table" | "source_column" | "process_id"
        | "integrity_verified_at" | "content_check_approved_at">> = {},
    ) {
      const stored = patch.status === undefined || patch.status === "stored";
      return tx.historicalAttachment.create({
        data: {
          tenant_id: tenantId, process_id: primary.id, source_system: SOURCE_SYSTEM,
          source_table: "veiculos_fotos", source_key: sourceKey, source_column: `${COUNTER_COLUMN}1`,
          piece_role: "photo", kind: "photo", stage: "ENTRY", position: "FRONT", content_type: "image/jpeg",
          status: "stored", storage_provider: stored ? "local" : null,
          storage_key: stored ? `${tenantId}/fixture/${sourceKey}` : null,
          checksum_sha256: stored ? createHash("sha256").update(BYTES).digest("hex") : null,
          size_bytes: stored ? BigInt(BYTES.length) : null,
          integrity_verified_at: stored ? PROOF : null, content_check_approved_at: stored ? PROOF : null,
          ...patch,
        },
      });
    }

    verified = await seedPiece("verificada");
    wrongProcess = await seedPiece("outro-processo", { process_id: another.id });
    wrongSource = await seedPiece("outra-fonte", { source_table: "conta_corrente" });
    wrongColumn = await seedPiece("outra-coluna", { source_table: "veiculos", source_column: "ve_doctoPDF7" });
    unavailable = [
      await seedPiece("ausente", { status: "missing" }),
      await seedPiece("checagem-falhou", { status: "scan_failed" }),
      await seedPiece("quarentena", { status: "quarantine" }),
      await seedPiece("pendente", { status: "pending_ingestion", kind: "legacy_base64", source_table: "vistoriacarro", source_column: "vi_assinatura" }),
      await seedPiece("pdf-ausente", { status: "missing", kind: "pdf", source_table: "veiculos", source_column: "ve_doctoPDF1" }),
      await seedPiece("sem-integridade", { integrity_verified_at: null }),
      await seedPiece("sem-aprovacao", { content_check_approved_at: null }),
      await seedPiece("sem-provas", { integrity_verified_at: null, content_check_approved_at: null }),
    ];
    return { primary, outside, yard };
  });
  processId = seeded.primary.id;
  otherYardProcessId = seeded.outside.id;

  async function session(
    tenantId: string, key: "manager" | "operator", media: boolean, yardId?: string,
  ): Promise<string> {
    return withTenantRls(admin, tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { tenant_id: tenantId, name: "Ator sintético", email: `${key}-${tenantId}@example.test`, status: "active" },
      });
      const role = await tx.role.create({ data: { tenant_id: tenantId, key, name: key, scope: "tenant" } });
      await tx.rolePermission.createMany({
        data: permissions.filter((permission) => media || permission.key !== "legacy_archive:read_media")
          .map((permission) => ({ role_id: role.id, permission_id: permission.id })),
      });
      await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
      await tx.userAccessScope.create({
        data: {
          tenant_id: tenantId, user_id: user.id, scope_type: yardId === undefined ? "ORGANIZATION" : "YARD", yard_id: yardId,
          created_by: user.id, updated_by: user.id,
        },
      });
      const session = await tx.authSession.create({
        data: {
          tenant_id: tenantId, user_id: user.id,
          refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
        },
      });
      return signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [key], session_id: session.id });
    });
  }
  allowed = await session(tenantId, "manager", true, seeded.yard.id);
  withoutMedia = await session(tenantId, "operator", false, seeded.yard.id);
  const otherTenant = await admin.tenant.create({
    data: { name: "Outra organização sintética", slug: `media-outra-${suffix}`, modules: ["patios"] },
  });
  tenants.push(otherTenant.id);
  otherOrganization = await session(otherTenant.id, "manager", true);

  const repository = new PrismaLegacyArchiveReadRepository(client);
  const archive = new LegacyArchiveService(repository, undefined, async (_provider, key) => {
    objectReads.push(key);
    return { body: BYTES, sizeBytes: BYTES.length };
  }, undefined, new RlsUserAccessScopeRepository(client), repository);
  const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(client), client);
  server = createApp(core, { resolveLegacyArchiveService: async () => archive }).listen(0, "127.0.0.1");
  baseUrl = await getBaseUrl(server);
}, { timeout: 90_000 });

after(async () => {
  try {
    if (server) await closeServer(server);
    if (!db) return;
    for (const tenantId of tenants) {
      await db.historicalAttachment.deleteMany({ where: { tenant_id: tenantId } });
      await db.legacyM02MediaCounter.deleteMany({ where: { tenant_id: tenantId } });
      await db.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
      await db.authSession.deleteMany({ where: { tenant_id: tenantId } });
      await db.auditLog.deleteMany({ where: { tenant_id: tenantId } });
      await db.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await db.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
      await db.rolePermission.deleteMany({ where: { role: { tenant_id: tenantId } } });
      await db.role.deleteMany({ where: { tenant_id: tenantId } });
      await db.user.deleteMany({ where: { tenant_id: tenantId } });
      await db.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
      await db.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
      await db.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
      await db.yard.deleteMany({ where: { tenant_id: tenantId } });
      await db.branch.deleteMany({ where: { tenant_id: tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
    }
  } finally {
    try {
      await appRole?.drop();
    } finally {
      await db?.$disconnect();
    }
  }
});

function media(process: string, attachmentId?: string): string {
  const list = `/api/v1/legacy-archive/processes/${process}/media`;
  return attachmentId === undefined ? list : `${list}/${attachmentId}/file`;
}

function get(path: string, token = allowed): Promise<Response> {
  return fetch(baseUrl + path, { headers: { authorization: `Bearer ${token}` } });
}

async function expectNotFound(path: string, token = allowed): Promise<void> {
  const response = await get(path, token);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), NOT_FOUND);
}

test("T-15c-S2-MIDIA: lista somente peças e contadores do processo alcançável e exige a chave nas duas rotas", async () => {
  const response = await get(media(processId));
  assert.equal(response.status, 200, await response.clone().text());
  const { data } = await response.json();
  assert.deepEqual([...data.media_counters].sort((a: { declared: number }, b: { declared: number }) => a.declared - b.declared), [
    { counter_column: DOCUMENT_COUNTER_COLUMN, declared: 2, found: 0, difference: 2 },
    { counter_column: COUNTER_COLUMN, declared: 7, found: 1, difference: 6 },
  ]);
  assert.deepEqual(data.pieces.map((piece: { id: string }) => piece.id).sort(),
    [verified.id, ...unavailable.map((piece) => piece.id)].sort());
  assert.deepEqual(data.pieces.find((piece: { id: string }) => piece.id === verified.id), {
    id: verified.id, kind: "photo", source_column: `${COUNTER_COLUMN}1`, stage: "ENTRY", position: "FRONT",
    availability: "disponivel", size_bytes: BYTES.length,
  });
  const missing = data.pieces.find((piece: { id: string }) => piece.id === unavailable[0].id);
  assert.equal(missing.availability, "ausente");
  assert.equal(missing.size_bytes, null);
  const pending = data.pieces.find((piece: { id: string }) => piece.id === unavailable[3].id);
  assert.equal(pending.safe_message, "Arquivo indisponível.");

  for (const path of [media(processId), media(processId, verified.id)]) {
    const denied = await get(path, withoutMedia);
    assert.equal(denied.status, 403, await denied.clone().text());
    assert.equal((await denied.json()).error.reason, "permission_required");
  }
  for (const inaccessible of [otherYardProcessId, randomUUID(), "invalido"]) {
    await expectNotFound(media(inaccessible));
    await expectNotFound(media(inaccessible, verified.id));
  }
  await expectNotFound(media(processId), otherOrganization);
  await expectNotFound(media(processId, verified.id), otherOrganization);
});

test("T-15c-S3: só a peça armazenada com as duas provas abre e conserva os bytes", async () => {
  for (const piece of [...unavailable, wrongProcess, wrongSource, wrongColumn]) {
    await expectNotFound(media(processId, piece.id));
  }
  await expectNotFound(media(processId, "invalido"));
  assert.deepEqual(objectReads, []);

  const listing = await get(media(processId));
  assert.equal(listing.status, 200, await listing.clone().text());
  const { data } = await listing.json();
  assert.deepEqual(data.pieces.filter((piece: { availability: string }) => piece.availability === "disponivel")
    .map((piece: { id: string }) => piece.id), [verified.id]);

  const file = await get(media(processId, verified.id));
  assert.equal(file.status, 200, await file.clone().text());
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), BYTES);
  assert.deepEqual(objectReads, [verified.storage_key]);
});
