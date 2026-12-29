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

// F8 (B-CADASTROS-COMPLETOS) — drill ida/volta da migração 20270111010000_user_scope_yard_group, em base PRÓPRIA:
// coluna `yard_group_id` + FK composta para yard_groups + regra de linha única com o ramo YARD_GROUP + índice único
// parcial por pessoa/grupo + índice de leitura. A volta RECUSA se houver linha YARD_GROUP (não apaga alcance de
// ninguém). Base própria porque o drill tira a coluna, a FK e o índice.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20270111010000_user_scope_yard_group";
const PREVIOUS = "20261201200000_add_user_access_scopes";
const CHECK = "user_access_scopes_exact_scope_check";
const FOREIGN_KEY = "user_access_scopes_yard_group_fkey";
const READ_INDEX = "user_access_scopes_tenant_yard_group_idx";
const UNIQUE_INDEX = "user_access_scopes_yard_group_key";

const statementsOf = (name: string) =>
  splitStatements(readFileSync(path.join(ROOT, "prisma", "migrations", name, "migration.sql"), "utf8"));
const parsed = statementsOf(MIGRATION);
const body = parsed.slice(1, -1).map((statement) => statement.text);

const originalCheck = (() => {
  const sql = readFileSync(path.join(ROOT, "prisma", "migrations", PREVIOUS, "migration.sql"), "utf8");
  const match = sql.match(/CONSTRAINT "user_access_scopes_exact_scope_check" CHECK \([\s\S]*?\n  \)/);
  assert.ok(match, "a migração anterior cria a regra de linha única do user_access_scopes");
  return match[0];
})();

type Client = ReturnType<typeof createPrismaClient>;

type SchemaState = { column: string | null; fk: string | null; readIndex: string | null; uniqueIndex: string | null; checkDef: string | null };

async function schemaState(db: Client): Promise<SchemaState> {
  const [state] = await db.$queryRawUnsafe<SchemaState[]>(
    `SELECT
       (SELECT data_type::text FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_access_scopes' AND column_name = 'yard_group_id') AS "column",
       (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = $1) AS "fk",
       (SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $2) AS "readIndex",
       (SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $3) AS "uniqueIndex",
       (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = $4) AS "checkDef"`,
    FOREIGN_KEY,
    READ_INDEX,
    UNIQUE_INDEX,
    CHECK,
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

/** A volta: recusa se alguém tem linha YARD_GROUP; senão, desfaz exatamente o que a migração pôs. */
async function revert(db: Client): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM user_access_scopes WHERE scope_type = 'YARD_GROUP') THEN
          RAISE EXCEPTION 'user_access_scopes has YARD_GROUP rows: refusing rollback';
        END IF;
      END
      $$;`);
    await tx.$executeRawUnsafe(`DROP INDEX "${UNIQUE_INDEX}"`);
    await tx.$executeRawUnsafe(`DROP INDEX "${READ_INDEX}"`);
    await tx.$executeRawUnsafe(`ALTER TABLE "user_access_scopes" DROP CONSTRAINT "${FOREIGN_KEY}"`);
    await tx.$executeRawUnsafe(`ALTER TABLE "user_access_scopes" DROP CONSTRAINT "${CHECK}"`);
    await tx.$executeRawUnsafe(`ALTER TABLE "user_access_scopes" ADD ${originalCheck}`);
    await tx.$executeRawUnsafe(`ALTER TABLE "user_access_scopes" DROP COLUMN "yard_group_id"`);
  });
}

type Org = { tenantId: string; userId: string; groupId: string; yardId: string };

async function organization(db: Client): Promise<Org> {
  const mark = randomUUID().slice(0, 8);
  const tenant = await db.tenant.create({ data: { name: `Drill ${mark}`, slug: `drill-${mark}` } });
  const user = await db.user.create({ data: { tenant_id: tenant.id, name: `Pessoa ${mark}`, email: `pessoa-${mark}@drill.example`, status: "active" } });
  const group = await db.yardGroup.create({ data: { tenant_id: tenant.id, name: `Grupo ${mark}` } });
  const yard = await db.yard.create({
    data: { tenant_id: tenant.id, branch_id: await insertFilialSql(db, tenant.id), name: `Pátio ${mark}`, address: "Rua Sintética, 1", yard_group_id: group.id },
  });
  return { tenantId: tenant.id, userId: user.id, groupId: group.id, yardId: yard.id };
}

async function rows(db: Client): Promise<Array<{ id: string; scope_type: string }>> {
  // Só colunas que existem nos DOIS estados da migração: a metade do drill roda sem a coluna nova.
  const found = await db.$queryRawUnsafe<Array<{ id: string; scope_type: string }>>(
    `SELECT id, scope_type FROM user_access_scopes ORDER BY scope_type, id`,
  );
  return found;
}

async function yardGroupRowCount(db: Client): Promise<number> {
  const [{ n }] = await db.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT count(*)::int AS n FROM user_access_scopes WHERE scope_type = 'YARD_GROUP'`,
  );
  return n;
}

