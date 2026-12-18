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
// B-LEG-M01-07 · drill da migração `20261130000000_impound_process_documents` (atos versionados).
// Molde: `tests/evidencia-indice-migration-drill-db.test.ts` (base PRÓPRIA por CREATE DATABASE +
// `prisma migrate deploy`) — M1 texto, M2 catálogo pós-deploy, M3 falha por prefixo, M4 papel efêmero.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261130000000_impound_process_documents";
const TABLE = "impound_process_documents";
const POLICY = "impound_process_documents_tenant_isolation";
const VERSIONED_DOCUMENT_FK = "process_document_prints_tenant_id_versioned_document_id_fkey";

const INDEXES = [
  "impound_process_documents_pkey",
  "impound_process_documents_tenant_id_id_key",
  "impound_process_documents_tenant_id_document_id_version_key",
  "impound_process_documents_tenant_id_process_id_document_id_idx",
  "impound_process_documents_tenant_id_document_type_idx",
] as const;

const CHECKS = [
  "impound_process_documents_payload_chk",
  "impound_process_documents_reason_chk",
  "impound_process_documents_reason_len_chk",
  "impound_process_documents_title_chk",
  "impound_process_documents_version_chk",
] as const;

const FKS = [
  "impound_process_documents_tenant_id_issued_by_fkey",
  "impound_process_documents_tenant_id_process_id_fkey",
  "impound_process_documents_tenant_id_fkey",
] as const;

const SENTENCAS_DO_CORPO = 14;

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
};

