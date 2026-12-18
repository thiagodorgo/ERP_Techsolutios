// B-LEG-M08-06 (T-D8) — drill POR PREFIXO da migração `20261211120000_add_process_document_prints` em
// BASE PRÓPRIA. Molde: tests/ass-08-channel-migration-drill-db.test.ts e
// tests/leg-m04-02a-permission-keys-migration-drill-db.test.ts — deriva `<base>_drill_<aleatório>`, roda
// `prisma migrate deploy` REAL num processo filho, aplica o corpo etapa por etapa e derruba a base no
// teardown. O guard G6 de scripts/migration-transaction-guard.mjs exige que o NOME do diretório da
// migração apareça literalmente num `tests/*-migration-drill-db.test.ts`: é este arquivo (o plano nomeava
// só o `-exit-documents-db`; desvio de mecanismo declarado no diário, §A6 — nenhum escopo foi ampliado).
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261211120000_add_process_document_prints";
const MIGRATION_FILE = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABLE = "process_document_prints";

const migrationSql = (): string => readFileSync(MIGRATION_FILE, "utf8").replace(/\r\n/g, "\n");

// Divisor de sentenças que respeita aspas simples e dollar-quotes (`$$`, `$rls$`): a função de trigger e o
// bloco `DO $rls$` contêm `;` INTERNOS, e o divisor ingênuo por `/;\s*\n/` (o dos moldes) os despedaçaria.
function bodyStatements(): string[] {
  const text = migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const statements: string[] = [];
  let current = "";
  let dollarQuote: string | null = null;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      current += char;
      if (char === "'") {
        if (text[index + 1] === "'") {
          current += "'";
          index += 1;
        } else inString = false;
      }
      continue;
    }
    if (dollarQuote) {
      current += char;
      if (char === "$" && text.startsWith(dollarQuote, index)) {
        current += dollarQuote.slice(1);
        index += dollarQuote.length - 1;
        dollarQuote = null;
      }
      continue;
    }
    if (char === "'") {
      inString = true;
      current += char;
      continue;
    }
    if (char === "$") {
      const tag = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(index));
      if (tag) {
        dollarQuote = tag[0];
        current += tag[0];
        index += tag[0].length - 1;
        continue;
      }
    }
    if (char === ";") {
      statements.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) statements.push(current.trim());
  return statements.filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

type Catalog = {
  tables: number;
  checks: number;
  fks: number;
  indexes: number;
  triggers: number;
  functions: number;
  policies: number;
  forced: boolean;
};

const EMPTY: Catalog = { tables: 0, checks: 0, fks: 0, indexes: 0, triggers: 0, functions: 0, policies: 0, forced: false };

// O catálogo esperado AO FIM DE CADA ETAPA, na ordem do arquivo: 1 CREATE TABLE (que já traz os 3 CHECKs
// e o índice da PK), 4 índices, 4 FKs, a função, o trigger e o bloco `DO` da RLS (ENABLE+FORCE+policy).
const STEP_DELTAS: Array<Partial<Catalog>> = [
  { tables: 1, checks: 3, indexes: 1 },
  { indexes: 2 },
  { indexes: 3 },
  { indexes: 4 },
  { indexes: 5 },
  { fks: 1 },
  { fks: 2 },
  { fks: 3 },
  { fks: 4 },
  { functions: 1 },
  { triggers: 1 },
  { policies: 1, forced: true },
];

function expectedByStep(): Catalog[] {
  const accumulator: Catalog = { ...EMPTY };
  const steps: Catalog[] = [];
  for (const delta of STEP_DELTAS) {
    Object.assign(accumulator, delta);
    steps.push({ ...accumulator });
  }
  return steps;
}

const FULL: Catalog = expectedByStep()[expectedByStep().length - 1]!;

