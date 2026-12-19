import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

// -----------------------------------------------------------------------------------------------
// B-FROTA-RDV · T-09 · CA-06 — drill da migração 20261219030000_fleet_rdv_effect em BASE PRÓPRIA.
// A migração só acrescenta colunas anuláveis, constraints e índices em `expense_items`; nada é apagado.
//   · estático: BEGIN/COMMIT nas pontas, 4 sentenças aditivas, sem DROP/DELETE/UPDATE no corpo;
//   · base própria `<db>_drill_<aleatório>` + `prisma migrate deploy` real;
//   · colunas, constraints e índices conferidos pelo NOME no catálogo; RLS de `expense_items` intacta;
//   · atomicidade: falha injetada depois da 1ª sentença deixa o catálogo sem nenhuma coluna nova;
//   · rollback pelo rodapé `-- down` e re-up convergem para o mesmo catálogo;
//   · as constraints recusam campo de Frota fora da categoria, efeito sem par e viatura de outra organização.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261219030000_fleet_rdv_effect";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const COLUMNS = ["damage_description", "fleet_effect_id", "fleet_effect_kind", "fuel_liters", "odometer_km", "vehicle_id"];
const CONSTRAINTS = [
  "expense_items_fleet_effect_pair_check",
  "expense_items_fleet_fields_by_category_check",
  "expense_items_fuel_liters_positive_check",
  "expense_items_odometer_nonnegative_check",
  "expense_items_vehicle_fkey",
];
const INDEXES = ["expense_items_tenant_effect_unique", "expense_items_tenant_vehicle_idx"];

function migrationSql(): string {
  assert.ok(existsSync(MIGRATION), `a migração ${MIGRATION_NAME} existe`);
  return readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
}

function rawStatements(): string[] {
  return migrationSql()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter(Boolean);
}

function upStatements(): string[] {
  const raw = rawStatements();
  assert.equal(raw[0], "BEGIN", "a migração abre com BEGIN");
  assert.equal(raw.at(-1), "COMMIT", "a migração fecha com COMMIT");
  return raw.slice(1, -1);
}

function downStatements(): string[] {
  const lines = migrationSql().split("\n");
  const start = lines.findIndex((line) => /^-- down/.test(line));
  assert.ok(start >= 0, "a migração traz o rodapé `-- down`");
  return lines
    .slice(start + 1)
    .filter((line) => /^--\s{2,}\S/.test(line))
    .map((line) => line.replace(/^--\s+/, "").replace(/;\s*$/, "").trim())
    .filter(Boolean);
}

