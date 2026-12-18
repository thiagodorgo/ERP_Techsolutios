import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-FROTA-COMPRAS fatia (a) — drill por prefixo da migração aditiva
// 20261218120000_add_maintenance_order_supplier_id (suppliers.is_workshop, suppliers.workshop_specialties,
// maintenance_orders.supplier_id com FK COMPOSTA tenant-first RESTRICT e índice tenant-first).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261218120000_add_maintenance_order_supplier_id";
const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

const FK_DEF =
  "FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT";
const INDEX_DEF =
  "CREATE INDEX maintenance_orders_tenant_id_supplier_id_idx ON public.maintenance_orders USING btree (tenant_id, supplier_id)";

function bodyStatements(): string[] {
  return sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n")
    .split(/;\s*\n/).map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

test("[CA-02] T-02-drill G1: transação explícita, aditiva, sem enum/CHECK de categoria e FK tenant-first RESTRICT", () => {
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.equal(/\b(?:DROP|RENAME|TRUNCATE|DELETE\s+FROM|UPDATE\s+"?suppliers)\b/i.test(executable.join("\n")), false);
  assert.equal(/\bCHECK\b|\bCREATE\s+TYPE\b/i.test(executable.join("\n")), false, "E-CRIT-01: nenhuma categoria fechada");
  assert.equal(bodyStatements().length, 6, "o drill exercita cada prefixo do arquivo real");
  assert.ok(sql.includes('FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT'));
  assert.ok(sql.includes('"is_workshop" BOOLEAN NOT NULL DEFAULT false'));
  assert.ok(sql.includes(`"workshop_specialties" TEXT[] NOT NULL DEFAULT '{}'`));
  // CA-08: a chave chega ao banco nascida bloqueada — INSERT em permissions, NENHUM grão em role_permissions.
  assert.ok(/INSERT INTO permissions \(key, description\)\s+VALUES\s+\('suppliers:workshop'/.test(sql));
  assert.equal(/role_permissions/i.test(executable.join("\n")), false, "suppliers:workshop nasce sem grão por papel");
});

if (!connectionString) {
  test("[CA-02] T-02-drill G2 · drill por prefixo exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: ReturnType<typeof createPrismaClient> | undefined;
  let db: ReturnType<typeof createPrismaClient> | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("[CA-02] T-02-drill G2: todo prefixo falho reverte; a aplicação preserva o legado e cria os objetos exatos", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_frota_a_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, stdio: "pipe", timeout: 900_000 });
    db = createPrismaClient(drillUrl);
    assert.deepEqual(await objectState(db), APPLIED);

    // Desfaz a migração pelo roteiro de rollback do cabeçalho e semeia linhas LEGADAS (antes das colunas novas).
    for (const statement of [
      'DROP INDEX "maintenance_orders_tenant_id_supplier_id_idx"',
      'ALTER TABLE "maintenance_orders" DROP CONSTRAINT "maintenance_orders_tenant_id_supplier_id_fkey"',
      'ALTER TABLE "maintenance_orders" DROP COLUMN "supplier_id"',
      'ALTER TABLE "suppliers" DROP COLUMN "workshop_specialties"',
      'ALTER TABLE "suppliers" DROP COLUMN "is_workshop"',
      "DELETE FROM permissions WHERE key = 'suppliers:workshop'",
    ]) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await objectState(db), EMPTY);
    const tenantId = randomUUID();
    const supplierId = randomUUID();
    const vehicleId = randomUUID();
    const orderId = randomUUID();
    await db.$executeRawUnsafe(`INSERT INTO tenants (id, name, slug, updated_at) VALUES ($1::uuid, 'Legado', $2, now())`, tenantId, `legado-${tenantId.slice(0, 8)}`);
    await db.$executeRawUnsafe(`INSERT INTO suppliers (id, tenant_id, name, category, updated_at) VALUES ($1::uuid, $2::uuid, 'Oficina legada', 'oficina mecânica', now())`, supplierId, tenantId);
    await db.$executeRawUnsafe(`INSERT INTO vehicles (id, tenant_id, plate, model, updated_at) VALUES ($1::uuid, $2::uuid, 'LEG1A23', 'Legado', now())`, vehicleId, tenantId);
    await db.$executeRawUnsafe(`INSERT INTO maintenance_orders (id, tenant_id, vehicle_id, type, supplier, description, updated_at) VALUES ($1::uuid, $2::uuid, $3::uuid, 'corretiva', 'Oficina legada', 'Legado', now())`, orderId, tenantId, vehicleId);

    const statements = bodyStatements();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction([
        ...statements.slice(0, prefix).map((statement) => db!.$executeRawUnsafe(statement)),
        db.$executeRawUnsafe(`SELECT * FROM frota_a_prefix_failure_${prefix}`),
      ]));
      assert.deepEqual(await objectState(db), EMPTY, `prefixo ${prefix}`);
    }
    await db.$transaction(statements.map((statement) => db!.$executeRawUnsafe(statement)));
    assert.deepEqual(await objectState(db), APPLIED);

    // Legado preservado: categoria livre intacta, não vira oficina, sem especialidade; manutenção com texto e sem vínculo.
    const [supplier] = await db.$queryRawUnsafe<Array<{ category: string; is_workshop: boolean; workshop_specialties: string[] }>>(
      `SELECT category, is_workshop, workshop_specialties FROM suppliers WHERE id = $1::uuid`, supplierId);
    assert.deepEqual(supplier, { category: "oficina mecânica", is_workshop: false, workshop_specialties: [] });
    const [order] = await db.$queryRawUnsafe<Array<{ supplier: string; supplier_id: string | null }>>(
      `SELECT supplier, supplier_id FROM maintenance_orders WHERE id = $1::uuid`, orderId);
    assert.deepEqual(order, { supplier: "Oficina legada", supplier_id: null });
  });
}

