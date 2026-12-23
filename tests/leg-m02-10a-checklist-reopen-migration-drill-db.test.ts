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

// B-LEG-M02-10a (Emenda mecânica M2-0712) — drill da migração `20261208011500_add_checklist_reopen_actions`
// em BASE PRÓPRIA. Moldes: tests/leg-m04-02b-launches-migration-drill-db.test.ts (a migração do recibo de
// lançamento de título, de onde esta copia a forma: deriva `<base>_drill_<aleatório>`, roda `prisma migrate
// deploy` REAL num processo filho, aplica o corpo e o rollback do RODAPÉ do próprio arquivo e derruba a base
// no teardown) e tests/ass-04-statements-migration-drill-db.test.ts (atomicidade por prefixo + RLS sob papel
// NOSUPERUSER sem BYPASSRLS).
//
// O que se prova: o deploy real cria a tabela com RLS ENABLE+FORCE e policy; o índice único da chave e as
// constraints existem PELO NOME e pelo TEXTO INTEIRO normalizado; o gatilho só-inserção barra UPDATE e
// DELETE; os três CHECKs e as FKs compostas tenant-first valem no banco (inclusive o cruzamento de
// organização); o papel de runtime não lê sem GUC e não cruza organização; todo prefixo quebrado é atômico;
// e a descida do runbook devolve o estado anterior, com o re-apply convergindo.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261208011500_add_checklist_reopen_actions";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const TABLE = "checklist_reopen_actions";
const KEY_INDEX = "checklist_reopen_actions_actor_action_key";
const TRIGGER = "checklist_reopen_actions_block_mutation";
/** A migração anterior à do bloco na `main` de 08/12/2026 — o carimbo do bloco tem de vir depois dela. */
const MIGRACAO_ANTERIOR = "20261207191500_m04_02c_financial_title_changes";
const COLUMN_COUNT = 8;

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

