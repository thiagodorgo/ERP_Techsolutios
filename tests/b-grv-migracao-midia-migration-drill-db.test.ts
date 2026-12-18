// B-GRV-MIGRACAO-MIDIA (CA-10) — drill da migração 20261218150000_add_legacy_media_upload_progress em base própria
// (molde: tests/legacy-reconcile-migration-drill-db.test.ts). Sobe com `prisma migrate deploy`, guarda o catálogo
// (RLS ENABLE/FORCE, policy USING/WITH CHECK, índices, CHECKs, FKs, permissão e grant), desce pelo rollback
// comentado do próprio migration.sql, prova que cada prefixo falho recua sem resíduo e sobe de novo, com o
// catálogo igual ao primeiro. O texto do migration.sql é a fonte: mutar o arquivo muta o drill. Dado só sintético.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261218150000_add_legacy_media_upload_progress";
const TABLE = "legacy_media_uploads";
const PERMISSION = "legacy_import:media_upload";
const POLICY = "legacy_media_uploads_tenant_isolation";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

/** O rollback manual vive comentado no cabeçalho do migration.sql; o drill executa exatamente esse texto. */
function rollbackStatements(): string[] {
  const lines = sql.split("\n");
  const start = lines.findIndex((line) => /^--\s+Rollback manual/.test(line));
  assert.ok(start >= 0, "o migration.sql documenta o rollback manual");
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--   ")) break;
    block.push(line.replace(/^--\s+/, ""));
  }
  return block.join("\n").split(/;\s*\n?/).map((statement) => statement.trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("B-GRV-MIGRACAO-MIDIA T-10a: migração aditiva com transação explícita e rollback documentado", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(bodyStatements().length, 12);
  const body = bodyStatements().join("\n");
  for (const forbidden of [/\bDROP\b/i, /\bDELETE\s+FROM\b/i, /\bTRUNCATE\b/i, /\bALTER\s+TABLE\s+"(?!legacy_media_uploads")/i]) {
    assert.equal(forbidden.test(body), false, `corpo sem ${forbidden}`);
  }
  assert.deepEqual(rollbackStatements().map((statement) => statement.split(/\s+/).slice(0, 2).join(" ")), [
    "DELETE FROM", "DELETE FROM", "DROP TABLE",
  ]);
});

type Catalog = {
  readonly rls: { enabled: boolean; forced: boolean } | null;
  readonly policies: Array<{ name: string; cmd: string; using: string; check: string }>;
  readonly indexes: string[];
  readonly constraints: string[];
  readonly permission: number;
  readonly grants: string[];
};

