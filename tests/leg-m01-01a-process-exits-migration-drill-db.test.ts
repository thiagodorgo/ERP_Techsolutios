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
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-01a (T-11) - drill da migracao `20261209000000_process_exits` em BASE PROPRIA.
// Molde: tests/impound-document-migration-drill-db.test.ts (CREATE DATABASE + `prisma migrate deploy`
// em processo filho, catalogo pos-deploy, falha por prefixo e papel efemero NOSUPERUSER NOBYPASSRLS).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261209000000_process_exits";
const TABLE = "process_exits";
const POLICY = "process_exits_tenant_isolation";
const TRIGGER = "process_exits_block_mutation";

const INDEXES = [
  "process_exits_pkey",
  "process_exits_tenant_id_id_key",
  "process_exits_tenant_id_process_id_key",
  "process_exits_tenant_id_kind_idx",
  "process_exits_tenant_id_destination_type_idx",
  "process_exits_tenant_id_exit_at_idx",
  "process_exits_tenant_id_destination_yard_id_idx",
] as const;

const CHECKS = [
  "process_exits_kind_ck",
  "process_exits_destination_type_ck",
  "process_exits_judicial_form_ck",
  "process_exits_debt_open_amount_nonnegative_ck",
] as const;

const FKS = [
  "process_exits_tenant_id_fkey",
  "process_exits_tenant_id_process_id_fkey",
  "process_exits_tenant_id_destination_yard_id_fkey",
] as const;

const IMPOUND_ORIGIN_FK = "impound_processes_tenant_id_origin_process_id_fkey";
const IMPOUND_ORIGIN_IDX = "impound_processes_tenant_id_origin_process_id_idx";

const SENTENCAS_DO_CORPO = 16;

const migrationSql = (): string =>
  readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

type Catalogo = {
  table: number;
  indexes: string[];
  checks: string[];
  fks: string[];
  rls: boolean | null;
  force: boolean | null;
  policy: number;
  trigger: number;
  originColumn: number;
  originFk: number;
  originIdx: number;
  indexDefs: Record<string, string>;
  constraintDefs: Record<string, string>;
  policyDefs: Record<string, { qual: string; withCheck: string }>;
};

function normalizeDefinition(value: string): string {
  return value.replace(/\s+/g, " ").replaceAll('"', "").trim().toLowerCase();
}

const INDEX_DEFS = Object.fromEntries([
  ["impound_processes_tenant_id_origin_process_id_idx", "CREATE INDEX impound_processes_tenant_id_origin_process_id_idx ON public.impound_processes USING btree (tenant_id, origin_process_id)"],
  ["process_exits_pkey", "CREATE UNIQUE INDEX process_exits_pkey ON public.process_exits USING btree (id)"],
  ["process_exits_tenant_id_destination_type_idx", "CREATE INDEX process_exits_tenant_id_destination_type_idx ON public.process_exits USING btree (tenant_id, destination_type)"],
  ["process_exits_tenant_id_destination_yard_id_idx", "CREATE INDEX process_exits_tenant_id_destination_yard_id_idx ON public.process_exits USING btree (tenant_id, destination_yard_id)"],
  ["process_exits_tenant_id_exit_at_idx", "CREATE INDEX process_exits_tenant_id_exit_at_idx ON public.process_exits USING btree (tenant_id, exit_at)"],
  ["process_exits_tenant_id_id_key", "CREATE UNIQUE INDEX process_exits_tenant_id_id_key ON public.process_exits USING btree (tenant_id, id)"],
  ["process_exits_tenant_id_kind_idx", "CREATE INDEX process_exits_tenant_id_kind_idx ON public.process_exits USING btree (tenant_id, kind)"],
  ["process_exits_tenant_id_process_id_key", "CREATE UNIQUE INDEX process_exits_tenant_id_process_id_key ON public.process_exits USING btree (tenant_id, process_id)"],
].map(([name, definition]) => [name, normalizeDefinition(definition)]));

