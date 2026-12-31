import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M01-05b exige DATABASE_URL apontando para o PostgreSQL próprio da tarefa.");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationName = "20261220072525_impound_reentry_revert";
const migrationSql = readFileSync(path.join(root, "prisma", "migrations", migrationName, "migration.sql"), "utf8");
const normalize = (value: string) => value.replace(/\s+/g, " ").trim().replaceAll('"', "");
const databaseName = `m0105p_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const target = new URL(connectionString);
target.pathname = `/${databaseName}`;
const admin = createPrismaClient(connectionString);
let db: ReturnType<typeof createPrismaClient>;

function deploy(): void {
  const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
  execFileSync(process.execPath, [cli, "migrate", "deploy"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: target.toString() },
    stdio: "pipe",
    timeout: 900_000,
  });
}

before(async () => {
  await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
  deploy();
  db = createPrismaClient(target.toString());
});

after(async () => {
  await db?.$disconnect();
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await admin.$disconnect();
});

test("T-12R drill da migração da 05b confere índices integrais, RLS FORCE e FKs RESTRICT", async () => {
  assert.match(migrationSql, /^-- B-LEG-M01-05b:[^\n]*\r?\nBEGIN;/);
  assert.match(migrationSql, /COMMIT;\s*$/);
  const indexes = await db.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
    SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND indexname IN (
      'release_authority_reversals_tenant_actor_action_key',
      'impound_reentries_tenant_actor_action_key',
      'impound_reentries_tenant_origin_key'
    ) ORDER BY indexname
  `;
  const definitions = new Map(indexes.map((row) => [row.indexname, normalize(row.indexdef)]));
  assert.equal(definitions.get("release_authority_reversals_tenant_actor_action_key"),
    "CREATE UNIQUE INDEX release_authority_reversals_tenant_actor_action_key ON public.release_authority_reversals USING btree (tenant_id, actor_user_id, client_action_id)");
  assert.equal(definitions.get("impound_reentries_tenant_actor_action_key"),
    "CREATE UNIQUE INDEX impound_reentries_tenant_actor_action_key ON public.impound_reentries USING btree (tenant_id, actor_id, client_action_id)");
  assert.equal(definitions.get("impound_reentries_tenant_origin_key"),
    "CREATE UNIQUE INDEX impound_reentries_tenant_origin_key ON public.impound_reentries USING btree (tenant_id, origin_process_id)");

  const [rls] = await db.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
    SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.impound_reentries'::regclass
  `;
  assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });
  const constraints = await db.$queryRaw<Array<{ conname: string; confdeltype: string; condeferrable: boolean; condeferred: boolean }>>`
    SELECT conname, confdeltype::text, condeferrable, condeferred FROM pg_constraint
    WHERE conrelid = 'public.impound_reentries'::regclass AND contype = 'f' ORDER BY conname
  `;
  assert.equal(constraints.length, 4);
  assert.ok(constraints.every((row) => row.confdeltype === "r"));
  assert.deepEqual(constraints.find((row) => row.conname === "impound_reentries_tenant_id_new_process_id_fkey"), {
    conname: "impound_reentries_tenant_id_new_process_id_fkey", confdeltype: "r", condeferrable: true, condeferred: true,
  });
  const columns = await db.$queryRaw<Array<{ column_name: string; is_nullable: string }>>`
    SELECT column_name, is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'release_authority_reversals'
      AND column_name IN ('client_action_id', 'request_hash') ORDER BY column_name
  `;
  assert.deepEqual(columns, [
    { column_name: "client_action_id", is_nullable: "YES" },
    { column_name: "request_hash", is_nullable: "YES" },
  ]);
});

test("T-N3A linha de reversão anterior à 05b sobrevive à migração com client_action_id e request_hash NULL", async () => {
  await db.$executeRawUnsafe(`
    BEGIN;
    DROP TABLE "impound_reentries";
    DROP FUNCTION impound_reentries_block_mutation();
    DROP INDEX "release_authority_reversals_tenant_actor_action_key";
    ALTER TABLE "release_authority_reversals"
      DROP CONSTRAINT "release_authority_reversals_action_hash_pair_chk",
      DROP CONSTRAINT "release_authority_reversals_request_hash_chk",
      DROP COLUMN "client_action_id",
      DROP COLUMN "request_hash";
    DELETE FROM "_prisma_migrations" WHERE migration_name = '${migrationName}';
    COMMIT;
  `);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const tenant = await db.tenant.create({ data: { name: `M0105P ${suffix}`, slug: `m0105p-${suffix}` } });
  const approver = await db.user.create({ data: { tenant_id: tenant.id, name: "Aprovador", email: `a-${suffix}@example.invalid` } });
  const revoker = await db.user.create({ data: { tenant_id: tenant.id, name: "Revogador", email: `r-${suffix}@example.invalid` } });
  // F13 (credential_unit_not_null): o rewind deste drill volta só a 20261220072525 (impound_reentry_revert);
  // a coluna authority_unit_id segue NOT NULL — a credencial nasce com unidade sintética (dado de fixture).
  const unit = await db.authorityUnit.create({ data: {
    tenant_id: tenant.id, kind: "ORGAO", name: `Unidade ${suffix}`,
  } });
  const credential = await db.authorityCredential.create({ data: {
    tenant_id: tenant.id, authority_name: "Autoridade", username: `cred-${suffix}`,
    password_hash: "scrypt$1024$8$1$c2FsdA$aGFzaA", authority_unit_id: unit.id,
  } });
  const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil", scope: "PUBLIC_AGREEMENT" } });
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenant.id);
  const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Pátio", address: "Endereço" } });
  const process = await db.impoundProcess.create({ data: {
    tenant_id: tenant.id, profile_id: profile.id, yard_id: yard.id, status: "RELEASE_IN_PROGRESS",
    origin_authority: "Autoridade", vehicle_plate: "OLD1234", vehicle_unidentified: false,
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
    regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
    regime_daily_model: "CALENDAR", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
  } });
  const release = await db.impoundRelease.create({ data: {
    tenant_id: tenant.id, process_id: process.id, status: "AUTHORIZED", kind: "STANDARD",
    recipient_name: "Destinatário", authority_approved_by: approver.id, authority_approved_at: new Date("2026-01-01T12:00:00Z"),
  } });
  const decision = await db.releaseAuthorityDecision.create({ data: {
    tenant_id: tenant.id, release_id: release.id, credential_id: credential.id,
    decision: "APPROVED", decided_at: new Date("2026-01-01T12:00:00Z"),
  } });
  const reversalId = randomUUID();
  const decidedAt = new Date("2026-01-02T12:00:00Z");
  await db.$executeRawUnsafe(
    `INSERT INTO release_authority_reversals
      (id, tenant_id, release_id, reverses_decision_id, decision, actor_user_id, reason, reference, decided_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'REVOKED', $5::uuid, $6, $7, $8::timestamptz)`,
    reversalId, tenant.id, release.id, decision.id, revoker.id, "Reanálise", "OF-ANTIGO", decidedAt,
  );
  const [beforeRow] = await db.$queryRawUnsafe<Array<{ created_at: Date }>>(
    "SELECT created_at FROM release_authority_reversals WHERE id = $1::uuid", reversalId,
  );
  await db.$disconnect();
  deploy();
  db = createPrismaClient(target.toString());
  const [row] = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT reason, reference, decided_at, actor_user_id::text, created_at, client_action_id, request_hash
     FROM release_authority_reversals WHERE id = $1::uuid`, reversalId,
  );
  assert.deepEqual(row, {
    reason: "Reanálise", reference: "OF-ANTIGO", decided_at: decidedAt,
    actor_user_id: revoker.id, created_at: beforeRow.created_at, client_action_id: null, request_hash: null,
  });
  const [migration] = await db.$queryRawUnsafe<Array<{ finished_at: Date | null; rolled_back_at: Date | null }>>(
    "SELECT finished_at, rolled_back_at FROM _prisma_migrations WHERE migration_name = $1", migrationName,
  );
  assert.ok(migration.finished_at);
  assert.equal(migration.rolled_back_at, null);
});
