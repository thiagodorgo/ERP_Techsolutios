// B-OPERADOR-VE-DEBITOS-LIBERACAO, T-06 — a concessão medida em base DESCARTÁVEL, migrada e provisionada como a
// produção: a migração muda EXATAMENTE os dois, repetida não muda nada, cortada no meio não deixa nada e a volta tira só os
// dois; o papel próprio de uma organização e a negação individual não são tocados.
import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const ROLE = "legacy_yard_operator";
const PAIRS = ["charging:read", "screen:impound_charges"].map((key) => `sistema|${ROLE}|${key}`);

function migrationSql(): string {
  const found = readdirSync(path.join(root, "prisma", "migrations")).filter((name) => name.endsWith("_grant_yard_operator_debts"));
  assert.equal(found.length, 1, "exatamente uma migração *_grant_yard_operator_debts");
  return readFileSync(path.join(root, "prisma", "migrations", found[0]!, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
}

test("T-06 migração: transação única, só concede, só papel de sistema", () => {
  const body = migrationSql().split("\n").filter((line) => line.trim() && !line.startsWith("--")).join("\n");
  assert.match(body, /^BEGIN;\n[\s\S]*\nCOMMIT;$/);
  assert.doesNotMatch(body, /\b(DELETE|UPDATE|DROP|TRUNCATE|ALTER)\b/i);
  assert.match(body, /r\.tenant_id IS NULL/);
  assert.match(body, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
});

if (!connectionString) {
  test("T-06 com banco exige DATABASE_URL", { skip: "Defina DATABASE_URL (com CREATE DATABASE) para o drill." });
} else {
  test("a concessao muda so dois pares", async () => {
    const databaseName = `operador_debitos_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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
               FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id ORDER BY 1`,
          )
        ).rows.map((row) => row.pair);
      const minus = (left: readonly string[], right: readonly string[]) => left.filter((pair) => !right.includes(pair));

      // 1) `charging:read` é chave antiga: nasce do provisionamento, não de migração (lista congelada em
      //    tests/permission-catalog-migration-parity.test.ts). Banco só migrado recebe o par da chave que já existe nele;
      //    provisionado, como a produção, tem os dois.
      const known = (await client.query<{ key: string }>("SELECT key FROM permissions")).rows.map((row) => row.key);
      // D01 cria charging:read depois do grant histórico e repõe explicitamente o par.
      assert.ok(known.includes("charging:read"), "o pacote cria a chave antiga");
      assert.deepEqual(minus(PAIRS, await pairs()), [], "migração do pacote completa a concessão histórica");
      const provision = () => execFileSync(process.execPath, ["--import", "tsx", "scripts/provision-rbac.ts"], { cwd: root, env, stdio: "pipe", timeout: 900_000 });
      provision();
      const deployed = await pairs();
      assert.deepEqual(minus(PAIRS, deployed), [], "provisionado, os dois pares estão lá");

      // 2) Papel PRÓPRIO de organização com o mesmo nome e uma negação individual: nenhum dos dois é da migração.
      const tenantId = randomUUID();
      const userId = randomUUID();
      await client.query("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $2)", [tenantId, `operador-${tenantId.slice(0, 8)}`]);
      await client.query("INSERT INTO roles (id, tenant_id, key, name, scope) VALUES ($1::uuid, $2::uuid, $3, $3, 'tenant')", [randomUUID(), tenantId, ROLE]);
      await client.query("INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, 'Negado', $3, 'active')", [
        userId,
        tenantId,
        `${userId}@example.invalid`,
      ]);
      await client.query(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
         SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = 'charging:read'`,
        [tenantId, userId],
      );
      const denials = async () =>
        (await client.query("SELECT md5(string_agg(g::text, '|' ORDER BY g.id)) AS seal, count(*)::int AS n FROM user_permission_grants g")).rows[0];
      const denialsBefore = await denials();
      assert.equal(denialsBefore.n, 1);

      // 3) A volta escrita na migração tira só os dois; repetida, não tira mais nada.
      const sql = migrationSql();
      const rollback = sql.split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n");
      assert.match(rollback, /DELETE FROM role_permissions/, "a volta atrás está escrita na migração");
      for (const round of ["1ª volta", "2ª volta"]) {
        await client.query(rollback);
        assert.deepEqual(minus(deployed, await pairs()), PAIRS, `${round}: saem só os dois`);
      }
      const before = await pairs();

      // 4) Corte no meio: a falha antes do COMMIT não deixa concessão nenhuma.
      const cut = sql.replace(/\nCOMMIT;/, "\nSELECT 1/0;\nCOMMIT;");
      assert.notEqual(cut, sql);
      await assert.rejects(client.query(cut), /division by zero/);
      await client.query("ROLLBACK");
      assert.deepEqual(await pairs(), before, "corte no meio: nada gravado");

      // 5) A migração, duas vezes: entram os dois pares e nada mais, nem no papel próprio da organização.
      for (const round of ["1ª vez", "2ª vez"]) {
        await client.query(sql);
        const after = await pairs();
        assert.deepEqual(minus(after, before), PAIRS, `${round}: só os dois pares entram`);
        assert.equal(after.length, before.length + 2, `${round}: nenhum par sai nem se repete`);
      }
      assert.deepEqual(await denials(), denialsBefore, "a negação individual fica como estava");

      // 6) Banco provisionado e catálogo concordam sobre o perfil inteiro.
      provision();
      const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
      assert.deepEqual(
        (await pairs()).filter((pair) => pair.startsWith(`sistema|${ROLE}|`)).map((pair) => pair.split("|")[2]!).sort(),
        [...(ROLE_PERMISSIONS as Record<string, readonly string[]>)[ROLE]!].sort(),
      );
    } finally {
      if (connected) await client.end().catch(() => undefined);
      await rootAdmin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootAdmin.$disconnect();
    }
  });
}