const CONSTRAINT_DEFS = Object.fromEntries([
  ["impound_processes_tenant_id_origin_process_id_fkey", "FOREIGN KEY (tenant_id, origin_process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
  ["process_exits_debt_open_amount_nonnegative_ck", "CHECK (((debt_open_amount IS NULL) OR (debt_open_amount >= (0)::numeric)))"],
  ["process_exits_destination_type_ck", "CHECK ((destination_type = ANY (ARRAY['AUTHORITY'::text, 'SAME_TENANT_YARD'::text, 'REPAIR'::text, 'THEFT_REPORT'::text, 'OTHER'::text])))"],
  ["process_exits_judicial_form_ck", "CHECK (((kind <> 'JUDICIAL'::text) OR ((court_case_number IS NOT NULL) AND (court_name IS NOT NULL) AND (officer_name IS NOT NULL) AND (order_reference IS NOT NULL))))"],
  ["process_exits_kind_ck", "CHECK ((kind = ANY (ARRAY['OTHER_DESTINATION'::text, 'JUDICIAL'::text])))"],
  ["process_exits_tenant_id_destination_yard_id_fkey", "FOREIGN KEY (tenant_id, destination_yard_id) REFERENCES yards(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
  ["process_exits_tenant_id_fkey", "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT"],
  ["process_exits_tenant_id_process_id_fkey", "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT"],
].map(([name, definition]) => [name, normalizeDefinition(definition)]));

const POLICY_DEFS = {
  [POLICY]: {
    qual: normalizeDefinition("(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)"),
    withCheck: normalizeDefinition("(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)"),
  },
};

const VAZIO: Catalogo = {
  table: 0,
  indexes: [],
  checks: [],
  fks: [],
  rls: null,
  force: null,
  policy: 0,
  trigger: 0,
  originColumn: 0,
  originFk: 0,
  originIdx: 0,
  indexDefs: {},
  constraintDefs: {},
  policyDefs: {},
};

const CHEIO: Catalogo = {
  table: 1,
  indexes: [...INDEXES].sort(),
  checks: [...CHECKS].sort(),
  fks: [...FKS].sort(),
  rls: true,
  force: true,
  policy: 1,
  trigger: 1,
  originColumn: 1,
  originFk: 1,
  originIdx: 1,
  indexDefs: INDEX_DEFS,
  constraintDefs: CONSTRAINT_DEFS,
  policyDefs: POLICY_DEFS,
};

async function catalog(db: any): Promise<Catalogo> {
  const [row] = (await db.$queryRawUnsafe(
    `SELECT
      (SELECT count(*)::int FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AS table,
      COALESCE((SELECT array_agg(c.relname::text ORDER BY c.relname::text) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                 JOIN pg_class t ON t.oid = i.indrelid WHERE t.relname = '${TABLE}'), '{}') AS indexes,
      COALESCE((SELECT array_agg(conname::text ORDER BY conname::text) FROM pg_constraint
                 WHERE conrelid = (SELECT oid FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AND contype = 'c'), '{}') AS checks,
      COALESCE((SELECT array_agg(conname::text ORDER BY conname::text) FROM pg_constraint
                 WHERE conrelid = (SELECT oid FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AND contype = 'f'), '{}') AS fks,
      (SELECT relrowsecurity FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AS rls,
      (SELECT relforcerowsecurity FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r') AS force,
      (SELECT count(*)::int FROM pg_policies WHERE tablename = '${TABLE}' AND policyname = '${POLICY}') AS policy,
      (SELECT count(*)::int FROM pg_trigger WHERE tgrelid = (SELECT oid FROM pg_class WHERE relname = '${TABLE}' AND relkind = 'r')
         AND tgname = '${TRIGGER}') AS trigger,
      (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'impound_processes' AND column_name = 'origin_process_id') AS "originColumn",
      (SELECT count(*)::int FROM pg_constraint WHERE conname = '${IMPOUND_ORIGIN_FK}' AND contype = 'f') AS "originFk",
      (SELECT count(*)::int FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = '${IMPOUND_ORIGIN_IDX}') AS "originIdx"`,
  )) as Catalogo[];
  const indexRows = (await db.$queryRawUnsafe(
    `SELECT c.relname::text AS name, pg_get_indexdef(c.oid) AS definition
       FROM pg_class c WHERE c.relname = ANY($1::text[]) ORDER BY c.relname`,
    [...INDEXES, IMPOUND_ORIGIN_IDX],
  )) as Array<{ name: string; definition: string }>;
  const constraintRows = (await db.$queryRawUnsafe(
    `SELECT conname::text AS name, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint WHERE conname = ANY($1::text[]) ORDER BY conname`,
    [...CHECKS, ...FKS, IMPOUND_ORIGIN_FK],
  )) as Array<{ name: string; definition: string }>;
  const policyRows = (await db.$queryRawUnsafe(
    `SELECT policyname::text AS name, qual::text, with_check::text AS "withCheck"
       FROM pg_policies WHERE tablename = $1 AND policyname = $2 ORDER BY policyname`,
    TABLE,
    POLICY,
  )) as Array<{ name: string; qual: string; withCheck: string }>;
  return {
    ...row!,
    indexes: [...row!.indexes].sort(),
    checks: [...row!.checks].sort(),
    fks: [...row!.fks].sort(),
    indexDefs: Object.fromEntries(indexRows.map(({ name, definition }) => [name, normalizeDefinition(definition)])),
    constraintDefs: Object.fromEntries(constraintRows.map(({ name, definition }) => [name, normalizeDefinition(definition)])),
    policyDefs: Object.fromEntries(policyRows.map(({ name, qual, withCheck }) => [name, {
      qual: normalizeDefinition(qual),
      withCheck: normalizeDefinition(withCheck),
    }])),
  };
}

function laterRollback(migration: string): string {
  const lines = readFileSync(path.join(ROOT, "prisma", "migrations", migration, "migration.sql"), "utf8").split("\n");
  const start = lines.findIndex((line) => line.startsWith("-- Rollback"));
  assert.ok(start >= 0, `${migration} declara o rollback`);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--   ")) break;
    body.push(line.slice(5));
  }
  return body.join("\n");
}

async function reset(db: any): Promise<void> {
  await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "process_exits"`);
  await db.$executeRawUnsafe(`ALTER TABLE "impound_processes" DROP CONSTRAINT IF EXISTS "${IMPOUND_ORIGIN_FK}"`);
  await db.$executeRawUnsafe(`ALTER TABLE "impound_processes" DROP COLUMN IF EXISTS "origin_process_id"`);
}

async function seed(db: any): Promise<{ tenantId: string; processA: string; processB: string }> {
  const slug = `leg-exit-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const [{ id: tenantId }] = (await db.$queryRawUnsafe(
    `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`,
    slug,
  )) as Array<{ id: string }>;
  return withTenantRls(db, tenantId, async (tx) => {
    const [profile] = (await tx.$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id::text`,
      tenantId,
    )) as Array<{ id: string }>;
    const [processA] = (await tx.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`,
      tenantId,
      profile.id,
      "a".repeat(64),
    )) as Array<{ id: string }>;
    const [processB] = (await tx.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Chassi ausente', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`,
      tenantId,
      profile.id,
      "b".repeat(64),
    )) as Array<{ id: string }>;
    return { tenantId, processA: processA.id, processB: processB.id };
  });
}

