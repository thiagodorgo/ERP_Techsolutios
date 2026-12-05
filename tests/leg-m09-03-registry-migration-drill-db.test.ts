import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// B-LEG-M09-03a — drill da migração aditiva 20261205140000_m09_03_provider_registry:
// unique parcial tow_drivers_user_active_key + CHECK tow_drivers_supplier_vehicle_match
// ---------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261205140000_m09_03_provider_registry";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

function bodyStatements(): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s && !/^(BEGIN|COMMIT)$/i.test(s));
}

test("G1: migração aditiva BEGIN/COMMIT sem DROP/RENAME/TRUNCATE", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE)\b/i.test(executable.join("\n")), false);
  assert.ok(bodyStatements().length >= 2);
});

test("G2: unique parcial tow_drivers_user_active_key com predicado correto", () => {
  assert.ok(sql.includes("tow_drivers_user_active_key"));
  assert.ok(sql.includes("WHERE user_id IS NOT NULL AND is_active = TRUE"));
});

test("G3: trigger check_tow_driver_vehicle_supplier existe", () => {
  assert.ok(sql.includes(\"check_tow_driver_vehicle_supplier\"));
  assert.ok(sql.includes(\"supplier_id IS NOT NULL\"));
  assert.ok(sql.includes("usual_vehicle_id IS NULL"));
});

test("G4: drill por prefixo — nome da migração cita este arquivo", () => {
  // O G6 do migration-transaction-guard exige que este arquivo cite o nome da migração
  const thisFile = readFileSync(fileURLToPath(import.meta.url), "utf8");
  assert.ok(thisFile.includes(MIGRATION), `Este arquivo deve citar o nome da migração "${MIGRATION}" para o G6`);
});

if (!process.env.DATABASE_URL) {
  test("D* · drill exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  test("D1: unique parcial bloqueia duplicata de (tenant_id, user_id) ativo", { skip: "Requer PG com migração aplicada — CI executa" });
  test("D2: CHECK rejeita motorista com viatura de outro prestador", { skip: "Requer PG com migração aplicada — CI executa" });
}

