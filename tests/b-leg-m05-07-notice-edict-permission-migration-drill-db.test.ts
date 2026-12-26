import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-LEG-M05-07 — ensaio por prefixo da permissão do edital mensal, em tabelas temporárias que somem com a transação.
const migration = "prisma/migrations/20261230140000_add_impound_notice_edict_permission/migration.sql";
const connectionString = process.env.DATABASE_URL;

test("B-LEG-M05-07: cada prefixo da migração deixa um estado conhecido e reaplicar não duplica", { skip: connectionString ? false : "exige DATABASE_URL" }, async () => {
  const [begin, ...body] = readFileSync(migration, "utf8").split(";").map((statement) => statement.trim()).filter(Boolean);
  assert.equal(begin, "BEGIN");
  assert.equal(body.pop(), "COMMIT");
  assert.equal(body.length, 2);

  const db = createPrismaClient(connectionString!);
  const rollback = new Error("rollback do ensaio");
  // [sentenças aplicadas, permissões, papéis que recebem]; o último aplica o arquivo inteiro duas vezes.
  const ensaios: ReadonlyArray<readonly [readonly string[], number, readonly string[]]> = [
    [[], 0, []],
    [body.slice(0, 1), 1, []],
    [body, 1, ["manager", "tenant_admin"]],
    [[...body, ...body], 1, ["manager", "tenant_admin"]],
  ];
  try {
    for (const [sentencas, permissoes, papeis] of ensaios) {
      await assert.rejects(db.$transaction(async (tx) => {
        await tx.$executeRaw`CREATE TEMP TABLE permissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text UNIQUE, description text) ON COMMIT DROP`;
        await tx.$executeRaw`CREATE TEMP TABLE roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text) ON COMMIT DROP`;
        await tx.$executeRaw`CREATE TEMP TABLE role_permissions (role_id uuid, permission_id uuid, PRIMARY KEY (role_id, permission_id)) ON COMMIT DROP`;
        await tx.$executeRaw`INSERT INTO roles (key) VALUES ('tenant_admin'), ('manager'), ('operator'), ('finance'), ('platform_admin')`;
        for (const sentenca of sentencas) await tx.$executeRawUnsafe(sentenca);
        const chaves = await tx.$queryRaw<Array<{ key: string }>>`SELECT key FROM permissions`;
        assert.deepEqual(chaves, Array.from({ length: permissoes }, () => ({ key: "impound:notice_edict" })));
        const concedidos = await tx.$queryRaw<Array<{ key: string }>>`
          SELECT r.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id ORDER BY r.key`;
        assert.deepEqual(concedidos.map((row) => row.key), papeis, "só administrador e gestor recebem a permissão");
        throw rollback;
      }), (error: unknown) => error === rollback);
    }
  } finally {
    await db.$disconnect();
  }
});