test("B-FROTA-RDV T-09 (estático): BEGIN/COMMIT nas pontas, 4 sentenças aditivas, sem DROP no corpo", () => {
  const statements = upStatements();
  assert.equal(statements.length, 4, `4 sentenças entre BEGIN e COMMIT (achei ${statements.length})`);
  for (const statement of statements) {
    assert.match(statement, /^(ALTER TABLE "expense_items"\s+ADD |CREATE (UNIQUE )?INDEX ")/, `só ADD/CREATE INDEX: ${statement.slice(0, 60)}`);
    assert.doesNotMatch(statement.replace(/ON DELETE RESTRICT|ON UPDATE CASCADE/g, ""), /\b(DROP|DELETE|UPDATE|TRUNCATE)\b/i, `corpo aditivo: ${statement.slice(0, 60)}`);
    assert.match(statement, /expense_items/, "só toca expense_items");
  }
});

if (!connectionString) {
  test("B-FROTA-RDV T-09 drill exige DATABASE_URL e permissão de CREATE DATABASE", {
    skip: "Defina DATABASE_URL para executar o drill.",
  });
} else {
  process.env.LOG_LEVEL = "silent";

  type Drill = { admin: any; db: any; name: string };
  let drillPromise: Promise<Drill> | undefined;
  let created: string | undefined;
  let adminForTeardown: any;
  const drill = (): Promise<Drill> => (drillPromise ??= bootstrap());

  async function bootstrap(): Promise<Drill> {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString!);
    adminForTeardown = admin;
    const source = new URL(connectionString!);
    const baseName = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    const name = `${baseName}_drill_${randomUUID().replace(/-/g, "").slice(0, 10)}`.slice(0, 63);
    assert.match(name, /^[a-z0-9_]+$/, `nome de base derivado inseguro: ${name}`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = name;
    const target = new URL(connectionString!);
    target.pathname = `/${name}`;
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    const db = createPrismaClient(target.toString());
    return { admin, db, name };
  }

  after(async () => {
    if (drillPromise) {
      const d = await drillPromise.catch(() => undefined);
      await d?.db.$disconnect();
    }
    if (adminForTeardown && created) {
      await adminForTeardown.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${created}" WITH (FORCE)`);
    }
    await adminForTeardown?.$disconnect();
  });

  async function catalog(db: any) {
    const columns = (await db.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'expense_items' AND column_name = ANY($1::text[]) ORDER BY column_name`,
      COLUMNS,
    )) as Array<{ column_name: string }>;
    const constraints = (await db.$queryRawUnsafe(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'public.expense_items'::regclass AND conname = ANY($1::text[]) ORDER BY conname`,
      CONSTRAINTS,
    )) as Array<{ conname: string }>;
    const indexes = (await db.$queryRawUnsafe(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[]) ORDER BY indexname`,
      INDEXES,
    )) as Array<{ indexname: string }>;
    return {
      columns: columns.map((row) => row.column_name),
      constraints: constraints.map((row) => row.conname),
      indexes: indexes.map((row) => row.indexname),
    };
  }

  const FULL = { columns: COLUMNS, constraints: CONSTRAINTS, indexes: INDEXES };
  const EMPTY = { columns: [], constraints: [], indexes: [] };

  test("[CA-06] migration de RDV aplica, reaplica e reverte o prefixo em transação", async () => {
    const { db } = await drill();
    const [applied] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION_NAME,
    )) as Array<{ n: number }>;
    assert.equal(applied!.n, 1, "a migração foi aplicada na base própria");
    assert.deepEqual(await catalog(db), FULL, "colunas, constraints e índices pelo nome");
    const [rls] = (await db.$queryRawUnsafe(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.expense_items'::regclass`,
    )) as Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>;
    assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true }, "a RLS de expense_items segue intacta");

    for (const statement of downStatements()) await db.$executeRawUnsafe(statement);
    assert.deepEqual(await catalog(db), EMPTY, "down: catálogo sem nenhum objeto da migração");

    const [first] = upStatements();
    await assert.rejects(
      db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(first!);
        throw new Error("falha-injetada-t09");
      }),
      /falha-injetada-t09/,
    );
    assert.deepEqual(await catalog(db), EMPTY, "falha depois da 1ª sentença: nada aplicado");

    await db.$transaction(async (tx: any) => {
      for (const statement of upStatements()) await tx.$executeRawUnsafe(statement);
    });
    assert.deepEqual(await catalog(db), FULL, "re-up converge para o mesmo catálogo");
  });

  test("[CA-06] T-09b: as constraints recusam campo fora da categoria, efeito sem par e viatura de outra organização", async () => {
    const { db } = await drill();
    const tenant = async () =>
      ((await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, `frota-drill-${randomUUID().slice(0, 8)}`)) as Array<{ id: string }>)[0]!.id;
    const a = await tenant();
    const b = await tenant();
    const user = ((await db.$queryRawUnsafe(`INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, 'Drill', $2) RETURNING id`, a, `drill-${randomUUID().slice(0, 8)}@example.invalid`)) as Array<{ id: string }>)[0]!.id;
    const vehicle = async (tenantId: string) =>
      ((await db.$queryRawUnsafe(`INSERT INTO vehicles (tenant_id, plate, model) VALUES ($1::uuid, 'DRL0001', 'Guincho') RETURNING id`, tenantId)) as Array<{ id: string }>)[0]!.id;
    const vehicleA = await vehicle(a);
    const vehicleB = await vehicle(b);
    const report = ((await db.$queryRawUnsafe(
      `INSERT INTO expense_reports (tenant_id, employee_user_id, period_start, period_end, origin, created_by) VALUES ($1::uuid, $2::uuid, now(), now(), 'field', $2::uuid) RETURNING id`,
      a, user,
    )) as Array<{ id: string }>)[0]!.id;
    const insert = (category: string, extra: Record<string, string | null>) => {
      const keys = Object.keys(extra);
      const cols = ["tenant_id", "report_id", "category_key", "spent_at", "amount", ...keys].map((k) => `"${k}"`).join(", ");
      const values = ["$1::uuid", "$2::uuid", "$3", "now()", "10", ...keys.map((k, i) => (k.endsWith("_id") ? `$${i + 4}::uuid` : k === "fuel_liters" || k === "odometer_km" ? `$${i + 4}::numeric` : `$${i + 4}`))].join(", ");
      return db.$executeRawUnsafe(`INSERT INTO expense_items (${cols}) VALUES (${values})`, a, report, category, ...keys.map((k) => extra[k]));
    };
    const rejectsWith = (promise: Promise<unknown>, code: string) =>
      assert.rejects(promise, (error: unknown) => new RegExp(code).test(String((error as Error)?.message ?? error) + JSON.stringify(error)));

    await insert("fuel", { vehicle_id: vehicleA, fuel_liters: "12.5", odometer_km: "100" });
    await insert("damage", { vehicle_id: vehicleA, damage_description: "Amassado" });
    await rejectsWith(insert("meal", { fuel_liters: "1" }), "23514|check");
    await rejectsWith(insert("fuel", { damage_description: "x" }), "23514|check");
    await rejectsWith(insert("fuel", { fleet_effect_kind: "fuel_log" }), "23514|check");
    await rejectsWith(insert("fuel", { fuel_liters: "0" }), "23514|check");
    await rejectsWith(insert("fuel", { vehicle_id: vehicleB }), "23503|foreign key");
  });
}
