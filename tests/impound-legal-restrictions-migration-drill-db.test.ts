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
// B-LEG-M01-04a · drill da migração `20261205195900_impound_legal_restrictions_profile` (T-08).
// Molde: `tests/impound-document-migration-drill-db.test.ts` (base PRÓPRIA por CREATE DATABASE +
// `prisma migrate deploy`) — M1 texto, M2 catálogo pós-deploy, M3 falha por prefixo, M4 papel
// efêmero. Objeto de banco é conferido pelo NOME e pelo TEXTO INTEGRAL normalizado (`indexdef`,
// `pg_get_constraintdef`, `pg_policies`), nunca por `some(regex)`; predicados de CHECK e o FK
// tenant-first são provados por INSERT direto (a mutação M4 do plano §6 morre neste arquivo).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261205195900_impound_legal_restrictions_profile";
const RESTRICTIONS = "process_legal_restrictions";
const PROFILES = "process_operational_profiles";

const SENTENCAS_DO_CORPO = 12;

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

function normalize(definition: string): string {
  return definition.replace(/\s+/g, " ").replaceAll('"', "").trim();
}

type TabelaCatalogo = {
  table: number;
  indexes: string[];
  checks: string[];
  fks: string[];
  rls: boolean | null;
  force: boolean | null;
  policy: number;
};

type Catalogo = {
  restrictions: TabelaCatalogo;
  profiles: TabelaCatalogo;
};

const VAZIO_TABELA: TabelaCatalogo = { table: 0, indexes: [], checks: [], fks: [], rls: null, force: null, policy: 0 };
const VAZIO: Catalogo = { restrictions: VAZIO_TABELA, profiles: VAZIO_TABELA };
const CHEIO: Catalogo = {
  restrictions: {
    table: 1,
    indexes: [
      "process_legal_restrictions_pkey",
      "process_legal_restrictions_tenant_process_valid_to_idx",
      "process_legal_restrictions_tenant_type_valid_to_idx",
    ],
    checks: [
      "process_legal_restrictions_case_number_ck",
      "process_legal_restrictions_closure_reason_ck",
      "process_legal_restrictions_origin_ck",
      "process_legal_restrictions_reason_ck",
      "process_legal_restrictions_type_ck",
      "process_legal_restrictions_validity_ck",
    ],
    fks: ["process_legal_restrictions_tenant_id_fkey", "process_legal_restrictions_tenant_id_process_id_fkey"],
    rls: true,
    force: true,
    policy: 1,
  },
  profiles: {
    table: 1,
    indexes: [
      "process_operational_profiles_pkey",
      "process_operational_profiles_tenant_created_idx",
      "process_operational_profiles_tenant_process_uq",
    ],
    checks: [
      "process_operational_profiles_platform_length_ck",
      "process_operational_profiles_removal_km_nonnegative_ck",
      "process_operational_profiles_value_nonnegative_ck",
    ],
    fks: ["process_operational_profiles_tenant_id_fkey", "process_operational_profiles_tenant_id_process_id_fkey"],
    rls: true,
    force: true,
    policy: 1,
  },
};

// Texto integral medido no catálogo migrado (PG16) — nome + definição normalizada completa.
const DEFINICOES_INDICES: Record<string, string> = {
  process_legal_restrictions_pkey:
    "CREATE UNIQUE INDEX process_legal_restrictions_pkey ON public.process_legal_restrictions USING btree (id)",
  process_legal_restrictions_tenant_process_valid_to_idx:
    "CREATE INDEX process_legal_restrictions_tenant_process_valid_to_idx ON public.process_legal_restrictions USING btree (tenant_id, process_id, valid_to)",
  process_legal_restrictions_tenant_type_valid_to_idx:
    "CREATE INDEX process_legal_restrictions_tenant_type_valid_to_idx ON public.process_legal_restrictions USING btree (tenant_id, type, valid_to)",
  process_operational_profiles_pkey:
    "CREATE UNIQUE INDEX process_operational_profiles_pkey ON public.process_operational_profiles USING btree (id)",
  process_operational_profiles_tenant_created_idx:
    "CREATE INDEX process_operational_profiles_tenant_created_idx ON public.process_operational_profiles USING btree (tenant_id, created_at)",
  process_operational_profiles_tenant_process_uq:
    "CREATE UNIQUE INDEX process_operational_profiles_tenant_process_uq ON public.process_operational_profiles USING btree (tenant_id, process_id)",
};

