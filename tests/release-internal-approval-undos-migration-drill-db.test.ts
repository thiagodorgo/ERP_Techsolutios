// B-AUTORIZACAO-INTERNA-DESFAZER (T-09) — ensaio da migração 20261224120000_release_internal_approval_undos em base DESCARTÁVEL:
// `migrate deploy` cria a tabela e mais nada; a história não se altera nem se apaga; outra organização não a lê nem grava nela;
// cortada em qualquer ponto não deixa resto; a volta escrita na migração tira só o que ela criou.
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const connectionString = process.env.DATABASE_URL?.trim();
const MIGRATION = "20261224120000_release_internal_approval_undos";
const TABLE = "release_internal_approval_undos";
/** Dependente mais nova: põe gatilho de guarda nesta tabela e tem de sair antes da volta do bloco. */
const PURGE_LIVE_REFERENCES = "20270114070100_attachment_purge_live_references";

const migrationSql = (): string => readFileSync(path.join(root, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const withoutComments = (sql: string): string => sql.split("\n").filter((line) => line.trim() && !line.trimStart().startsWith("--")).join("\n");
/** O rodapé de rollback de uma migração, pelo mecanismo dos ensaios: as linhas `--   `. */
const rollbackFooter = (migration: string): string => readFileSync(path.join(root, "prisma", "migrations", migration, "migration.sql"), "utf8")
  .replaceAll("\r\n", "\n").split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n");

test("so a tabela nova, e ela nao se altera (texto): transação única, só a tabela nova", () => {
  const body = withoutComments(migrationSql());
  assert.match(body, /^BEGIN;\n[\s\S]*\nCOMMIT;$/);
  // Lista fechada do que uma sentença pode começar fazendo: concessão, carga de dados ou retirada não têm como entrar.
  const allowed = /^(BEGIN|COMMIT|CREATE (TABLE|UNIQUE INDEX|INDEX|TRIGGER|POLICY|OR REPLACE FUNCTION)|ALTER TABLE|DROP POLICY IF EXISTS)\b/;
  for (const statement of body.replace(/\$\$[\s\S]*?\$\$/g, "").split(";").map((piece) => piece.trim()).filter(Boolean)) assert.match(statement, allowed);
  const altered = [...body.matchAll(/ALTER TABLE "([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(altered)], [TABLE]);
  for (const [name] of body.matchAll(/(?<=")release_internal_approval_undos_\w+(?=")/g)) assert.ok(name.length <= 63, `${name}: o PostgreSQL cortaria este nome`);
});

if (!connectionString) {
  test("so a tabela nova, e ela nao se altera exige DATABASE_URL", { skip: "Defina DATABASE_URL (com CREATE DATABASE) para o ensaio." });
} else {
  test("so a tabela nova, e ela nao se altera", async () => {
    const databaseName = `desfaz_ensaio_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const target = new URL(connectionString);
    target.pathname = `/${databaseName}`;
    const rootClient = new pg.Client({ connectionString });
    const client = new pg.Client({ connectionString: target.toString() });
    let connected = false;
    await rootClient.connect();
    try {
      await rootClient.query(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const cli = createRequire(path.join(root, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [cli, "migrate", "deploy"], {
        cwd: root, env: { ...process.env, DATABASE_URL: target.toString() }, stdio: "pipe", timeout: 900_000,
      });
      await client.connect();
      connected = true;

      const list = async (sql: string): Promise<string[]> => (await client.query<{ line: string }>(sql)).rows.map((row) => row.line);
      /** Todo objeto do esquema, com a definição: tabelas e RLS, colunas, restrições, índices, gatilhos, funções e políticas. */
      const catalog = async () => list(
        `SELECT 'tabela ' || relname || ' ' || relrowsecurity || ' ' || relforcerowsecurity AS line FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
         UNION ALL SELECT 'coluna ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '-') FROM information_schema.columns WHERE table_schema = 'public'
         UNION ALL SELECT 'restricao ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
         UNION ALL SELECT 'indice ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
         UNION ALL SELECT 'gatilho ' || pg_get_triggerdef(t.oid) FROM pg_trigger t WHERE NOT tgisinternal
         UNION ALL SELECT 'funcao ' || proname || ' ' || prosecdef || ' ' || md5(prosrc) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
         UNION ALL SELECT 'politica ' || tablename || ' ' || policyname || ' ' || coalesce(qual, '-') || ' ' || coalesce(with_check, '-') FROM pg_policies WHERE schemaname = 'public'
         ORDER BY 1`);

      // 1) Banco SÓ migrado: o que nasceu, por nome.
      // A volta desfaz da mais nova para a mais antiga: primeiro a dependente (070100), pelo rodapé
      // dela — sem CASCADE. Senão o DROP TABLE ... CASCADE do rodapé do bloco leva junto o gatilho
      // de guarda que a 070100 pôs nesta tabela, o created ganha um gatilho que não é do bloco e o
      // "refeita, fica igual" não tem como recriá-lo (re-aplicar o bloco não re-aplica a 070100).
      const purgeRollback = rollbackFooter(PURGE_LIVE_REFERENCES);
      assert.match(purgeRollback, /DROP TRIGGER[\s\S]*DROP FUNCTION[\s\S]*DROP COLUMN/, "rodapé da dependente");
      await client.query(purgeRollback);
      const sql = migrationSql();
      const rollback = sql.split("\n").filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n");
      assert.match(rollback, /DROP TABLE[\s\S]*DROP FUNCTION/);
      const after = await catalog();
      await client.query(rollback);
      const before = await catalog();
      const created = after.filter((line) => !before.includes(line));
      assert.deepEqual(before.filter((line) => !after.includes(line)), [], "a migração não tira nem muda nada");
      assert.deepEqual(created.filter((line) => !line.includes(TABLE)), [], "tudo o que nasceu é da tabela nova");
      assert.deepEqual(created.filter((line) => /^(tabela|gatilho|politica)/.test(line)).map((line) => line.split(" ")[0]), ["gatilho", "politica", "tabela"]);
      assert.ok(created.includes(`tabela ${TABLE} true true`), "RLS ligada e forçada");
      const names = (kind: string) => created.filter((line) => line.startsWith(`${kind} `)).map((line) => line.split(" ")[kind === "restricao" ? 2 : 1]);
      assert.deepEqual(names("coluna").map((name) => name!.split(".")[1]).sort(), [
        "approved_at", "approved_by", "authority_note", "authority_reference", "client_action_id", "created_at", "document_id", "id", "reason", "release_id",
        "request_hash", "same_person_reason", "tenant_id", "undone_at", "undone_by",
      ]);
      assert.deepEqual(names("indice").sort(), ["pkey", "release_approved_at_key", "tenant_id_approved_by_idx", "tenant_id_document_id_idx", "tenant_id_id_key", "undone_by_action_key"].map((name) => `${TABLE}_${name}`));
      const links = created.filter((line) => line.includes("FOREIGN KEY"));
      assert.equal(links.length, 5);
      for (const link of links) assert.match(link, /ON DELETE RESTRICT$/);
      assert.equal(links.filter((link) => /FOREIGN KEY \(tenant_id, \w+\)/.test(link)).length, 4, "ligações compostas por organização");

      // 2) Cortes no meio: a transação única não deixa resto.
      const statements = withoutComments(sql).match(/^(CREATE|ALTER|DROP|COMMIT)\b.*$/gm)!;
      assert.ok(statements.length >= 15);
      for (const statement of new Set(statements)) {
        const cut = sql.replace(`\n${statement}`, () => `\nSELECT 1/0;\n${statement}`);
        assert.notEqual(cut, sql, statement);
        await assert.rejects(client.query(cut), /division by zero/, statement);
        await client.query("ROLLBACK");
        assert.deepEqual(await catalog(), before, `corte antes de ${statement}`);
      }
      await client.query(sql);
      assert.deepEqual(await catalog(), after, "refeita, fica igual");

      // 3) Uma linha de cada organização: não se altera, não se apaga, e uma não vê a outra.
      const one = async (text: string, ...params: unknown[]): Promise<string> => (await client.query<{ id: string }>(text, params)).rows[0]!.id;
      const seed = async (tag: string) => {
        const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, `${databaseName}-${tag}`);
        const userId = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Pessoa', $2, 'active') RETURNING id`, tenantId, `${tag}@example.invalid`);
        const profile = await one(
          `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap) VALUES ($1::uuid, 'P', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`, tenantId);
        const processId = await one(
          `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, status, origin_authority) VALUES ($1::uuid, $2::uuid, 'ENS0001', 'RELEASE_IN_PROGRESS', 'Órgão') RETURNING id`, tenantId, profile);
        const releaseId = await one(`INSERT INTO impound_releases (tenant_id, process_id, status) VALUES ($1::uuid, $2::uuid, 'IN_PROGRESS') RETURNING id`, tenantId, processId);
        return { tenantId, userId, releaseId };
      };
      type Seed = Awaited<ReturnType<typeof seed>>;
      const insert = (row: Seed, changes: { reason?: string; approvedAt?: string; action?: string; releaseId?: string } = {}) => client.query(
        `INSERT INTO ${TABLE} (tenant_id, release_id, approved_at, undone_by, undone_at, reason, client_action_id, request_hash)
         VALUES ($1::uuid, $2::uuid, $3::timestamptz, $4::uuid, now(), $5, $6::uuid, repeat('a', 64))`,
        [row.tenantId, changes.releaseId ?? row.releaseId, changes.approvedAt ?? "2026-12-23T10:00:00Z", row.userId, changes.reason ?? "Motivo", changes.action ?? randomUUID()]);
      const [a, b] = [await seed("a"), await seed("b")];
      const action = randomUUID();
      await insert(a, { action });
      await insert(b);
      const rows = async () => (await client.query(`SELECT * FROM ${TABLE} ORDER BY id`)).rows;
      const kept = await rows();
      for (const statement of [`UPDATE ${TABLE} SET reason = 'Outro'`, `DELETE FROM ${TABLE}`]) await assert.rejects(client.query(statement), /append-only/, statement);
      await assert.rejects(insert(a), /release_approved_at_key/, "a mesma autorização não se desfaz duas vezes");
      await assert.rejects(insert(a, { action, approvedAt: "2026-12-23T11:00:00Z" }), /undone_by_action_key/);
      await assert.rejects(insert(a, { reason: "  ", approvedAt: "2026-12-23T12:00:00Z" }), /reason_present_chk/);
      await assert.rejects(insert(a, { releaseId: b.releaseId }), /release_id_fkey/, "liberação de outra organização");
      await assert.rejects(client.query(`DELETE FROM impound_releases WHERE id = $1::uuid`, [a.releaseId]), /violates/, "a liberação citada não se apaga");
      assert.deepEqual(await rows(), kept);

      const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
      const { createPrismaClient } = await import("../src/database/pg-connection.js");
      const { withTenantRls } = await import("../src/database/rls.js");
      const admin = createPrismaClient(target.toString());
      let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
      try {
        role = await createEphemeralRole(admin, target.toString());
        const app = role.client;
        for (const [own, other] of [[a, b], [b, a]] as const) {
          const visible = await withTenantRls(app, own.tenantId, (tx) => tx.releaseInternalApprovalUndo.findMany({ select: { tenant_id: true } }));
          assert.deepEqual(visible, [{ tenant_id: own.tenantId }]);
          await assert.rejects(withTenantRls(app, own.tenantId, (tx) => tx.releaseInternalApprovalUndo.create({
            data: {
              tenant_id: other.tenantId, release_id: other.releaseId, approved_at: new Date(), undone_by: other.userId, undone_at: new Date(),
              reason: "Invasão", client_action_id: randomUUID(), request_hash: "b".repeat(64),
            },
          })), /row-level security/);
        }
        assert.deepEqual(await app.releaseInternalApprovalUndo.findMany(), [], "sem organização, nada aparece");
      } finally {
        await role?.drop();
        await admin.$disconnect();
      }
      assert.deepEqual(await rows(), kept);
    } finally {
      if (connected) await client.end().catch(() => undefined);
      await rootClient.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await rootClient.end();
    }
  });
}
