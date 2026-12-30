// B-PROVEDORES-POR-PATIO (F5) — a chave da tela Integrações nasce por migração, para os quatro perfis que já leem as conexões.
//
//   sem banco — transação única, só acrescenta, só papel de sistema, os mesmos quatro perfis do catálogo em código;
//   com banco — base DESCARTÁVEL: `migrate deploy` sozinho cria a chave e não a dá a perfil nenhum do sistema antigo;
//     com os papéis de sistema no lugar, como em produção, entram EXATAMENTE os três pares (o administrador da plataforma não tem linha no banco); repetida não muda nada;
//     cortada no meio não deixa nada; o papel próprio de uma organização não é tocado; a volta atrás escrita funciona.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { createPrismaClient } from "../src/database/pg-connection.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const KEY = "screen:tenant.integrations";
// Escrita à mão, nunca derivada do catálogo: perfil novo com a chave tem de passar por aqui.
const HOLDERS = ["auditor", "platform_admin", "super_admin", "tenant_admin"];
const STORED = HOLDERS.filter((role) => role !== "platform_admin");
const SQL = readFileSync(path.join(root, "prisma", "migrations", "20270111090000_grant_integrations_screen", "migration.sql"), "utf8").replaceAll("\r\n", "\n");

test("integrações: migração transacional, só concede, só aos quatro perfis de sistema", () => {
  const body = SQL.split("\n").filter((line) => line.trim() && !line.startsWith("--")).join("\n");
  assert.match(body, /^BEGIN;\n[\s\S]*\nCOMMIT;$/);
  assert.doesNotMatch(body, /\b(DELETE|UPDATE|DROP|TRUNCATE|ALTER)\b/i);
  assert.match(body, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(body, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.match(body, /r\.tenant_id IS NULL/);
  assert.equal(body.match(/INSERT INTO "?role_permissions"?/gi)?.length, 1, "uma concessão só, a dos quatro perfis");
  const named = [...(/r\.key IN \(([^)]*)\)/.exec(body)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(named, HOLDERS);
  const inCode = Object.entries(ROLE_PERMISSIONS).filter(([, keys]) => (keys as readonly string[]).includes(KEY)).map(([role]) => role).sort();
  assert.deepEqual(inCode, HOLDERS, "a migração e o catálogo em código concordam");
});

if (!connectionString) {
  test("integrações: o ensaio com banco exige DATABASE_URL", { skip: "Defina DATABASE_URL (com CREATE DATABASE) para o ensaio." });
} else {
  test("integrações: exatamente os três perfis com linha no banco ganham a chave, e repetir não muda nada", async () => {
    const databaseName = `integ_tela_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const env = { ...process.env, DATABASE_URL: target.toString() };
    const rootAdmin = createPrismaClient(connectionString);
    const client = new pg.Client({ connectionString: target.toString() });
    let connected = false;
    try {
      await rootAdmin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [cli, "migrate", "deploy"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
      await client.connect();
      connected = true;

      const pairs = async (): Promise<string[]> =>
        (
          await client.query<{ pair: string }>(
            `SELECT COALESCE(r.tenant_id::text, 'sistema') || '|' || r.key || '|' || p.key AS pair
               FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
              ORDER BY 1`,
          )
        ).rows.map((row) => row.pair);
      const keyRows = async () => Number((await client.query<{ total: string }>("SELECT count(*) AS total FROM permissions WHERE key = $1", [KEY])).rows[0]!.total);
      const withKey = (list: readonly string[]) => list.filter((pair) => pair.endsWith(`|${KEY}`));
      const expected = STORED.map((role) => `sistema|${role}|${KEY}`);

      // 1) Banco só migrado: a chave existe, e só esses perfis podem tê-la (os do sistema antigo já existem aqui).
      assert.equal(await keyRows(), 1, "migrate deploy sozinho cria a chave");
      assert.deepEqual(withKey(await pairs()).filter((pair) => !expected.includes(pair)), [], "nenhum outro perfil recebe a chave");

      // 2) Os papéis de sistema nascem do provisionamento do deploy, que tem de concordar com a migração.
      execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
      assert.deepEqual(withKey(await pairs()), expected, "banco provisionado e catálogo concordam");

      // Volta ao estado de produção antes da migração (a retirada escrita nela) e um papel PRÓPRIO de organização homônimo.
      const tenantId = randomUUID();
      await client.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", [tenantId, `integracoes-${tenantId.slice(0, 8)}`]);
      await client.query("INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, 'manager', 'manager', 'tenant')", [randomUUID(), tenantId]);
      const rollback = SQL.split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n");
      assert.match(rollback, /DELETE FROM role_permissions[\s\S]*DELETE FROM permissions/, "a volta atrás está escrita na migração");
      await client.query(rollback);
      const before = await pairs();
      assert.deepEqual([await keyRows(), withKey(before)], [0, []], "a volta atrás tira a chave e as concessões");

      // 3) Corte no meio: a falha antes do COMMIT não deixa nada.
      const cut = SQL.replace(/\nCOMMIT;/, "\nSELECT 1/0;\nCOMMIT;");
      assert.notEqual(cut, SQL);
      await assert.rejects(client.query(cut), /division by zero/);
      await client.query("ROLLBACK");
      assert.deepEqual([await keyRows(), await pairs()], [0, before], "corte no meio: nada gravado");

      // 4) A migração, duas vezes: entram os três pares e nada mais.
      for (const round of ["1ª vez", "2ª vez"]) {
        await client.query(SQL);
        const after = await pairs();
        assert.equal(await keyRows(), 1, round);
        assert.deepEqual(after.filter((pair) => !before.includes(pair)), expected, `${round}: só os três pares entram`);
        assert.equal(after.length, before.length + expected.length, `${round}: nenhum par sai nem se repete`);
      }

      await client.query(rollback);
      assert.deepEqual([await keyRows(), withKey(await pairs())], [0, []], "a volta atrás devolve o banco ao estado anterior");
    } finally {
      if (connected) await client.end().catch(() => undefined);
      await rootAdmin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin.$disconnect();
    }
  });
}
