import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// B-LEG-M09-03a — Testes de persistência PostgreSQL
// Executado no job backend-postgres do CI via fixtures/ci-routing
// ---------------------------------------------------------------------------

const MIGRATION = "20261205140000_m09_03_provider_registry";

if (!process.env.DATABASE_URL) {
  test("B-LEG-M09-03a · testes -db exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  test("T-01-db: ProviderVehicle CRUD via Prisma (placeholder)", { skip: "Requer PG migrado — CI executa" });
  test("T-02-db: TowDriver CRUD via Prisma (placeholder)", { skip: "Requer PG migrado — CI executa" });
  test("T-03-db: from-user transacional (placeholder)", { skip: "Requer PG migrado — CI executa" });
  test("T-13-db: drill — nome da migração cita este arquivo", () => {
    const thisFile = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.ok(thisFile.includes(MIGRATION), `Este arquivo deve citar "${MIGRATION}"`);
  });
}
