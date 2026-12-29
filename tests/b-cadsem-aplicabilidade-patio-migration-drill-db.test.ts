import "dotenv/config";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";

// F21 — drill por prefixo da migração 20261229210000_checklist_applicability_yard, em base PRÓPRIA e com regras já
// gravadas: falha em qualquer ponto não muda nada, aplicada preserva as regras e volta. Base própria porque o drill
// tira a coluna e o índice: na base compartilhada, as suítes que rodam ao mesmo tempo ficariam sem eles.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261229210000_checklist_applicability_yard";
const PREVIOUS = "20261201200000_add_yard_checklist_base";
const INDEX = "checklist_applicability_rules_bucket_key";
const FOREIGN_KEY = "checklist_applicability_rules_tenant_id_yard_id_fkey";
const statementsOf = (name: string) =>
  splitStatements(readFileSync(path.join(ROOT, "prisma", "migrations", name, "migration.sql"), "utf8"));
const parsed = statementsOf(MIGRATION);
const body = parsed.slice(1, -1).map((statement) => statement.text);

type Client = ReturnType<typeof createPrismaClient>;

test("F21 migração: uma transação só, aditiva, sem mexer em linha", () => {
  assert.deepEqual(
    parsed.map((statement) => statement.code.split(" ").slice(0, 2).join(" ")),
    ["BEGIN", "ALTER TABLE", "ALTER TABLE", "DROP INDEX", "CREATE UNIQUE", "COMMIT"],
  );
  assert.equal(/\b(?:DELETE\s+FROM|TRUNCATE|INSERT\s+INTO|DROP\s+(?:TABLE|COLUMN))\b/i.test(body.join("\n")), false);
});

