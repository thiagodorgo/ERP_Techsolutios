// F13 (B-CADASTROS-DEPOIS · CA-F13-4) — drill da migração credential_unit_not_null em bancos descartáveis.
// T-36: a migração sobe quando toda credencial tem vínculo inequívoco com a unidade; falha sem ele com o
// diagnóstico agregado (total e por status), preservando TODAS as linhas e status — nunca inventa unidade
// (sem backfill por nome/primeira opção/pátio único) nem apaga ou reescreve linha; ida/volta/nova ida e
// estado final (attnotnull no catálogo, insert/update sem unidade recusados com 23502).
// Mutações literais (vermelho sem o conserto, verde com ele):
// - M-36-CRED: retirar o DO de guarda da migração → o caso quebrado passa a falhar só com a mensagem
//   genérica do ALTER (sem "N credencial(is) sem unidade … por status") → T-36 VERMELHO.
// - M-36-BACKFILL: omitir o ALTER … SET NOT NULL (o passo que torna obrigatório) → no caso limpo o
//   attnotnull segue false e o insert sem unidade não é recusado → T-36 VERMELHO.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import pg from "pg";

const migrations = path.resolve("prisma/migrations");
const MIGRATION = "20270118090000_credential_unit_not_null";
const sql = readFileSync(path.join(migrations, MIGRATION, "migration.sql"), "utf8").replaceAll("\r\n", "\n");
const prisma = createRequire(path.resolve("package.json")).resolve("prisma/build/index.js");

function migrate(url: string, args: string[]) {
  return spawnSync(process.execPath, [prisma, "migrate", ...args], {
    encoding: "utf8", env: { ...process.env, DATABASE_URL: url }, timeout: 900_000,
  });
}

