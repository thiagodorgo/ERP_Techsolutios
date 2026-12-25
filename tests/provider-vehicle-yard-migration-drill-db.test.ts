import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

// Cadastros 2412 — drill da migração aditiva
// `20261225120001_add_provider_vehicle_yard_plate_unique` (novo pátio no reboque + placa única por
// organização com tolerância ao legado via `plate_duplicate_exempt` + índice único PARCIAL). G6 do
// migration-transaction-guard: o nome da migração precisa aparecer num `tests/*-migration-drill-db.test.ts`.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261225120001_add_provider_vehicle_yard_plate_unique";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const connectionString = process.env.DATABASE_URL;

const executableLines = () => sql.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("--"));

test("reboque-yard-plate-única drill G1: transacional, aditiva, sem apagar placa legada", () => {
  const executable = executableLines();
  assert.equal(executable[0], "BEGIN;");
  assert.equal(executable.at(-1), "COMMIT;");
  // Sobre o que EXECUTA: a volta fica comentada no próprio arquivo e não roda.
  assert.doesNotMatch(executable.join("\n"), /\b(?:DROP|TRUNCATE|DELETE\s+FROM)\b/i, "migração aditiva nunca apaga");
  assert.doesNotMatch(executable.join("\n"), /\bRENAME\b/i);

  // Colunas novas + isenção do legado (placa repetida já gravada) e o índice único PARCIAL só para novas.
  assert.match(sql, /ADD COLUMN "yard_id" UUID/);
  assert.match(sql, /ADD COLUMN "plate_duplicate_exempt" BOOLEAN NOT NULL DEFAULT false/);
  assert.match(sql, /SET "plate_duplicate_exempt" = true/);
  assert.match(sql, /CREATE UNIQUE INDEX "provider_vehicles_tenant_id_plate_uniq"/);
  assert.match(sql, /WHERE "plate_duplicate_exempt" = false/);
  // Pátio por organização, sempre tenant-first, sem cascata (um pátio não some por debaixo do reboque).
  assert.match(sql, /CREATE INDEX "provider_vehicles_tenant_id_yard_id_idx" ON "provider_vehicles"\("tenant_id", "yard_id"\)/);
  assert.match(sql, /FOREIGN KEY \("tenant_id", "yard_id"\) REFERENCES "yards"\("tenant_id", "id"\)/);
  assert.match(sql, /ON DELETE RESTRICT/);
});

if (!connectionString) {
  test("reboque-yard-plate-única drill · catálogo exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  test("reboque-yard-plate-única drill G2: catálogo do banco migrado tem o índice único parcial e a FK do pátio", async () => {
    const db = createPrismaClient(connectionString);
    try {
      const [catalog] = await db.$queryRawUnsafe<Array<{ plate_idx: string; yard_idx: string; fk: string }>>(
        `SELECT
           (SELECT pg_get_indexdef(i.indexrelid)
              FROM pg_index i
              JOIN pg_class c ON c.oid = i.indexrelid
             WHERE c.relname = 'provider_vehicles_tenant_id_plate_uniq') AS plate_idx,
           (SELECT indexdef FROM pg_indexes WHERE indexname = 'provider_vehicles_tenant_id_yard_id_idx') AS yard_idx,
           (SELECT pg_get_constraintdef(c.oid)
              FROM pg_constraint c
             WHERE c.conname = 'provider_vehicles_tenant_id_yard_id_fkey') AS fk`,
      );
      assert.ok(catalog, "catálogo deveria conter índice e FK da migração");
      // O catálogo devolve o texto NORMALIZADO (identificador minúsculo sem aspas): confere por ele, não pelo .sql.
      assert.match(catalog.plate_idx, /CREATE UNIQUE INDEX/i);
      assert.match(catalog.plate_idx, /\(plate_duplicate_exempt = false\)/i);
      assert.match(catalog.yard_idx, /\(tenant_id, yard_id\)/i);
      assert.match(catalog.fk, /FOREIGN KEY \(tenant_id, yard_id\) REFERENCES yards\(tenant_id, id\)/i);
      assert.match(catalog.fk, /ON DELETE RESTRICT/i);
    } finally {
      await db.$disconnect();
    }
  });
}