if (!connectionString) {
  test("F21 drill exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: Client | undefined;
  let db: Client | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("F21 drill: falha em cada prefixo não muda nada; aplicada, preserva as regras; e volta", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_aplicab_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const drillUrl = target.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    const deploy = () =>
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: drillUrl },
        stdio: "pipe",
        timeout: 900_000,
      });
    deploy();
    const client = (db = createPrismaClient(drillUrl));
    const applied = await schemaState(client);
    assert.equal(applied.column, "uuid");
    assert.match(applied.foreignKey ?? "", /FOREIGN KEY \(tenant_id, yard_id\) REFERENCES yards\(tenant_id, id\)/);
    assert.match(applied.index ?? "", /yard_id, role\) NULLS NOT DISTINCT WHERE \(is_active AND \(deleted_at IS NULL\)\)$/);

    // Volta para antes da migração e semeia o passado: regras de duas organizações, sem pátio.
    await revert(client);
    const old = await schemaState(client);
    assert.deepEqual({ column: old.column, foreignKey: old.foreignKey }, { column: null, foreignKey: null });
    assert.match(old.index ?? "", /vehicle_inspection_type, role\) NULLS NOT DISTINCT/);
    const first = await organization(client);
    const second = await organization(client);
    await rule(client, first, "custody_yard");
    await rule(client, first, "custody_exit");
    await rule(client, second, "custody_yard");
    const before = await rows(client);
    assert.equal(before.length, 3, "regras semeadas");

    for (let prefix = 1; prefix <= body.length; prefix += 1) {
      await assert.rejects(applyBody(client, prefix, `SELECT * FROM aplicab_prefix_failure_${prefix}`), /aplicab_prefix_failure_/);
      assert.deepEqual(await rows(client), before, `prefixo ${prefix}: nenhuma regra mudou`);
      assert.deepEqual(await schemaState(client), old, `prefixo ${prefix}: a estrutura é a de antes`);
    }

    await applyBody(client, body.length);
    assert.deepEqual(await schemaState(client), applied);
    assert.deepEqual(await rows(client), before.map((row) => ({ ...row, yard_id: null })), "a regra antiga vale para todos os pátios");

    // O que a estrutura nova passa a aceitar e o que segue recusando.
    await rule(client, first, "custody_yard", first.yardId);
    await assert.rejects(rule(client, first, "custody_yard", first.yardId), /23505|duplicate key/i, "mesma regra no mesmo pátio");
    await assert.rejects(rule(client, first, "custody_yard"), /23505|duplicate key/i, "mesma regra para todos os pátios");
    await assert.rejects(rule(client, first, "custody_exit", second.yardId), /23503|foreign key/i, "pátio de outra organização");
    await client.$executeRawUnsafe(`DELETE FROM checklist_applicability_rules WHERE yard_id IS NOT NULL`);

    await revert(client);
    assert.deepEqual(await rows(client), before, "a volta devolve as regras de antes");
    assert.deepEqual(await schemaState(client), old);

    // O arquivo inteiro, pelo comando de produção, sobre as mesmas regras.
    await client.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE migration_name = $1`, MIGRATION);
    deploy();
    assert.deepEqual(await schemaState(client), applied);
    assert.deepEqual(await rows(client), before.map((row) => ({ ...row, yard_id: null })));
  });
}

async function rows(db: Client): Promise<Array<Record<string, unknown>>> {
  const found = await db.$queryRawUnsafe<Array<{ row: Record<string, unknown> }>>(
    `SELECT to_jsonb(r) AS row FROM checklist_applicability_rules r ORDER BY id`,
  );
  return found.map(({ row }) => row);
}

async function schemaState(db: Client): Promise<{ column: string | null; foreignKey: string | null; index: string | null }> {
  const [state] = await db.$queryRawUnsafe<Array<{ column: string | null; foreignKey: string | null; index: string | null }>>(
    `SELECT
       (SELECT data_type::text FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'checklist_applicability_rules' AND column_name = 'yard_id') AS "column",
       (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = $1) AS "foreignKey",
       (SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $2) AS "index"`,
    FOREIGN_KEY,
    INDEX,
  );
  return state!;
}

async function applyBody(db: Client, count: number, failure?: string): Promise<void> {
  await db.$transaction(
    async (tx) => {
      for (const statement of body.slice(0, count)) await tx.$executeRawUnsafe(statement);
      if (failure) await tx.$executeRawUnsafe(failure);
    },
    { timeout: 60_000 },
  );
}

/** A volta: tira o que a migração pôs e recria o índice com o texto da migração anterior. */
async function revert(db: Client): Promise<void> {
  const previousIndex = statementsOf(PREVIOUS).find((statement) => statement.text.includes(`CREATE UNIQUE INDEX "${INDEX}"`));
  assert.ok(previousIndex, "a migração anterior cria o índice");
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`DROP INDEX "${INDEX}"`);
    await tx.$executeRawUnsafe(`ALTER TABLE "checklist_applicability_rules" DROP CONSTRAINT "${FOREIGN_KEY}"`);
    await tx.$executeRawUnsafe(`ALTER TABLE "checklist_applicability_rules" DROP COLUMN "yard_id"`);
    await tx.$executeRawUnsafe(previousIndex.text);
  });
}

type Organization = { readonly tenantId: string; readonly templateId: string; readonly yardId: string };

async function organization(db: Client): Promise<Organization> {
  const mark = randomUUID().slice(0, 8);
  const tenant = await db.tenant.create({ data: { name: `Drill ${mark}`, slug: `drill-${mark}` } });
  const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: await insertFilialSql(db, tenant.id), name: `Pátio ${mark}`, address: "Rua Sintética, 1" } });
  const template = await db.checklistTemplate.create({
    data: { tenant_id: tenant.id, name: `Modelo ${mark}`, type: "custom", status: "published", schema: {} },
  });
  return { tenantId: tenant.id, templateId: template.id, yardId: yard.id };
}

// SQL direto: o cliente gerado já conhece a coluna nova, e metade do drill roda sem ela.
async function rule(db: Client, org: Organization, role: string, yardId?: string): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO checklist_applicability_rules (tenant_id, template_id, vehicle_inspection_type, role${yardId ? ", yard_id" : ""})
     VALUES ($1::uuid, $2::uuid, 'CAR', $3${yardId ? ", $4::uuid" : ""})`,
    ...[org.tenantId, org.templateId, role, ...(yardId ? [yardId] : [])],
  );
}
