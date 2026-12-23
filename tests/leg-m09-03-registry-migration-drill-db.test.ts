import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";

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
  const executableText = executable.join("\n");
  assert.equal(/\bRENAME\b/i.test(executableText), false);
  assert.equal(/\bTRUNCATE\b/i.test(executableText), false);
  const dropLines = executable.filter((l) => /\bDROP\b/i.test(l));
  for (const dropLine of dropLines) {
    assert.ok(/\bDROP\s+TRIGGER\s+IF\s+EXISTS\b/i.test(dropLine), "DROP nao-DROP-TRIGGER-IF-EXISTS: " + dropLine.trim());
  }
  assert.ok(bodyStatements().length >= 2);
});

test("G2: unique parcial tow_drivers_user_active_key com predicado correto", () => {
  assert.ok(sql.includes("tow_drivers_user_active_key"));
  assert.ok(sql.includes("WHERE user_id IS NOT NULL AND is_active = TRUE"));
});

test("G3: trigger check_tow_driver_vehicle_supplier existe", () => {
  assert.ok(sql.includes("check_tow_driver_vehicle_supplier"));
  assert.ok(sql.includes("supplier_id IS NOT NULL"));
});

test("G4: drill por prefixo — nome da migração cita este arquivo", () => {
  const thisFile = readFileSync(fileURLToPath(import.meta.url), "utf8");
  assert.ok(thisFile.includes(MIGRATION), "Este arquivo deve citar o nome da migracao \"" + MIGRATION + "\" para o G6");
});

// ---------------------------------------------------------------------------
// D1/D2 — testes de banco (exigem DATABASE_URL e migração aplicada)
// ---------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("D* · drill exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  const admin = createPrismaClient(connectionString);
  const tenantIds: string[] = [];

  after(async () => {
    try {
      if (tenantIds.length > 0) await cleanup(admin, tenantIds);
    } finally {
      await admin.$disconnect();
    }
  });

  async function world() {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenant = await admin.tenant.create({ data: { name: "Drill sintetico " + suffix, slug: "drill-" + suffix } });
    tenantIds.push(tenant.id);

    const user = await admin.user.create({
      data: { tenant_id: tenant.id, name: "Usuario drill", email: "drill-" + randomUUID() + "@example.invalid" },
    });

    const supplier = await admin.supplier.create({
      data: { tenant_id: tenant.id, name: "Fornecedor drill " + suffix, created_by: user.id, updated_by: user.id },
    });

    const supplierB = await admin.supplier.create({
      data: { tenant_id: tenant.id, name: "Fornecedor B drill " + suffix, created_by: user.id, updated_by: user.id },
    });

    const vehicleA = await admin.providerVehicle.create({
      data: {
        tenant_id: tenant.id, supplier_id: supplier.id, plate: ("ABC" + suffix.slice(0, 4)).toUpperCase(),
        kind: "MUNK", created_by: user.id, updated_by: user.id,
      },
    });

    const vehicleB = await admin.providerVehicle.create({
      data: {
        tenant_id: tenant.id, supplier_id: supplierB.id, plate: ("XYZ" + suffix.slice(0, 4)).toUpperCase(),
        kind: "MUNK", created_by: user.id, updated_by: user.id,
      },
    });

    const baseDriver = (supplierId: string, vehicleId: string | null) => ({
      tenant_id: tenant.id,
      user_id: user.id,
      supplier_id: supplierId,
      full_name: "Motorista drill",
      usual_vehicle_id: vehicleId,
      created_by: user.id,
      updated_by: user.id,
    });

    return { tenantId: tenant.id, userId: user.id, supplierAId: supplier.id, supplierBId: supplierB.id, vehicleAId: vehicleA.id, vehicleBId: vehicleB.id, baseDriver };
  }

  test("D1: unique parcial bloqueia duplicata de (tenant_id, user_id) ativo", async () => {
    const w = await world();

    // passo 1: cria o 1o motorista ativo com user_id (OK)
    const driver1 = await withTenantRls(admin, w.tenantId, (tx) =>
      tx.towDriver.create({ data: w.baseDriver(w.supplierAId, null) }),
    );
    assert.ok(driver1.id);
    assert.equal(driver1.is_active, true);
    assert.equal(driver1.user_id, w.userId);

    // passo 2: tenta criar 2o motorista ativo com mesmo (tenant_id, user_id) -> unique violation
    await expectUniqueViolation(
      withTenantRls(admin, w.tenantId, (tx) =>
        tx.towDriver.create({ data: w.baseDriver(w.supplierAId, null) }),
      ),
    );

    // passo 3: confere que so existe UM motorista ativo para esse usuario
    const count = await withTenantRls(admin, w.tenantId, (tx) =>
      tx.towDriver.count({ where: { tenant_id: w.tenantId, user_id: w.userId, is_active: true } }),
    );
    assert.equal(count, 1);
  });

  test("D2: CHECK rejeita motorista com viatura de outro prestador", async () => {
    const w = await world();

    // passo 1: INSERT com supplier B x vehicle de A -> CHECK violation
    await expectCheckViolation(
      withTenantRls(admin, w.tenantId, (tx) =>
        tx.towDriver.create({ data: w.baseDriver(w.supplierBId, w.vehicleAId) }),
      ),
    );

    // passo 2: INSERT com supplier B x vehicle de B -> OK
    const driver = await withTenantRls(admin, w.tenantId, (tx) =>
      tx.towDriver.create({ data: w.baseDriver(w.supplierBId, w.vehicleBId) }),
    );
    assert.ok(driver.id);
    assert.equal(driver.supplier_id, w.supplierBId);
    assert.equal(driver.usual_vehicle_id, w.vehicleBId);

    // passo 3: confere que o motorista existe
    const found = await withTenantRls(admin, w.tenantId, (tx) =>
      tx.towDriver.findUniqueOrThrow({ where: { id: driver.id } }),
    );
    assert.equal(found.usual_vehicle_id, w.vehicleBId);

    // passo 4: UPDATE usual_vehicle_id para vehicle de A -> CHECK violation
    await expectCheckViolation(
      withTenantRls(admin, w.tenantId, (tx) =>
        tx.towDriver.update({ where: { id: driver.id }, data: { usual_vehicle_id: w.vehicleAId } }),
      ),
    );
  });

