import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M04-02c (T-C7) — drill da migração do histórico em BASE PRÓPRIA. Moldes:
// tests/leg-m04-02b-launches-migration-drill-db.test.ts (deriva `<base>_drill_<aleatório>`, roda
// `prisma migrate deploy` REAL num processo filho, aplica o corpo e o rollback do RODAPÉ do próprio
// arquivo, derruba a base no teardown) e tests/ass-04-statements-migration-drill-db.test.ts
// (atomicidade por prefixo + RLS sob papel NOSUPERUSER sem BYPASSRLS). O que se prova: RLS ENABLE +
// FORCE isola organizações; o gatilho só-inserção barra UPDATE e DELETE (A21); a FK composta
// (tenant_id, title_id) recusa título de outra organização; todo prefixo quebrado é atômico; a
// descida do runbook devolve o estado anterior e o re-apply converge.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261207191500_m04_02c_financial_title_changes";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABLE = "financial_title_changes";
const LIST_INDEX = "financial_title_changes_tenant_id_title_id_occurred_at_idx";
const KEY_INDEX = "financial_title_changes_tenant_id_id_key";

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

/** Divide o SQL em sentenças respeitando dollar-quoting e aspas simples (mesmo leitor do drill da 02b). */
function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: string | undefined;
  let index = 0;
  while (index < sql.length) {
    const char = sql[index]!;
    if (quote === undefined) {
      if (char === "'") {
        quote = "'";
        current += char;
        index += 1;
        continue;
      }
      const dollar = DOLLAR_TAG.exec(sql.slice(index));
      if (dollar) {
        quote = dollar[0];
        current += dollar[0];
        index += dollar[0].length;
        continue;
      }
      if (char === ";") {
        statements.push(current);
        current = "";
        index += 1;
        continue;
      }
      current += char;
      index += 1;
      continue;
    }
    if (quote === "'") {
      if (char === "'" && sql[index + 1] === "'") {
        current += "''";
        index += 2;
        continue;
      }
      if (char === "'") quote = undefined;
      current += char;
      index += 1;
      continue;
    }
    if (sql.startsWith(quote, index)) {
      current += quote;
      index += quote.length;
      quote = undefined;
      continue;
    }
    current += char;
    index += 1;
  }
  if (current.trim()) statements.push(current);
  return statements.map((statement) => statement.trim()).filter(Boolean);
}

function bodyStatements(): string[] {
  const executable = migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  return splitStatements(executable).filter((statement) => !/^(BEGIN|COMMIT)$/i.test(statement));
}

/** O runbook de descida mora no rodapé `-- ROLLBACK`, uma sentença por linha comentada. */
function rollbackStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => /^-- ROLLBACK/.test(line));
  assert.ok(start >= 0, "a migração traz o runbook `-- ROLLBACK`");
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("--")) break;
    if (/^--\s*(DROP|ALTER)/.test(line)) body.push(line.replace(/^--\s?/, "").replace(/;\s*$/, "").trim());
  }
  return body.filter(Boolean);
}