if (!connectionString) {
  test("B-GRV-MIGRACAO-MIDIA T-10 · drill exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("migração do envio sobe, desce e sobe com a policy inteira", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_grv_midia_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    db = createPrismaClient(drillUrl);
    // Base nova não tem papéis semeados: o papel tenant_admin entra antes, para o grant da migração ter alvo.
    // (O deploy completo roda depois; a migração do bloco concede pela chave do papel.)
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000,
    });
    await db.$executeRawUnsafe(
      "INSERT INTO roles (key, name, scope) SELECT 'tenant_admin', 'Admin da organização', 'tenant' WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key = 'tenant_admin')",
    );
    await db.$executeRawUnsafe(
      "INSERT INTO roles (key, name, scope) SELECT 'platform_admin', 'Admin da plataforma', 'platform' WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key = 'platform_admin')",
    );
    // Reaplica o corpo (idempotente nas sentenças de permissão) para o grant alcançar o papel recém-semeado.
    await db.$executeRawUnsafe(bodyStatements().at(-1)!);

    const up = await catalog(db);
    assert.deepEqual(up.rls, { enabled: true, forced: true }, "RLS ENABLE + FORCE");
    assert.deepEqual(up.policies, [{
      name: POLICY,
      cmd: "ALL",
      using: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
      check: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
    }], "policy de organização inteira, USING e WITH CHECK");
    assert.deepEqual(up.indexes, [
      "CREATE INDEX legacy_media_uploads_tenant_batch_idx ON public.legacy_media_uploads USING btree (tenant_id, import_batch_id)",
      "CREATE INDEX legacy_media_uploads_tenant_status_expires_idx ON public.legacy_media_uploads USING btree (tenant_id, status, expires_at)",
      "CREATE UNIQUE INDEX legacy_media_uploads_pkey ON public.legacy_media_uploads USING btree (upload_id)",
      "CREATE UNIQUE INDEX legacy_media_uploads_tenant_id_upload_id_key ON public.legacy_media_uploads USING btree (tenant_id, upload_id)",
      "CREATE UNIQUE INDEX legacy_media_uploads_upload_action_key ON public.legacy_media_uploads USING btree (tenant_id, upload_id, client_action_id)",
    ]);
    assert.equal(up.constraints.length, 11, "pkey + 8 CHECKs + 2 FKs");
    assert.ok(up.constraints.some((def) => def.startsWith("legacy_media_uploads_tenant_id_import_batch_id_fkey FOREIGN KEY (tenant_id, import_batch_id) REFERENCES legacy_import_batches(tenant_id, id)")));
    assert.equal(up.permission, 1);
    assert.deepEqual(up.grants, ["tenant_admin"], "a chave nasce só no tenant_admin");

    // desce: o rollback documentado remove tudo o que a migração criou
    await db.$transaction(rollbackStatements().map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalog(db), empty(), "rollback sem resíduo");

    // cada prefixo falho recua sem resíduo
    for (let prefix = 1; prefix <= bodyStatements().length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...bodyStatements().slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM grv_midia_prefix_failure_${prefix}`),
      ]));
      assert.deepEqual(await catalog(db), empty(), `prefixo ${prefix}`);
    }

    // sobe de novo: o catálogo volta igual ao do primeiro deploy
    await db.$transaction(bodyStatements().map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalog(db), up, "re-up com o mesmo catálogo");
  });
}

function empty(): Catalog {
  return { rls: null, policies: [], indexes: [], constraints: [], permission: 0, grants: [] };
}

async function catalog(db: ReturnType<typeof createPrismaClient>): Promise<Catalog> {
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
  const [rls] = await db.$queryRawUnsafe<Array<{ enabled: boolean; forced: boolean }>>(
    `SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class WHERE relkind = 'r' AND relname = $1`, TABLE,
  );
  const policies = await db.$queryRawUnsafe<Array<{ name: string; cmd: string; using: string; check: string }>>(
    `SELECT policyname::text AS name, cmd::text AS cmd, coalesce(qual, '')::text AS using, coalesce(with_check, '')::text AS check
       FROM pg_policies WHERE schemaname = 'public' AND tablename = $1 ORDER BY 1`, TABLE,
  );
  const indexes = await db.$queryRawUnsafe<Array<{ def: string }>>(
    `SELECT pg_get_indexdef(i.indexrelid)::text AS def FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid
      WHERE t.relname = $1 ORDER BY 1`, TABLE,
  );
  const constraints = await db.$queryRawUnsafe<Array<{ def: string }>>(
    `SELECT (c.conname || ' ' || pg_get_constraintdef(c.oid))::text AS def FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      WHERE t.relname = $1 ORDER BY 1`, TABLE,
  );
  const [permission] = await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM permissions WHERE key = $1`, PERMISSION);
  const grants = await db.$queryRawUnsafe<Array<{ key: string }>>(
    `SELECT r.key::text AS key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id JOIN roles r ON r.id = rp.role_id
      WHERE p.key = $1 ORDER BY 1`, PERMISSION,
  );
  return {
    rls: rls ?? null,
    policies: policies.map((row) => ({ ...row, using: normalize(row.using), check: normalize(row.check) })),
    indexes: indexes.map((row) => normalize(row.def)),
    constraints: constraints.map((row) => normalize(row.def)),
    permission: permission!.n,
    grants: grants.map((row) => row.key),
  };
}
