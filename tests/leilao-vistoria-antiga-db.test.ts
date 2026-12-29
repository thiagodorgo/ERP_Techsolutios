import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { closeServer, createEphemeralRole, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";

const connectionString = process.env.DATABASE_URL;
const permission = "impound:record_entry_inspection";
const readPermission = "impound:read";

type Receipt = {
  id: string;
  yard_id: string;
  confirmed_by: string;
  confirmed_by_name: string | null;
  confirmed_at: string;
  available_photo_count: number;
  opened_photo_count: number;
};

async function seedTenant(db: PrismaClient) {
  const tag = randomUUID();
  const tenant = await db.tenant.create({ data: { name: "Vistoria antiga", slug: `lv-${tag}`, modules: ["patios", "impound"] } });
  const tenant_id = tenant.id;
  const branch = await db.branch.create({ data: { tenant_id, name: "Filial", code: tag.slice(0, 8), kind: "FILIAL", status: "active" } });
  const yards = await Promise.all(["Origem", "Destino"].map((name) => db.yard.create({
    data: { tenant_id, branch_id: branch.id, name, address: "Rua Exemplo, 1" },
  })));
  const daily = await db.serviceCatalog.create({ data: { tenant_id, name: "Diária" } });
  const profile = await db.jurisdictionProfile.create({
    data: { tenant_id, name: "Convênio", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: daily.id },
  });
  const [yard, otherYard] = yards;
  assert.ok(yard && otherYard);
  return { tenant_id, branch, yard, otherYard, daily, profile };
}
type Tenant = Awaited<ReturnType<typeof seedTenant>>;

async function seedProcess(db: PrismaClient, tenant: Tenant) {
  return db.impoundProcess.create({ data: {
    tenant_id: tenant.tenant_id,
    yard_id: tenant.yard.id,
    profile_id: tenant.profile.id,
    vehicle_plate: "LVX1A23",
    vehicle_model: "Modelo sintético",
    vehicle_color: "Prata",
    origin_authority: "Autoridade sintética",
    status: "ACTIVE_CUSTODY",
    entered_at: new Date("2023-04-01T00:00:00Z"),
    regime_scope: "PUBLIC_AGREEMENT",
    regime_owner_notif_days: 10,
    regime_notice_edict_day: 30,
    regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15,
    regime_daily_model: "ROLLING_24H",
    regime_daily_cap: "SIX_MONTHS",
    regime_daily_service_catalog_id: tenant.daily.id,
    regime_release_requirements: [],
  } });
}

async function seedPhoto(db: PrismaClient, tenantId: string, processId: string, directory: string, missing = false) {
  const source = randomUUID();
  const checksum = createHash("sha256").update(JPEG_BYTES).digest("hex");
  const key = `${tenantId}/legacy-m02/v1/${createHash("sha256").update(source).digest("hex")}`;
  const file = path.join(directory, ...key.split("/"));
  if (!missing) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JPEG_BYTES);
  }
  return db.historicalAttachment.create({ data: {
    tenant_id: tenantId, process_id: processId, source_system: "legado-sintetico", source_table: "veiculos_fotos",
    source_key: source, source_column: "foto_frente", piece_role: "photo", kind: "photo", stage: "ENTRY", position: "FRONT",
    status: "stored", content_type: "image/jpeg", manifest_ref: source, storage_provider: "local", storage_key: key,
    checksum_sha256: checksum, size_bytes: JPEG_BYTES.length, integrity_verified_at: new Date(), content_check_approved_at: new Date(),
  } });
}

