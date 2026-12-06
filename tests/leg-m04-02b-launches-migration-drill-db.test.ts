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

// B-LEG-M04-02b (T-B15) — drill da migração de lançamentos em BASE PRÓPRIA. Moldes:
// tests/leg-m04-02a-permission-keys-migration-drill-db.test.ts (deriva `<base>_drill_<aleatório>`, roda
// `prisma migrate deploy` REAL num processo filho, aplica o corpo e o rollback do RODAPÉ do próprio
// arquivo, derruba a base no teardown) e tests/ass-04-statements-migration-drill-db.test.ts (atomicidade
// por prefixo + RLS sob papel NOSUPERUSER sem BYPASSRLS). O que se prova: as linhas antigas continuam
// válidas com as 5 colunas nulas; o índice único da chave existe PELO NOME e pelo indexdef inteiro;
// o gatilho só-inserção barra UPDATE e DELETE; o RLS é ENABLE + FORCE e isola organizações; todo
// prefixo quebrado é atômico; a descida do runbook devolve o estado anterior e o re-apply converge.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261205150000_m04_02b_financial_title_launches";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABLE = "financial_title_launches";
const NEW_COLUMNS = ["launch_id", "installment_number", "installment_total", "origin_category_id", "document_type_id"] as const;
const KEY_INDEX = "financial_title_launches_actor_action_key";

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

/**
 * Divide o SQL em sentenças respeitando strings dollar-quoted (`$$ … $$`, `$tag$ … $tag$`) e aspas
 * simples. O divisor ingênuo `split(/;\s*\n/)` CORTA o corpo plpgsql do gatilho só-inserção no meio
 * (o `;` de `RAISE EXCEPTION …;` e o de `END;`), e o drill reaplicaria fragmentos — `42601
 * unterminated dollar-quoted string`. A migração segue o molde do repositório
 * (`20261203123000_add_external_owner_lookup`, função em várias linhas); quem se adapta é o leitor.
 */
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

