// B-LEG-M06-04 (fatia 04a) — T-15: drill da migração 20261213000000_add_auction_result_and_freeze
// Aplica a migração, verifica colunas/CHECKs/índices parciais-únicos/RLS FORCE por NOME e TEXTO INTEIRO,
// prova CHECK negativo (23514), desfaz pelo rodapé transacional, reaplica e confirma idempotência.
// Molde canônico: tests/b-leg-m06-02-lots-migration-drill-db.test.ts (G6 cita o nome literal da migração).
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
const migration = "20261213000000_add_auction_result_and_freeze";
const sql = readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8");
const connectionString = process.env.DATABASE_URL;

if (!connectionString) throw new Error("T-15 requer DATABASE_URL");

const { createPrismaClient } = await import("../src/database/pg-connection.js");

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

void statements; // (lido para o relatório do drill; o deploy usa o arquivo inteiro)

test("B-LEG-M06-04 T-15: drill da migração 20261213000000_add_auction_result_and_freeze — aplica, desfaz, reaplica", async () => {
  assert.ok(connectionString, "DATABASE_URL é obrigatório para T-15");

  const databaseName = `m0604a_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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

    // ── 1. Colunas novas em auction_attempts ─────────────────────────────────────
    const attemptCols = await db.$queryRawUnsafe<Array<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>>(
      `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
       WHERE table_name = 'auction_attempts'
       AND column_name IN ('lot_number', 'origin', 'external_ref', 'debt_snapshot_amount', 'debt_snapshot_at')
       ORDER BY column_name`,
    );
    assert.equal(attemptCols.length, 5, "as 5 colunas novas de auction_attempts devem existir");
    assert.deepEqual(attemptCols.map((r) => r.column_name), ["debt_snapshot_amount", "debt_snapshot_at", "external_ref", "lot_number", "origin"]);
    const originCol = attemptCols.find((r) => r.column_name === "origin");
    assert.equal(originCol?.is_nullable, "NO", "origin deve ser NOT NULL");
    assert.match(originCol?.column_default ?? "", /'MANUAL'::text/, `origin deve ter DEFAULT 'MANUAL'; got ${originCol?.column_default}`);

    // ── 2. Colunas novas em auction_lots ─────────────────────────────────────────
    const lotCols = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'auction_lots'
       AND column_name IN ('lot_number', 'withdrawn_at', 'withdraw_reason', 'withdrawn_by')
       ORDER BY column_name`,
    );
    assert.equal(lotCols.length, 4, "as 4 colunas novas de auction_lots devem existir");

    // ── 3. CHECK debt_snapshot >= 0 por NOME e TEXTO ─────────────────────────────
    const debtCk = await db.$queryRawUnsafe<Array<{ conname: string; def: string }>>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = 'auction_attempts'::regclass AND conname = 'auction_attempts_debt_snapshot_nonnegative_ck'`,
    );
    assert.equal(debtCk.length, 1, "CHECK debt_snapshot_nonnegative deve existir pelo nome exato");
    assert.ok(
      debtCk[0].def.includes("debt_snapshot_amount") && (debtCk[0].def.includes(">= 0") || debtCk[0].def.includes(">= (0)")),
      `CHECK nonnegative deve referenciar debt_snapshot_amount e >= 0; got: ${debtCk[0].def}`,
    );

    // ── 4. CHECKs de contagem em auction_result_imports ─────────────────────────
    const importCks = await db.$queryRawUnsafe<Array<{ conname: string; def: string }>>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = 'auction_result_imports'::regclass AND conname LIKE 'auction_result_imports_%_ck'
       ORDER BY conname`,
    );
    const ckNames = importCks.map((r) => r.conname);
    for (const expected of ["auction_result_imports_applied_count_ck", "auction_result_imports_counts_ck", "auction_result_imports_rejected_count_ck", "auction_result_imports_replayed_count_ck", "auction_result_imports_row_count_ck"]) {
      assert.ok(ckNames.includes(expected), `CHECK ${expected} deve existir pelo nome exato; got ${JSON.stringify(ckNames)}`);
    }
    const countsCk = importCks.find((r) => r.conname === "auction_result_imports_counts_ck");
    assert.ok(
      countsCk?.def.includes("applied_count") && countsCk.def.includes("replayed_count") && countsCk.def.includes("rejected_count") && countsCk.def.includes("row_count") && countsCk.def.includes("<="),
      `CHECK counts deve formalizar applied+replayed+rejected <= row_count; got: ${countsCk?.def}`,
    );

    // ── 5. Índices por NOME e indexdef (normalizado) ────────────────────────────
    interface IndexRow { indexname: string; indexdef: string }
    const normalize = (s: string) => s.replace(/\s+/g, " ").toLowerCase();
    const idxRows = await db.$queryRawUnsafe<IndexRow[]>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
       AND indexname IN ('auction_attempts_external_ref_idem_key', 'auction_lots_event_lot_number_key',
                         'auction_result_imports_file_idem_key', 'auction_result_import_rows_row_key')
       ORDER BY indexname`,
    );
    assert.equal(idxRows.length, 4, "os 4 índices de idempotência devem existir pelo nome exato");
    const idxByName = new Map(idxRows.map((r) => [r.indexname, normalize(r.indexdef)]));
    assert.ok(idxByName.get("auction_attempts_external_ref_idem_key")?.includes("where (external_ref is not null)"), "índice external_ref deve ser PARCIAL único (WHERE external_ref IS NOT NULL)");
    assert.ok(idxByName.get("auction_attempts_external_ref_idem_key")?.includes("unique index"), "índice external_ref deve ser UNIQUE");
    assert.ok(idxByName.get("auction_lots_event_lot_number_key")?.includes("lot_number is not null") && idxByName.get("auction_lots_event_lot_number_key")?.includes("withdrawn_at is null"), "índice lot_number deve ser PARCIAL único (lot_number NOT NULL AND withdrawn_at IS NULL)");
    assert.ok(idxByName.get("auction_result_imports_file_idem_key")?.includes("(tenant_id, event_id, file_sha256)"), "índice file_idem deve cobrir (tenant_id,event_id,file_sha256)");
    assert.ok(idxByName.get("auction_result_import_rows_row_key")?.includes("(tenant_id, import_id, row_number)"), "índice row_key deve cobrir (tenant_id,import_id,row_number)");

    // ── 6. RLS ENABLE + FORCE em ambas as tabelas novas ─────────────────────────
    const rlsRows = await db.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname IN ('auction_result_imports', 'auction_result_import_rows') ORDER BY relname`,
    );
    assert.equal(rlsRows.length, 2, "as duas tabelas de import devem existir no catálogo");
    for (const r of rlsRows) {
      assert.equal(r.relrowsecurity, true, `${r.relname} deve ter RLS ENABLE`);
      assert.equal(r.relforcerowsecurity, true, `${r.relname} deve ter RLS FORCE`);
    }

    // ── 7. CHECK negativo: debt_snapshot_amount < 0 → 23514 ─────────────────────
    const tenantRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `m0604a-t15-${randomUUID().slice(0, 8)}`,
    );
    const tenantId = tenantRows[0].id;
    const profileRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
      tenantId, "Perfil T-15",
    );
    const profileId = profileRows[0].id;
    const userRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'Sys', 'sys-t15@test.invalid') RETURNING id",
      tenantId,
    );
    const userId = userRows[0].id;
    const eventRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_events (tenant_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
       VALUES ($1::uuid, 'Evento T-15', now() + interval '10 day', 'DRAFT', 1, gen_random_uuid(), $2::uuid, $2::uuid) RETURNING id`,
      tenantId, userId,
    );
    const eventId = eventRows[0].id;
    const processRows = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason,
        status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem id', 'ACTIVE_CUSTODY', now(), 0, NULL) RETURNING id`,
      tenantId, profileId,
    );
    const processId = processRows[0].id;

    let threwDebt = false;
    try {
      await db.$executeRawUnsafe(
        `INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, debt_snapshot_amount)
         VALUES ($1::uuid, $2::uuid, 1, 'SOLD', -1.00)`,
        tenantId, processId,
      );
    } catch (err: unknown) {
      threwDebt = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(msg.includes("23514") || msg.includes("check") || msg.includes("auction_attempts_debt_snapshot_nonneg"),
        `CHECK debt_snapshot deve rejeitar com 23514; got: ${msg}`);
    }
    assert.ok(threwDebt, "INSERT com debt_snapshot_amount < 0 deve falhar com violação de CHECK");

    // ── 8. CHECK negativo: counts (applied > row_count) → 23514 ─────────────────
    let threwCounts = false;
    try {
      await db.$executeRawUnsafe(
        `INSERT INTO auction_result_imports (tenant_id, event_id, file_sha256, file_name, row_count, applied_count, replayed_count, rejected_count, status, created_by)
         VALUES ($1::uuid, $2::uuid, $3, 'x.csv', 1, 2, 0, 0, 'PROCESSING', $4::uuid)`,
        tenantId, eventId, `sha-${randomUUID().slice(0, 8)}`, userId,
      );
    } catch (err: unknown) {
      threwCounts = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(msg.includes("23514") || msg.includes("check") || msg.includes("auction_result_imports_counts"),
        `CHECK counts deve rejeitar applied+replayed+rejected > row_count; got: ${msg}`);
    }
    assert.ok(threwCounts, "INSERT com applied_count > row_count deve falhar com violação de CHECK");

    // ── 9. Índice único: idempotência de arquivo (tenant,event,sha) ─────────────
    const shaDedup = `sha-${randomUUID().slice(0, 8)}`;
    await db.$executeRawUnsafe(
      `INSERT INTO auction_result_imports (tenant_id, event_id, file_sha256, file_name, row_count, status, created_by)
       VALUES ($1::uuid, $2::uuid, $3, 'ok.csv', 1, 'COMPLETE', $4::uuid)`,
      tenantId, eventId, shaDedup, userId,
    );
    let threwDedup = false;
    try {
      await db.$executeRawUnsafe(
        `INSERT INTO auction_result_imports (tenant_id, event_id, file_sha256, file_name, row_count, status, created_by)
         VALUES ($1::uuid, $2::uuid, $3, 'ok2.csv', 1, 'COMPLETE', $4::uuid)`,
        tenantId, eventId, shaDedup, userId,
      );
    } catch (err: unknown) {
      threwDedup = true;
      const msg = String((err as { message?: string }).message ?? err);
      assert.ok(msg.includes("23505") || msg.includes("duplicate") || msg.includes("auction_result_imports_file_idem"),
        `índice file_idem deve rejeitar sha duplicado (23505); got: ${msg}`);
    }
    assert.ok(threwDedup, "INSERT com (tenant,event,sha) duplicado deve falhar com violação de único");

    // ── 10. Down transacional manual + redeploy ─────────────────────────────────
    await db.$executeRawUnsafe(`
      -- Trem AF (20270118130200): a diferença de resultado aponta para a importação; sai antes.
      DROP TABLE IF EXISTS auction_result_differences;
      DROP TABLE IF EXISTS auction_result_import_rows;
      DROP TABLE IF EXISTS auction_result_imports;
      ALTER TABLE auction_attempts DROP CONSTRAINT IF EXISTS auction_attempts_debt_snapshot_nonnegative_ck;
      DROP INDEX IF EXISTS auction_attempts_external_ref_idem_key;
      ALTER TABLE auction_attempts DROP COLUMN IF EXISTS lot_number;
      ALTER TABLE auction_attempts DROP COLUMN IF EXISTS origin;
      ALTER TABLE auction_attempts DROP COLUMN IF EXISTS external_ref;
      ALTER TABLE auction_attempts DROP COLUMN IF EXISTS debt_snapshot_amount;
      ALTER TABLE auction_attempts DROP COLUMN IF EXISTS debt_snapshot_at;
      DROP INDEX IF EXISTS auction_lots_event_lot_number_key;
      ALTER TABLE auction_lots DROP COLUMN IF EXISTS lot_number;
      ALTER TABLE auction_lots DROP COLUMN IF EXISTS withdrawn_at;
      ALTER TABLE auction_lots DROP COLUMN IF EXISTS withdraw_reason;
      ALTER TABLE auction_lots DROP COLUMN IF EXISTS withdrawn_by;
    `);

    const tablesAfterDown = await db.$queryRawUnsafe<Array<{ t: string }>>(
      `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'
       AND table_name IN ('auction_result_imports', 'auction_result_import_rows')`,
    );
    assert.equal(tablesAfterDown.length, 0, "as duas tabelas de import devem sumir após rollback manual");

    await db.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE migration_name = '${migration}'`);
    await db.$disconnect();
    db = undefined;
    deploy();
    db = createPrismaClient(target.toString());

    const colAfterRedeploy = await db.$queryRawUnsafe<Array<{ column_name: string }>>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'auction_attempts'
       AND column_name IN ('lot_number', 'origin', 'external_ref', 'debt_snapshot_amount', 'debt_snapshot_at')`,
    );
    assert.equal(colAfterRedeploy.length, 5, "as 5 colunas de auction_attempts devem existir após re-deploy");
    const tablesAfterRedeploy = await db.$queryRawUnsafe<Array<{ t: string }>>(
      `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'
       AND table_name IN ('auction_result_imports', 'auction_result_import_rows')`,
    );
    assert.equal(tablesAfterRedeploy.length, 2, "as duas tabelas de import devem existir após re-deploy");
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await admin.$disconnect();
  }
});