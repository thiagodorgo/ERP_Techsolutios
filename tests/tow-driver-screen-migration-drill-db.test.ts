import { withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { dropDisposableGlobalRoles, ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

// B-CADASTROS-COMPLETOS (F9) — drill da migração que provisiona a chave da tela Cadastro de Guincheiros.
// A parte de banco roda num banco já migrado e precisa de DATABASE_URL.
const MIGRATION_NAME = "20261225130000_grant_tow_driver_screen";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const PERMISSION = "screen:registry.guincheiros";
const ROLES = [
  "super_admin",
  "platform_admin",
  "tenant_admin",
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_finance",
] as const;

const readSql = async (): Promise<string> => (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");

/** A volta escrita no arquivo (linhas comentadas depois do COMMIT), pronta para executar. */
function downSql(sql: string): string {
  const block = sql.slice(sql.indexOf("-- VOLTA"));
  return block.split("\n").slice(1).map((line) => line.replace(/^-- /, "")).join("\n").trim();
}

test("guincheiros: migração da tela é transacional, aditiva, idempotente e tem a volta escrita", async () => {
  const sql = await readSql();
  const executable = sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--"));
  assert.equal(executable[0]?.trim(), "BEGIN;");
  assert.equal(executable.at(-1)?.trim(), "COMMIT;");
  assert.doesNotMatch(executable.join("\n"), /\b(?:DROP|TRUNCATE|DELETE)\b/i);
  assert.match(sql, /ON CONFLICT \(key\) DO NOTHING/);
  assert.match(sql, /ON CONFLICT \(role_id, permission_id\) DO NOTHING/);
  for (const role of ROLES) assert.match(sql, new RegExp(`'${role}'`));
  assert.match(downSql(sql), /^BEGIN;\nDELETE FROM role_permissions[\s\S]*DELETE FROM permissions[\s\S]*COMMIT;$/);
});

if (!process.env.DATABASE_URL) {
  test("guincheiros · drill da tela exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  test("guincheiros: ida, repetição, falha no meio (nada fica), volta e nova ida", async () => {
    const { Client } = await import("pg");
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(process.env.DATABASE_URL!);
    const createdRoles: string[] = [];
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const sql = await readSql();
    const granted = async (): Promise<string[]> => (await client.query(
      `SELECT r.key AS role FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
        WHERE r.tenant_id IS NULL AND p.key = $1 ORDER BY r.key`,
      [PERMISSION],
    )).rows.map((row: { role: string }) => row.role);
    const keys = async (): Promise<number> => (await client.query("SELECT count(*)::int AS n FROM permissions WHERE key = $1", [PERMISSION])).rows[0].n;
    // Tudo roda numa transação desfeita no fim: os outros arquivos de teste nunca veem a chave sumir.
    const body = (text: string): string => text.split("\n").filter((line) => !/^(BEGIN|COMMIT);$/.test(line.trim())).join("\n");
    try {
      await withPlatformAdminFixtureLock(admin, async () => {
        try {
          // Papel de sistema nasce só pelo helper (sob a trava do provisionamento), antes da transação do drill.
          for (const role of ROLES) {
            const ensured = await ensureSharedGlobalRole(admin, { key: role, name: role });
            if (ensured.created) createdRoles.push(ensured.id);
          }
          await client.query("BEGIN");
          await client.query(body(downSql(sql)));
          assert.equal(await keys(), 0, "a volta tira a chave e as concessões");

          // Falha depois do primeiro INSERT: o ponto de retorno desfaz o que o prefixo gravou.
          await client.query("SAVEPOINT prefixo");
          const broken = `${body(sql.slice(0, sql.indexOf("INSERT INTO role_permissions")))}\nSELECT 1/0;`;
          await assert.rejects(client.query(broken), /division by zero/);
          await client.query("ROLLBACK TO SAVEPOINT prefixo");
          assert.equal(await keys(), 0, "prefixo que falhou não deixa a chave");

          await client.query(body(sql));
          assert.deepEqual(await granted(), [...ROLES].sort());
          await client.query(body(sql));
          assert.deepEqual(await granted(), [...ROLES].sort(), "repetir não duplica");
        } finally {
          await client.query("ROLLBACK").catch(() => undefined);
          await client.end();
          // Só sai o descartável (`platform_admin`) que este teste criou; papel provisionado fica.
          await dropDisposableGlobalRoles(admin, createdRoles);
        }
      });
    } finally {
      await admin.$disconnect();
    }
  });
}