/**
 * Divide o SQL em sentenças respeitando strings dollar-quoted (`$$ … $$`, `$tag$ … $tag$`) e aspas simples.
 * O divisor ingênuo `split(/;\s*\n/)` CORTA o corpo plpgsql do gatilho só-inserção no meio (o `;` de
 * `RAISE EXCEPTION …;` e o de `END;`), e o drill reaplicaria fragmentos — `42601 unterminated dollar-quoted
 * string`. A migração segue o molde do repositório; quem se adapta é o leitor.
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

test("drill (estático): a migração é atômica, aditiva e traz RLS ENABLE+FORCE, o índice único da chave, os CHECKs e o gatilho só-inserção", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  assert.match(MIGRATION_NAME, /^\d{14}_add_checklist_reopen_actions$/, "carimbo UTC de 14 dígitos + nome do bloco");
  assert.ok(MIGRATION_NAME.slice(0, 14) > MIGRACAO_ANTERIOR.slice(0, 14), `o carimbo vem depois de ${MIGRACAO_ANTERIOR}`);
  assert.ok(sql.includes(`CREATE UNIQUE INDEX "${KEY_INDEX}"`), "o índice único da chave é nomeado");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" ENABLE ROW LEVEL SECURITY`), "RLS ligado");
  assert.ok(sql.includes(`ALTER TABLE "${TABLE}" FORCE ROW LEVEL SECURITY`), "RLS FORÇADO (vale também para o dono da tabela)");
  assert.ok(sql.includes(`BEFORE UPDATE OR DELETE ON "${TABLE}"`), "gatilho só-inserção");
  assert.ok(sql.includes(`CREATE TRIGGER "${TRIGGER}"`), "o gatilho é nomeado");
  assert.ok(sql.includes("checklist_reopen_actions_action_chk"), "o CHECK do comprimento da chave do cliente");
  assert.ok(sql.includes("checklist_reopen_actions_fingerprint_chk"), "o CHECK da forma do fingerprint");
  assert.ok(sql.includes("checklist_reopen_actions_distinct_runs_chk"), "o CHECK que separa as duas pontas");
  assert.ok(sql.includes(`REFERENCES "checklist_runs"("tenant_id", "id")`), "FK composta tenant-first para as vistorias");

  // Aditiva: nenhuma sentença executável DROPa, apaga ou reescreve dado anterior ao bloco.
  const statements = ["BEGIN", ...bodyStatements(), "COMMIT"];
  assert.ok(statements.length >= 10, "a migração tem uma sequência material de DDL");
  // Whitelist de formas aditivas. Não se procura a palavra solta DROP/UPDATE no texto: `ON UPDATE CASCADE` e
  // o `BEFORE UPDATE OR DELETE` do gatilho são parte da estrutura ADITIVA.
  const ADDITIVE =
    /^(BEGIN|COMMIT|CREATE TABLE|CREATE UNIQUE INDEX|CREATE INDEX|CREATE OR REPLACE FUNCTION|CREATE TRIGGER|CREATE POLICY|ALTER TABLE "[a-z_]+" ADD (CONSTRAINT|COLUMN)|ALTER TABLE "[a-z_]+" (ENABLE|FORCE) ROW LEVEL SECURITY)\b/i;
  for (const statement of statements) {
    assert.match(statement, ADDITIVE, `sentença fora das formas aditivas: ${statement.slice(0, 70)}`);
  }
  assert.ok(rollbackStatements().length >= 6, "o runbook de descida está escrito");
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("drill do recibo de reabertura em base própria exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  let createdDatabase: string | undefined;
  let admin: any;
  let db: any;
  let targetUrl: string;

  const prismaCli = (): string => createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");

  /** O estado observável da fatia: tabela, RLS forçado, política, índice único da chave e as 8 colunas. */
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
          WHERE table_schema = 'public' AND table_name = $1) AS columns`,
      TABLE,
      KEY_INDEX,
    )) as Array<{ table: number; forced: number; policies: number; keyIndex: number; columns: number }>;
    return rows[0]!;
  }

  const FULL = { table: 1, forced: 1, policies: 1, keyIndex: 1, columns: COLUMN_COUNT };
  const EMPTY = { table: 0, forced: 0, policies: 0, keyIndex: 0, columns: 0 };

  async function insertTenant(tag: string): Promise<string> {
    const slug = `m0210a-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  /** Modelo de vistoria mínimo: a FK composta do recibo aponta `checklist_runs`, que exige um modelo. */
  async function insertTemplate(tenantId: string): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO checklist_templates (tenant_id, name, type, schema, status, version)
       VALUES ($1::uuid, 'Modelo do drill', 'custom', '{}'::jsonb, 'published', 1) RETURNING id`,
      tenantId,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function insertRun(tenantId: string, templateId: string, status: string): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO checklist_runs (tenant_id, template_id, template_version, status)
       VALUES ($1::uuid, $2::uuid, 1, $3) RETURNING id`,
      tenantId,
      templateId,
      status,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function insertReceipt(
    tenantId: string,
    actorId: string,
    clientActionId: string,
    sourceRunId: string,
    successorRunId: string,
    fingerprint: string = "0".repeat(64),
  ): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO checklist_reopen_actions
         (tenant_id, actor_id, client_action_id, source_run_id, successor_run_id, fingerprint)
       VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6) RETURNING id`,
      tenantId,
      actorId,
      clientActionId,
      sourceRunId,
      successorRunId,
      fingerprint,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  /** Um par de vistorias (anterior + sucessora) no mesmo tenant, pronto para receber um recibo. */
  async function insertRunPair(tenantId: string, templateId: string): Promise<{ source: string; successor: string }> {
    const source = await insertRun(tenantId, templateId, "completed");
    const successor = await insertRun(tenantId, templateId, "in_progress");
    await db.$executeRawUnsafe(
      `UPDATE checklist_runs SET reopened_from_run_id = $2::uuid, reopen_reason = 'Drill da migração' WHERE id = $1::uuid`,
      successor,
      source,
    );
    return { source, successor };
  }

  after(async () => {
    await db?.$disconnect();
    if (admin && createdDatabase) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("drill (a): deploy real em base própria — catálogo completo, carimbo aplicado depois do anterior e o índice conferido pelo texto inteiro", async () => {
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
    assert.deepEqual(await catalog(), FULL, "tabela, RLS forçado, política, índice único e as 8 colunas");

    // O carimbo do bloco vem DEPOIS do maior carimbo da main no dia do dev (medido, não presumido).
    const ordem = (await db.$queryRawUnsafe(
      `SELECT migration_name FROM _prisma_migrations WHERE migration_name IN ($1, $2) ORDER BY migration_name`,
      MIGRACAO_ANTERIOR,
      MIGRATION_NAME,
    )) as Array<{ migration_name: string }>;
    assert.deepEqual(
      ordem.map((row) => row.migration_name),
      [MIGRACAO_ANTERIOR, MIGRATION_NAME],
      "a migração do bloco é a última da sequência",
    );

    // O índice único se confere pelo NOME e pelo TEXTO INTEIRO normalizado (nunca por regex solta).
    const indexRows = (await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = $2`,
      TABLE,
      KEY_INDEX,
    )) as Array<{ indexdef: string }>;
    assert.equal(indexRows.length, 1, "um índice com este nome");
    assert.equal(
      indexRows[0]!.indexdef.replace(/\s+/g, " ").trim(),
      `CREATE UNIQUE INDEX checklist_reopen_actions_actor_action_key ON public.checklist_reopen_actions USING btree (tenant_id, actor_id, client_action_id)`,
      "a chave é organização + ator + client_action_id",
    );
    const alvoFk = (await db.$queryRawUnsafe(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 AND indexname = 'checklist_reopen_actions_tenant_id_id_key'`,
      TABLE,
    )) as Array<{ indexdef: string }>;
    assert.equal(
      alvoFk[0]!.indexdef.replace(/\s+/g, " ").trim(),
      `CREATE UNIQUE INDEX checklist_reopen_actions_tenant_id_id_key ON public.checklist_reopen_actions USING btree (tenant_id, id)`,
      "o alvo tenant-first das FKs compostas",
    );
  });

  test("drill (b): gatilho só-inserção barra UPDATE e DELETE; o UNIQUE da chave e os três CHECKs valem no banco", async () => {
    assert.ok(db, "depende do (a)");
    const tenantId = await insertTenant("gatilho");
    const templateId = await insertTemplate(tenantId);
    const { source, successor } = await insertRunPair(tenantId, templateId);
    const actorId = randomUUID();
    const clientActionId = `drill-${randomUUID()}`;
    const receiptId = await insertReceipt(tenantId, actorId, clientActionId, source, successor);

    await assert.rejects(
      db.$executeRawUnsafe(`UPDATE checklist_reopen_actions SET fingerprint = $2 WHERE id = $1::uuid`, receiptId, "1".repeat(64)),
      (error: unknown) => /append-only/.test(String(error)),
      "UPDATE barrado pelo gatilho",
    );
    await assert.rejects(
      db.$executeRawUnsafe(`DELETE FROM checklist_reopen_actions WHERE id = $1::uuid`, receiptId),
      (error: unknown) => /append-only/.test(String(error)),
      "DELETE barrado pelo gatilho",
    );
    const stillThere = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM checklist_reopen_actions WHERE id = $1::uuid`,
      receiptId,
    )) as Array<{ n: number }>;
    assert.equal(stillThere[0]!.n, 1, "o recibo permanece intacto");

    // UNIQUE da chave: a mesma (tenant, ator, client_action_id) não entra duas vezes.
    await assert.rejects(
      insertReceipt(tenantId, actorId, clientActionId, source, successor),
      (error: unknown) => String(error).includes(KEY_INDEX),
      "a chave contra duplicidade é única no banco",
    );
    // A MESMA chave em outra organização não colide (o escopo é organização + ator).
    const otherTenant = await insertTenant("outra");
    const otherTemplate = await insertTemplate(otherTenant);
    const otherPair = await insertRunPair(otherTenant, otherTemplate);
    await insertReceipt(otherTenant, actorId, clientActionId, otherPair.source, otherPair.successor);

    // CHECK do comprimento da chave do cliente (1..128), nas duas pontas.
    for (const invalida of ["", "x".repeat(129)]) {
      await assert.rejects(
        insertReceipt(tenantId, randomUUID(), invalida, source, successor),
        (error: unknown) => String(error).includes("checklist_reopen_actions_action_chk"),
        `client_action_id de comprimento ${invalida.length} recusado`,
      );
    }
    // CHECK da forma do fingerprint (sha-256 em hex minúsculo).
    await assert.rejects(
      insertReceipt(tenantId, randomUUID(), `drill-${randomUUID()}`, source, successor, "NAO-HEX"),
      (error: unknown) => String(error).includes("checklist_reopen_actions_fingerprint_chk"),
      "fingerprint fora da forma canônica",
    );
    // CHECK que separa as duas pontas: o recibo nunca aponta a mesma vistoria como anterior e como sucessora.
    await assert.rejects(
      insertReceipt(tenantId, randomUUID(), `drill-${randomUUID()}`, source, source),
      (error: unknown) => String(error).includes("checklist_reopen_actions_distinct_runs_chk"),
      "source_run_id igual a successor_run_id",
    );
    // FK composta tenant-first: o recibo NÃO atravessa organização nem aponta vistoria inexistente.
    await assert.rejects(
      insertReceipt(tenantId, randomUUID(), `drill-${randomUUID()}`, otherPair.source, successor),
      (error: unknown) => String(error).includes("checklist_reopen_actions_tenant_id_source_run_id_fkey"),
      "vistoria anterior de outra organização",
    );
    await assert.rejects(
      insertReceipt(tenantId, randomUUID(), `drill-${randomUUID()}`, source, otherPair.successor),
      (error: unknown) => String(error).includes("checklist_reopen_actions_tenant_id_successor_run_id_fkey"),
      "vistoria sucessora de outra organização",
    );
    await assert.rejects(
      insertReceipt(tenantId, randomUUID(), `drill-${randomUUID()}`, randomUUID(), successor),
      (error: unknown) => String(error).includes("checklist_reopen_actions_tenant_id_source_run_id_fkey"),
      "vistoria anterior inexistente",
    );
  });

  test("drill (c): RLS FORÇADO — papel NOSUPERUSER sem BYPASSRLS não lê sem GUC e não cruza organização", async () => {
    assert.ok(db, "depende do (a)");
    const tenantA = await insertTenant("rls-a");
    const tenantB = await insertTenant("rls-b");
    const templateA = await insertTemplate(tenantA);
    const templateB = await insertTemplate(tenantB);
    const pairA = await insertRunPair(tenantA, templateA);
    const pairB = await insertRunPair(tenantB, templateB);
    const actorId = randomUUID();
    await insertReceipt(tenantA, actorId, `rls-a-${randomUUID()}`, pairA.source, pairA.successor);
    await insertReceipt(tenantB, actorId, `rls-b-${randomUUID()}`, pairB.source, pairB.successor);

    const role = await createEphemeralRole(db, targetUrl);
    try {
      const posture = (await role.client.$queryRawUnsafe(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o papel de runtime não é superusuário nem ignora RLS");

      const unseen = (await role.client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM checklist_reopen_actions`)) as Array<{ n: number }>;
      assert.equal(unseen[0]!.n, 0, "sem GUC, zero linhas");
      await assert.rejects(
        role.client.$executeRawUnsafe(
          `INSERT INTO checklist_reopen_actions (tenant_id, actor_id, client_action_id, source_run_id, successor_run_id, fingerprint)
           VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6)`,
          tenantA,
          actorId,
          `sem-guc-${randomUUID()}`,
          pairA.source,
          pairA.successor,
          "0".repeat(64),
        ),
        "sem GUC, a inserção é recusada (FORCE RLS vale para o dono da tabela)",
      );

      const { withTenantRls } = await import("../src/database/rls.js");
      const viaA = await withTenantRls(role.client, tenantA, async (tx: any) =>
        tx.$queryRawUnsafe(`SELECT tenant_id FROM checklist_reopen_actions`),
      );
      assert.equal((viaA as Array<{ tenant_id: string }>).length, 1, "com o GUC de A, uma linha só");
      assert.deepEqual((viaA as Array<{ tenant_id: string }>).map((row) => row.tenant_id), [tenantA], "o GUC de A nunca vê a linha de B");

      // Escrever linha de B sob o GUC de A é recusado pelo WITH CHECK.
      await assert.rejects(
        withTenantRls(role.client, tenantA, (tx: any) =>
          tx.$executeRawUnsafe(
            `INSERT INTO checklist_reopen_actions (tenant_id, actor_id, client_action_id, source_run_id, successor_run_id, fingerprint)
             VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6)`,
            tenantB,
            actorId,
            `cruzado-${randomUUID()}`,
            pairB.source,
            pairB.successor,
            "0".repeat(64),
          ),
        ),
        "com o GUC de A, inserir linha de B é recusado",
      );
    } finally {
      await role.drop();
    }
  });

  test("drill (d): a descida do runbook devolve o estado anterior e o re-apply converge", async () => {
    assert.ok(db, "depende do (a)");
    const down = rollbackStatements();
    await db.$transaction(down.map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), EMPTY, "a descida tira tudo o que a fatia criou");
    const sentinel = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'checklist_runs' AND c.relkind = 'r'`,
    )) as Array<{ n: number }>;
    assert.equal(sentinel[0]!.n, 1, "a tabela anterior ao bloco permanece");
    const gatilho = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1 AND t.tgname = $2 AND NOT t.tgisinternal`,
      TABLE,
      TRIGGER,
    )) as Array<{ n: number }>;
    assert.equal(gatilho[0]!.n, 0, "o gatilho só-inserção some junto com a tabela");
    await db.$transaction(bodyStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), FULL, "o re-apply converge");
    const gatilhoDeVolta = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = $1 AND t.tgname = $2 AND NOT t.tgisinternal`,
      TABLE,
      TRIGGER,
    )) as Array<{ n: number }>;
    assert.equal(gatilhoDeVolta[0]!.n, 1, "o re-apply recria o gatilho só-inserção");
  });

  test("drill (e): todo prefixo quebrado é atômico — nenhuma sentença fica aplicada pela metade", async () => {
    assert.ok(db, "depende do (a)");
    await db.$transaction(rollbackStatements().map((sql: string) => db.$executeRawUnsafe(sql)));
    const statements = bodyStatements();
    assert.ok(statements.length >= 8, "a migração tem uma sequência material de DDL");
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM leg_m02_10a_prefix_failure_${k}`];
      await assert.rejects(db.$transaction(broken.map((sql: string) => db.$executeRawUnsafe(sql))), `prefixo k=${k} tem de falhar`);
      assert.deepEqual(await catalog(), EMPTY, `prefixo k=${k} não deixa resíduo`);
    }
    await db.$transaction(statements.map((sql: string) => db.$executeRawUnsafe(sql)));
    assert.deepEqual(await catalog(), FULL, "o corpo inteiro reaplica depois do drill de prefixo");
  });
}