// --- T-13-indice-predicado-integral ---
  test("T-13-indice-predicado-integral: indice tow_drivers_user_active_key com WHERE user_id IS NOT NULL AND is_active = TRUE", async () => {
    const rows = await admin.$queryRawUnsafe(
      "SELECT pg_get_indexdef(i.indexrelid) AS indexdef FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'tow_drivers_user_active_key'"
    );
    assert.equal(rows.length, 1, "indice tow_drivers_user_active_key existe");
    const defNorm = rows[0].indexdef.replace(/\s+/g, " ").trim();
    assert.ok(defNorm.includes("user_id IS NOT NULL") && defNorm.includes("is_active = true"), "predicado integral: " + defNorm);
    assert.ok(defNorm.includes("UNIQUE"), "indice UNIQUE");
  });

  // --- T-13-funcao-trigger-integral ---
  test("T-13-funcao-trigger-integral: funcao check_tow_driver_vehicle_supplier com predicado pv.supplier_id = NEW.supplier_id", async () => {
    const rows = await admin.$queryRawUnsafe(
      "SELECT prosrc FROM pg_proc WHERE proname = 'check_tow_driver_vehicle_supplier'"
    );
    assert.equal(rows.length, 1, "funcao check_tow_driver_vehicle_supplier existe");
    const srcNorm = rows[0].prosrc.replace(/\s+/g, " ").trim();
    assert.ok(srcNorm.includes("pv.supplier_id = NEW.supplier_id"), "predicado integral da funcao: " + srcNorm);
    assert.ok(srcNorm.includes("supplier_id IS NOT NULL"), "guarda supplier_id IS NOT NULL");
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function expectUniqueViolation(promise: Promise<unknown>) {
  await assert.rejects(promise, (e: unknown) => {
    const msg = String(e instanceof Error ? e.message : e);
    return /unique|P2002|23505/i.test(msg);
  }, "esperava unique violation (P2002/23505)");
}

async function expectCheckViolation(promise: Promise<unknown>) {
  await assert.rejects(promise, (e: unknown) => {
    const err = e as Record<string, unknown>;
    const msg = String(err.message ?? String(e));
    const code = String(err.code ?? "");
    const meta = String((err.meta as Record<string, unknown>)?.code ?? "");
    return /check|23514|must match usual/i.test(msg) || /23514|P2003/.test(code) || /23514/.test(meta);
  }, "esperava check violation (23514)");

  

}

async function cleanup(admin: PrismaClient, tenantIds: string[]) {
  for (const tenantId of tenantIds) {
    try {
      await admin.towDriver.deleteMany({ where: { tenant_id: tenantId } });
      await admin.providerVehicle.deleteMany({ where: { tenant_id: tenantId } });
      await admin.supplierAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await admin.supplier.deleteMany({ where: { tenant_id: tenantId } });
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await admin.user.deleteMany({ where: { tenant_id: tenantId } });
      await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
      await admin.yard.deleteMany({ where: { tenant_id: tenantId } });
      await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
      await admin.tenant.delete({ where: { id: tenantId } });
    } catch {
      // best-effort cleanup
    }
  }
}