test("T-E15 · vistoria: antiga vale so confirmada", {
  skip: connectionString ? false : "Requer o PostgreSQL descartável do CI.",
  timeout: 120_000,
}, async () => {
  assert.ok(connectionString);
  const directory = await mkdtemp(path.join(tmpdir(), "lv-fotos-"));
  Object.assign(process.env, {
    NODE_ENV: "test", LOG_LEVEL: "silent", CORE_SAAS_PERSISTENCE: "prisma", JWT_SECRET: "dev-only-change-me",
    CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: directory,
  });
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(connectionString);
  const tenants: string[] = [];
  const roles = new Map<string, string>();
  let appRole: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let server: Server | undefined;
  try {
    appRole = await createEphemeralRole(admin, connectionString);
    const client = appRole.client;
    const [sessionRole] = await client.$queryRaw<Array<{ superuser: boolean; bypass: boolean }>>`
      SELECT rolsuper AS superuser, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(sessionRole, { superuser: false, bypass: false });
    (globalThis as { prisma?: unknown }).prisma = client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }, { createPrismaAuctionPorts }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/auction/auction-prisma.repository.js"),
    ]);
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(client), client)).listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);
    const org = await seedTenant(admin);
    tenants.push(org.tenant_id);
    const other = await seedTenant(admin);
    tenants.push(other.tenant_id);
    const process = await seedProcess(admin, org);
    const foreignProcess = await seedProcess(admin, other);
    const photo = await seedPhoto(admin, org.tenant_id, process.id, directory);
    const foreignPhoto = await seedPhoto(admin, other.tenant_id, foreignProcess.id, directory);
    const empty = await seedProcess(admin, org);
    const missingFile = await seedPhoto(admin, org.tenant_id, empty.id, directory, true);

    const permissionRow = await ensurePermission(admin, permission);
    const readPermissionRow = await ensurePermission(admin, readPermission);
    const role = await admin.role.create({ data: { tenant_id: org.tenant_id, key: "operator", name: "Operador", scope: "tenant" } });
    roles.set(org.tenant_id, role.id);
    async function actor(yardId: string, allowed: boolean, read = false) {
      const tenant_id = org.tenant_id;
      const user = await admin.user.create({ data: { tenant_id, name: "Pessoa sintética", email: `${randomUUID()}@lv.test`, status: "active" } });
      await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: role.id } });
      const authored = { tenant_id, user_id: user.id, created_by: user.id, updated_by: user.id };
      await admin.userAccessScope.create({ data: { ...authored, scope_type: "YARD", yard_id: yardId } });
      if (allowed) await admin.userPermissionGrant.create({ data: {
        ...authored, permission_id: permissionRow.id, effect: "allow", starts_at: new Date(0),
        expires_at: new Date(Date.now() + 3_600_000), reason: "Conferência de vistoria do teste",
      } });
      if (read) await admin.userPermissionGrant.create({ data: {
        ...authored, permission_id: readPermissionRow.id, effect: "allow", starts_at: new Date(0),
        expires_at: new Date(Date.now() + 3_600_000), reason: "Leitura do recibo da vistoria antiga do teste",
      } });
      return { id: user.id, name: user.name, token: await signAccessToken({ user_id: user.id, tenant_id, email: user.email, roles: ["operator"] }) };
    }
    const origin = await actor(org.yard.id, true);
    const destination = await actor(org.otherYard.id, true);
    const denied = await actor(org.yard.id, false);
    const originReader = await actor(org.yard.id, false, true);
    const destinationReader = await actor(org.otherYard.id, false, true);

    async function confirm(token: string, processId: string, openedPhotoIds: readonly string[]) {
      const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/legacy-inspection-confirmation`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ opened_photo_ids: openedPhotoIds }),
      });
      const body = await response.json() as { error?: { reason: string }; data?: Receipt | null };
      return { status: response.status, reason: body.error?.reason, data: body.data };
    }

    // CA-Y5-LV — GET do recibo vigente na mesma família do POST; guarda de leitura do dossiê.
    async function readConfirmation(token: string, processId: string) {
      const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}/legacy-inspection-confirmation`, {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      });
      const body = await response.json() as { error?: { reason: string }; data?: Receipt | null };
      return { status: response.status, reason: body.error?.reason, data: body.data };
    }

    const [policy] = await admin.$queryRaw<Array<{ enabled: boolean; forced: boolean }>>`
      SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'legacy_inspection_confirmations'
    `;
    assert.deepEqual(policy, { enabled: true, forced: true });

    const [index] = await admin.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'legacy_inspection_confirmations'
        AND indexname = 'legacy_inspection_confirmations_tenant_process_key'
    `;
    assert.equal(index?.indexdef.replace(/\s+/g, " "),
      "CREATE UNIQUE INDEX legacy_inspection_confirmations_tenant_process_key ON public.legacy_inspection_confirmations USING btree (tenant_id, process_id)");

    const { inspectionComplete } = await createPrismaAuctionPorts();
    assert.equal(await inspectionComplete(org.tenant_id, process.id), false);
    const nonexistent = await confirm(origin.token, randomUUID(), [photo.id]);
    assert.deepEqual(nonexistent, { status: 404, reason: "not_found", data: undefined });
    assert.deepEqual(await confirm(origin.token, foreignProcess.id, [foreignPhoto.id]), nonexistent);
    assert.deepEqual(await confirm(destination.token, process.id, [photo.id]), nonexistent);
    assert.equal((await confirm(denied.token, process.id, [photo.id])).status, 403);
    assert.deepEqual(await confirm(origin.token, empty.id, [missingFile.id]), {
      status: 409, reason: "legacy_inspection_missing", data: undefined,
    });

    // CA-Y5-LV — leitura antes de qualquer confirmação: ausência (200 + data nulo), 404 de
    // inexistente/outra organização e 403 sem a guarda de leitura do dossiê.
    assert.deepEqual(await readConfirmation(originReader.token, randomUUID()), nonexistent);
    assert.deepEqual(await readConfirmation(originReader.token, foreignProcess.id), nonexistent);
    assert.deepEqual(await readConfirmation(originReader.token, process.id), { status: 200, reason: undefined, data: null });
    assert.equal((await readConfirmation(denied.token, process.id)).status, 403);

    const [first, second] = await Promise.all([
      confirm(origin.token, process.id, [photo.id]),
      confirm(origin.token, process.id, [photo.id]),
    ]);
    assert.ok(first.data, JSON.stringify(first));
    assert.equal(first.status, 200);
    assert.deepEqual(second, first);
    assert.equal(first.data.confirmed_by, origin.id);
    assert.equal(first.data.confirmed_by_name, origin.name);
    assert.equal(new Date(first.data.confirmed_at).toISOString(), first.data.confirmed_at);
    // CA-Y5-LV — o GET devolve o recibo vigente com o mesmo contrato do POST (autor, horário e contagens).
    assert.deepEqual(await readConfirmation(originReader.token, process.id), { status: 200, reason: undefined, data: first.data });
    const where = { tenant_id: org.tenant_id, process_id: process.id };
    assert.equal(await admin.legacyInspectionConfirmation.count({ where }), 1);
    const audit = await admin.auditLog.findMany({
      where: { tenant_id: org.tenant_id, entity_id: process.id, action: "impound.legacy_inspection_confirmed" },
      select: { actor_user_id: true, metadata: true },
    });
    assert.deepEqual(audit, [{
      actor_user_id: origin.id,
      metadata: { yard_id: org.yard.id, transfer_seq: 0, available_photo_count: 1, opened_photo_count: 1 },
    }]);
    assert.equal(await inspectionComplete(org.tenant_id, process.id), true);
    assert.equal(await inspectionComplete(other.tenant_id, process.id), false);

    await admin.impoundProcess.update({ where: { id: process.id }, data: { yard_id: org.otherYard.id } });
    assert.equal(await inspectionComplete(org.tenant_id, process.id), false);
    assert.deepEqual(await confirm(origin.token, process.id, [photo.id]), nonexistent);
    // CA-Y5-LV — pátio trocado: leitor da origem perde o alcance (404) e o leitor do destino vê AUSÊNCIA,
    // nunca o recibo da passagem anterior (M-Y5-LV-1 no repositório Prisma).
    assert.deepEqual(await readConfirmation(originReader.token, process.id), nonexistent);
    assert.deepEqual(await readConfirmation(destinationReader.token, process.id), { status: 200, reason: undefined, data: null });
    const reconfirmed = await confirm(destination.token, process.id, [photo.id]);
    assert.equal(reconfirmed.status, 200);
    assert.equal(reconfirmed.data?.yard_id, org.otherYard.id);
    assert.deepEqual(await readConfirmation(destinationReader.token, process.id), { status: 200, reason: undefined, data: reconfirmed.data });
    assert.equal(await admin.legacyInspectionConfirmation.count({ where }), 1);
    assert.equal(await inspectionComplete(org.tenant_id, process.id), true);
  } finally {
    try {
      if (server) await closeServer(server);
      for (const tenantId of tenants) {
        const roleId = roles.get(tenantId);
        await sweepTenant(admin, tenantId, roleId ? [roleId] : []);
      }
    } finally {
      try {
        await appRole?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  }
});
