// B-GRV-LEILAO-ENVIO-SEGURO (G1) — drill da migração `20261220225954_auction_lot_dispatch_send`, numa base PRÓPRIA.
// A migração é ADITIVA sobre as três tabelas F1 (`auction_lot_dispatches`, `_attempts`, `_tokens` de 20261216000000):
//   [up]         `migrate deploy` sobe 3 CHECK de status/kind, 1 FK composta (token→tentativa), 2 índices nomeados,
//                12 colunas novas e `tokens.expires_at` NOT NULL; o arquivo é BEGIN; … COMMIT;
//   [restrições] status do despacho/da tentativa e kind do token fora do conjunto → 23514; 2ª tentativa com o mesmo
//                (tenant, dispatch, attempt_no) → 23505; token de uma organização apontando para tentativa de outra →
//                23503; o controle positivo (ciclo completo PREPARING→PENDING→DOWNLOAD) passa;
//   [volta]      o runbook `-- down`, numa transação única, desfaz as 19 sentenças na ordem inversa e nada mais (o
//                resto do catálogo público é igual antes e depois); a nova subida recria tudo;
//   [prefixo]    todo prefixo quebrado do corpo é atômico: uma falha na k-ésima sentença deixa 0 objeto novo criado.
// Os casos rodam como a conexão do cluster (superusuário / sem RLS): provam os CHECK, as chaves e os índices; o
// isolamento entre organizações (RLS) é provado pelo 23503 do FK composto e pela cobertura RLS do repo.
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
const MIGRATION = "20261220225954_auction_lot_dispatch_send";
const CHECKS = [
  "auction_lot_dispatches_status_check",
  "auction_lot_dispatch_attempts_status_check",
  "auction_lot_dispatch_tokens_kind_check",
] as const;
const FK = "auction_lot_dispatch_tokens_tenant_id_attempt_id_fkey";
const INDEXES = [
  "auction_lot_dispatch_attempts_tenant_dispatch_attempt_key",
  "auction_lot_dispatch_tokens_tenant_id_attempt_id_idx",
] as const;
const COLUNAS = [
  "auction_lot_dispatch_attempts.cc_emails",
  "auction_lot_dispatch_attempts.sender_email",
  "auction_lot_dispatch_attempts.subject",
  "auction_lot_dispatches.artifact_bytes",
  "auction_lot_dispatches.artifact_ref",
  "auction_lot_dispatches.artifact_sha256",
  "auction_lot_dispatches.confirmed_at",
  "auction_lot_dispatches.confirmed_ip_prefix",
  "auction_lot_dispatches.ready_at",
  "auction_lot_dispatches.subject",
  "auction_lot_dispatch_tokens.attempt_id",
  "auction_lot_dispatch_tokens.download_count",
] as const;
const migrationSql = (): string => readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

function downStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => line.startsWith("-- down"));
  assert.ok(start >= 0, "a migração contém o runbook down");
  return lines
    .slice(start + 1)
    .filter((line) => /^--\s{3}(DROP|ALTER)/.test(line))
    .map((line) => line.replace(/^--\s{3}/, "").replace(/;\s*$/, ""));
}

type Catalogo = {
  checks: string[];
  fks: string[];
  indexes: string[];
  uniqueIndex: number;
  colunas: string[];
  expiresNotNull: number;
};

const VAZIO: Catalogo = { checks: [], fks: [], indexes: [], uniqueIndex: 0, colunas: [], expiresNotNull: 0 };
const CHEIO: Catalogo = {
  checks: [...CHECKS].sort(),
  fks: [FK],
  indexes: [...INDEXES].sort(),
  uniqueIndex: 1,
  colunas: [...COLUNAS].sort(),
  expiresNotNull: 1,
};

