// B-GRV-LEGADO-IDEMPOTENCIA — drill da migração 20261218110000_legacy_import_tenant_lease em base
// própria. Molde: tests/b-leg-m02-15b-fix-origin-migration-drill-db.test.ts. Base _ref (migração
// completa) e base _main (todas menos esta), cópias por TEMPLATE, falha injetada por prefixo,
// teardown com DROP DATABASE … WITH (FORCE). O texto do migration.sql é a fonte: mutar o arquivo
// muta o drill. Dado só sintético.
//
// T-07 é o drill que cita a migração NOVA e resolve a regra G6 do migration-transaction-guard.

import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import type { PrismaClient } from "@prisma/client";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { buildConnectionStringForRole, withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const MIGRATION = "20261218110000_legacy_import_tenant_lease";
const TABLE = "legacy_import_tenant_leases";
const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql");
const SENTENCE_COUNT = 7;
const UNIQUE_INDEX = "legacy_import_tenant_leases_tenant_batch_idx";
const TENANT_FK = "legacy_import_tenant_leases_tenant_fkey";
const BATCH_FK = "legacy_import_tenant_leases_batch_fkey";
const POLICY = "legacy_import_tenant_leases_tenant_isolation";
const CHECK_COLUMNS = ["tenant_id", "import_batch_id", "owner_token", "generation", "acquired_at", "heartbeat_at", "expires_at"];
const CHECKS = [
  "legacy_import_tenant_leases_generation_chk",
  "legacy_import_tenant_leases_acquired_heartbeat_chk",
  "legacy_import_tenant_leases_heartbeat_expires_chk",
];

const migrationSql = (): string => readFileSync(MIGRATION_FILE, "utf8").replace(/\r\n/g, "\n");
const executableLines = (): string[] =>
  migrationSql()
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("--"));

function rawStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter(Boolean);
}

const isTransactionControl = (statement: string): boolean => /^(BEGIN|COMMIT)$/i.test(statement);
const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

// Estrutura — roda mesmo sem DATABASE_URL (é a fonte que o drill vai provar em base).
test("B-GRV-IDEMP T-07 estrutura: migração aditiva, transacional e tenant-first", () => {
  const lines = executableLines();
  assert.equal(lines[0]?.trim(), "BEGIN;", "começa com BEGIN");
  assert.equal(lines.at(-1)?.trim(), "COMMIT;", "termina com COMMIT");
  const body = lines.join("\n");
  assert.equal(/\bDROP\b/i.test(body), false, "0 DROP");
  assert.equal(/\bDELETE\s+FROM\b/i.test(body), false, "0 DELETE FROM");
  assert.equal(/role_permissions/i.test(body), false, "0 role_permissions");
  assert.equal(/\bTRUNCATE\b/i.test(body), false, "0 TRUNCATE");
  const statements = rawStatements().filter((statement) => !isTransactionControl(statement));
  assert.equal(statements.length, SENTENCE_COUNT, `${SENTENCE_COUNT} sentenças entre BEGIN e COMMIT (achei ${statements.length})`);
  assert.equal(/FOREIGN KEY \("tenant_id", "import_batch_id"\) REFERENCES "legacy_import_batches"\("tenant_id", "id"\)/i.test(body), true, "FK composta é tenant-first");
});

