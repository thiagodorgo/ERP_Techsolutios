import "dotenv/config";

// B-LEG-M12-01b-G0 (E-GLOBAL.9) — drill por prefixo da migração `20261220120000_geographic_codes_global_insert_platform_only`
// (2 sentenças: DROP POLICY + CREATE POLICY, D-MIGRACAO-COM-TRANSACAO-EXPLICITA §C4). Base própria (template0 +
// `migrate deploy`); o estado ANTERIOR à migração é reposto pela reversão do runbook (o predicado de
// 20261202000000_add_geographic_codes) e conferido pelo literal. Sobre ele: todo prefixo com falha injetada volta
// inteiro e a política de INSERT antiga continua; a migração inteira chega ao literal do T-EG-D.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const G0 = "20261220120000_geographic_codes_global_insert_platform_only";
const OLD_INSERT_CHECK = "((tenant_id IS NULL) OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid))";
const HARDENED_INSERT_CHECK =
  "(((tenant_id IS NULL) AND (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text) IS NULL)) OR (tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid))";
// Reversão do runbook (cabeçalho da migração G0): recria o predicado da migração de origem.
const RUNBOOK_REVERSAL = [
  'DROP POLICY "geographic_codes_tenant_insert" ON "geographic_codes"',
  `CREATE POLICY "geographic_codes_tenant_insert" ON "geographic_codes" FOR INSERT
  WITH CHECK (tenant_id IS NULL OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`,
];

function bodyStatements(name: string): string[] {
  return readFileSync(path.join(ROOT, "prisma", "migrations", name, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

async function policies(db: any): Promise<{ names: string[]; insertCheck: string | null }> {
  const rows = (await db.$queryRawUnsafe(
    "SELECT policyname, cmd, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'geographic_codes' ORDER BY policyname",
  )) as Array<{ policyname: string; cmd: string; with_check: string | null }>;
  const insert = rows.filter((row) => row.cmd === "INSERT");
  return { names: rows.map((row) => row.policyname), insertCheck: insert.length === 1 ? insert[0]!.with_check!.replace(/\s+/g, " ").trim() : null };
}

const NAMES = ["geographic_codes_read", "geographic_codes_tenant_insert", "geographic_codes_tenant_update"];

if (!connectionString) {
  test("B-LEG-M12-01b-G0 · drill da migração G0 exige DATABASE_URL e CREATE DATABASE", { skip: "Defina DATABASE_URL para executar o drill." });
} else {
  let admin: any;
  let db: any;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("G0 drill: migrate deploy aplica a migração e a política de INSERT fica no literal endurecido", async () => {
    const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
    admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString! }) });
    const base = decodeURIComponent(new URL(connectionString!).pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_g0geo_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString() }) });
    const applied = (await db.$queryRawUnsafe(
      "SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL", G0,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]!.n, 1);
    assert.deepEqual(await policies(db), { names: NAMES, insertCheck: HARDENED_INSERT_CHECK });
  });

  test("G0 drill: todo prefixo com falha injetada volta inteiro e a política antiga continua", async () => {
    assert.ok(db, "depende do deploy");
    await db.$transaction(RUNBOOK_REVERSAL.map((sql) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await policies(db), { names: NAMES, insertCheck: OLD_INSERT_CHECK }, "estado anterior reposto pelo runbook");
    const statements = bodyStatements(G0);
    assert.equal(statements.length, 2, "a migração G0 tem exatamente DROP POLICY + CREATE POLICY");
    assert.match(statements[0]!, /^DROP POLICY "geographic_codes_tenant_insert" ON "geographic_codes"$/);
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM g0_geo_prefix_failure_${k}`];
      await assert.rejects(db.$transaction(broken.map((sql) => db.$executeRawUnsafe(sql))), /g0_geo_prefix_failure|does not exist/i);
      assert.deepEqual(await policies(db), { names: NAMES, insertCheck: OLD_INSERT_CHECK }, `prefixo k=${k} não deixa resíduo`);
    }
    await db.$transaction(statements.map((sql) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await policies(db), { names: NAMES, insertCheck: HARDENED_INSERT_CHECK }, "a migração inteira chega ao literal do T-EG-D");
  });
}