async function catalogo(db: any): Promise<Catalogo> {
  const [row] = (await db.$queryRawUnsafe(
    `SELECT
      COALESCE((SELECT array_agg(conname::text ORDER BY conname::text) FROM pg_constraint
                 WHERE contype = 'c' AND conname IN ('auction_lot_dispatches_status_check','auction_lot_dispatch_attempts_status_check','auction_lot_dispatch_tokens_kind_check')), '{}') AS checks,
      COALESCE((SELECT array_agg(conname::text ORDER BY conname::text) FROM pg_constraint
                 WHERE contype = 'f' AND conname = '${FK}'), '{}') AS fks,
      COALESCE((SELECT array_agg(c.relname::text ORDER BY c.relname::text) FROM pg_class c
                 WHERE c.relkind = 'i' AND c.relname IN ('auction_lot_dispatch_attempts_tenant_dispatch_attempt_key','auction_lot_dispatch_tokens_tenant_id_attempt_id_idx')), '{}') AS indexes,
      (SELECT count(*)::int FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relname = 'auction_lot_dispatch_attempts_tenant_dispatch_attempt_key' AND i.indisunique) AS "uniqueIndex",
      COALESCE((SELECT array_agg((table_name || '.' || column_name)::text ORDER BY table_name, column_name) FROM information_schema.columns
                 WHERE table_schema = 'public' AND (
                   (table_name = 'auction_lot_dispatches' AND column_name IN ('subject','artifact_ref','artifact_sha256','artifact_bytes','ready_at','confirmed_at','confirmed_ip_prefix'))
                   OR (table_name = 'auction_lot_dispatch_attempts' AND column_name IN ('sender_email','cc_emails','subject'))
                   OR (table_name = 'auction_lot_dispatch_tokens' AND column_name IN ('attempt_id','download_count'))
                 )), '{}') AS colunas,
      (SELECT count(*)::int FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'auction_lot_dispatch_tokens' AND column_name = 'expires_at' AND is_nullable = 'NO') AS "expiresNotNull"`,
  )) as Catalogo[];
  return {
    checks: [...row!.checks].sort(),
    fks: [...row!.fks].sort(),
    indexes: [...row!.indexes].sort(),
    uniqueIndex: row!.uniqueIndex,
    colunas: [...row!.colunas].sort(),
    expiresNotNull: row!.expiresNotNull,
  };
}

// O resto do catálogo público (tudo que NÃO é a DELTA desta migração): relações, restrições, políticas e gatilhos.
// Excluem-se SÓ os 6 objetos nomeados novos (3 CHECK + 1 FK + 2 índices) — as colunas novas não integram pg_class/
// pg_constraint/pg_policies/pg_trigger. A volta tem de deixar o resto igual ao de antes da subida.
async function restoDoCatalogo(db: any): Promise<string> {
  const [{ assinatura }] = (await db.$queryRawUnsafe(
    `SELECT md5(string_agg(x, '|' ORDER BY x)) AS assinatura FROM (
       SELECT 'rel:' || c.relname || ':' || c.relkind::text || ':' || c.relrowsecurity::text || ':' || c.relforcerowsecurity::text AS x
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname NOT IN ('auction_lot_dispatch_attempts_tenant_dispatch_attempt_key','auction_lot_dispatch_tokens_tenant_id_attempt_id_idx')
       UNION ALL
       SELECT 'con:' || conname || ':' || pg_get_constraintdef(oid) FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace
          AND conname NOT IN ('auction_lot_dispatches_status_check','auction_lot_dispatch_attempts_status_check','auction_lot_dispatch_tokens_kind_check','${FK}')
       UNION ALL
       SELECT 'pol:' || tablename || ':' || policyname FROM pg_policies WHERE schemaname = 'public'
       UNION ALL
       SELECT 'trg:' || tgname FROM pg_trigger WHERE NOT tgisinternal
     ) s`,
  )) as Array<{ assinatura: string }>;
  return assinatura;
}

function sqlState(error: unknown): string | undefined {
  const codes: string[] = [];
  const collect = (candidate: unknown, depth: number): void => {
    if (depth > 5 || typeof candidate !== "object" || candidate === null) return;
    const record = candidate as Record<string, unknown>;
    for (const key of ["code", "originalCode"]) if (typeof record[key] === "string") codes.push(record[key] as string);
    collect(record.cause, depth + 1);
    collect(record.meta, depth + 1);
    collect(record.driverAdapterError, depth + 1);
  };
  collect(error, 0);
  return codes.find((code) => /^\d{5}$/.test(code)) ?? codes.find((code) => /^P\d{4}$/.test(code));
}

