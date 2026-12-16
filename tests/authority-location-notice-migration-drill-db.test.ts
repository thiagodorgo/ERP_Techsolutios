import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261214211500_authority_location_notice";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const PREVIOUS_ACTIONS = [
  "CHALLENGE_ISSUED", "LOOKUP", "DOSSIER_VIEWED", "RELEASE_REQUESTED", "LOGIN", "REMOVAL_REQUESTED",
  "RELEASE_DECIDED", "PHOTO_VIEWED", "CUSTODY_DOCUMENT_UPLOADED", "CUSTODY_DOCUMENT_LISTED",
  "CUSTODY_DOCUMENT_DOWNLOADED", "REPAIR_PHOTO_LISTED", "REPAIR_PHOTO_UPLOADED", "REPAIR_PHOTO_DOWNLOADED",
  "QUEUE_LISTED", "DASHBOARD_VIEWED",
] as const;
const NEW_ACTION = "LOCATION_NOTICE_ACCEPTED";

// B-GRAVE-LOC-GATE-AUTORIDADE (§T-LG-DB-01) — drill da migração do aceite do aviso de localização. O guard de
// transação (scripts/migration-transaction-guard.mjs) exige este nome citado num `tests/*-migration-drill-db.test.ts`
// (G6), e o arquivo prova, sem banco, que a migração é transacional, adiciona as 2 colunas nullable e ALARGA (nunca
// destrói) a allowlist de portal_access_logs.action com o 17º valor.
test("B-GRAVE-LOC-GATE-AUTORIDADE (T-LG-DB-01) drill: migração é transacional, adiciona as 2 colunas e alarga a allowlist", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(executable.filter((line) => /^(BEGIN|COMMIT|START TRANSACTION|END|ROLLBACK)\b/i.test(line.trim())).length, 2);
  const body = executable.join("\n");
  for (const action of [...PREVIOUS_ACTIONS, NEW_ACTION]) assert.match(body, new RegExp(`'${action}'`));
  assert.match(body, /ALTER TABLE "authority_credentials"/);
  assert.match(body, /ADD COLUMN "location_notice_version" TEXT/);
  assert.match(body, /ADD COLUMN "location_notice_accepted_at" TIMESTAMPTZ\(6\)/);
  assert.doesNotMatch(body, /(?:DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM|ALTER COLUMN)/i);
});

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRAVE-LOC-GATE-AUTORIDADE (T-LG-DB-01) DB requires DATABASE_URL", { skip: "PostgreSQL integration" });
} else {
  test("B-GRAVE-LOC-GATE-AUTORIDADE (T-LG-DB-01) DB: CHECK real tem as 17 ações e as 2 colunas existem nullable", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const client = createPrismaClient(connectionString);
    try {
      const checks = await client.$queryRawUnsafe<Array<{ definition: string }>>(
        `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='portal_access_logs_action_chk'`,
      );
      assert.equal(checks.length, 1);
      for (const action of [...PREVIOUS_ACTIONS, NEW_ACTION]) assert.match(checks[0]!.definition, new RegExp(`'${action}'`));

      const columns = await client.$queryRawUnsafe<Array<{ column_name: string; is_nullable: string; data_type: string }>>(
        `SELECT column_name, is_nullable, data_type FROM information_schema.columns
         WHERE table_schema='public' AND table_name='authority_credentials'
         AND column_name IN ('location_notice_version', 'location_notice_accepted_at')`,
      );
      assert.equal(columns.length, 2);
      for (const row of columns) assert.equal(row.is_nullable, "YES");
      assert.equal(columns.find((c) => c.column_name === "location_notice_version")?.data_type, "text");
      assert.equal(
        columns.find((c) => c.column_name === "location_notice_accepted_at")?.data_type,
        "timestamp with time zone",
      );
    } finally {
      await client.$disconnect();
    }
  });
}