const VAZIO: Catalogo = { table: 0, indexes: [], checks: [], fks: [], rls: null, force: null, policy: 0, trigger: 0 };
const CHEIO: Catalogo = {
  table: 1,
  indexes: [...INDEXES].sort(),
  checks: [...CHECKS].sort(),
  fks: [...FKS].sort(),
  rls: true,
  force: true,
  policy: 1,
  trigger: 1,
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
         AND tgname = '${TABLE}_block_mutation') AS trigger`,
  )) as Catalogo[];
  return {
    ...row!,
    indexes: [...row!.indexes].sort(),
    checks: [...row!.checks].sort(),
    fks: [...row!.fks].sort(),
  };
}

async function seed(db: any): Promise<{ tenantId: string; processId: string }> {
  const slug = `leg-doc-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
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
  test("B-LEG-M01-07 · drill da migração dos documentos versionados exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o drill da migração 20261130000000_impound_process_documents.",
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

  test("[M1] o texto da migração: BEGIN; … COMMIT;, sem concessão de privilégio, só a tabela nova", () => {
    const sql = migrationSql();
    const sentencas = bodyStatements();
    assert.equal(sentencas.length, SENTENCAS_DO_CORPO, `o corpo tem ${SENTENCAS_DO_CORPO} sentenças`);

    const linhas = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(linhas[0]?.trim(), "BEGIN;", "a 1ª sentença é BEGIN;");
    assert.equal(linhas.at(-1)?.trim(), "COMMIT;", "a última sentença é COMMIT;");
    assert.equal(/\bgrant\b/i.test(sql), false, "a migração concede privilégio");
    assert.equal(
      /\b(ALTER TABLE "(?!impound_process_documents")|DROP TABLE|NO FORCE|DISABLE ROW)/i.test(sentencas.join("\n")),
      false,
      "a migração só toca a tabela nova",
    );
  });

  test("[M2] migrate deploy cria a tabela, os 5 índices, os 3 FKs, as 5 restrições, o trigger, RLS ligado e forçado e a política", async () => {
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_doc_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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
    assert.deepEqual(await catalog(db), CHEIO, "o catálogo do B-LEG-M01-07");
  });

  test("[M3] falha por prefixo: nada fica aplicado — nem com a última sentença antes do COMMIT adulterada", async () => {
    assert.ok(db, "depende do deploy do M2");
    const statements = bodyStatements();
    assert.equal(statements.length, SENTENCAS_DO_CORPO);

    const dependencies = (await db.$queryRawUnsafe(
      `SELECT conname::text AS name
         FROM pg_constraint
        WHERE confrelid = $1::regclass
        ORDER BY conname`,
      TABLE,
    )) as Array<{ name: string }>;
    assert.deepEqual(
      dependencies.map(({ name }) => name),
      [VERSIONED_DOCUMENT_FK],
      "M3 só remove a FK conhecida da 12a antes de recriar a tabela no banco sintético",
    );
    await db.$executeRawUnsafe(
      `ALTER TABLE "process_document_prints" DROP CONSTRAINT IF EXISTS "${VERSIONED_DOCUMENT_FK}"`,
    );
    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS "${TABLE}"`);
    assert.deepEqual(await catalog(db), VAZIO, "ponto de partida do M3: a tabela não existe");

    const ultimaAdulterada = [...statements.slice(0, -1), `SELECT * FROM leg_doc_falha_por_prefixo`];
    await assert.rejects(db.$transaction(ultimaAdulterada.map((statement: string) => db.$executeRawUnsafe(statement))));
    assert.deepEqual(await catalog(db), VAZIO, "a última sentença adulterada deixou resíduo");

    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM leg_doc_prefixo_${k}`];
      await assert.rejects(db.$transaction(broken.map((statement: string) => db.$executeRawUnsafe(statement))));
      assert.deepEqual(await catalog(db), VAZIO, `prefixo k=${k} deixou resíduo`);
    }

    await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalog(db), CHEIO, "depois da reaplicação do corpo íntegro, o catálogo é o do M2");
  });

  test("[M4] papel efêmero lê/grava; RLS forçado 0 linha sem contexto; versão imutável e CHECK de motivo", async () => {
    assert.ok(db && drillUrl, "depende do deploy do M2");
    const semente = await seed(db);

    // Imutabilidade estrutural: UPDATE e DELETE são recusados pelo trigger append-only. Cada mutação
    // roda em transação própria: num mesmo bloco transacional o 1º erro aborta a transação e o 2º
    // comando falharia com 25P02 (lição #659) — o trigger tem de ser provado um por um.
    const [doc] = (await db.$queryRawUnsafe(
      `INSERT INTO ${TABLE} (tenant_id, document_id, process_id, document_type, title, version, reason, payload, issued_by, issued_at)
       VALUES ($1::uuid, gen_random_uuid(), $2::uuid, 'RELEASE_RECEIPT', 'Termo de liberação', 1, NULL, '{}'::jsonb, NULL, now()) RETURNING id::text`,
      semente.tenantId,
      semente.processId,
    )) as Array<{ id: string }>;

    await assert.rejects(
      db.$executeRawUnsafe(`UPDATE ${TABLE} SET title = 'adulterado' WHERE id = $1::uuid`, doc.id),
      /append-only/,
      "UPDATE de versão de documento tem de ser recusado",
    );
    await assert.rejects(
      db.$executeRawUnsafe(`DELETE FROM ${TABLE} WHERE id = $1::uuid`, doc.id),
      /append-only/,
      "DELETE de versão de documento tem de ser recusado",
    );
    // CHECK estrutural: versão > 1 exige motivo escrito.
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, document_id, process_id, document_type, title, version, reason, payload, issued_by, issued_at)
         VALUES ($1::uuid, gen_random_uuid(), $2::uuid, 'RELEASE_RECEIPT', 'Termo de liberação', 2, NULL, '{}'::jsonb, NULL, now())`,
        semente.tenantId,
        semente.processId,
      ),
      /impound_process_documents_reason_chk/,
      "versão nova sem motivo tem de ser recusada pelo CHECK",
    );

    // CHECK estrutural: payload com chave proibida é recusado (allowlist do §2.8 no banco).
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO ${TABLE} (tenant_id, document_id, process_id, document_type, title, version, reason, payload, issued_by, issued_at)
         VALUES ($1::uuid, gen_random_uuid(), $2::uuid, 'RELEASE_RECEIPT', 'Termo de liberação', 1, NULL, '{"token":"x"}'::jsonb, NULL, now())`,
        semente.tenantId,
        semente.processId,
      ),
      /impound_process_documents_payload_chk/,
      "payload com chave proibida tem de ser recusado pelo CHECK",
    );
    const role = await createEphemeralRole(db, drillUrl!);
    try {
      const [posture] = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel efêmero é NOSUPERUSER NOBYPASSRLS");

      const [privilegio] = (await role.client.$queryRawUnsafe(
        `SELECT has_table_privilege(current_user, 'public.${TABLE}', 'SELECT') AS le,
                has_table_privilege(current_user, 'public.${TABLE}', 'INSERT') AS grava`,
      )) as Array<{ le: boolean; grava: boolean }>;
      assert.deepEqual(privilegio, { le: true, grava: true }, "o papel de execução lê e grava na tabela nova");

      const semContexto = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
      assert.equal(semContexto[0]!.n, 0, "sem contexto de organização, o RLS FORÇADO devolve 0 linha");

      const sobContexto = await withTenantRls(role.client as any, semente.tenantId, async (tx) => {
        await tx.$executeRawUnsafe(
          `INSERT INTO ${TABLE} (tenant_id, document_id, process_id, document_type, title, version, reason, payload, issued_by, issued_at)
           VALUES ($1::uuid, gen_random_uuid(), $2::uuid, 'RELEASE_RECEIPT', 'Termo de liberação', 1, NULL, '{"settledTotal":"120.50"}'::jsonb, NULL, now())`,
          semente.tenantId,
          semente.processId,
        );
        const depois = (await tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${TABLE}`)) as Array<{ n: number }>;
        return depois[0]!.n;
      });
      assert.equal(sobContexto, 2, "com o contexto da organização dona, lê a linha semeada e grava outra");
    } finally {
      await role.drop();
    }
  });
}