if (!connectionString) {
  test("B-LEG-M01-01a (T-11) exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o drill da migracao 20261209000000_process_exits.",
  });
} else {
  let admin: any;
  let db: any;
  let databaseName: string | undefined;
  let drillUrl: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("[M1] o texto da migracao: BEGIN; ... COMMIT;, sem GRANT, corpo aditivo de 16 sentencas", () => {
    const sql = migrationSql();
    const sentencas = bodyStatements();
    assert.equal(sentencas.length, SENTENCAS_DO_CORPO, `o corpo tem ${SENTENCAS_DO_CORPO} sentencas`);

    const linhas = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(linhas[0]?.trim(), "BEGIN;", "a 1a sentenca e BEGIN;");
    assert.equal(linhas.at(-1)?.trim(), "COMMIT;", "a ultima sentenca e COMMIT;");
    assert.equal(/\bgrant\b/i.test(sql), false, "a migracao concede privilegio");
    assert.ok(sql.includes('CREATE TABLE "process_exits"'), "a migracao cria process_exits");
    assert.ok(sql.includes('ALTER TABLE "impound_processes" ADD COLUMN "origin_process_id"'), "a migracao adiciona origin_process_id");
    const mutadoras = sentencas.filter((s) => /^(DELETE|UPDATE|INSERT|TRUNCATE|DROP TABLE)\b/i.test(s));
    assert.deepEqual(mutadoras, [], `nao ha sentenca de mutacao de dados: ${JSON.stringify(mutadoras)}`);
  });

  test("[M2] migrate deploy cria a tabela, os 7 indices, os 3 FKs, as 4 CHECKs, trigger, RLS e a coluna de origem", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_exit_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    drillUrl = target.toString();

    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });

    db = createPrismaClient(drillUrl);
    const [{ n }] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION,
    )) as Array<{ n: number }>;
    assert.equal(n, 1, `a migracao ${MIGRATION} nao foi aplicada`);
    // B-LEG-M06-05a: a migracao posterior `20261222093000_auction_pickup` alarga os CHECKs de process_exits e pendura
    // auction_pickups nela. Este drill mede o contrato do M01: desfaz antes a migracao posterior pelo rodape de
    // rollback do proprio arquivo dela (o drill dela, `b-leg-m06-05-auction-pickup-migration-drill-db`, cobre o resto).
    // A 20261224090000 (documento que autoriza a saída) veio depois dela, e a 20261224160144 (mandado da saída
    // judicial) depois de ambas: desfaz das mais recentes para trás.
    await db.$executeRawUnsafe(`BEGIN;\n${laterRollback("20261224160144_judicial_exit_order_document")}\nCOMMIT;`);
    await db.$executeRawUnsafe(`BEGIN;\n${laterRollback("20261224090000_process_exit_authorization")}\nCOMMIT;`);
    // A 20261229113000 (exceção do gestor no leilão) aponta para a autorização de retirada: sai antes dela.
    await db.$executeRawUnsafe(`BEGIN;\n${laterRollback("20261229113000_auction_same_person_exceptions")}\nCOMMIT;`);
    await db.$executeRawUnsafe(`BEGIN;\n${laterRollback("20261222093000_auction_pickup")}\nCOMMIT;`);
    assert.deepEqual(await catalog(db), CHEIO, "o catalogo do B-LEG-M01-01a");
  });

  test("[M3] falha por prefixo: nada fica aplicado - nem com a ultima sentenca antes do COMMIT adulterada", async () => {
    assert.ok(db, "depende do deploy do M2");
    const statements = bodyStatements();
    assert.equal(statements.length, SENTENCAS_DO_CORPO);

    await reset(db);
    assert.deepEqual(await catalog(db), VAZIO, "ponto de partida do M3");

    const ultimaAdulterada = [...statements.slice(0, -1), `SELECT * FROM leg_m01_01a_falha_por_prefixo`];
    await assert.rejects(db.$transaction(ultimaAdulterada.map((statement: string) => db.$executeRawUnsafe(statement))));
    assert.deepEqual(await catalog(db), VAZIO, "a ultima sentenca adulterada deixou residuo");

    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM leg_m01_01a_prefixo_${k}`];
      await assert.rejects(db.$transaction(broken.map((statement: string) => db.$executeRawUnsafe(statement))));
      assert.deepEqual(await catalog(db), VAZIO, `prefixo k=${k} deixou residuo`);
    }

    await reset(db);
    await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalog(db), CHEIO, "depois da reaplicacao do corpo integro, o catalogo e o do M2");
  });

  test("[M4] papel efemero NOSUPERUSER NOBYPASSRLS; RLS forcado; ato imutavel e CHECKs estruturais", async () => {
    assert.ok(db && drillUrl, "depende do deploy do M2");
    const seedData = await seed(db);

    const [primeiro] = (await db.$queryRawUnsafe(
      `INSERT INTO ${TABLE} (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, created_by)
       VALUES ($1::uuid, $2::uuid, 'OTHER_DESTINATION', 'OTHER', 'Destino externo', now(), now(), NULL) RETURNING id::text`,
      seedData.tenantId,
      seedData.processA,
    )) as Array<{ id: string }>;

    await assert.rejects(
      db.$executeRawUnsafe(`UPDATE ${TABLE} SET destination_label = 'adulterado' WHERE id = $1::uuid`, primeiro.id),
      /append-only/,
      "UPDATE de ato de saida tem de ser recusado",
    );
    await assert.rejects(
      db.$executeRawUnsafe(`DELETE FROM ${TABLE} WHERE id = $1::uuid`, primeiro.id),
      /append-only/,
      "DELETE de ato de saida tem de ser recusado",
    );

    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at)
         VALUES ($1::uuid, $2::uuid, 'BOGUS', 'OTHER', 'Destino externo', now(), now())`,
        seedData.tenantId,
        seedData.processB,
      ),
      /process_exits_kind_ck/,
      "kind invalido tem de ser recusado pelo CHECK",
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at)
         VALUES ($1::uuid, $2::uuid, 'JUDICIAL', 'AUTHORITY', 'Vara', now(), now())`,
        seedData.tenantId,
        seedData.processB,
      ),
      /process_exits_judicial_form_ck/,
      "saida judicial sem forma completa tem de ser recusada pelo CHECK",
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at, debt_open_amount)
         VALUES ($1::uuid, $2::uuid, 'OTHER_DESTINATION', 'OTHER', 'Destino externo', now(), now(), -1)`,
        seedData.tenantId,
        seedData.processB,
      ),
      /process_exits_debt_open_amount_nonnegative_ck/,
      "saldo negativo tem de ser recusado pelo CHECK",
    );

    const role = await createEphemeralRole(db, drillUrl!);
    try {
      const [posture] = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel efemero e NOSUPERUSER NOBYPASSRLS");

      const [privilegio] = (await role.client.$queryRawUnsafe(
        `SELECT has_table_privilege(current_user, 'public.${TABLE}', 'SELECT') AS le,
                has_table_privilege(current_user, 'public.${TABLE}', 'INSERT') AS grava`,
      )) as Array<{ le: boolean; grava: boolean }>;
      assert.deepEqual(privilegio, { le: true, grava: true }, "o papel de execucao le e grava na tabela nova");

      const semContexto = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      assert.equal(semContexto[0]!.n, 0, "sem contexto de organizacao, o RLS FORCADO devolve 0 linha");

      const sobContexto = await withTenantRls(role.client as any, seedData.tenantId, async (tx) => {
        await tx.$executeRawUnsafe(
          `INSERT INTO ${TABLE} (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at)
           VALUES ($1::uuid, $2::uuid, 'OTHER_DESTINATION', 'AUTHORITY', 'Autoridade policial', now(), now())`,
          seedData.tenantId,
          seedData.processB,
        );
        const depois = (await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
        return depois[0]!.n;
      });
      assert.equal(sobContexto, 2, "com o contexto da organizacao dona, le a linha semeada e grava outra");
    } finally {
      await role.drop();
    }
  });
}