function output(result: ReturnType<typeof migrate>) {
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}\n${result.error ?? ""}`;
}

test("T-36 · CA-F13-4 · credential_unit_not_null é transacional, para com diagnóstico agregado e nunca preenche nem apaga", () => {
  const matches = readdirSync(migrations).filter((name) => /^\d{14}_credential_unit_not_null$/.test(name));
  assert.deepEqual(matches, [MIGRATION], "deve existir exatamente uma migração de fechamento F13");
  assert.ok(Number(MIGRATION.slice(0, 14)) > 20270114070000, "carimbo posterior a 20270114070000");
  assert.match(sql, /^--[\s\S]*?\nBEGIN;\n/);
  assert.match(sql, /\nCOMMIT;\s*$/);
  assert.match(sql, /ALTER TABLE "authority_credentials" ALTER COLUMN "authority_unit_id" SET NOT NULL;/);
  // A guarda mede as linhas sem unidade e PARA com o diagnóstico agregado (total e por status).
  assert.match(sql, /WHERE authority_unit_id IS NULL/);
  assert.match(sql, /RAISE EXCEPTION 'credential_unit_not_null: % credencial\(is\) sem unidade da autoridade \(por status: %\)/);
  assert.match(sql, /ERRCODE = '23502'/);
  // Nunca inventa unidade nem apaga/reescreve linha: nenhum DML de dados, nenhum DROP/TRUNCATE.
  assert.doesNotMatch(sql, /\bUPDATE\s+authority_credentials/i);
  assert.doesNotMatch(sql, /\bDELETE\s+FROM\s+(?!_prisma)/i);
  assert.doesNotMatch(sql, /\bINSERT\s+INTO/i);
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE)\b/i);
});

test("T-36 · CA-F13-4 · sobe com vínculo inequívoco, falha sem ele sem perder nada, ida/volta/nova ida e estado final", { timeout: 1_800_000 }, async () => {
  const sourceUrl = process.env.DATABASE_URL;
  assert.ok(sourceUrl, "T-36 exige DATABASE_URL de Postgres descartável");
  const admin = new pg.Client({ connectionString: sourceUrl });
  await admin.connect();
  const databases: string[] = [];
  try {
    async function createDatabase() {
      const name = `cred_f13_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
      databases.push(name);
      const url = new URL(sourceUrl!);
      url.pathname = `/${name}`;
      const connectionString = url.toString();
      const initial = migrate(connectionString, ["deploy"]);
      assert.equal(initial.status, 0, output(initial));
      const client = new pg.Client({ connectionString });
      await client.connect();
      return { client, connectionString };
    }
    async function revert(client: pg.Client) {
      // Reconstitui o esquema e o histórico anteriores somente no banco descartável.
      await client.query('ALTER TABLE "authority_credentials" ALTER COLUMN "authority_unit_id" DROP NOT NULL');
      const removed = await client.query('DELETE FROM "_prisma_migrations" WHERE migration_name = $1', [MIGRATION]);
      assert.equal(removed.rowCount, 1);
    }
    async function seedWorld(client: pg.Client) {
      const suffix = randomUUID().slice(0, 8);
      const tenant = (await client.query<{ id: string }>(
        "INSERT INTO tenants (name, slug) VALUES ('Drill F13', $1) RETURNING id", [`cred-f13-${suffix}`],
      )).rows[0]!.id;
      const branch = (await client.query<{ id: string }>(
        "INSERT INTO branches (tenant_id, name, code) VALUES ($1, 'Filial F13', $2) RETURNING id", [tenant, `F13-${suffix}`],
      )).rows[0]!.id;
      const yard = (await client.query<{ id: string }>(
        "INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1, $2, 'Pátio F13', 'Teste') RETURNING id",
        [tenant, branch],
      )).rows[0]!.id;
      const unit = (await client.query<{ id: string }>(
        "INSERT INTO authority_units (tenant_id, kind, name, default_yard_id) VALUES ($1, 'ORGAO', 'Órgão F13', $2) RETURNING id",
        [tenant, yard],
      )).rows[0]!.id;
      return { tenant, unit };
    }
    async function seedCredential(client: pg.Client, tenant: string, username: string, unitId: string | null, status: string) {
      return (await client.query<{ id: string }>(
        `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status, authority_unit_id)
         VALUES ($1, 'Autoridade F13', $2, 'scrypt$1024$8$1$c2FsdA$aGFzaA', $3, $4::uuid) RETURNING id`,
        [tenant, username, status, unitId],
      )).rows[0]!.id;
    }
    const readCredentials = async (client: pg.Client) => {
      const result = await client.query(
        "SELECT row_to_json(c) AS row FROM authority_credentials c ORDER BY username",
      );
      return result.rows;
    };
    // Ensaio de inventário SEM escrever: mede os grupos resolvidos e sem resolução com dados sintéticos.
    const inventory = async (client: pg.Client) => {
      const result = await client.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE authority_unit_id IS NOT NULL)::int AS resolved,
                count(*) FILTER (WHERE authority_unit_id IS NULL)::int AS unresolved
           FROM authority_credentials`,
      );
      return result.rows[0];
    };
    const notNullState = async (client: pg.Client) => {
      const result = await client.query<{ required: boolean }>(
        `SELECT attnotnull AS required FROM pg_attribute
          WHERE attrelid = 'public.authority_credentials'::regclass AND attname = 'authority_unit_id' AND NOT attisdropped`,
      );
      return result.rows[0];
    };
    const states = async (client: pg.Client) => {
      const result = await client.query(
        `SELECT count(*)::int AS total,
           count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS failed,
           count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS finished,
           count(*) FILTER (WHERE rolled_back_at IS NOT NULL)::int AS rolled_back
         FROM _prisma_migrations WHERE migration_name = $1`, [MIGRATION],
      );
      return result.rows[0];
    };

    // CASO QUEBRADO: há credencial sem unidade (inclusive REVOKED — desativação não resolve, emenda F13).
    const broken = await createDatabase();
    try {
      await revert(broken.client);
      const { tenant, unit } = await seedWorld(broken.client);
      await seedCredential(broken.client, tenant, "cred-com-unidade-1", unit, "ACTIVE");
      await seedCredential(broken.client, tenant, "cred-com-unidade-2", unit, "SUSPENDED");
      await seedCredential(broken.client, tenant, "cred-sem-unidade-ativa", null, "ACTIVE");
      // Duas no mesmo status: o total conta credenciais, não status.
      await seedCredential(broken.client, tenant, "cred-sem-unidade-ativa-2", null, "ACTIVE");
      await seedCredential(broken.client, tenant, "cred-sem-unidade-revogadas", null, "REVOKED");
      assert.deepEqual(await inventory(broken.client), { total: 5, resolved: 2, unresolved: 3 });
      const before = await readCredentials(broken.client);
      // O schema-engine pode ocultar a causa original ao reportar a transação abortada.
      // Prova independente do SQLSTATE exato no mesmo estado pré-migração, sem alterar o banco.
      await broken.client.query("BEGIN");
      await assert.rejects(
        broken.client.query('ALTER TABLE "authority_credentials" ALTER COLUMN "authority_unit_id" SET NOT NULL'),
        (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "23502",
      );
      await broken.client.query("ROLLBACK");
      // Erro CLARO: diagnóstico agregado com o total e a contagem por status (M-36-CRED mata esta prova). O texto é lido da
      // própria migração, pela conexão: a linha de comando do Prisma só repassa "current transaction is aborted".
      const refusal: unknown = await broken.client.query(sql).then(() => undefined, (error: unknown) => error);
      await broken.client.query("ROLLBACK");
      assert.ok(refusal instanceof pg.DatabaseError, "a migração recusa credencial sem unidade");
      assert.equal(refusal.code, "23502");
      assert.match(refusal.message, /credential_unit_not_null: 3 credencial\(is\) sem unidade da autoridade/);
      assert.match(refusal.message, /por status: ACTIVE: 2, REVOKED: 1/);
      const failed = migrate(broken.connectionString, ["deploy"]);
      assert.notEqual(failed.status, 0, output(failed));
      assert.ok(output(failed).includes("Applying migration `" + MIGRATION + "`"));
      assert.match(output(failed), /23502|contains null values|current transaction is aborted/i);
      // Nada se perde: todas as linhas e status preservados, nenhuma reescrita.
      assert.deepEqual(await readCredentials(broken.client), before);
      assert.deepEqual(await inventory(broken.client), { total: 5, resolved: 2, unresolved: 3 });
      assert.deepEqual(await states(broken.client), { total: 1, failed: 1, finished: 0, rolled_back: 0 });
      const blocked = migrate(broken.connectionString, ["deploy"]);
      assert.notEqual(blocked.status, 0, output(blocked));
      assert.match(output(blocked), /P3009/);
      const resolved = migrate(broken.connectionString, ["resolve", "--rolled-back", MIGRATION]);
      assert.equal(resolved.status, 0, output(resolved));
      assert.deepEqual(await states(broken.client), { total: 1, failed: 0, finished: 0, rolled_back: 1 });
      assert.deepEqual(await readCredentials(broken.client), before);
    } finally { await broken.client.end(); }

    // CASO LIMPO: toda credencial tem vínculo inequívoco (inclusive histórica SUSPENDED/REVOKED) — sobe.
    const clean = await createDatabase();
    try {
      await revert(clean.client);
      const { tenant, unit } = await seedWorld(clean.client);
      await seedCredential(clean.client, tenant, "cred-ativa", unit, "ACTIVE");
      await seedCredential(clean.client, tenant, "cred-revogada", unit, "REVOKED");
      await seedCredential(clean.client, tenant, "cred-suspensa", unit, "SUSPENDED");
      assert.deepEqual(await inventory(clean.client), { total: 3, resolved: 3, unresolved: 0 });
      const before = await readCredentials(clean.client);
      for (const phase of ["sobe", "volta e sobe"]) {
        const deploy = migrate(clean.connectionString, ["deploy"]);
        assert.equal(deploy.status, 0, phase + ": " + output(deploy));
        assert.deepEqual(await states(clean.client), { total: 1, failed: 0, finished: 1, rolled_back: 0 }, phase);
        assert.deepEqual(await readCredentials(clean.client), before, phase);
        // Estado final: NOT NULL no catálogo (M-36-BACKFILL mata esta prova) e escrita sem unidade recusada.
        assert.deepEqual(await notNullState(clean.client), { required: true }, phase);
        await assert.rejects(
          clean.client.query(
            `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, status)
             VALUES ($1, 'Autoridade F13', 'cred-tardia', 'scrypt$1024$8$1$c2FsdA$aGFzaA', 'ACTIVE')`,
            [tenant],
          ),
          { code: "23502" },
        );
        await assert.rejects(
          clean.client.query("UPDATE authority_credentials SET authority_unit_id = NULL WHERE tenant_id = $1", [tenant]),
          { code: "23502" },
        );
        assert.deepEqual(await readCredentials(clean.client), before, phase);
        if (phase === "sobe") {
          await revert(clean.client);
          // No prefixo anterior o nulo intencional continua possível (C-28: a resolução vem do de-para
          // aprovado antes da janela, nunca de um preenchimento inventado pela migração).
          assert.deepEqual(await notNullState(clean.client), { required: false });
          assert.deepEqual(await readCredentials(clean.client), before);
        }
      }
    } finally { await clean.client.end(); }
  } finally {
    for (const name of databases) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  }
});
