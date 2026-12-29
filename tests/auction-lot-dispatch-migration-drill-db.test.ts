// B-LEG-M06-09 (F1) — drill da migração 20261216000000_add_auction_lot_dispatch.
// Aplica em banco descartável, verifica as 5 tabelas RLS-FORCE, a coluna email do leiloeiro,
// a unicidade do idempotency_key e a identidade auction:send_lot (SEM grão em role_permissions);
// desfaz pelo rodapé transacional, reaplica e confirma idempotência.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = "20261216000000_add_auction_lot_dispatch";
// RED (antes do código): a leitura do migration.sql ainda não existente estoura aqui.
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
const connectionString = process.env.DATABASE_URL;

if (!connectionString) throw new Error("migration drill requer DATABASE_URL");

const { createPrismaClient } = await import("../src/database/pg-connection.js");

const TABLES = [
  "auction_lot_dispatches",
  "auction_lot_dispatch_items",
  "auction_lot_dispatch_attempts",
  "auction_lot_dispatch_tokens",
  "auction_lot_dispatch_outboxes",
] as const;

// Parse statements from BEGIN/COMMIT block (strips BEGIN, COMMIT, empty lines)
function statements(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === "'" || char === '"') {
      if (quote === char && source[i + 1] === char) { i++; }
      else if (quote === char) { quote = null; }
      else if (!quote) { quote = char; }
    } else if (char === ";" && !quote) {
      const part = source.slice(start, i).trim();
      if (part && part !== "BEGIN" && part !== "COMMIT") result.push(part);
      start = i + 1;
    }
  }
  return result;
}

const ddl = statements(sql);

