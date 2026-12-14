// B-LEG-M07-02a · T-08 e guarda G6 — drill PostgreSQL 16 da migração nova de `fiscal_documents`.
// Prova, no banco real: (1) `migrate deploy` aplica a migração; (2) o catálogo (índices, constraints e
// políticas) é conferido por NOME e pelo TEXTO INTEIRO normalizado, nunca por `some(regex)`; (3) RLS fica
// ENABLE **e** FORCE; (4) o runbook `-- down` derruba só a tabela nova em transação única e o re-up converge;
// (5) TODO prefixo do corpo, quebrado por uma sentença inválida dentro de `$transaction`, não deixa resíduo.
// O nome real da migração aparece UMA única vez neste arquivo (const MIGRATION) — é a âncora de G6/M15.
import "dotenv/config";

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
const MIGRATION = "20261205173000_fiscal_documents_nfse";
const TABLE = "fiscal_documents";

const migrationPath = (name: string): string => path.join(ROOT, "prisma", "migrations", name, "migration.sql");
const migrationSql = (name: string): string => readFileSync(migrationPath(name), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(name: string): string[] {
  return migrationSql(name)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

function downStatements(): string[] {
  const lines = migrationSql(MIGRATION).split("\n");
  const start = lines.findIndex((line) => line.startsWith("-- down"));
  assert.ok(start >= 0, "a migração contém o runbook down");
  return lines
    .slice(start + 1)
    .filter((line) => /^--\s{3}(DROP|DELETE)/.test(line))
    .map((line) => line.replace(/^--\s{3}/, "").replace(/;\s*$/, ""));
}

type Catalog = {
  indexes: Array<{ name: string; definition: string }>;
  constraints: Array<{ name: string; definition: string }>;
  policies: Array<{ name: string; cmd: string; using: string; withCheck: string }>;
  rls: { enabled: boolean; forced: boolean };
  tableCount: number;
};

// Catálogo medido no PostgreSQL 16 (container do bloco) depois de `npx prisma migrate deploy`, e cravado aqui
// por inteiro: nome + definição normalizada de pg_get_indexdef / pg_get_constraintdef / pg_policies.
const EXPECTED_INDEXES = [
  { name: "fiscal_documents_pkey", definition: "CREATE UNIQUE INDEX fiscal_documents_pkey ON public.fiscal_documents USING btree (id)" },
  { name: "fiscal_documents_tenant_actor_action_key", definition: "CREATE UNIQUE INDEX fiscal_documents_tenant_actor_action_key ON public.fiscal_documents USING btree (tenant_id, actor_id, client_action_id)" },
  { name: "fiscal_documents_tenant_charge_type_key", definition: "CREATE UNIQUE INDEX fiscal_documents_tenant_charge_type_key ON public.fiscal_documents USING btree (tenant_id, charge_id, document_type)" },
  { name: "fiscal_documents_tenant_dispatch_lease_idx", definition: "CREATE INDEX fiscal_documents_tenant_dispatch_lease_idx ON public.fiscal_documents USING btree (tenant_id, dispatch_state, dispatch_lease_until)" },
  { name: "fiscal_documents_tenant_id_id_key", definition: "CREATE UNIQUE INDEX fiscal_documents_tenant_id_id_key ON public.fiscal_documents USING btree (tenant_id, id)" },
  { name: "fiscal_documents_tenant_process_created_idx", definition: "CREATE INDEX fiscal_documents_tenant_process_created_idx ON public.fiscal_documents USING btree (tenant_id, process_id, created_at)" },
];

const EXPECTED_CONSTRAINTS = [
  { name: "fiscal_documents_amount_chk", definition: "CHECK ((total_amount > (0)::numeric))" },
  { name: "fiscal_documents_charge_fkey", definition: "FOREIGN KEY (tenant_id, charge_id) REFERENCES process_charges(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
  { name: "fiscal_documents_classification_fkey", definition: "FOREIGN KEY (tenant_id, classification_id) REFERENCES fiscal_service_classifications(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
  { name: "fiscal_documents_dispatch_chk", definition: "CHECK ((dispatch_state = ANY (ARRAY['PENDING'::text, 'LEASED'::text, 'SENT'::text, 'UNKNOWN'::text, 'DONE'::text, 'REJECTED'::text])))" },
  { name: "fiscal_documents_issuer_fkey", definition: "FOREIGN KEY (tenant_id, issuer_setting_id) REFERENCES tenant_fiscal_settings(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
  { name: "fiscal_documents_pkey", definition: "PRIMARY KEY (id)" },
  { name: "fiscal_documents_process_fkey", definition: "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
  { name: "fiscal_documents_role_chk", definition: "CHECK ((recipient_role = ANY (ARRAY['OWNER'::text, 'ATTORNEY'::text, 'DRIVER'::text])))" },
  { name: "fiscal_documents_status_chk", definition: "CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'REJECTED'::text, 'CANCELLED'::text])))" },
  { name: "fiscal_documents_tax_rule_fkey", definition: "FOREIGN KEY (tenant_id, tax_rule_id) REFERENCES fiscal_tax_rules(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
  { name: "fiscal_documents_tenant_fkey", definition: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT" },
  { name: "fiscal_documents_type_chk", definition: "CHECK ((document_type = 'NFSE'::text))" },
  { name: "fiscal_documents_yard_fkey", definition: "FOREIGN KEY (tenant_id, yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
];

const EXPECTED_POLICIES = [
  {
    name: "fiscal_documents_tenant_isolation",
    cmd: "ALL",
    using: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
    withCheck: "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
  },
];

const EMPTY_CATALOG: Catalog = { indexes: [], constraints: [], policies: [], rls: { enabled: false, forced: false }, tableCount: 0 };

async function readCatalog(db: any): Promise<Catalog> {
  const [indexRows, constraintRows, policyRows, rlsRows, tableRows] = await Promise.all([
    db.$queryRawUnsafe(
      `SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 ORDER BY indexname`,
      TABLE,
    ),
    // Join no catálogo em vez de `::regclass`: depois do `down` a tabela NÃO existe e o cast levantaria erro
    // em vez de devolver conjunto vazio — e o drill precisa medir "catálogo vazio" sem quebrar.
    db.$queryRawUnsafe(
      `SELECT con.conname AS name, pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1
        ORDER BY con.conname`,
      TABLE,
    ),
    db.$queryRawUnsafe(
      `SELECT policyname AS name, cmd, coalesce(qual, '') AS using, coalesce(with_check, '') AS "withCheck" FROM pg_policies WHERE schemaname = 'public' AND tablename = $1 ORDER BY policyname`,
      TABLE,
    ),
    db.$queryRawUnsafe(
      `SELECT c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = $1`,
      TABLE,
    ),
    db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1`,
      TABLE,
    ),
  ]);
  const rls = (rlsRows as Array<{ enabled: boolean; forced: boolean }>)[0];
  return {
    indexes: (indexRows as Array<{ name: string; definition: string }>).map((row) => ({ name: row.name, definition: row.definition.trim() })),
    constraints: (constraintRows as Array<{ name: string; definition: string }>).map((row) => ({ name: row.name, definition: row.definition.trim() })),
    policies: (policyRows as Array<{ name: string; cmd: string; using: string; withCheck: string }>).map((row) => ({
      name: row.name,
      cmd: row.cmd,
      using: row.using.trim(),
      withCheck: row.withCheck.trim(),
    })),
    rls: { enabled: Boolean(rls?.enabled), forced: Boolean(rls?.forced) },
    tableCount: (tableRows as Array<{ n: number }>)[0]?.n ?? 0,
  };
}

const FULL_CATALOG: Catalog = {
  indexes: EXPECTED_INDEXES,
  constraints: EXPECTED_CONSTRAINTS,
  policies: EXPECTED_POLICIES,
  rls: { enabled: true, forced: true },
  tableCount: 1,
};

// O deploy completo inclui o lifecycle da 04a. O re-up isolado da migração 02a
// continua comparado com FULL_CATALOG, sem projetar os objetos da migração posterior.
const LIFECYCLE_CATALOG: Catalog = {
  ...FULL_CATALOG,
  indexes: [
    { name: "fiscal_documents_live_charge_type_key", definition: "CREATE UNIQUE INDEX fiscal_documents_live_charge_type_key ON public.fiscal_documents USING btree (tenant_id, charge_id, document_type) WHERE (status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'CANCELLING'::text]))" },
    ...EXPECTED_INDEXES.filter((index) => index.name !== "fiscal_documents_tenant_charge_type_key"),
    { name: "fiscal_documents_tenant_cancel_lease_idx", definition: "CREATE INDEX fiscal_documents_tenant_cancel_lease_idx ON public.fiscal_documents USING btree (tenant_id, cancel_dispatch_state, cancel_lease_until)" },
    { name: "fiscal_documents_tenant_refresh_due_idx", definition: "CREATE INDEX fiscal_documents_tenant_refresh_due_idx ON public.fiscal_documents USING btree (tenant_id, refresh_lease_until, next_refresh_at)" },
  ].sort((a, b) => a.name.localeCompare(b.name)),
  constraints: [
    ...EXPECTED_CONSTRAINTS.filter((constraint) => constraint.name !== "fiscal_documents_status_chk"),
    { name: "fiscal_documents_archive_chk", definition: "CHECK (((archived_at IS NULL) OR (status = 'REJECTED'::text)))" },
    { name: "fiscal_documents_cancel_action_fkey", definition: "FOREIGN KEY (tenant_id, cancel_action_id) REFERENCES fiscal_document_actions(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
    { name: "fiscal_documents_cancel_intent_reason_chk", definition: "CHECK (((cancel_dispatch_state <> ALL (ARRAY['PENDING'::text, 'SENT'::text, 'UNKNOWN'::text])) OR ((NULLIF(btrim(cancel_reason), ''::text) IS NOT NULL) AND (cancel_requested_at IS NOT NULL))))" },
    { name: "fiscal_documents_cancel_dispatch_chk", definition: "CHECK ((cancel_dispatch_state = ANY (ARRAY['NONE'::text, 'PENDING'::text, 'SENT'::text, 'UNKNOWN'::text, 'DONE'::text, 'FAILED'::text])))" },
    { name: "fiscal_documents_cancel_reason_chk", definition: "CHECK (((cancel_requested_at IS NULL) OR (cancel_reason IS NOT NULL)))" },
    { name: "fiscal_documents_cancelling_reason_chk", definition: "CHECK (((status <> 'CANCELLING'::text) OR (NULLIF(btrim(cancel_reason), ''::text) IS NOT NULL)))" },
    { name: "fiscal_documents_cancelling_requested_at_chk", definition: "CHECK (((status <> 'CANCELLING'::text) OR (cancel_requested_at IS NOT NULL)))" },
    { name: "fiscal_documents_status_chk", definition: "CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'REJECTED'::text, 'CANCELLING'::text, 'CANCELLED'::text])))" },
  ].sort((a, b) => a.name.localeCompare(b.name)),
};

async function removeLifecycleChildren(db: any): Promise<void> {
  await db.$transaction([
    db.$executeRawUnsafe('ALTER TABLE "fiscal_documents" DROP CONSTRAINT IF EXISTS "fiscal_documents_cancel_action_fkey"'),
    db.$executeRawUnsafe('DROP TABLE IF EXISTS "fiscal_document_events"'),
    db.$executeRawUnsafe('DROP TABLE IF EXISTS "fiscal_document_actions"'),
  ]);
}

if (!connectionString) {
  test("B-LEG-M07-02a · drill da migração fiscal exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  let admin: any;
  let db: any;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("T-08: migrate deploy aplica a tabela e o catálogo inteiro (índice, constraint, política e RLS) é o medido", async () => {
    const [{ createPgAdapter }, { PrismaClient }] = await Promise.all([import("../src/database/pg-connection.js"), import("@prisma/client")]);
    admin = new PrismaClient({ adapter: createPgAdapter(connectionString!) });
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_m0702a_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    db = new PrismaClient({ adapter: createPgAdapter(target.toString()) });

    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]!.n, 1, "a migração do bloco está aplicada");
    assert.deepEqual(await readCatalog(db), LIFECYCLE_CATALOG);
  });

  test("T-08: down em transação única derruba só a tabela nova e o re-up converge para o mesmo catálogo", async () => {
    assert.ok(db, "depende do deploy");
    await removeLifecycleChildren(db);
    const down = downStatements();
    assert.equal(down.length, 2, "o runbook down tem um DROP e um DELETE escopado pelo nome da migração");
    await db.$transaction(down.map((sql) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await readCatalog(db), EMPTY_CATALOG);

    const sentinel = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1::text[])`,
      ["tenants", "impound_processes", "process_charges", "yards", "fiscal_tax_rules"],
    )) as Array<{ n: number }>;
    assert.equal(sentinel[0]!.n, 5, "nenhuma tabela preexistente é tocada pelo down");

    const statements = bodyStatements(MIGRATION);
    assert.ok(statements.length >= 10, "a migração tem uma sequência material de DDL");
    await db.$transaction(statements.map((sql) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await readCatalog(db), FULL_CATALOG, "re-up converge para o catálogo inteiro");
  });

  test("T-08: todo prefixo quebrado é atômico — nenhum resíduo de DDL fora da transação", async () => {
    assert.ok(db, "depende do deploy");
    await db.$transaction(downStatements().map((sql) => db.$executeRawUnsafe(sql)));
    const statements = bodyStatements(MIGRATION);
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM drill_nfse_prefixo_inexistente_${k}`];
      await assert.rejects(
        db.$transaction(broken.map((sql) => db.$executeRawUnsafe(sql))),
        `prefixo k=${k} deve falhar`,
      );
      assert.deepEqual(await readCatalog(db), EMPTY_CATALOG, `prefixo k=${k} não deixa resíduo`);
    }
  });
}