test("T-C7 (estático): a migração é atômica, aditiva e traz RLS ENABLE+FORCE, os índices nomeados e o gatilho só-inserção", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  assert.ok(sql.includes(`CREATE UNIQUE INDEX "${KEY_INDEX}"`), "a chave (tenant_id, id) é nomeada");
  assert.ok(sql.includes(`CREATE INDEX "${LIST_INDEX}"`), "o índice da leitura (tenant_id, title_id, occurred_at) é nomeado");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" ENABLE ROW LEVEL SECURITY`), "RLS ligado");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" FORCE ROW LEVEL SECURITY`), "RLS FORÇADO (vale também para o dono da tabela)");
  assert.ok(sql.includes(`BEFORE UPDATE OR DELETE ON "${TABLE}"`), "gatilho só-inserção");
  assert.ok(sql.includes("financial_title_changes_kind_chk"), "o CHECK da lista fechada de kind");
  assert.ok(sql.includes("financial_title_changes_tenant_id_title_id_fkey"), "a FK composta para o título");

  const statements = ["BEGIN", ...bodyStatements(), "COMMIT"];
  assert.ok(statements.length >= 8, "a migração tem uma sequência material de DDL");
  const ADDITIVE =
    /^(BEGIN|COMMIT|CREATE TABLE|CREATE UNIQUE INDEX|CREATE INDEX|CREATE OR REPLACE FUNCTION|CREATE TRIGGER|CREATE POLICY|ALTER TABLE "[a-z_]+" ADD CONSTRAINT|ALTER TABLE "[a-z_]+" (ENABLE|FORCE) ROW LEVEL SECURITY)\b/i;
  for (const statement of statements) {
    assert.match(statement, ADDITIVE, `sentença fora das formas aditivas: ${statement.slice(0, 70)}`);
  }
  assert.ok(rollbackStatements().length >= 2, "o runbook de descida está escrito");
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-C7 (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;
  let targetUrl: string;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  /** O estado observável da fatia: tabela, RLS forçado, política, os dois índices nomeados. */
  async function catalog(): Promise<{ table: number; forced: number; policies: number; keyIndex: number; listIndex: number }> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1) AS table,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1 AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = $1) AS policies,
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2) AS "keyIndex",
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $3) AS "listIndex"`,
      TABLE,
      KEY_INDEX,
      LIST_INDEX,
    )) as Array<{ table: number; forced: number; policies: number; keyIndex: number; listIndex: number }>;
    return rows[0]!;
  }

  const FULL = { table: 1, forced: 1, policies: 1, keyIndex: 1, listIndex: 1 };
  const EMPTY = { table: 0, forced: 0, policies: 0, keyIndex: 0, listIndex: 0 };

  async function insertTenant(tag: string): Promise<string> {
    const slug = `m0402c-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function insertTitle(tenantId: string, partyName: string): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO financial_titles
         (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date,
          paid_amount, status, competencia)
       VALUES ($1::uuid, 'receivable', 'customer', $2, 100, 'BRL', now(), now(), 0, 'open', '2027-01') RETURNING id`,
      tenantId,
      partyName,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function insertChange(tenantId: string, titleId: string, kind = "updated"): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO financial_title_changes (tenant_id, title_id, kind, changes, actor_user_id)
       VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, NULL) RETURNING id`,
      tenantId,
      titleId,
      kind,
      JSON.stringify({ amount: { from: 1, to: 2 } }),
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-C7 (a): deploy real em base própria — catálogo completo e a linha de histórico casa com o título", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    createdDatabase = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    targetUrl = target.toString();
    execFileSync(process.execPath, [prismaCli(), "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: targetUrl },
      stdio: "pipe",
    });
    db = createPrismaClient(targetUrl);

    const applied = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied[0]?.n, 1, "a migração foi aplicada pelo deploy");
    assert.deepEqual(await catalog(), FULL, "tabela, RLS forçado, política e os dois índices");

    // O índice da leitura se confere pelo NOME e pelo TEXTO INTEIRO normalizado (nunca por regex solta).
    const indexRows = (await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2`,
      TABLE,
      LIST_INDEX,
    )) as Array<{ indexdef: string }>;
    assert.equal(indexRows.length, 1, "um índice com este nome");
    assert.equal(
      indexRows[0]!.indexdef.replace(/\s+/g, " ").trim(),
      `CREATE INDEX financial_title_changes_tenant_id_title_id_occurred_at_idx ON public.financial_title_changes USING btree (tenant_id, title_id, occurred_at)`,
      "a leitura do histórico é (organização, título, instante)",
    );

    const tenantId = await insertTenant("basico");
    const titleId = await insertTitle(tenantId, "Cliente do drill");
    const changeId = await insertChange(tenantId, titleId, "launched");
    const rows = (await db.$queryRawUnsafe(
      `SELECT kind, occurred_at IS NOT NULL AS stamped FROM financial_title_changes WHERE id = $1::uuid`,
      changeId,
    )) as Array<{ kind: string; stamped: boolean }>;
    assert.deepEqual(rows, [{ kind: "launched", stamped: true }]);
  });

  test("T-C7 (b): gatilho só-inserção barra UPDATE e DELETE; o CHECK do kind e a FK composta valem no banco", async () => {
    assert.ok(db, "depende do (a)");
    const tenantA = await insertTenant("gatilho-a");
    const tenantB = await insertTenant("gatilho-b");
    const titleA = await insertTitle(tenantA, "Cliente A");
    const changeId = await insertChange(tenantA, titleA);

    await assert.rejects(
      db.$executeRawUnsafe(`UPDATE financial_title_changes SET kind = 'deleted' WHERE id = $1::uuid`, changeId),
      (error: unknown) => /append-only/.test(String(error)),
      "UPDATE barrado pelo gatilho",
    );
    await assert.rejects(
      db.$executeRawUnsafe(`DELETE FROM financial_title_changes WHERE id = $1::uuid`, changeId),
      (error: unknown) => /append-only/.test(String(error)),
      "DELETE barrado pelo gatilho",
    );
    const stillThere = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM financial_title_changes WHERE id = $1::uuid`,
      changeId,
    )) as Array<{ n: number }>;
    assert.equal(stillThere[0]!.n, 1, "a linha de histórico permanece intacta");

    // CHECK da lista fechada de kind.
    await assert.rejects(
      insertChange(tenantA, titleA, "bogus"),
      (error: unknown) => String(error).includes("financial_title_changes_kind_chk"),
      "kind fora da lista fechada é recusado",
    );

    // FK composta: title_id de OUTRA organização (existe em financial_titles, mas não no par
    // (tenant A, título de B)) é recusado — o histórico nunca cruza organização.
    const titleB = await insertTitle(tenantB, "Cliente B");
    await assert.rejects(
      insertChange(tenantA, titleB),
      (error: unknown) => String(error).includes("financial_title_changes_tenant_id_title_id_fkey"),
      "título de outra organização é recusado pela FK composta",
    );
    // Título inexistente também é recusado.
    await assert.rejects(
      insertChange(tenantA, randomUUID()),
      (error: unknown) => String(error).includes("financial_title_changes_tenant_id_title_id_fkey"),
      "título inexistente é recusado pela FK composta",
    );
    // A FK do título impede apagar um título com histórico (RESTRICT).
    await assert.rejects(
      db.$executeRawUnsafe(`DELETE FROM financial_titles WHERE id = $1::uuid`, titleA),
      (error: unknown) => String(error).includes("financial_title_changes_tenant_id_title_id_fkey"),
      "título com histórico não se apaga por baixo dele",
    );
  });

  test("T-C7 (c): RLS FORÇADO — papel NOSUPERUSER sem BYPASSRLS não lê sem GUC e não cruza organização", async () => {
    assert.ok(db, "depende do (a)");
    const tenantA = await insertTenant("rls-a");
    const tenantB = await insertTenant("rls-b");
    const titleA = await insertTitle(tenantA, "Cliente RLS A");
    const titleB = await insertTitle(tenantB, "Cliente RLS B");
    await insertChange(tenantA, titleA);
    await insertChange(tenantB, titleB);

    const role = await createEphemeralRole(db, targetUrl);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o papel de runtime não é superusuário nem ignora RLS");

      const unseen = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM financial_title_changes`)) as Array<{ n: number }>;
      assert.equal(unseen[0]!.n, 0, "sem GUC, zero linhas");
      await assert.rejects(
        role.client.$executeRawUnsafe(
          `INSERT INTO financial_title_changes (tenant_id, title_id, kind, changes)
           VALUES ($1::uuid, $2::uuid, 'updated', $3::jsonb)`,
          tenantA,
          titleA,
          JSON.stringify({ amount: { from: 1, to: 2 } }),
        ),
        "sem GUC, a inserção é recusada (FORCE RLS vale para o dono da tabela)",
      );

      const { withTenantRls } = await import("../src/database/rls.js");
      const viaA = await withTenantRls(role.client, tenantA, async (tx: any) =>
        tx.$queryRawUnsafe(`SELECT tenant_id FROM financial_title_changes`),
      );
      assert.equal((viaA as Array<{ tenant_id: string }>).length, 1, "com o GUC de A, uma linha só");
      assert.deepEqual((viaA as Array<{ tenant_id: string }>).map((row) => row.tenant_id), [tenantA], "o GUC de A nunca vê a linha de B");

      await assert.rejects(
        withTenantRls(role.client, tenantA, (tx: any) =>
          tx.$executeRawUnsafe(
            `INSERT INTO financial_title_changes (tenant_id, title_id, kind, changes)
             VALUES ($1::uuid, $2::uuid, 'updated', $3::jsonb)`,
            tenantB,
            titleB,
            JSON.stringify({ amount: { from: 1, to: 2 } }),
          ),
        ),
        "com o GUC de A, inserir linha de B é recusado",
      );
    } finally {
      await role.drop();
    }
  });

  test("T-C7 (d): a descida do runbook devolve o estado anterior e o re-apply converge", async () => {
    assert.ok(db, "depende do (a)");
    const down = rollbackStatements();
    await db.$transaction(down.map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), EMPTY, "a descida tira tudo o que a fatia criou");
    const sentinel = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'financial_titles' AND c.relkind = 'r'`,
    )) as Array<{ n: number }>;
    assert.equal(sentinel[0]!.n, 1, "a tabela anterior ao bloco permanece");
    await db.$transaction(bodyStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), FULL, "o re-apply converge");
  });

  test("T-C7 (e): todo prefixo quebrado é atômico — nenhuma sentença fica aplicada pela metade", async () => {
    assert.ok(db, "depende do (a)");
    await db.$transaction(rollbackStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    const statements = bodyStatements();
    assert.ok(statements.length >= 6, "a migração tem uma sequência material de DDL");
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM m04_02c_prefix_failure_${k}`];
      await assert.rejects(db.$transaction(broken.map((sql: string) => db.$executeRawUnsafe(sql))), `prefixo k=${k} tem de falhar`);
      assert.deepEqual(await catalog(), EMPTY, `prefixo k=${k} não deixa resíduo`);
    }
    await db.$transaction(statements.map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), FULL, "o corpo inteiro reaplica depois do drill de prefixo");
  });
}