if (!connectionString) {
  test("B-GRV-IDEMP T-07: drill prova RLS FK checks e takeover (base própria) exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  const extraDatabases = new Set<string>();
  const tempDirs = new Set<string>();
  const drillRoles = new Set<string>();
  let adminForTeardown: PrismaClient | undefined;

  type CliResult = { status: number | null; stdout: string; stderr: string };
  const prismaCliPath = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  function runPrisma(args: string[], configPath: string | null, cwd: string, databaseUrl: string): CliResult {
    const command = configPath ? [prismaCliPath(), ...args, "--config", configPath] : [prismaCliPath(), ...args];
    try {
      const stdout = execFileSync(process.execPath, command, { cwd, env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: "pipe", timeout: 900_000 });
      return { status: 0, stdout: stdout.toString(), stderr: "" };
    } catch (error) {
      const failure = error as { status?: number | null; stdout?: Buffer; stderr?: Buffer };
      return { status: failure.status ?? null, stdout: failure.stdout?.toString() ?? "", stderr: failure.stderr?.toString() ?? "" };
    }
  }

  const cliTail = (result: CliResult): string => `${result.stdout}\n${result.stderr}`.trim().slice(-900);
  const errorText = (error: unknown): string => `${(error as { code?: string }).code ?? ""} ${(error as Error).message ?? ""} ${JSON.stringify(error, Object.getOwnPropertyNames(error ?? {}))}`;

  function databaseUrlFor(name: string): string {
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    return target.toString();
  }

  async function tableExists(db: PrismaClient, table: string): Promise<boolean> {
    const rows = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`,
      table,
    );
    return rows[0]!.n > 0;
  }

  async function columnNullable(db: PrismaClient, column: string): Promise<string> {
    const rows = await db.$queryRawUnsafe<Array<{ is_nullable: string }>>(
      `SELECT is_nullable::text FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2`,
      TABLE,
      column,
    );
    return rows[0]!.is_nullable;
  }

  async function objectNames(db: PrismaClient): Promise<{ indexes: string[]; constraints: string[]; policies: string[] }> {
    const indexes = await db.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT c.relname::text AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid = $1::regclass ORDER BY 1`,
      TABLE,
    );
    const constraints = await db.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT conname::text AS name FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY 1`,
      TABLE,
    );
    const policies = await db.$queryRawUnsafe<Array<{ name: string }>>(
      `SELECT polname::text AS name FROM pg_policy WHERE polrelid = $1::regclass ORDER BY 1`,
      TABLE,
    );
    return {
      indexes: indexes.map((row) => row.name),
      constraints: constraints.map((row) => row.name),
      policies: policies.map((row) => row.name),
    };
  }

  async function migrationRows(db: PrismaClient): Promise<{ total: number; failed: number; finished: number; rolled_back: number }> {
    const [row] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS failed,
              count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS finished,
              count(*) FILTER (WHERE rolled_back_at IS NOT NULL)::int AS rolled_back
         FROM _prisma_migrations WHERE migration_name = $1`,
      MIGRATION,
    )) as Array<{ total: number; failed: number; finished: number; rolled_back: number }>;
    return { total: row!.total, failed: row!.failed, finished: row!.finished, rolled_back: row!.rolled_back };
  }

  type Drill = Awaited<ReturnType<typeof bootstrapDrill>>;
  let drillPromise: Promise<Drill> | undefined;
  const drill = (): Promise<Drill> => (drillPromise ??= bootstrapDrill());

  async function bootstrapDrill() {
    const admin = createPrismaClient(connectionString!);
    adminForTeardown = admin;
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_grvlease_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 55);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);

    const refName = `${name}_ref`;
    await admin.$executeRawUnsafe(`CREATE DATABASE "${refName}" TEMPLATE template0`);
    extraDatabases.add(refName);
    const refDeploy = runPrisma(["migrate", "deploy"], null, ROOT, databaseUrlFor(refName));
    assert.equal(refDeploy.status, 0, `deploy completo da base _ref: ${cliTail(refDeploy)}`);

    const tempRoot = mkdtempSync(path.join(os.tmpdir(), "grvlease-drill-"));
    tempDirs.add(tempRoot);
    const migrationsDir = path.join(tempRoot, "migrations");
    mkdirSync(migrationsDir);
    const sourceDir = path.join(ROOT, "prisma", "migrations");
    const entries = readdirSync(sourceDir);
    assert.ok(entries.includes(MIGRATION), "a migração do bloco existe no repositório");
    for (const entry of entries) {
      if (entry < MIGRATION) cpSync(path.join(sourceDir, entry), path.join(migrationsDir, entry), { recursive: true });
    }
    const configPath = path.join(tempRoot, "prisma.config.mjs");
    const prismaConfigModule = createRequire(path.join(ROOT, "package.json")).resolve("prisma/config");
    writeFileSync(
      configPath,
      [
        `import * as prismaConfig from ${JSON.stringify(pathToFileURL(prismaConfigModule).href)};`,
        `const defineConfig = prismaConfig.defineConfig ?? prismaConfig.default?.defineConfig;`,
        `export default defineConfig({`,
        `  schema: ${JSON.stringify(path.join(ROOT, "prisma/schema.prisma"))},`,
        `  migrations: { path: ${JSON.stringify(migrationsDir)} },`,
        `  datasource: { url: process.env.DATABASE_URL },`,
        `});`,
        "",
      ].join("\n"),
    );

    const mainName = `${name}_main`;
    await admin.$executeRawUnsafe(`CREATE DATABASE "${mainName}" TEMPLATE template0`);
    extraDatabases.add(mainName);
    const mainDeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, databaseUrlFor(mainName));
    assert.equal(mainDeploy.status, 0, `deploy da base _main: ${cliTail(mainDeploy)}`);
    const mainDb = createPrismaClient(databaseUrlFor(mainName));
    assert.equal(await tableExists(mainDb, TABLE), false, "a base _main não tem a tabela de lease");
    await mainDb.$disconnect();

    return { admin, name, mainName, refName, configPath, tempRoot };
  }

  after(async () => {
    if (drillPromise) await drillPromise.catch(() => undefined);
    if (adminForTeardown) {
      // Bases ANTES de roles: os grants do papel de drill vivem nos bancos `_ref` (ACLs → pg_shdepend
      // 'a'); dropar os bancos primeiro dissolve essas dependências e o DROP ROLE seguinte não quebra
      // com 2BP01.
      for (const name of extraDatabases) await adminForTeardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      for (const name of drillRoles) {
        await withRoleCatalogLock(adminForTeardown, async (tx) => {
          await tx.$executeRawUnsafe(`DROP ROLE IF EXISTS "${name}"`);
        });
      }
      await adminForTeardown.$disconnect();
    }
    for (const dir of tempDirs) {
      const startedAt = Date.now();
      for (;;) {
        try {
          rmSync(dir, { recursive: true, force: true });
          break;
        } catch (error) {
          if (Date.now() - startedAt > 60_000) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }
  });

  /** Executa o texto inteiro da migração direto no banco (protocolo simples), devolvendo o erro nomeado. */
  async function runRawMigration(url: string): Promise<{ code?: string; constraint?: string; message: string }> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query(migrationSql());
      return { message: "sem erro" };
    } catch (error) {
      const failure = error as { code?: string; constraint?: string; message: string };
      await client.query("ROLLBACK").catch(() => undefined);
      return { code: failure.code, constraint: failure.constraint, message: failure.message };
    } finally {
      await client.end();
    }
  }

  async function createFromTemplate(admin: PrismaClient, name: string, template: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
        extraDatabases.add(name);
        return;
      } catch (error) {
        if (attempt >= 20 || !/being accessed by other users/.test(errorText(error))) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  /** Role efêmera NOSUPERUSER NOBYPASSRLS com grants NO banco de drill (o `_ref`), não no principal. */
  async function createDrillRole(admin: PrismaClient, refUrl: string): Promise<{ roleName: string; client: PrismaClient; drop(): Promise<void> }> {
    const roleName = `o6r_grvdrill_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const rolePassword = `o6r-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    await withRoleCatalogLock(admin, async (tx) => {
      await tx.$executeRawUnsafe(
        `CREATE ROLE "${roleName}" LOGIN PASSWORD '${rolePassword.replace(/'/g, "''")}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`,
      );
    });
    drillRoles.add(roleName);
    const refAdmin = createPrismaClient(refUrl);
    await refAdmin.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${roleName}"`);
    await refAdmin.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${roleName}"`);
    await refAdmin.$executeRawUnsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${roleName}"`);
    await refAdmin.$disconnect();
    const client = createPrismaClient(buildConnectionStringForRole(refUrl, roleName, rolePassword));
    return {
      roleName,
      client,
      async drop(): Promise<void> {
        await client.$disconnect();
        // Os grants do papel vivem no `_ref` (não na base principal): um DROP ROLE direto falha com
        // 2BP01 enquanto as ACLs daquele banco existirem. `DROP OWNED BY` no `_ref` dissolve as ACLs
        // antes do DROP ROLE no banco principal.
        const refAdmin = createPrismaClient(refUrl);
        try {
          await refAdmin.$executeRawUnsafe(`DROP OWNED BY "${roleName}"`);
        } finally {
          await refAdmin.$disconnect();
        }
        await withRoleCatalogLock(admin, async (tx) => {
          await tx.$executeRawUnsafe(`DROP ROLE IF EXISTS "${roleName}"`);
        });
      },
    };
  }

  async function seedTenant(db: PrismaClient, tag: string): Promise<{ tenantId: string; slug: string }> {
    const slug = `grvlease-${tag}-${randomUUID().slice(0, 8)}`;
    const [tenant] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    return { tenantId: tenant!.id, slug };
  }

  async function seedBatch(db: PrismaClient, tenantId: string): Promise<{ batchId: string }> {
    const [batch] = (await db.$queryRawUnsafe(
      `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope, state)
       VALUES ($1::uuid, 'grv-drill', 'extractor-v1', 'transformer-v1', 'dictionary-v1', 'archive', 'running')
       RETURNING id`,
      tenantId,
    )) as Array<{ id: string }>;
    return { batchId: batch!.id };
  }

  const leaseValues = (overrides: Partial<Record<"generation" | "acquiredAt" | "heartbeatAt" | "expiresAt", string | number>> = {}) => ({
    generation: overrides.generation ?? 1,
    acquiredAt: overrides.acquiredAt ?? "2026-01-01T00:00:00Z",
    heartbeatAt: overrides.heartbeatAt ?? "2026-01-01T00:00:30Z",
    expiresAt: overrides.expiresAt ?? "2026-01-01T00:01:00Z",
  });

  function insertLease(
    db: PrismaClient,
    input: { tenantId: string; importBatchId: string; generation: number | string; acquiredAt: string; heartbeatAt: string; expiresAt: string },
  ): Promise<number> {
    return db.$executeRawUnsafe(
      `INSERT INTO legacy_import_tenant_leases (tenant_id, import_batch_id, owner_token, generation, acquired_at, heartbeat_at, expires_at)
       VALUES ($1::uuid, $2::uuid, gen_random_uuid(), $3::bigint, $4::timestamptz, $5::timestamptz, $6::timestamptz)`,
      input.tenantId,
      input.importBatchId,
      input.generation,
      input.acquiredAt,
      input.heartbeatAt,
      input.expiresAt,
    );
  }

  test("B-GRV-IDEMP T-07: drill prova RLS FK checks e takeover", async () => {
    const { admin, name, mainName, refName, configPath, tempRoot } = await drill();
    const refUrl = databaseUrlFor(refName);

    // ── (1) metadados: tabela, PK, NOT NULL, índice único, FKs e CHECKs por nome ──
    const db = createPrismaClient(refUrl);
    try {
      assert.equal(await tableExists(db, TABLE), true, "a tabela de lease existe na base _ref");
      for (const column of CHECK_COLUMNS) {
        assert.equal(await columnNullable(db, column), "NO", `${column} NOT NULL`);
      }

      const [index] = await db.$queryRawUnsafe<Array<{ def: string; unique: boolean }>>(
        `SELECT pg_get_indexdef(i.indexrelid)::text AS def, i.indisunique AS unique
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1`,
        UNIQUE_INDEX,
      );
      assert.ok(index, "o índice único tenant+batch existe");
      assert.equal(index!.unique, true);
      assert.equal(
        normalize(index!.def),
        `CREATE UNIQUE INDEX ${UNIQUE_INDEX} ON public.${TABLE} USING btree (tenant_id, import_batch_id)`,
      );

      const names = await objectNames(db);
      assert.ok(names.constraints.includes("legacy_import_tenant_leases_pkey"), "PK por nome");
      const [pk] = await db.$queryRawUnsafe<Array<{ def: string }>>(
        `SELECT pg_get_constraintdef(oid)::text AS def FROM pg_constraint WHERE conname = 'legacy_import_tenant_leases_pkey'`,
      );
      assert.equal(normalize(pk!.def), `PRIMARY KEY (tenant_id)`);

      for (const check of CHECKS) {
        assert.ok(names.constraints.includes(check), `CHECK ${check} por nome`);
      }

      const [tenantFkDef] = await db.$queryRawUnsafe<Array<{ def: string }>>(
        `SELECT pg_get_constraintdef(oid)::text AS def FROM pg_constraint WHERE conname = $1`,
        TENANT_FK,
      );
      assert.match(normalize(tenantFkDef!.def), /FOREIGN KEY \(tenant_id\) REFERENCES tenants\(id\) ON UPDATE CASCADE ON DELETE RESTRICT/);

      // M-07 relaxa a FK composta (permitir lote alheio após expiração): este predicado é a âncora.
      const [batchFkDef] = await db.$queryRawUnsafe<Array<{ def: string }>>(
        `SELECT pg_get_constraintdef(oid)::text AS def FROM pg_constraint WHERE conname = $1`,
        BATCH_FK,
      );
      assert.match(
        normalize(batchFkDef!.def),
        /FOREIGN KEY \(tenant_id, import_batch_id\) REFERENCES legacy_import_batches\(tenant_id, id\) ON UPDATE CASCADE ON DELETE RESTRICT/,
      );

      // ── (2) RLS ENABLE + FORCE e política com o predicado exato ──
      const [rls] = await db.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
        `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass`,
        TABLE,
      );
      assert.equal(rls!.relrowsecurity, true, "RLS habilitado");
      assert.equal(rls!.relforcerowsecurity, true, "RLS FORCE");
      const [policy] = await db.$queryRawUnsafe<Array<{ usingExpr: string; checkExpr: string }>>(
        `SELECT pg_get_expr(polqual, polrelid)::text AS "usingExpr", pg_get_expr(polwithcheck, polrelid)::text AS "checkExpr"
           FROM pg_policy WHERE polrelid = $1::regclass AND polname = $2`,
        TABLE,
        POLICY,
      );
      assert.ok(policy, "política de isolamento existe");
      assert.match(normalize(policy!.usingExpr), /tenant_id = \(NULLIF\(current_setting\('app\.current_tenant_id'/, "USING usa o tenant do GUC");
      assert.match(normalize(policy!.usingExpr), /\)::uuid/, "USING converte para uuid");
      assert.equal(normalize(policy!.checkExpr), normalize(policy!.usingExpr), "USING e WITH CHECK idênticos");

      // ── (3) takeover: a FK composta prende a lease ao lote DO MESMO tenant ──
      const a = await seedTenant(db, "a");
      const b = await seedTenant(db, "b");
      const c = await seedTenant(db, "c");
      const { batchId: batchA } = await seedBatch(db, a.tenantId);
      const { batchId: batchB } = await seedBatch(db, b.tenantId);
      await insertLease(db, { tenantId: a.tenantId, importBatchId: batchA, ...leaseValues() });

      // M-07 (âncora): a FK composta prende a lease ao lote DO MESMO tenant. A PK é tenant_id só,
      // então o takeover usa um tenant NOVO (c) sem lease, reclamando o lote de B — aí só a
      // batch_fkey pode falhar (o tenant existe, a UNIQUE não conflita) — determinístico.
      let takeover: unknown;
      try {
        await insertLease(db, { tenantId: c.tenantId, importBatchId: batchB, ...leaseValues() });
      } catch (error) {
        takeover = error;
      }
      assert.ok(takeover !== undefined, "lote de OUTRO tenant é recusado");
      const takeoverText = errorText(takeover);
      assert.ok(takeoverText.includes("23503") && takeoverText.includes(BATCH_FK), `23503 ${BATCH_FK}, veio ${takeoverText.slice(0, 300)}`);

      // ── (4) RESTRICT da FK composta + CHECKs rejeitam linha inválida ──
      let batchDelete: unknown;
      try {
        await db.$executeRawUnsafe(`DELETE FROM legacy_import_batches WHERE tenant_id = $1::uuid AND id = $2::uuid`, a.tenantId, batchA);
      } catch (error) {
        batchDelete = error;
      }
      assert.ok(batchDelete !== undefined && errorText(batchDelete).includes("23503") && errorText(batchDelete).includes(BATCH_FK), "RESTRICT prende o lote à lease (ON DELETE RESTRICT)");

      const expectCheck = async (run: Promise<unknown>, constraint: string) => {
        let caught: unknown;
        try {
          await run;
        } catch (error) {
          caught = error;
        }
        assert.ok(caught !== undefined, `esperava a violação de ${constraint}`);
        const text = errorText(caught);
        assert.ok(text.includes("23514") && text.includes(constraint), `esperava 23514 ${constraint}, veio ${text.slice(0, 300)}`);
      };
      // Lote NOVO válido, do MESMO tenant, SEM lease ainda: a UNIQUE e a FK composta não interferem,
      // só o CHECK decide — determinístico para os três.
      const { batchId: batchA2 } = await seedBatch(db, a.tenantId);
      await expectCheck(insertLease(db, { tenantId: a.tenantId, importBatchId: batchA2, ...leaseValues({ generation: 0 }) }), "legacy_import_tenant_leases_generation_chk");
      await expectCheck(
        insertLease(db, { tenantId: a.tenantId, importBatchId: batchA2, ...leaseValues({ acquiredAt: "2026-01-01T00:01:00Z", heartbeatAt: "2026-01-01T00:00:30Z" }) }),
        "legacy_import_tenant_leases_acquired_heartbeat_chk",
      );
      await expectCheck(
        insertLease(db, { tenantId: a.tenantId, importBatchId: batchA2, ...leaseValues({ heartbeatAt: "2026-01-01T00:01:00Z", expiresAt: "2026-01-01T00:01:00Z" }) }),
        "legacy_import_tenant_leases_heartbeat_expires_chk",
      );

      // ── (5) RLS isola lease por organização com papel NOSUPERUSER NOBYPASSRLS ──
      const aLease = await db.$queryRawUnsafe<Array<{ tenant_id: string }>>(
        `SELECT tenant_id FROM legacy_import_tenant_leases WHERE tenant_id = $1::uuid`,
        a.tenantId,
      );
      assert.equal(aLease.length, 1, "a lease de A existe");
      await insertLease(db, { tenantId: b.tenantId, importBatchId: batchB, ...leaseValues() });

      const drillRole = await createDrillRole(admin, refUrl);
      try {
        const noGuc = await drillRole.client.legacyImportTenantLease.findMany();
        assert.equal(noGuc.length, 0, "FORCE RLS: sem GUC o papel não vê lease nenhuma");

        const aRows = await withTenantRls(drillRole.client, a.tenantId, (tx) =>
          tx.legacyImportTenantLease.findMany(),
        );
        assert.equal(aRows.length, 1);
        assert.equal(aRows[0]!.tenant_id, a.tenantId);

        const bRows = await withTenantRls(drillRole.client, b.tenantId, (tx) =>
          tx.legacyImportTenantLease.findMany(),
        );
        assert.equal(bRows.length, 1);
        assert.equal(bRows[0]!.tenant_id, b.tenantId);
      } finally {
        await drillRole.drop();
      }
    } finally {
      await db.$disconnect();
    }

    // ── (6) prefixo falho: qualquer falha em k=1..7 recua SEM resíduo e converge ──
    const migrationFile = path.join(tempRoot, "migrations", MIGRATION, "migration.sql");
    mkdirSync(path.dirname(migrationFile), { recursive: true });
    const cleanMigration = readFileSync(MIGRATION_FILE, "utf8");
    const failures: string[] = [];

    function variantWithFailureAfter(k: number): string {
      const out: string[] = [];
      let ddl = 0;
      for (const statement of rawStatements()) {
        out.push(statement);
        if (isTransactionControl(statement)) continue;
        ddl += 1;
        if (ddl === k) out.push(`ALTER TABLE "grv_drill_nao_existe" ADD COLUMN "x" INT`);
      }
      assert.equal(ddl, SENTENCE_COUNT);
      return `${out.map((statement) => `${statement};`).join("\n\n")}\n`;
    }

    for (let k = 1; k <= SENTENCE_COUNT; k += 1) {
      const copyName = `${name}_k${k}`;
      let copyDb: PrismaClient | undefined;
      try {
        await createFromTemplate(admin, copyName, mainName);
        const url = databaseUrlFor(copyName);
        writeFileSync(migrationFile, variantWithFailureAfter(k));
        const failed = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.ok(failed.status !== 0, `k=${k}: deploy com falha injetada tinha de sair com ec != 0`);
        copyDb = createPrismaClient(url);
        assert.equal(await tableExists(copyDb, TABLE), false, `k=${k}: a tabela de lease não sobra`);
        assert.deepEqual(await migrationRows(copyDb), { total: 1, failed: 1, finished: 0, rolled_back: 0 }, `k=${k}: 1 linha falha em _prisma_migrations`);

        writeFileSync(migrationFile, cleanMigration);
        const resolved = runPrisma(["migrate", "resolve", "--rolled-back", MIGRATION], configPath, tempRoot, url);
        assert.equal(resolved.status, 0, `k=${k}: resolve --rolled-back: ${cliTail(resolved)}`);
        const redeploy = runPrisma(["migrate", "deploy"], configPath, tempRoot, url);
        assert.equal(redeploy.status, 0, `k=${k}: redeploy converge: ${cliTail(redeploy)}`);
        assert.equal(await tableExists(copyDb, TABLE), true, `k=${k}: tabela existe após convergir`);
      } catch (error) {
        failures.push(`k=${k}: ${(error as Error).message.slice(0, 600)}`);
      } finally {
        await copyDb?.$disconnect();
        await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${copyName}" WITH (FORCE)`);
        extraDatabases.delete(copyName);
      }
    }
    writeFileSync(migrationFile, cleanMigration);
    assert.deepEqual(failures, [], `prefixos em que a migração não foi atômica:\n${failures.join("\n")}`);
  });
}