test("T-D8 (estático): a migração é atômica (BEGIN/COMMIT), aditiva e não se declara não-atômica", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "o arquivo abre transação explícita (§C4)");
  assert.match(sql, /^COMMIT;/m, "o arquivo fecha a transação");
  assert.ok(!sql.includes("-- NAO-ATOMICA"), "nenhuma sentença é CONCURRENTLY, logo o arquivo é atômico inteiro");
  // O objeto é a SENTENÇA não transacional, não a palavra (o comentário do arquivo diz, com todas as
  // letras, que nenhuma sentença é CONCURRENTLY). Mesmo padrão de scripts/migration-transaction-guard.mjs:177-194.
  assert.ok(
    !/^\s*(CREATE (UNIQUE )?INDEX|DROP INDEX|REINDEX|ALTER TABLE)\b[^\n]*\bCONCURRENTLY\b/im.test(sql),
    "sem DDL não transacional (CREATE/DROP/REINDEX INDEX ou DETACH PARTITION … CONCURRENTLY)",
  );
  assert.ok(!/\bDROP\b/i.test(sql), "aditiva: nenhum DROP");
  assert.ok(!/INSERT INTO permissions/i.test(sql), "nenhuma permissão nova (o bloco reusa release:process e impound:read)");
  const statements = bodyStatements();
  assert.equal(statements.length, STEP_DELTAS.length, "a tabela de etapas acompanha o arquivo");
  for (const statement of statements) {
    assert.match(statement, /^(CREATE|ALTER|DO)\b/i, `sentença fora do padrão aditivo: ${statement.slice(0, 60)}`);
  }
  assert.match(sql, /FORCE ROW LEVEL SECURITY/, "a RLS é forçada (M22 mira esta linha)");
  assert.match(sql, /CREATE TRIGGER "process_document_prints_block_mutation"/, "o gatilho append-only existe (M24)");
  assert.match(sql, /process_document_prints_role_pair_chk/, "o CHECK do par papel×id existe (M26)");
  assert.match(sql, /process_document_prints_tenant_id_process_id_printed_at_idx/, "o índice da paginação existe (M28)");
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-D8 (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar este drill.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  let admin: any;
  let db: any;
  let createdDatabase: string | undefined;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  async function catalog(): Promise<Catalog> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1) AS tables,
        (SELECT count(*)::int FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = $1 AND con.contype = 'c') AS checks,
        (SELECT count(*)::int FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = $1 AND con.contype = 'f') AS fks,
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1) AS indexes,
        (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = $1 AND NOT t.tgisinternal) AS triggers,
        (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'process_document_prints_block_mutation') AS functions,
        (SELECT count(*)::int FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = $1) AS policies,
        (SELECT coalesce(bool_and(c.relforcerowsecurity), false) FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = $1) AS forced`,
      TABLE,
    )) as Catalog[];
    return rows[0]!;
  }

  // A descida não está no arquivo (a migração é aditiva, como as do M08-01/07): o drill a constrói.
  function downStatements(): string[] {
    return [`DROP TABLE IF EXISTS "${TABLE}" CASCADE`, "DROP FUNCTION IF EXISTS process_document_prints_block_mutation()"];
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  test("T-D8 (a): migrate deploy real em base própria aplica a migração e monta tabela, CHECKs, FKs, índices, trigger, função e policy", async () => {
    const [{ createPrismaClient }] = await Promise.all([import("../src/database/pg-connection.js")]);
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_m0806_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    db = createPrismaClient(target.toString());

    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada pelo deploy");
    // B-LEG-M08-06b (decisoes-dono.md:1197): o deploy inteiro inclui a migração seguinte
    // (20261212190000_make_exit_document_party_optional), que acrescenta o 4º CHECK — "sem pessoa, sem papel e
    // sem dado pessoal". FULL, STEP_DELTAS e os itens (b)/(c) seguem com os 3 CHECKs deste arquivo.
    // B-LEG-M02-12a: o deploy inteiro também aplica 20261215120000_link_process_print_to_versioned_document,
    // que acrescenta o 5º FK (tenant_id, versioned_document_id) e o 5º índice nomeado a esta MESMA tabela.
    assert.deepEqual(
      await catalog(),
      { ...FULL, checks: 4, fks: FULL.fks + 1, indexes: FULL.indexes + 1 },
      "o deploy deixa o catálogo completo (3 CHECKs + o do 06b; +1 FK +1 índice da 12a)",
    );
    const fourth = (await db.$queryRawUnsafe(
      `SELECT con.conname, pg_get_constraintdef(con.oid) AS def FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1 AND con.contype = 'c'
          AND con.conname NOT IN ('process_document_prints_type_chk', 'process_document_prints_role_chk', 'process_document_prints_role_pair_chk')`,
      TABLE,
    )) as Array<{ conname: string; def: string }>;
    assert.deepEqual(
      fourth.map((row) => ({ conname: row.conname, def: row.def.replace(/\s+/g, " ").trim() })),
      [
        {
          conname: "process_document_prints_party_required_chk",
          def: "CHECK (((party_id IS NOT NULL) OR ((party_role IS NULL) AND (party_role_id IS NULL) AND (with_personal_data = false))))",
        },
      ],
      "o 4º CHECK pelo nome e pelo texto inteiro normalizado",
    );
  });

  test("T-D8 (b): cada etapa do corpo, aplicada em ordem, deixa EXATAMENTE o catálogo daquela etapa", async () => {
    assert.ok(db, "depende do (a)");
    await db.$transaction(downStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), EMPTY, "a descida devolve o banco ao estado anterior ao bloco");

    const statements = bodyStatements();
    const expected = expectedByStep();
    for (let step = 0; step < statements.length; step += 1) {
      await db.$executeRawUnsafe(statements[step]!);
      assert.deepEqual(await catalog(), expected[step], `catálogo após a etapa ${step + 1}: ${statements[step]!.slice(0, 60)}`);
    }
  });

  test("T-D8 (c): todo prefixo quebrado é atômico — nenhuma etapa deixa resíduo", async () => {
    assert.ok(db, "depende do (a)");
    await db.$transaction(downStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    const statements = bodyStatements();
    assert.ok(statements.length >= 12, "a migração tem uma sequência material de DDL");
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      const broken = [...statements.slice(0, prefix), `SELECT * FROM m0806_prefix_failure_${prefix}`];
      await assert.rejects(
        db.$transaction(broken.map((sql: string) => db.$executeRawUnsafe(sql))),
        () => true,
        `o prefixo ${prefix} devia falhar`,
      );
      assert.deepEqual(await catalog(), EMPTY, `prefixo ${prefix} não deixa resíduo (BEGIN/COMMIT do arquivo)`);
    }
    // Controle: o corpo inteiro, sem a sentença quebrada, aplica de uma vez.
    await db.$transaction(statements.map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), FULL, "o corpo inteiro reconstrói o catálogo");
  });
}