async function insertScope(
  db: Client,
  input: { tenantId: string; userId: string; scopeType: string; yardId?: string; yardGroupId?: string; branchId?: string },
): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO user_access_scopes (id, tenant_id, user_id, scope_type, branch_id, yard_id, team_id, jurisdiction_profile_id, yard_group_id, created_by, updated_by)
     VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, NULL, NULL, $6::uuid, $2::uuid, $2::uuid)`,
    input.tenantId,
    input.userId,
    input.scopeType,
    input.branchId ?? null,
    input.yardId ?? null,
    input.yardGroupId ?? null,
  );
}

test("F8 migração: uma transação só, aditiva, sem tocar em linha", () => {
  assert.equal(parsed[0]!.code.toUpperCase(), "BEGIN");
  assert.equal(parsed[parsed.length - 1]!.code.toUpperCase(), "COMMIT");
  assert.equal(/\b(?:DELETE\s+FROM|TRUNCATE|INSERT\s+INTO|DROP\s+(?:TABLE|COLUMN))\b/i.test(body.join("\n")), false, "migração aditiva: não apaga tabela/coluna e não mexe em linha");
});

if (!connectionString) {
  test("F8 drill exige DATABASE_URL e CREATE DATABASE", { skip: "Executado no backend-postgres do CI." });
} else {
  let admin: Client | undefined;
  let db: Client | undefined;
  let databaseName: string | undefined;

  after(async () => {
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("F8 drill: ida e volta; CHECK recusa duas dimensões; FK fecha organização alheia; volta recusa com linha YARD_GROUP", async () => {
    admin = createPrismaClient(connectionString);
    const source = new URL(connectionString);
    const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_scopeyg_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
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

    // Idas: estrutura nova presente e certa.
    const applied = await schemaState(client);
    assert.equal(applied.column, "uuid");
    assert.match(applied.fk ?? "", /FOREIGN KEY \(tenant_id, yard_group_id\) REFERENCES yard_groups\(tenant_id, id\)/);
    assert.match(applied.readIndex ?? "", /USING btree \(tenant_id, yard_group_id\)/);
    assert.match(applied.uniqueIndex ?? "", /USING btree \(tenant_id, user_id, yard_group_id\).*WHERE \(\(scope_type = 'YARD_GROUP'::text\)\)/);
    assert.match(applied.checkDef ?? "", /'YARD_GROUP'/);

    // Volta para antes da migração e semeia o passado (duas organizações, sem linha de grupo).
    await revert(client);
    const old = await schemaState(client);
    assert.equal(old.column, null);
    assert.equal(old.fk, null);
    assert.equal(old.readIndex, null);
    assert.equal(old.uniqueIndex, null);
    assert.doesNotMatch(old.checkDef ?? "", /YARD_GROUP/);
    const a = await organization(client);
    const b = await organization(client);
    await client.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (id, tenant_id, user_id, scope_type, created_by, updated_by)
       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
      a.tenantId,
      a.userId,
    );
    const before = await rows(client);
    assert.equal(before.length, 1, "linha antiga semeada");

    for (let prefix = 1; prefix <= body.length; prefix += 1) {
      await assert.rejects(applyBody(client, prefix, `SELECT * FROM scopeyg_prefix_failure_${prefix}`), /scopeyg_prefix_failure_/);
      assert.deepEqual(await rows(client), before, `prefixo ${prefix}: nenhuma linha mudou`);
      assert.deepEqual(await schemaState(client), old, `prefixo ${prefix}: a estrutura é a de antes`);
    }

    await applyBody(client, body.length);
    assert.deepEqual(await schemaState(client), applied);
    assert.deepEqual(await rows(client), before, "a linha antiga continua, intocada");

    // O que a estrutura nova passa a recusar e a aceitar.
    await assert.rejects(
      insertScope(client, { tenantId: a.tenantId, userId: a.userId, scopeType: "YARD_GROUP", yardGroupId: a.groupId, yardId: a.yardId }),
      /23514|check/i,
      "grupo com pátio também preenchido: regra de linha única recusa",
    );
    await assert.rejects(
      insertScope(client, { tenantId: a.tenantId, userId: a.userId, scopeType: "YARD_GROUP" }),
      /23514|check/i,
      "grupo sem resource: recusado",
    );
    await assert.rejects(
      insertScope(client, { tenantId: a.tenantId, userId: a.userId, scopeType: "ORGANIZATION", yardGroupId: a.groupId }),
      /23514|check/i,
      "organização com coluna de grupo preenchida: recusado",
    );
    await assert.rejects(
      insertScope(client, { tenantId: a.tenantId, userId: a.userId, scopeType: "YARD_GROUP", yardGroupId: b.groupId }),
      /23503|foreign key/i,
      "grupo de outra organização: a FK composta fecha, sem conceder nada",
    );
    await insertScope(client, { tenantId: a.tenantId, userId: a.userId, scopeType: "YARD_GROUP", yardGroupId: a.groupId });
    await assert.rejects(
      insertScope(client, { tenantId: a.tenantId, userId: a.userId, scopeType: "YARD_GROUP", yardGroupId: a.groupId }),
      /23505|duplicate key/i,
      "mesmo grupo para a mesma pessoa: índice único parcial",
    );
    assert.equal(await yardGroupRowCount(client), 1, "uma linha YARD_GROUP gravada");

    // A volta RECUSA com linha YARD_GROUP (não apaga alcance de ninguém).
    await assert.rejects(revert(client), /refusing rollback/, "a volta não apaga alcance de grupo");

    await client.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE scope_type = 'YARD_GROUP'`);
    await revert(client);
    assert.deepEqual(await schemaState(client), old);
    assert.deepEqual(await rows(client), before, "a volta devolve as linhas antigas e só o que a migração pôs");

    // O arquivo inteiro, pelo comando de produção, sobre as mesmas linhas.
    await client.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE migration_name = $1`, MIGRATION);
    deploy();
    assert.deepEqual(await schemaState(client), applied);
    assert.deepEqual(await rows(client), before);
  });
}