const DEFINICOES_CONSTRAINTS: Record<string, string> = {
  process_legal_restrictions_case_number_ck:
    "CHECK (((case_number IS NULL) OR ((char_length(case_number) >= 1) AND (char_length(case_number) <= 120))))",
  process_legal_restrictions_closure_reason_ck:
    "CHECK ((((valid_to IS NULL) AND (closure_reason IS NULL)) OR ((valid_to IS NOT NULL) AND (closure_reason IS NOT NULL) AND ((char_length(closure_reason) >= 1) AND (char_length(closure_reason) <= 500)))))",
  process_legal_restrictions_origin_ck:
    "CHECK ((origin = ANY (ARRAY['MANUAL'::text, 'OFFICIAL_DOCUMENT'::text, 'EXTERNAL_LOOKUP'::text])))",
  process_legal_restrictions_tenant_id_process_id_fkey:
    "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  process_legal_restrictions_reason_ck: "CHECK (((char_length(reason) >= 1) AND (char_length(reason) <= 1000)))",
  process_legal_restrictions_tenant_id_fkey:
    "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
  process_legal_restrictions_type_ck:
    "CHECK ((type = ANY (ARRAY['RENAJUD'::text, 'FINANCING'::text, 'THEFT'::text, 'BLOCK'::text, 'JUDICIAL_CASE'::text])))",
  process_legal_restrictions_validity_ck: "CHECK (((valid_to IS NULL) OR (valid_to >= valid_from)))",
  process_operational_profiles_platform_length_ck:
    "CHECK (((removal_platform_type IS NULL) OR ((char_length(removal_platform_type) >= 1) AND (char_length(removal_platform_type) <= 120))))",
  process_operational_profiles_tenant_id_process_id_fkey:
    "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  process_operational_profiles_removal_km_nonnegative_ck:
    "CHECK (((removal_km IS NULL) OR (removal_km >= (0)::numeric)))",
  process_operational_profiles_tenant_id_fkey:
    "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
  process_operational_profiles_value_nonnegative_ck:
    "CHECK (((declared_vehicle_value IS NULL) OR (declared_vehicle_value >= (0)::numeric)))",
};

const POLITICA_USING = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
const DEFINICOES_POLICIES = [
  { table: RESTRICTIONS, name: "process_legal_restrictions_tenant_isolation", using: POLITICA_USING, check: POLITICA_USING },
  { table: PROFILES, name: "process_operational_profiles_tenant_isolation", using: POLITICA_USING, check: POLITICA_USING },
];

async function catalogTabela(db: any, table: string, policy: string): Promise<TabelaCatalogo> {
  const [row] = (await db.$queryRawUnsafe(
    `SELECT
      (SELECT count(*)::int FROM pg_class WHERE relname = '${table}' AND relkind = 'r') AS table,
      COALESCE((SELECT array_agg(c.relname::text ORDER BY c.relname::text) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                 JOIN pg_class t ON t.oid = i.indrelid WHERE t.relname = '${table}'), '{}') AS indexes,
      COALESCE((SELECT array_agg(conname::text ORDER BY conname::text) FROM pg_constraint
                 WHERE conrelid = (SELECT oid FROM pg_class WHERE relname = '${table}' AND relkind = 'r') AND contype = 'c'), '{}') AS checks,
      COALESCE((SELECT array_agg(conname::text ORDER BY conname::text) FROM pg_constraint
                 WHERE conrelid = (SELECT oid FROM pg_class WHERE relname = '${table}' AND relkind = 'r') AND contype = 'f'), '{}') AS fks,
      (SELECT relrowsecurity FROM pg_class WHERE relname = '${table}' AND relkind = 'r') AS rls,
      (SELECT relforcerowsecurity FROM pg_class WHERE relname = '${table}' AND relkind = 'r') AS force,
      (SELECT count(*)::int FROM pg_policies WHERE tablename = '${table}' AND policyname = '${policy}') AS policy`,
  )) as TabelaCatalogo[];
  return {
    ...row!,
    indexes: [...row!.indexes].sort(),
    checks: [...row!.checks].sort(),
    fks: [...row!.fks].sort(),
  };
}