test("B-LEG-M06-09 · drill da migração 20261216000000_add_auction_lot_dispatch — aplica, desfaz, reaplica", async () => {
  assert.ok(connectionString, "DATABASE_URL é obrigatório para o drill");

  // 0. Verificações estruturantes de TEXTOS no arquivo (sem custo de banco): os 5 nomes de tabela,
  // a identidade nova, a cláusula FORCE RLS e o ALTER da coluna email.
  for (const table of TABLES) {
    assert.ok(sql.includes(table), `migration.sql deve conter a tabela ${table}`);
  }
  assert.ok(sql.includes("auction:send_lot"), "migration.sql deve inserir a identidade auction:send_lot");
  assert.ok(sql.includes("FORCE ROW LEVEL SECURITY"), "migration.sql deve forçar RLS");
  assert.ok(/ADD COLUMN\s+"?email"?\s+TEXT/i.test(sql), "migration.sql deve adicionar a coluna email em official_auctioneers");
  assert.ok(!/role_permissions/i.test(sql), "F1/E5 é catalog-only: migration.sql NÃO pode conceder role_permissions");

  // Create disposable database for the drill
  const databaseName = `m0609a_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(connectionString);
  target.pathname = `/${databaseName}`;
  const admin = createPrismaClient(connectionString);
  let db: ReturnType<typeof createPrismaClient> | undefined;

  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);

    const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
    const deploy = () => execFileSync(process.execPath, [cli, "migrate", "deploy"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
      timeout: 900_000,
    });

    deploy();

    db = createPrismaClient(target.toString());

    // 1. Coluna email do leiloeiro existe.
    const emailCol = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'official_auctioneers' AND column_name = 'email'`,
    );
    assert.equal(emailCol.length, 1, "coluna official_auctioneers.email deve existir");

    // 2. As 5 tabelas existem com RLS habilitado E forçado.
    const rlsRows = await db.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname = ANY($1::text[])
       ORDER BY relname`,
      TABLES as unknown as string[],
    );
    assert.equal(rlsRows.length, TABLES.length, "as 5 tabelas devem existir");
    assert.deepEqual(rlsRows.map((r) => r.relname), [...TABLES].sort(), "os nomes das 5 tabelas batem");
    for (const row of rlsRows) {
      assert.ok(row.relrowsecurity, `${row.relname} deve ter RLS habilitado`);
      assert.ok(row.relforcerowsecurity, `${row.relname} deve ter RLS FORÇADO`);
    }

    // 2b. F1 completo após todas as migrações do fluxo: colunas e unicidade das 5 tabelas.
    const requiredColumns: ReadonlyArray<readonly [string, string]> = [
      ["official_auctioneers", "email"],
      ["auction_lot_dispatches", "artifact_ref"],
      ["auction_lot_dispatches", "artifact_sha256"],
      ["auction_lot_dispatches", "artifact_bytes"],
      ["auction_lot_dispatches", "confirmed_at"],
      ["auction_lot_dispatches", "confirmed_ip_prefix"],
      ["auction_lot_dispatch_attempts", "attempt_no"],
      ["auction_lot_dispatch_attempts", "cc_emails"],
      ["auction_lot_dispatch_tokens", "attempt_id"],
      ["auction_lot_dispatch_tokens", "download_count"],
      ["auction_lot_dispatch_tokens", "downloaded_at"],
      ["auction_lot_dispatch_tokens", "used_at"],
      ["auction_lot_dispatch_tokens", "revoked_at"],
      ["auction_lot_dispatch_outboxes", "attempts"],
      ["auction_lot_dispatch_outboxes", "next_attempt_at"],
      ["auction_lot_dispatch_outboxes", "processed_at"],
      ["auction_lot_dispatch_outboxes", "last_error_code"],
    ];
    const presentCols = await db.$queryRawUnsafe<Array<{ table_name: string; column_name: string }>>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])`,
      ["official_auctioneers", ...TABLES],
    );
    const colSet = new Set(presentCols.map((c) => `${c.table_name}.${c.column_name}`));
    for (const [table, col] of requiredColumns) {
      assert.equal(colSet.has(`${table}.${col}`), true, `coluna ${table}.${col} deve existir após migrate deploy`);
    }
    const attemptUnique = await db.$queryRawUnsafe<Array<{ def: string }>>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = 'auction_lot_dispatch_attempts'::regclass AND contype IN ('u')
       UNION ALL
       SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index
       WHERE indrelid = 'auction_lot_dispatch_attempts'::regclass AND indisunique`,
    );
    assert.ok(
      attemptUnique.some((r) => r.def.includes("tenant_id") && r.def.includes("dispatch_id") && r.def.includes("attempt_no")),
      "auction_lot_dispatch_attempts deve garantir unicidade em (tenant_id, dispatch_id, attempt_no)",
    );

    // 3. idempotency_key do outbox é ÚNICA e NOT NULL.
    const uniqueRows = await db.$queryRawUnsafe<Array<{ conname: string; def: string }>>(
      `SELECT conname, pg_get_constraintdef(oid) AS def
       FROM pg_constraint
       WHERE conrelid = 'auction_lot_dispatch_outboxes'::regclass AND contype = 'u'`,
    );
    const idempotency = uniqueRows.find((r) => r.def.includes("idempotency_key"));
    assert.ok(idempotency, "outbox deve ter UNIQUE sobre idempotency_key");
    const notNull = await db.$queryRawUnsafe<Array<{ is_nullable: string }>>(
      `SELECT is_nullable FROM information_schema.columns
       WHERE table_name = 'auction_lot_dispatch_outboxes' AND column_name = 'idempotency_key'`,
    );
    assert.equal(notNull[0]?.is_nullable, "NO", "idempotency_key deve ser NOT NULL");

    // 4. Identidade auction:send_lot existe EM permissions; sem grão em role_permissions.
    const perm = await db.$queryRawUnsafe<Array<{ key: string }>>(
      `SELECT key FROM permissions WHERE key = 'auction:send_lot'`,
    );
    assert.equal(perm.length, 1, "identidade auction:send_lot deve existir em permissions");
    // B-PERM-LEILAO-ENVIO-ADMIN: o deploy inteiro inclui 20261219140000_grant_auction_send_lot_admin_and_managers, que
    // concede a chave aos 5 papéis autorizados; nenhum grant fora deles (a plataforma nunca por papel).
    const roleGrants = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE p.key = 'auction:send_lot'
         AND r.key NOT IN ('tenant_admin', 'manager', 'legacy_unit_manager', 'legacy_unit_authority_manager', 'legacy_yard_supervisor')`,
    );
    assert.equal(roleGrants[0]?.n ?? 0, 0, "nenhum role_permissions de auction:send_lot fora dos 5 papéis autorizados");

    // 5. Down (rodapé transacional): derruba as 5 tabelas, a coluna e a identidade.
    await db.$executeRawUnsafe(`
      DROP TABLE IF EXISTS ${TABLES.join(", ")} CASCADE;
      ALTER TABLE official_auctioneers DROP COLUMN IF EXISTS email;
      DELETE FROM permissions WHERE key = 'auction:send_lot';
    `);

    const goneTables = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM pg_class
       WHERE relname = ANY($1::text[]) AND relkind = 'r'`,
      TABLES as unknown as string[],
    );
    assert.equal(goneTables[0]?.n ?? 0, 0, "tabelas devem sumir após o down");
    const goneEmail = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'official_auctioneers' AND column_name = 'email'`,
    );
    assert.equal(goneEmail.length, 0, "coluna email deve sumir após o down");
    const gonePerm = await db.$queryRawUnsafe<Array<{ key: string }>>(
      `SELECT key FROM permissions WHERE key = 'auction:send_lot'`,
    );
    assert.equal(gonePerm.length, 0, "identidade deve sumir após o down");

    // 6. Reaplica (idempotência): apaga o registro da migração e redeploy.
    await db.$executeRawUnsafe(
      `DELETE FROM _prisma_migrations WHERE migration_name = '20261216000000_add_auction_lot_dispatch'`,
    );
    await db.$disconnect();
    db = undefined;
    deploy();
    db = createPrismaClient(target.toString());

    const backTables = await db.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM pg_class
       WHERE relname = ANY($1::text[]) AND relkind = 'r'`,
      TABLES as unknown as string[],
    );
    assert.equal(backTables[0]?.n ?? 0, TABLES.length, "as 5 tabelas devem voltar após o redeploy");
    const backEmail = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'official_auctioneers' AND column_name = 'email'`,
    );
    assert.equal(backEmail.length, 1, "coluna email deve voltar após o redeploy");
    const backPerm = await db.$queryRawUnsafe<Array<{ key: string }>>(
      `SELECT key FROM permissions WHERE key = 'auction:send_lot'`,
    );
    assert.equal(backPerm.length, 1, "identidade deve voltar após o redeploy");
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await admin.$disconnect();
  }
});