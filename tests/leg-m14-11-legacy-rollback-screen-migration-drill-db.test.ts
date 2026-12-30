// B-LEG-M14-11 — ensaio da migração que cria a chave da tela de acompanhamento da volta.
//
//   sem banco — transação única, só acrescenta, a concessão nasce da leitura da virada e não de lista de papéis;
//   com banco — base DESCARTÁVEL com o histórico real até a migração anterior: cada prefixo interrompido não grava nada;
//     inteira, só o papel que já lê a virada recebe a tela; repetida não muda nada.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { Client } from "pg";

import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

const MIGRATION = "20270114060100_register_legacy_rollback_screen";
const SCREEN = "screen:tenant.legacyRollback";
const READ = "legacy_import:read";
const directory = new URL("../prisma/migrations/", import.meta.url);
const connectionString = process.env.DATABASE_URL?.trim();
const readMigration = (name: string) => readFileSync(new URL(`${name}/migration.sql`, directory), "utf8");

test("tela da volta: migração transacional, só acrescenta e concede a partir da leitura da virada", () => {
  const statements = splitStatements(readMigration(MIGRATION));
  assert.deepEqual([statements[0]?.code, statements.at(-1)?.code], ["BEGIN", "COMMIT"]);
  const body = statements.slice(1, -1).map(({ text }) => text);
  assert.equal(body.length, 2);
  const [key, grant] = body as [string, string];
  assert.match(key, /^INSERT INTO permissions\b[\s\S]*'screen:tenant\.legacyRollback'[\s\S]*ON CONFLICT \(key\) DO NOTHING$/);
  assert.match(grant, /^INSERT INTO role_permissions\b[\s\S]*action\.key = 'legacy_import:read'[\s\S]*ON CONFLICT \(role_id, permission_id\) DO NOTHING$/);
  assert.doesNotMatch(body.join("\n"), /\b(DELETE|UPDATE|DROP|TRUNCATE|ALTER)\b/i);
});

test("tela da volta: prefixo não grava nada, só quem lê a virada recebe a tela e repetir não muda nada", {
  skip: connectionString ? false : "Defina DATABASE_URL (com CREATE DATABASE) para o ensaio.",
  timeout: 900_000,
}, async () => {
  assert.ok(connectionString);
  const names = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
  const position = names.indexOf(MIGRATION);
  assert.ok(position > 0, "a migração está no histórico");

  const database = `tela_volta_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(connectionString);
  target.pathname = `/${database}`;
  const admin = new Client({ connectionString });
  const db = new Client({ connectionString: target.toString() });
  const lock = createPrismaClient(connectionString);
  await admin.connect();
  try {
    await withRoleCatalogLock(lock, () => admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`));
    try {
      await db.connect();
      await db.query("SET TIME ZONE 'UTC'");
      for (const name of names.slice(0, position)) {
        try {
          await db.query(readMigration(name));
        } catch (cause) {
          throw new Error(`Falha ao aplicar o histórico em ${name}`, { cause });
        }
      }

      const state = async () => ({
        permissions: (await db.query("SELECT id::text, key, description FROM permissions ORDER BY key")).rows,
        grants: (await db.query<{ id: string; role_id: string; key: string }>(
          `SELECT rp.id::text, rp.role_id::text, p.key FROM role_permissions rp
             JOIN permissions p ON p.id = rp.permission_id ORDER BY rp.role_id, p.key`,
        )).rows,
      });

      const tenantId = randomUUID();
      const reader = randomUUID();
      const outsider = randomUUID();
      await db.query("INSERT INTO tenants (id, name, slug) VALUES ($1, 'Ensaio da volta', 'ensaio-volta')", [tenantId]);
      await db.query("INSERT INTO permissions (key, description) VALUES ($1, 'Leitura da virada') ON CONFLICT (key) DO NOTHING", [READ]);
      await db.query(
        `INSERT INTO roles (id, tenant_id, key, name, scope)
         VALUES ($1, $3, 'le_virada', 'Lê a virada', 'tenant'), ($2, $3, 'sem_virada', 'Não lê a virada', 'tenant')`,
        [reader, outsider, tenantId],
      );
      const grantTo = async (roleId: string, key: string) => {
        const { rowCount } = await db.query(
          "INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE key = $2", [roleId, key]);
        assert.equal(rowCount, 1, key);
      };
      await grantTo(reader, READ);
      // O papel sem a leitura tem outra permissão: não é por estar vazio que ele fica de fora.
      const other = (await db.query<{ key: string }>("SELECT key FROM permissions WHERE key <> $1 ORDER BY key LIMIT 1", [READ])).rows[0]?.key;
      assert.ok(other);
      await grantTo(outsider, other);

      const before = await state();
      assert.ok(!before.permissions.some(({ key }) => key === SCREEN), "a chave ainda não existe");
      const readers = before.grants.filter(({ key }) => key === READ).map(({ role_id }) => role_id).sort();
      assert.ok(readers.includes(reader) && !readers.includes(outsider));

      const sql = readMigration(MIGRATION);
      const body = splitStatements(sql).slice(1, -1);
      for (let k = 1; k <= body.length; k++) {
        await db.query("BEGIN");
        try {
          for (const { text } of body.slice(0, k)) await db.query(text);
          await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" }, `falha injetada após ${k} sentenças`);
        } finally {
          await db.query("ROLLBACK");
        }
        assert.deepEqual(await state(), before, `nada gravado após o prefixo ${k}`);
      }

      await db.query(sql);
      const after = await state();
      assert.deepEqual(after.permissions.filter(({ key }) => key !== SCREEN), before.permissions, "as chaves antigas ficam iguais");
      assert.equal(after.permissions.length, before.permissions.length + 1);
      assert.deepEqual(after.grants.filter(({ key }) => key !== SCREEN), before.grants, "as concessões antigas ficam iguais");
      const holders = after.grants.filter(({ key }) => key === SCREEN).map(({ role_id }) => role_id).sort();
      assert.deepEqual(holders, readers, "exatamente os papéis que leem a virada recebem a tela, uma vez cada");
      assert.deepEqual([holders.includes(reader), holders.includes(outsider)], [true, false]);

      await db.query(sql);
      assert.deepEqual(await state(), after, "a segunda aplicação não muda nada");
    } finally {
      await db.end().catch(() => undefined);
      await withRoleCatalogLock(lock, () => admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`));
    }
  } finally {
    await Promise.all([admin.end(), lock.$disconnect()]);
  }
});