test("T-B15 (estático): a migração é atômica, aditiva e traz RLS ENABLE+FORCE, o índice único da chave e o gatilho só-inserção", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  assert.ok(sql.includes(`CREATE UNIQUE INDEX "${KEY_INDEX}"`), "o índice único da chave é nomeado");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" ENABLE ROW LEVEL SECURITY`), "RLS ligado");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" FORCE ROW LEVEL SECURITY`), "RLS FORÇADO (vale também para o dono da tabela)");
  assert.ok(sql.includes(`BEFORE UPDATE OR DELETE ON "${TABLE}"`), "gatilho só-inserção");
  assert.ok(sql.includes("financial_titles_installment_chk"), "o CHECK dos três vínculos de parcela");

  // Aditiva: nenhuma sentença executável DROPa, apaga ou reescreve dado anterior ao bloco.
  const statements = ["BEGIN", ...bodyStatements(), "COMMIT"];
  assert.ok(statements.length >= 10, "a migração tem uma sequência material de DDL");
  // Whitelist de formas aditivas. Não se procura a palavra solta DROP/UPDATE no texto: `ON UPDATE
  // CASCADE` e o `BEFORE UPDATE OR DELETE` do gatilho são parte da estrutura ADITIVA.
  const ADDITIVE =
    /^(BEGIN|COMMIT|CREATE TABLE|CREATE UNIQUE INDEX|CREATE INDEX|CREATE OR REPLACE FUNCTION|CREATE TRIGGER|CREATE POLICY|ALTER TABLE "[a-z_]+" ADD (CONSTRAINT|COLUMN)|ALTER TABLE "[a-z_]+" (ENABLE|FORCE) ROW LEVEL SECURITY)\b/i;
  for (const statement of statements) {
    assert.match(statement, ADDITIVE, `sentença fora das formas aditivas: ${statement.slice(0, 70)}`);
  }
  assert.ok(rollbackStatements().length >= 10, "o runbook de descida está escrito");
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-B15 (drill em base própria) exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.LOG_LEVEL = "silent";
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;
  let targetUrl: string;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  /** O estado observável da fatia: tabela, RLS forçado, política, índice único da chave e as 5 colunas. */
  async function catalog(): Promise<{ table: number; forced: number; policies: number; keyIndex: number; columns: number }> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1) AS table,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = $1 AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = $1) AS policies,
        (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2) AS "keyIndex",
        (SELECT count(*)::int FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'financial_titles'
            AND column_name = ANY($3::text[])) AS columns`,
      TABLE,
      KEY_INDEX,
      [...NEW_COLUMNS],
    )) as Array<{ table: number; forced: number; policies: number; keyIndex: number; columns: number }>;
    return rows[0]!;
  }

  const FULL = { table: 1, forced: 1, policies: 1, keyIndex: 1, columns: 5 };
  const EMPTY = { table: 0, forced: 0, policies: 0, keyIndex: 0, columns: 0 };

  async function insertTenant(tag: string): Promise<string> {
    const slug = `m0402b-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  /** Título ANTERIOR ao bloco: nenhuma coluna nova, os 5 campos nascem nulos e o CHECK aceita. */
  async function insertLegacyTitle(tenantId: string): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO financial_titles
         (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date,
          paid_amount, status, competencia)
       VALUES ($1::uuid, 'receivable', 'customer', 'Cliente do drill', 100, 'BRL', now(), now(),
               0, 'open', '2027-01') RETURNING id`,
      tenantId,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  /** Parcela válida ligada a um lançamento (os três vínculos juntos, como o CHECK exige). */
  async function insertInstallment(tenantId: string, launchId: string, number: number, total: number): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO financial_titles
         (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date,
          paid_amount, status, competencia, launch_id, installment_number, installment_total)
       VALUES ($1::uuid, 'receivable', 'customer', 'Parcela do drill', 10, 'BRL', now(), now(),
               0, 'open', '2027-01', $2::uuid, $3, $4) RETURNING id`,
      tenantId,
      launchId,
      number,
      total,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function insertLaunch(tenantId: string, clientActionId: string, createdBy: string): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO financial_title_launches
         (tenant_id, direction, installments_count, total_amount, currency, client_action_id, request_fingerprint, created_by)
       VALUES ($1::uuid, 'receivable', 3, 1000.00, 'BRL', $2, $3, $4::uuid) RETURNING id`,
      tenantId,
      clientActionId,
      randomUUID().replace(/-/g, "").padEnd(64, "0").slice(0, 64),
      createdBy,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  /**
   * Limpeza entre os casos do drill: a tabela é SÓ-INSERÇÃO (é o que o caso (b) prova), então apagar
   * linha exige desligar o gatilho — privilégio de superusuário, usado apenas aqui, na base
   * descartável do drill, e religado em seguida.
   */
  async function clearLaunchedRows(): Promise<void> {
    await db.$executeRawUnsafe(`DELETE FROM financial_titles WHERE launch_id IS NOT NULL`);
    await db.$executeRawUnsafe(`ALTER TABLE "${TABLE}" DISABLE TRIGGER "${TABLE}_block_mutation"`);
    try {
      await db.$executeRawUnsafe(`DELETE FROM "${TABLE}"`);
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE "${TABLE}" ENABLE TRIGGER "${TABLE}_block_mutation"`);
    }
  }
  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-B15 (a): deploy real em base própria — catálogo completo e as linhas antigas seguem válidas com as colunas nulas", async () => {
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
    assert.deepEqual(await catalog(), FULL, "tabela, RLS forçado, política, índice único e as 5 colunas");

    // O índice único se confere pelo NOME e pelo TEXTO INTEIRO normalizado (nunca por regex solta).
    const indexRows = (await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2`,
      TABLE,
      KEY_INDEX,
    )) as Array<{ indexdef: string }>;
    assert.equal(indexRows.length, 1, "um índice com este nome");
    assert.equal(
      indexRows[0]!.indexdef.replace(/\s+/g, " ").trim(),
      `CREATE UNIQUE INDEX financial_title_launches_actor_action_key ON public.financial_title_launches USING btree (tenant_id, created_by, client_action_id)`,
      "a chave é organização + ator + client_action_id",
    );

    // Linhas ANTERIORES ao bloco continuam válidas: os 5 campos novos nascem nulos e o CHECK dos três
    // vínculos aceita "todos nulos".
    const tenantId = await insertTenant("antigo");
    const legacyTitleId = await insertLegacyTitle(tenantId);
    const legacy = (await db.$queryRawUnsafe(
      `SELECT launch_id, installment_number, installment_total, origin_category_id, document_type_id
         FROM financial_titles WHERE id = $1::uuid`,
      legacyTitleId,
    )) as Array<Record<string, unknown>>;
    assert.deepEqual(legacy, [
      { launch_id: null, installment_number: null, installment_total: null, origin_category_id: null, document_type_id: null },
    ]);
  });

  test("T-B15 (b): gatilho só-inserção barra UPDATE e DELETE; o CHECK e o UNIQUE da parcela valem no banco", async () => {
    assert.ok(db, "depende do (a)");
    const tenantId = await insertTenant("gatilho");
    const actorId = randomUUID();
    const clientActionId = `drill-${randomUUID()}`;
    const launchId = await insertLaunch(tenantId, clientActionId, actorId);

    await assert.rejects(
      db.$executeRawUnsafe(`UPDATE financial_title_launches SET total_amount = 1 WHERE id = $1::uuid`, launchId),
      (error: unknown) => /append-only/.test(String(error)),
      "UPDATE barrado pelo gatilho",
    );
    await assert.rejects(
      db.$executeRawUnsafe(`DELETE FROM financial_title_launches WHERE id = $1::uuid`, launchId),
      (error: unknown) => /append-only/.test(String(error)),
      "DELETE barrado pelo gatilho",
    );
    const stillThere = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM financial_title_launches WHERE id = $1::uuid`,
      launchId,
    )) as Array<{ n: number }>;
    assert.equal(stillThere[0]!.n, 1, "a linha do lançamento permanece intacta");

    // UNIQUE da chave: a mesma (tenant, ator, client_action_id) não entra duas vezes.
    await assert.rejects(
      insertLaunch(tenantId, clientActionId, actorId),
      (error: unknown) => String(error).includes("financial_title_launches_actor_action_key"),
      "a chave contra duplicidade é única no banco",
    );
    // A MESMA chave em outra organização não colide (o escopo é organização + ator).
    const otherTenant = await insertTenant("outra");
    await insertLaunch(otherTenant, clientActionId, actorId);

    // UNIQUE (tenant_id, launch_id, installment_number) e o CHECK dos três vínculos.
    await insertInstallment(tenantId, launchId, 1, 3);
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO financial_titles (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount, status, competencia, launch_id, installment_number, installment_total)
         VALUES ($1::uuid, 'receivable', 'customer', 'Duplicada', 10, 'BRL', now(), now(), 0, 'open', '2027-01', $2::uuid, 1, 3)`,
        tenantId,
        launchId,
      ),
      (error: unknown) => String(error).includes("financial_titles_tenant_launch_installment_key"),
      "número de parcela repetido no mesmo lançamento",
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO financial_titles (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount, status, competencia, launch_id, installment_number, installment_total)
         VALUES ($1::uuid, 'receivable', 'customer', 'Fora da grade', 10, 'BRL', now(), now(), 0, 'open', '2027-01', $2::uuid, 4, 3)`,
        tenantId,
        launchId,
      ),
      (error: unknown) => String(error).includes("financial_titles_installment_chk"),
      "parcela 4/3 recusada pelo CHECK",
    );
    await assert.rejects(
      db.$executeRawUnsafe(
        `INSERT INTO financial_titles (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date, paid_amount, status, competencia, installment_number, installment_total)
         VALUES ($1::uuid, 'receivable', 'customer', 'Sem lançamento', 10, 'BRL', now(), now(), 0, 'open', '2027-01', 1, 3)`,
        tenantId,
      ),
      (error: unknown) => String(error).includes("financial_titles_installment_chk"),
      "parcela sem lançamento recusada pelo CHECK",
    );
  });

  test("T-B15 (c): RLS FORÇADO — papel NOSUPERUSER sem BYPASSRLS não lê sem GUC e não cruza organização", async () => {
    assert.ok(db, "depende do (a)");
    const tenantA = await insertTenant("rls-a");
    const tenantB = await insertTenant("rls-b");
    const actorId = randomUUID();
    await insertLaunch(tenantA, `rls-a-${randomUUID()}`, actorId);
    await insertLaunch(tenantB, `rls-b-${randomUUID()}`, actorId);

    const role = await createEphemeralRole(db, targetUrl);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o papel de runtime não é superusuário nem ignora RLS");

      const unseen = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM financial_title_launches`)) as Array<{ n: number }>;
      assert.equal(unseen[0]!.n, 0, "sem GUC, zero linhas");
      await assert.rejects(
        role.client.$executeRawUnsafe(
          `INSERT INTO financial_title_launches (tenant_id, direction, installments_count, total_amount, currency, client_action_id, request_fingerprint, created_by)
           VALUES ($1::uuid, 'receivable', 1, 10.00, 'BRL', $2, $3, $4::uuid)`,
          tenantA,
          `sem-guc-${randomUUID()}`,
          "0".repeat(64),
          actorId,
        ),
        "sem GUC, a inserção é recusada (FORCE RLS vale para o dono da tabela)",
      );

      const { withTenantRls } = await import("../src/database/rls.js");
      const viaA = await withTenantRls(role.client, tenantA, async (tx: any) =>
        tx.$queryRawUnsafe(`SELECT tenant_id FROM financial_title_launches`),
      );
      assert.equal((viaA as Array<{ tenant_id: string }>).length, 1, "com o GUC de A, uma linha só");
      assert.deepEqual((viaA as Array<{ tenant_id: string }>).map((row) => row.tenant_id), [tenantA], "o GUC de A nunca vê a linha de B");

      // Escrever linha de B sob o GUC de A é recusado pelo WITH CHECK.
      await assert.rejects(
        withTenantRls(role.client, tenantA, (tx: any) =>
          tx.$executeRawUnsafe(
            `INSERT INTO financial_title_launches (tenant_id, direction, installments_count, total_amount, currency, client_action_id, request_fingerprint, created_by)
             VALUES ($1::uuid, 'receivable', 1, 10.00, 'BRL', $2, $3, $4::uuid)`,
            tenantB,
            `cruzado-${randomUUID()}`,
            "0".repeat(64),
            actorId,
          ),
        ),
        "com o GUC de A, inserir linha de B é recusado",
      );
    } finally {
      await role.drop();
    }
  });

  test("T-B15 (d): a descida do runbook devolve o estado anterior e o re-apply converge", async () => {
    assert.ok(db, "depende do (a)");
    await clearLaunchedRows();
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

  test("T-B15 (e): todo prefixo quebrado é atômico — nenhuma sentença fica aplicada pela metade", async () => {
    assert.ok(db, "depende do (a)");
    await clearLaunchedRows();
    await db.$transaction(rollbackStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    const statements = bodyStatements();
    assert.ok(statements.length >= 8, "a migração tem uma sequência material de DDL");
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM m04_02b_prefix_failure_${k}`];
      await assert.rejects(db.$transaction(broken.map((sql: string) => db.$executeRawUnsafe(sql))), `prefixo k=${k} tem de falhar`);
      assert.deepEqual(await catalog(), EMPTY, `prefixo k=${k} não deixa resíduo`);
    }
    await db.$transaction(statements.map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), FULL, "o corpo inteiro reaplica depois do drill de prefixo");
  });
}