async function expectSqlState(promise: Promise<unknown>, expected: string, label: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const state = sqlState(error);
    assert.ok(
      state === expected || (expected === "23505" && state === "P2002") || (expected === "23503" && state === "P2003"),
      `${label}: esperado ${expected}, veio ${state} (${String((error as Error).message).slice(0, 200)})`,
    );
    return;
  }
  assert.fail(`${label}: era para falhar com ${expected} e passou`);
}

if (!connectionString) {
  test("B-GRV-LEILAO-ENVIO-SEGURO · drill da migração exige DATABASE_URL e CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o drill da migração.",
  });
} else {
  let admin: any;
  let db: any;
  let databaseName: string | undefined;
  let catalogoAntes: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  type Semente = { tenantId: string; eventId: string; auctioneerId: string; dispatchId: string; attemptId: string };

  // tenant → evento de leilão → leiloeiro oficial → despacho (PREPARING) → tentativa (PENDING, attempt_no = 1).
  // created_by/updated_by dos registros não têm FK (F1): UUIDs arbitrários bastam.
  async function seed(tag: string): Promise<Semente> {
    const slug = `grv-leilao-${tag}-${randomUUID().slice(0, 8)}`;
    const [{ id: tenantId }] = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, slug)) as Array<{ id: string }>;
    const actor = randomUUID();
    const [{ id: eventId }] = (await db.$queryRawUnsafe(
      `INSERT INTO auction_events (tenant_id, name, auction_on, created_by, updated_by, client_action_id)
       VALUES ($1::uuid, $2, $3::date, $4::uuid, $4::uuid, $5::uuid) RETURNING id::text`,
      tenantId,
      `Leilão ${slug}`,
      "2026-12-20",
      actor,
      randomUUID(),
    )) as Array<{ id: string }>;
    const [{ id: auctioneerId }] = (await db.$queryRawUnsafe(
      `INSERT INTO official_auctioneers (tenant_id, name, created_by, updated_by)
       VALUES ($1::uuid, $2, $3::uuid, $3::uuid) RETURNING id::text`,
      tenantId,
      `Leiloeiro ${slug}`,
      actor,
    )) as Array<{ id: string }>;
    const [{ id: dispatchId }] = (await db.$queryRawUnsafe(
      `INSERT INTO auction_lot_dispatches (tenant_id, event_id, auctioneer_id, recipient_email, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $5::uuid) RETURNING id::text`,
      tenantId,
      eventId,
      auctioneerId,
      "leiloeiro@example.com",
      actor,
    )) as Array<{ id: string }>;
    const [{ id: attemptId }] = (await db.$queryRawUnsafe(
      `INSERT INTO auction_lot_dispatch_attempts (tenant_id, dispatch_id) VALUES ($1::uuid, $2::uuid) RETURNING id::text`,
      tenantId,
      dispatchId,
    )) as Array<{ id: string }>;
    return { tenantId, eventId, auctioneerId, dispatchId, attemptId };
  }

  const inserirDispatch = (semente: Semente, status = "PREPARING") =>
    db.$executeRawUnsafe(
      `INSERT INTO auction_lot_dispatches (tenant_id, event_id, auctioneer_id, recipient_email, status, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::uuid, $6::uuid)`,
      semente.tenantId,
      semente.eventId,
      semente.auctioneerId,
      "leiloeiro@example.com",
      status,
      randomUUID(),
    );

  const inserirAttempt = (semente: Semente, attemptNo = 1, status = "PENDING") =>
    db.$executeRawUnsafe(
      `INSERT INTO auction_lot_dispatch_attempts (tenant_id, dispatch_id, attempt_no, status)
       VALUES ($1::uuid, $2::uuid, $3::int, $4)`,
      semente.tenantId,
      semente.dispatchId,
      attemptNo,
      status,
    );

  const inserirToken = (tenantId: string, dispatchId: string, kind: string, attemptId: string) =>
    db.$executeRawUnsafe(
      `INSERT INTO auction_lot_dispatch_tokens (tenant_id, dispatch_id, kind, token_hash, attempt_id, expires_at)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, now())`,
      tenantId,
      dispatchId,
      kind,
      `sha256-${randomUUID()}`,
      attemptId,
    );

  // As três tabelas F1 NÃO são criadas por esta migração (são de 20261216000000): o down as preserva (só desfaz as
  // 19 sentenças da delta) e as linhas de [restrições] continuam nelas. Em produção as tabelas estão vazias, então a
  // subida aditiva (`ADD COLUMN … NOT NULL` / `SET NOT NULL`) roda segura; no drill, esvazia-se na ordem FK-safe
  // (token→tentativa→despacho) antes de descer/subir para reproduzir aquele estado. É só dado: `restoDoCatalogo`
  // assina schema, e a migração não insere linha nenhuma.
  async function esvaziarDelta(db: any): Promise<void> {
    await db.$executeRawUnsafe('DELETE FROM "auction_lot_dispatch_tokens"');
    await db.$executeRawUnsafe('DELETE FROM "auction_lot_dispatch_attempts"');
    await db.$executeRawUnsafe('DELETE FROM "auction_lot_dispatches"');
  }

  test("[up] migrate deploy sobe a delta: 3 CHECK, 1 FK, 2 índices, 12 colunas e expires_at NOT NULL; o arquivo é BEGIN; … COMMIT;", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    const source = new URL(connectionString!);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_grv_leilao_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe" });
    db = createPrismaClient(target.toString());
    const [{ n }] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION,
    )) as Array<{ n: number }>;
    assert.equal(n, 1, "a migração não foi aplicada");
    assert.deepEqual(await catalogo(db), CHEIO);
    const text = migrationSql().split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
    assert.equal(text[0]?.trim(), "BEGIN;", "a 1ª sentença é BEGIN;");
    assert.equal(text.at(-1)?.trim(), "COMMIT;", "a última sentença é COMMIT;");
    // Sem concessão de privilégio no corpo (ALTER DEFAULT PRIVILEGES cobre as tabelas F1).
    assert.equal(/\bgrant\b/i.test(bodyStatements().join("\n")), false, "a migração concede privilégio");
    assert.equal(
      /\b(ALTER TABLE "(?!(auction_lot_dispatches|auction_lot_dispatch_attempts|auction_lot_dispatch_tokens)")|DROP TABLE|NO FORCE|DISABLE ROW)/i.test(
        bodyStatements().join("\n"),
      ),
      false,
      "a migração só toca as três tabelas F1",
    );
  });

  test("[restrições] CHECK de status/kind, índice único de tentativa e FK composto entre organizações", async () => {
    assert.ok(db, "depende do deploy");
    const a = await seed("a");
    const b = await seed("b");

    // Controle positivo — o ciclo completo (despacho PREPARING, tentativa PENDING, token DOWNLOAD) passa.
    const c = await seed("ok");
    await inserirToken(c.tenantId, c.dispatchId, "DOWNLOAD", c.attemptId);
    await inserirToken(c.tenantId, c.dispatchId, "CONFIRM", c.attemptId);

    // 1. status do despacho fora do conjunto → 23514.
    await expectSqlState(inserirDispatch(a, "FOO"), "23514", "status do despacho fora do conjunto");
    await expectSqlState(inserirDispatch(a, "SENTX"), "23514", "predicado fechado rejeita SENTX");

    // 2. status da tentativa fora do conjunto → 23514 (attempt_no = 2 evita o índice único).
    await expectSqlState(inserirAttempt(a, 2, "FOO"), "23514", "status da tentativa fora do conjunto");

    // 3. kind do token fora do conjunto → 23514.
    await expectSqlState(inserirToken(a.tenantId, a.dispatchId, "FOO", a.attemptId), "23514", "kind do token fora do conjunto");

    // 4. 2ª tentativa com o mesmo (tenant, dispatch, attempt_no) → 23505.
    await expectSqlState(inserirAttempt(a, 1, "PENDING"), "23505", "2ª tentativa com o mesmo attempt_no");

    // 5. token de uma organização apontando para tentativa de outra → 23503 (FK composto tenant-first).
    await expectSqlState(inserirToken(a.tenantId, a.dispatchId, "DOWNLOAD", b.attemptId), "23503", "tentativa de outra organização");
  });

  test("[volta] down em transação única desfaz as 19 sentenças na ordem inversa e nada mais; a nova subida recria tudo", async () => {
    assert.ok(db, "depende do deploy");
    const down = downStatements();
    assert.deepEqual(
      down,
      [
        'DROP INDEX "auction_lot_dispatch_tokens_tenant_id_attempt_id_idx"',
        'ALTER TABLE "auction_lot_dispatch_tokens" ALTER COLUMN "expires_at" DROP NOT NULL',
        'ALTER TABLE "auction_lot_dispatch_tokens" DROP CONSTRAINT "auction_lot_dispatch_tokens_tenant_id_attempt_id_fkey"',
        'ALTER TABLE "auction_lot_dispatch_tokens" DROP CONSTRAINT "auction_lot_dispatch_tokens_kind_check"',
        'ALTER TABLE "auction_lot_dispatch_tokens" DROP COLUMN "download_count"',
        'ALTER TABLE "auction_lot_dispatch_tokens" DROP COLUMN "attempt_id"',
        'DROP INDEX "auction_lot_dispatch_attempts_tenant_dispatch_attempt_key"',
        'ALTER TABLE "auction_lot_dispatch_attempts" DROP CONSTRAINT "auction_lot_dispatch_attempts_status_check"',
        'ALTER TABLE "auction_lot_dispatch_attempts" DROP COLUMN "subject"',
        'ALTER TABLE "auction_lot_dispatch_attempts" DROP COLUMN "cc_emails"',
        'ALTER TABLE "auction_lot_dispatch_attempts" DROP COLUMN "sender_email"',
        'ALTER TABLE "auction_lot_dispatches" DROP CONSTRAINT "auction_lot_dispatches_status_check"',
        'ALTER TABLE "auction_lot_dispatches" DROP COLUMN "confirmed_ip_prefix"',
        'ALTER TABLE "auction_lot_dispatches" DROP COLUMN "confirmed_at"',
        'ALTER TABLE "auction_lot_dispatches" DROP COLUMN "ready_at"',
        'ALTER TABLE "auction_lot_dispatches" DROP COLUMN "artifact_bytes"',
        'ALTER TABLE "auction_lot_dispatches" DROP COLUMN "artifact_sha256"',
        'ALTER TABLE "auction_lot_dispatches" DROP COLUMN "artifact_ref"',
        'ALTER TABLE "auction_lot_dispatches" DROP COLUMN "subject"',
      ],
      "o runbook down tem 19 sentenças na ordem inversa",
    );
    await esvaziarDelta(db);
    const comDelta = await restoDoCatalogo(db);
    await db.$transaction(down.map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalogo(db), VAZIO);
    catalogoAntes = await restoDoCatalogo(db);
    assert.equal(catalogoAntes, comDelta, "a volta mexeu em outra tabela do catálogo");
    await db.$transaction(bodyStatements().map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalogo(db), CHEIO);
    assert.equal(await restoDoCatalogo(db), catalogoAntes, "a subida mexeu em outra tabela do catálogo");
  });

  test("[prefixo] todo prefixo quebrado do corpo é atômico (nada fica pela metade)", async () => {
    assert.ok(db, "depende do deploy");
    await db.$transaction(downStatements().map((statement: string) => db.$executeRawUnsafe(statement)));
    const statements = bodyStatements();
    assert.equal(statements.length, 19, "o corpo tem 19 sentenças (8 no despacho, 5 na tentativa, 6 no token)");
    for (let k = 1; k <= statements.length; k += 1) {
      const broken = [...statements.slice(0, k), `SELECT * FROM grv_leilao_prefix_failure_${k}`];
      await assert.rejects(db.$transaction(broken.map((statement: string) => db.$executeRawUnsafe(statement))));
      assert.deepEqual(await catalogo(db), VAZIO, `prefixo k=${k} deixou resíduo`);
    }
    await db.$transaction(statements.map((statement: string) => db.$executeRawUnsafe(statement)));
    assert.deepEqual(await catalogo(db), CHEIO);
    if (catalogoAntes) assert.equal(await restoDoCatalogo(db), catalogoAntes);
  });
}
