// B-LEG-M09-02 (02b) — a chave da tela Órgãos e unidades nasce por migração, só para os quinze perfis de organização que
// já leem unidades de autoridade ou jurisdições.
//
//   sem banco — transação única, só acrescenta, só papel de sistema, os mesmos quinze perfis do catálogo em código;
//   com banco — base DESCARTÁVEL: `migrate deploy` sozinho cria a chave e não a dá a perfil fora dos quinze;
//     com os papéis de sistema no lugar, como em produção, entram EXATAMENTE os quinze pares; repetida não muda nada;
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
const KEY = "screen:registry.authorityUnits";
// Escrita à mão, nunca derivada do catálogo: perfil novo com a chave tem de passar por aqui.
const HOLDERS = [
  "auditor", "field_dispatcher", "field_technician", "legacy_consultation",
  "legacy_management_consultation", "legacy_release_operator", "legacy_unit_authority_manager", "legacy_unit_manager",
  "legacy_yard_operator", "legacy_yard_supervisor", "manager", "operator",
  "technician", "tenant_admin", "viewer",
];
const SQL = readFileSync(path.join(root, "prisma", "migrations", "20270106143500_grant_authority_units_screen", "migration.sql"), "utf8").replaceAll("\r\n", "\n");

test("órgãos e unidades: migração transacional, só concede, só aos quinze perfis de sistema", () => {
  const body = SQL.split("\n").filter((line) => line.trim() && !line.startsWith("--")).join("\n");
  assert.match(body, /^BEGIN;\n[\s\S]*\nCOMMIT;$/);
  assert.doesNotMatch(body, /\b(DELETE|UPDATE|DROP|TRUNCATE|ALTER)\b/i);
  assert.match(body, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(body, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  assert.match(body, /r\.tenant_id IS NULL/);
  const named = [...(/r\.key IN \(([^)]*)\)/.exec(body)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(named, HOLDERS);
  // Só quem já lê uma das duas coleções, menos os dois papéis de plataforma.
  const readers = Object.entries(ROLE_PERMISSIONS)
    .filter(([, keys]) => (keys as readonly string[]).some((key) => key === "authority_units:read" || key === "jurisdiction:read"))
    .map(([role]) => role);
  assert.deepEqual(readers.filter((role) => role !== "super_admin" && role !== "platform_admin").sort(), HOLDERS);
  const inCode = Object.entries(ROLE_PERMISSIONS).filter(([, keys]) => (keys as readonly string[]).includes(KEY)).map(([role]) => role).sort();
  assert.deepEqual(inCode, HOLDERS, "a migração e o catálogo em código concordam");
});

if (!connectionString) {
  test("órgãos e unidades: o ensaio com banco exige DATABASE_URL", { skip: "Defina DATABASE_URL (com CREATE DATABASE) para o ensaio." });
} else {
  test("órgãos e unidades: exatamente os quinze perfis ganham a chave, e repetir não muda nada", async () => {
    const databaseName = `orgaos_tela_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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
      const expected = HOLDERS.map((role) => `sistema|${role}|${KEY}`);

      // 1) Banco só migrado: a chave existe, e só perfil dos quinze pode tê-la (os do sistema antigo já existem aqui).
      assert.equal(await keyRows(), 1, "migrate deploy sozinho cria a chave");
      assert.deepEqual(withKey(await pairs()).filter((pair) => !expected.includes(pair)), [], "nenhum outro perfil recebe a chave");

      // 2) Os papéis de sistema nascem do provisionamento do deploy, que tem de concordar com a migração.
      execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
      assert.deepEqual(withKey(await pairs()), expected, "banco provisionado e catálogo concordam");

      // Volta ao estado de produção antes da migração (a retirada escrita nela) e um papel PRÓPRIO de organização homônimo.
      const tenantId = randomUUID();
      await client.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", [tenantId, `orgaos-${tenantId.slice(0, 8)}`]);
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

      // 4) A migração, duas vezes: entram os quinze pares e nada mais.
      for (const round of ["1ª vez", "2ª vez"]) {
        await client.query(SQL);
        const after = await pairs();
        assert.equal(await keyRows(), 1, round);
        assert.deepEqual(after.filter((pair) => !before.includes(pair)), expected, `${round}: só os quinze pares entram`);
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