type ObjectState = {
  readonly isWorkshop: string | null;
  readonly specialties: string | null;
  readonly supplierId: string | null;
  readonly fk: string | null;
  readonly index: string | null;
  readonly permission: string;
};

const EMPTY: ObjectState = { isWorkshop: null, specialties: null, supplierId: null, fk: null, index: null, permission: "0|0" };
const APPLIED: ObjectState = {
  isWorkshop: "boolean|NO|false",
  specialties: "ARRAY|NO|'{}'::text[]",
  supplierId: "uuid|YES|",
  fk: FK_DEF,
  index: INDEX_DEF,
  // 1 linha em permissions e 0 grão em role_permissions (nasce bloqueada).
  permission: "1|0",
};

async function objectState(db: ReturnType<typeof createPrismaClient>): Promise<ObjectState> {
  const [row] = await db.$queryRawUnsafe<Array<ObjectState>>(
    `SELECT
       (SELECT data_type || '|' || is_nullable || '|' || coalesce(column_default, '') FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'suppliers' AND column_name = 'is_workshop') AS "isWorkshop",
       (SELECT data_type || '|' || is_nullable || '|' || coalesce(column_default, '') FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'suppliers' AND column_name = 'workshop_specialties') AS "specialties",
       (SELECT data_type || '|' || is_nullable || '|' || coalesce(column_default, '') FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'maintenance_orders' AND column_name = 'supplier_id') AS "supplierId",
       (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'maintenance_orders_tenant_id_supplier_id_fkey') AS fk,
       (SELECT indexdef FROM pg_indexes WHERE indexname = 'maintenance_orders_tenant_id_supplier_id_idx') AS index,
       (SELECT (SELECT count(*) FROM permissions WHERE key = 'suppliers:workshop')::text || '|' ||
               (SELECT count(*) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                 WHERE p.key = 'suppliers:workshop')::text) AS permission`,
  );
  return row!;
}
