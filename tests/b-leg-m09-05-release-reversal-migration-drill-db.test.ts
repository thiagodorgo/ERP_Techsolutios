import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M09-05 — drill da migração aditiva 20261211120000_m09_05_release_authority_reversal.
// Prova G6 (o nome do diretório aparece literalmente aqui), o envoltório BEGIN;/COMMIT; (G2),
// a atomicidade por prefixo (aplica sentença a sentença com falha injetada e compara o estado) e
// o RLS FORCE da tabela nova sob papel NOSUPERUSER NOBYPASSRLS.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261211120000_m09_05_release_authority_reversal";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const DOWN = ['DROP TABLE IF EXISTS "release_authority_reversals" CASCADE'];

function splitStatements(source: string): string[] {
  const normalized = source
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const out: string[] = [];
  let current = "";
  let inDollar = false;
  let i = 0;
  while (i < normalized.length) {
    if (!inDollar && normalized.startsWith("$$", i)) {
      inDollar = true;
      current += "$$";
      i += 2;
      continue;
    }
    if (inDollar && normalized.startsWith("$$", i)) {
      inDollar = false;
      current += "$$";
      i += 2;
      continue;
    }
    const ch = normalized[i]!;
    if (ch === ";" && !inDollar) {
      const statement = current.trim();
      if (statement && !/^(BEGIN|COMMIT)$/i.test(statement)) out.push(statement);
      current = "";
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  const tail = current.trim();
  if (tail && !/^(BEGIN|COMMIT)$/i.test(tail)) out.push(tail);
  return out;
}

function bodyStatements(): string[] {
  return splitStatements(sql);
}

const OBJECT_NAMES = {
  decisionChk: "release_authority_reversals_decision_chk",
  actorChk: "release_authority_reversals_actor_shape_chk",
  reasonChk: "release_authority_reversals_reason_present_chk",
  actionHashChk: "release_authority_reversals_action_hash_pair_chk",
  requestHashChk: "release_authority_reversals_request_hash_chk",
  uniqueId: "release_authority_reversals_tenant_id_id_key",
  uniqueDecision: "release_authority_reversals_tenant_id_reverses_decision_id_key",
  uniqueAction: "release_authority_reversals_tenant_actor_action_key",
  trigger: "release_authority_reversals_block_mutation",
} as const;

const FK_NAMES = [
  "release_authority_reversals_tenant_id_fkey",
  "release_authority_reversals_tenant_id_release_id_fkey",
  "release_authority_reversals_tenant_id_reverses_decision_id_fkey",
  "release_authority_reversals_tenant_id_actor_credential_id_fkey",
  "release_authority_reversals_tenant_id_actor_user_id_fkey",
] as const;

async function catalog(db: PrismaClient): Promise<Record<string, number>> {
  const rows = (await db.$queryRawUnsafe(`
    SELECT
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = 'release_authority_reversals') AS table_count,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'release_authority_reversals'
          AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
      (SELECT count(*)::int FROM pg_policies
        WHERE tablename = 'release_authority_reversals'
          AND qual LIKE '%app.current_tenant_id%' AND with_check LIKE '%app.current_tenant_id%') AS policies,
      (SELECT count(*)::int FROM pg_constraint
        WHERE conname IN ('${OBJECT_NAMES.decisionChk}','${OBJECT_NAMES.actorChk}','${OBJECT_NAMES.reasonChk}','${OBJECT_NAMES.actionHashChk}','${OBJECT_NAMES.requestHashChk}')) AS checks,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('${OBJECT_NAMES.uniqueId}','${OBJECT_NAMES.uniqueDecision}','${OBJECT_NAMES.uniqueAction}') AND c.relkind = 'i') AS uniques,
      (SELECT count(*)::int FROM pg_constraint
        WHERE conname IN ('${FK_NAMES.join("','")}')) AS fks,
      (SELECT count(*)::int FROM pg_trigger
        WHERE tgname = '${OBJECT_NAMES.trigger}' AND NOT tgisinternal) AS trigger_count
  `)) as Array<Record<string, number>>;
  return rows[0]!;
}

const EXPECTED_BASE_CATALOG = { table_count: 1, forced: 1, policies: 1, checks: 3, uniques: 2, fks: 5, trigger_count: 1 };
const EXPECTED_EXTENDED_CATALOG = { ...EXPECTED_BASE_CATALOG, checks: 5, uniques: 3 };
async function assertCatalogTexts(db: PrismaClient, includeM0105b = false): Promise<void> {
  const normalizeSql = (value: string): string => value.replace(/\s+/g, " ").trim();
  const constraints = await db.$queryRawUnsafe<Array<{ name: string; def: string }>>(`
    SELECT conname AS name, pg_get_constraintdef(oid, true) AS def
    FROM pg_constraint
    WHERE conrelid = 'release_authority_reversals'::regclass
      AND contype IN ('c','f')
    ORDER BY conname
  `);
  const indexes = await db.$queryRawUnsafe<Array<{ name: string; def: string }>>(`
    SELECT c.relname AS name, pg_get_indexdef(c.oid) AS def
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'i'
      AND c.relname LIKE 'release_authority_reversals%'
      AND c.relname <> 'release_authority_reversals_pkey'
    ORDER BY c.relname
  `);
  const [meta] = await db.$queryRawUnsafe<Array<{ function_count: number; trigger_count: number }>>(`
    SELECT
      (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'release_authority_reversals_block_mutation') AS function_count,
      (SELECT count(*)::int FROM pg_trigger
        WHERE tgname = 'release_authority_reversals_block_mutation' AND NOT tgisinternal) AS trigger_count
  `);
  assert.deepEqual(meta, { function_count: 1, trigger_count: 1 });
  assert.deepEqual(
    constraints.map((row) => `${row.name}=${normalizeSql(row.def)}`).sort(),
    [
      `${OBJECT_NAMES.actorChk}=CHECK ((actor_credential_id IS NULL) <> (actor_user_id IS NULL))`,
      ...(includeM0105b
        ? [
            `${OBJECT_NAMES.actionHashChk}=CHECK ((client_action_id IS NULL) = (request_hash IS NULL))`,
            `${OBJECT_NAMES.requestHashChk}=CHECK (request_hash IS NULL OR request_hash ~ '^[a-f0-9]{64}$'::text)`,
          ]
        : []),
      `${OBJECT_NAMES.decisionChk}=CHECK (decision = 'REVOKED'::text)`,
      `${OBJECT_NAMES.reasonChk}=CHECK (btrim(reason) <> ''::text)`,
      `${FK_NAMES[0]}=FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT`,
      `${FK_NAMES[1]}=FOREIGN KEY (tenant_id, release_id) REFERENCES impound_releases(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
      `${FK_NAMES[2]}=FOREIGN KEY (tenant_id, reverses_decision_id) REFERENCES release_authority_decisions(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
      `${FK_NAMES[3]}=FOREIGN KEY (tenant_id, actor_credential_id) REFERENCES authority_credentials(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
      `${FK_NAMES[4]}=FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT`,
    ].sort(),
  );
  assert.deepEqual(
    indexes.map((row) => `${row.name}=${normalizeSql(row.def)}`).sort(),
    [
      "release_authority_reversals_tenant_id_release_id_idx=CREATE INDEX release_authority_reversals_tenant_id_release_id_idx ON public.release_authority_reversals USING btree (tenant_id, release_id)",
      "release_authority_reversals_tenant_id_actor_credential_id_idx=CREATE INDEX release_authority_reversals_tenant_id_actor_credential_id_idx ON public.release_authority_reversals USING btree (tenant_id, actor_credential_id)",
      "release_authority_reversals_tenant_id_actor_user_id_idx=CREATE INDEX release_authority_reversals_tenant_id_actor_user_id_idx ON public.release_authority_reversals USING btree (tenant_id, actor_user_id)",
      `${OBJECT_NAMES.uniqueId}=CREATE UNIQUE INDEX release_authority_reversals_tenant_id_id_key ON public.release_authority_reversals USING btree (tenant_id, id)`,
      `${OBJECT_NAMES.uniqueDecision}=CREATE UNIQUE INDEX release_authority_reversals_tenant_id_reverses_decision_id_key ON public.release_authority_reversals USING btree (tenant_id, reverses_decision_id)`,
      ...(includeM0105b
        ? [`${OBJECT_NAMES.uniqueAction}=CREATE UNIQUE INDEX release_authority_reversals_tenant_actor_action_key ON public.release_authority_reversals USING btree (tenant_id, actor_user_id, client_action_id)`]
        : []),
    ].sort(),
  );
}

if (!connectionString) {
  test("B-LEG-M09-05 · drill exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o drill da migração.",
  });
} else {
  let admin: PrismaClient | undefined;
  let db: PrismaClient | undefined;
  let databaseName: string | undefined;

  after(async () => {
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await db?.$disconnect();
    await admin?.$disconnect();
  });

  function targetUrl(): string {
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    return target.toString();
  }

  async function deploy(): Promise<void> {
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: targetUrl() },
      stdio: "pipe",
    });
  }

  test("B-LEG-M09-05 D1: migrate deploy cria a tabela, RLS FORCE, policy, CHECKs, únicos, FKs e trigger", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_m0905_release_reversal_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const { PrismaClient: TargetClient } = await import("@prisma/client");
    const { PrismaPg: TargetPg } = await import("@prisma/adapter-pg");
    db = new TargetClient({ adapter: new TargetPg({ connectionString: targetUrl() }) });
    await deploy();
    assert.deepEqual(await catalog(db), EXPECTED_EXTENDED_CATALOG);
    await assertCatalogTexts(db, true);
  });

  test("B-LEG-M09-05 D2: down em transação única + re-up por sentença converge; prefixo quebrado é atômico", async () => {
    assert.ok(db, "depende do D1");
    const statements = bodyStatements();
    assert.ok(statements.length >= 20, "migração tem uma sequência material de DDL");
    assert.equal(statements[0]!.trimStart().startsWith("CREATE TABLE"), true);
    assert.equal(statements.at(-1)!.trimStart().startsWith("CREATE POLICY"), true);

    await db.$transaction([...DOWN.map((s) => db.$executeRawUnsafe(s))]);
    assert.equal((await catalog(db)).table_count, 0, "down remove só a tabela nova");

    await db.$transaction(statements.map((s) => db.$executeRawUnsafe(s)));
    assert.deepEqual(await catalog(db), EXPECTED_BASE_CATALOG, "re-up por sentença converge");
    await assertCatalogTexts(db);

    await db.$transaction([...DOWN.map((s) => db.$executeRawUnsafe(s))]);
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM m09_05_prefix_failure_${k}`];
      await assert.rejects(db.$transaction(broken.map((s) => db.$executeRawUnsafe(s))));
      assert.equal((await catalog(db)).table_count, 0, `prefixo k=${k} não deixa resíduo`);
    }
    await db.$transaction(statements.map((s) => db.$executeRawUnsafe(s)));
    assert.deepEqual(await catalog(db), EXPECTED_BASE_CATALOG, "re-up final deixa a tabela pronta para o D3");
    await assertCatalogTexts(db);
  });

  test("B-LEG-M09-05 D3: papel NOSUPERUSER NOBYPASSRLS sem GUC vê zero; com o GUC de A não vê B", async () => {
    assert.ok(admin && db, "depende do D1/D2");
    const role = await createEphemeralRole(db, targetUrl(), (url: string) => createPrismaClient(url));
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

      const empty = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM release_authority_reversals`)) as Array<{ n: number }>;
      assert.equal(empty[0]!.n, 0, "sem GUC a tabela FORCE devolve zero linhas");

      const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
      const [tenantA] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, `M0905 A ${suffix}`)) as Array<{ id: string }>;
      const [tenantB] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, `M0905 B ${suffix}`)) as Array<{ id: string }>;
      try {
        const { withTenantRls } = await import("../src/database/rls.js");
                const insertFor = async (tenantId: string, tag: string): Promise<void> => {
          // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
          const [unit] = (await db.$queryRawUnsafe(
            `INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', $2) RETURNING id`,
            tenantId,
            `Unidade ${tag}`,
          )) as Array<{ id: string }>;
          const [credential] = (await db.$queryRawUnsafe(
            `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
             VALUES ($1::uuid, 'Orgao de Teste', $2, 'scrypt$1024$8$1$c2FsdA$aGFzaA', $3::uuid) RETURNING id`,
            tenantId,
            `cred-${tag}`,
            unit!.id,
          )) as Array<{ id: string }>;
          const [profile] = (await db.$queryRawUnsafe(
            `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id`,
            tenantId,
            `Perfil ${tag}`,
          )) as Array<{ id: string }>;
          const [workOrder] = (await db.$queryRawUnsafe(
            `INSERT INTO work_orders (tenant_id, code, title, status, completed_at, service_catalog_id)
             VALUES ($1::uuid, $2, 'Remoção', 'completed', now(), NULL) RETURNING id`,
            tenantId,
            `WO-${tag}`,
          )) as Array<{ id: string }>;
          const [process] = (await db.$queryRawUnsafe(
            `INSERT INTO impound_processes (tenant_id, profile_id, service_order_id, origin_authority, vehicle_plate, vehicle_unidentified, unidentified_reason, status, entered_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', $4, false, NULL, 'RELEASE_IN_PROGRESS', now()) RETURNING id`,
            tenantId,
            profile.id,
            workOrder.id,
            `PLA-${tag}`,
          )) as Array<{ id: string }>;
          const [release] = (await db.$queryRawUnsafe(
            `INSERT INTO impound_releases (tenant_id, process_id, kind, status, recipient_name, authority_approved_by, authority_approved_at)
             VALUES ($1::uuid, $2::uuid, 'STANDARD', 'AUTHORIZED', 'Retirante', gen_random_uuid(), now()) RETURNING id`,
            tenantId,
            process.id,
          )) as Array<{ id: string }>;
          await db.$executeRawUnsafe(
            `INSERT INTO release_authority_decisions (tenant_id, release_id, credential_id, decision, decided_at)
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'APPROVED', now())`,
            tenantId,
            release.id,
            credential.id,
          );
          await withTenantRls(role.client, tenantId, async (tx) => {
            await tx.$executeRawUnsafe(
              `INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_credential_id, actor_user_id, reason, reference, decided_at)
               VALUES ($1::uuid, $2::uuid, (SELECT id FROM release_authority_decisions WHERE tenant_id = $1::uuid AND release_id = $2::uuid LIMIT 1), 'REVOKED', $3::uuid, NULL, 'Reanálise', 'OF', now())`,
              tenantId,
              release.id,
              credential.id,
            );
          });
        };
        await insertFor(tenantA.id, "a");
        await insertFor(tenantB.id, "b");

        const viaA = await withTenantRls(role.client, tenantA.id, (tx) =>
          tx.$queryRawUnsafe(`SELECT tenant_id FROM release_authority_reversals ORDER BY tenant_id`),
        ) as Array<{ tenant_id: string }>;
        assert.equal(viaA[0]!.tenant_id, tenantA.id, "GUC de A só vê A");

        const viaB = await withTenantRls(role.client, tenantB.id, (tx) =>
          tx.$queryRawUnsafe(`SELECT tenant_id FROM release_authority_reversals ORDER BY tenant_id`),
        ) as Array<{ tenant_id: string }>;
        assert.equal(viaB[0]!.tenant_id, tenantB.id, "GUC de B só vê B");
      } finally {
        await cleanupTenant(db, tenantA.id);
        await cleanupTenant(db, tenantB.id);
      }
    } finally {
      await role.drop();
    }
  });
}

async function cleanupTenant(db: PrismaClient, tenantId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe(`DELETE FROM release_authority_reversals WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM release_authority_decisions WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM release_requirement_checks WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_releases WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM authority_removal_requests WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM work_orders WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM service_catalog WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM authority_credentials WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM authority_units WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM portal_access_logs WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'::uuid`);
  });
  await db.tenant.deleteMany({ where: { id: tenantId } });
}