async function catalog(db: any): Promise<Catalogo> {
  return {
    restrictions: await catalogTabela(db, RESTRICTIONS, "process_legal_restrictions_tenant_isolation"),
    profiles: await catalogTabela(db, PROFILES, "process_operational_profiles_tenant_isolation"),
  };
}

async function seed(db: any): Promise<{ tenantId: string; processId: string }> {
  const slug = `leg-lres-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const [{ id: tenantId }] = (await db.$queryRawUnsafe(
    `INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`,
    slug,
  )) as Array<{ id: string }>;
  return withTenantRls(db, tenantId, async (tx) => {
    const [profile] = (await tx.$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id::text`,
      tenantId,
    )) as Array<{ id: string }>;
    const [proc] = (await tx.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`,
      tenantId,
      profile.id,
      "a".repeat(64),
    )) as Array<{ id: string }>;
    return { tenantId, processId: proc.id };
  });
}

if (!connectionString) {
  test("B-LEG-M01-04a · drill da migração de restrições legais e perfil operacional exige DATABASE_URL e CREATE DATABASE", {
    skip: `Defina DATABASE_URL para executar o drill da migração ${MIGRATION}.`,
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

  test("[M1] o texto da migração: BEGIN; … COMMIT;, sem concessão de privilégio, só as duas tabelas novas", () => {
    const sql = migrationSql();
    const sentencas = bodyStatements();
    assert.equal(sentencas.length, SENTENCAS_DO_CORPO, `o corpo tem ${SENTENCAS_DO_CORPO} sentenças`);

    const linhas = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(linhas[0]?.trim(), "BEGIN;", "a 1ª sentença é BEGIN;");
    assert.equal(linhas.at(-1)?.trim(), "COMMIT;", "a última sentença é COMMIT;");
    assert.equal(/\bgrant\b/i.test(sql), false, "a migração não concede privilégio");
    assert.equal(
      /\b(CREATE TABLE "(?!(process_legal_restrictions|process_operational_profiles)")|ALTER TABLE "(?!(process_legal_restrictions|process_operational_profiles)")|DROP TABLE|NO FORCE|DISABLE ROW)/i.test(sql),
      false,
      "a migração só toca as duas tabelas novas",
    );
  });

  test("[M2] migrate deploy cria as duas tabelas, 6 índices, 4 FKs, 9 CHECKs, RLS ligado e forçado e as 2 políticas, por nome e texto integral", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_lres_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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
    assert.equal(n, 1, `a migração ${MIGRATION} não foi aplicada`);
    assert.deepEqual(await catalog(db), CHEIO, "o catálogo do B-LEG-M01-04a");

    const indexes = (await db.$queryRawUnsafe(
      `SELECT indexname AS name, indexdef AS definition FROM pg_indexes
       WHERE schemaname = 'public' AND tablename IN ('${RESTRICTIONS}', '${PROFILES}') ORDER BY indexname`,
    )) as Array<{ name: string; definition: string }>;
    assert.deepEqual(
      Object.fromEntries(indexes.map((row) => [row.name, normalize(row.definition)])),
      DEFINICOES_INDICES,
      "os 6 índices pelo nome e pelo indexdef normalizado completo",
    );

    const constraints = (await db.$queryRawUnsafe(
      `SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       WHERE t.relname IN ('${RESTRICTIONS}', '${PROFILES}') AND c.contype IN ('c', 'f') ORDER BY c.conname`,
    )) as Array<{ name: string; definition: string }>;
    assert.deepEqual(
      Object.fromEntries(constraints.map((row) => [row.name, normalize(row.definition)])),
      DEFINICOES_CONSTRAINTS,
      "os 9 CHECKs e os 4 FKs pelo nome e pelo texto integral normalizado",
    );

    const policies = (await db.$queryRawUnsafe(
      `SELECT tablename AS table, policyname AS name, qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename IN ('${RESTRICTIONS}', '${PROFILES}') ORDER BY tablename`,
    )) as Array<{ table: string; name: string; qual: string; with_check: string }>;
    assert.deepEqual(
      policies.map((row) => ({ table: row.table, name: row.name, using: normalize(row.qual), check: normalize(row.with_check) })),
      DEFINICOES_POLICIES,
      "as 2 políticas USING/WITH CHECK pelo texto integral",
    );
  });

  test("[M3] falha por prefixo: nada fica aplicado — nem com a última sentença antes do COMMIT adulterada", async () => {
    assert.ok(db, "depende do deploy do M2");
    const statements = bodyStatements();
    assert.equal(statements.length, SENTENCAS_DO_CORPO);

    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "${RESTRICTIONS}" CASCADE`);
    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "${PROFILES}" CASCADE`);
    assert.deepEqual(await catalog(db), VAZIO, "ponto de partida do M3: as duas tabelas não existem");

    const ultimaAdulterada = [...statements.slice(0, -1), `SELECT * FROM leg_lres_falha_por_prefixo`];
    await assert.rejects(db.$transaction(ultimaAdulterada.map((statement: string) => db.$executeRawUnsafe(statement))));
    assert.deepEqual(await catalog(db), VAZIO, "a última sentença adulterada deixou resíduo");

    for (let prefixo = 1; prefixo <= statements.length; prefixo += 1) {
      const broken = [...statements.slice(0, prefixo), `SELECT * FROM leg_lres_prefixo_${prefixo}`];
      await assert.rejects(db.$transaction(broken.map((statement: string) => db.$executeRawUnsafe(statement))));
      assert.deepEqual(await catalog(db), VAZIO, `prefixo k=${prefixo} deixou resíduo`);
    }

    await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalog(db), CHEIO, "depois da reaplicação do corpo íntegro, o catálogo é o do M2");
  });

  test("[M4] papel efêmero lê/grava; RLS forçado 0 linha sem contexto; predicados de CHECK e FK tenant-first recusam", async () => {
    assert.ok(db && drillUrl, "depende do deploy do M2");
    const semente = await seed(db);
    const outra = await seed(db);

    // Predicado do CHECK de vigência (a mutação M4 do plano §6 troca este predicado por TRUE e tem
    // de morrer AQUI, por INSERT direto, mantendo o nome da constraint).
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${RESTRICTIONS} (tenant_id, process_id, type, reason, origin, valid_from, valid_to, closure_reason)
         VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Motivo', 'MANUAL', now(), now() - interval '1 day', 'Baixa')`,
        semente.tenantId,
        semente.processId,
      ),
      /process_legal_restrictions_validity_ck/,
      "valid_to anterior a valid_from tem de ser recusado pelo CHECK",
    );

    // Predicado do closure_reason_ck nas DUAS direções (a lógica trivalorada do SQL já deixou passar
    // baixa sem motivo neste bloco): encerrado exige motivo, motivo sem encerramento é recusado.
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${RESTRICTIONS} (tenant_id, process_id, type, reason, origin, valid_from, valid_to, closure_reason)
         VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Motivo', 'MANUAL', now(), now(), NULL)`,
        semente.tenantId,
        semente.processId,
      ),
      /process_legal_restrictions_closure_reason_ck/,
      "encerramento sem motivo tem de ser recusado pelo CHECK",
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${RESTRICTIONS} (tenant_id, process_id, type, reason, origin, valid_from, valid_to, closure_reason)
         VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Motivo', 'MANUAL', now(), NULL, 'Baixa sem vigência')`,
        semente.tenantId,
        semente.processId,
      ),
      /process_legal_restrictions_closure_reason_ck/,
      "motivo de baixa sem encerramento tem de ser recusado pelo CHECK",
    );

    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${RESTRICTIONS} (tenant_id, process_id, type, reason, origin, valid_from)
         VALUES ($1::uuid, $2::uuid, 'INVENTADO', 'Motivo', 'MANUAL', now())`,
        semente.tenantId,
        semente.processId,
      ),
      /process_legal_restrictions_type_ck/,
      "tipo fora do enum tem de ser recusado pelo CHECK",
    );

    // FK tenant-first: o par (tenant, processo) de organizações diferentes não existe.
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${RESTRICTIONS} (tenant_id, process_id, type, reason, origin, valid_from)
         VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Motivo', 'MANUAL', now())`,
        semente.tenantId,
        outra.processId,
      ),
      /process_legal_restrictions_tenant_id_process_id_fkey/,
      "processo de outro tenant tem de ser recusado pelo FK composto",
    );

    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${PROFILES} (tenant_id, process_id, removal_km) VALUES ($1::uuid, $2::uuid, -1)`,
        semente.tenantId,
        semente.processId,
      ),
      /process_operational_profiles_removal_km_nonnegative_ck/,
      "km negativo tem de ser recusado pelo CHECK",
    );

    // Linha aceita: fica semeada para a leitura sob RLS do papel efêmero.
    await db.$executeRawUnsafe(
      `INSERT INTO ${RESTRICTIONS} (tenant_id, process_id, type, reason, origin, valid_from)
       VALUES ($1::uuid, $2::uuid, 'RENAJUD', 'Motivo aceito', 'MANUAL', now())`,
      semente.tenantId,
      semente.processId,
    );

    const role = await createEphemeralRole(db, drillUrl!);
    try {
      const [postura] = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false }, "o papel efêmero é NOSUPERUSER NOBYPASSRLS");

      const [privilegio] = (await role.client.$queryRawUnsafe(
        `SELECT has_table_privilege(current_user, 'public.${RESTRICTIONS}', 'SELECT') AS le_r,
                has_table_privilege(current_user, 'public.${RESTRICTIONS}', 'INSERT') AS grava_r,
                has_table_privilege(current_user, 'public.${PROFILES}', 'SELECT') AS le_p,
                has_table_privilege(current_user, 'public.${PROFILES}', 'INSERT') AS grava_p`,
      )) as Array<{ le_r: boolean; grava_r: boolean; le_p: boolean; grava_p: boolean }>;
      assert.deepEqual(privilegio, { le_r: true, grava_r: true, le_p: true, grava_p: true }, "o papel de execução lê e grava nas duas tabelas novas");

      const semContexto = (await role.client.$queryRawUnsafe(
        `SELECT (SELECT count(*)::int FROM ${RESTRICTIONS}) AS restricoes, (SELECT count(*)::int FROM ${PROFILES}) AS perfis`,
      )) as Array<{ restricoes: number; perfis: number }>;
      assert.deepEqual(semContexto[0], { restricoes: 0, perfis: 0 }, "sem contexto de organização, o RLS FORÇADO devolve 0 linha nas duas tabelas");

      const sobContexto = await withTenantRls(role.client as any, semente.tenantId, async (tx) => {
        await tx.$executeRawUnsafe(
          `INSERT INTO ${RESTRICTIONS} (tenant_id, process_id, type, reason, origin, valid_from)
           VALUES ($1::uuid, $2::uuid, 'BLOCK', 'Motivo do contexto', 'MANUAL', now())`,
          semente.tenantId,
          semente.processId,
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO ${PROFILES} (tenant_id, process_id, removal_km, removal_platform_type)
           VALUES ($1::uuid, $2::uuid, 12.5, 'Plataforma')`,
          semente.tenantId,
          semente.processId,
        );
        const [depois] = (await tx.$queryRawUnsafe(
          `SELECT (SELECT count(*)::int FROM ${RESTRICTIONS}) AS restricoes, (SELECT count(*)::int FROM ${PROFILES}) AS perfis`,
        )) as Array<{ restricoes: number; perfis: number }>;
        return depois!;
      });
      assert.deepEqual(sobContexto, { restricoes: 2, perfis: 1 }, "com o contexto da organização dona, lê a linha semeada e grava nas duas tabelas");
    } finally {
      await role.drop();
    }
  });
}
