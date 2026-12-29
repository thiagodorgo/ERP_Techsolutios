// Drill da migração de filial obrigatória em bancos descartáveis separados.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import pg from "pg";

const migrations = path.resolve("prisma/migrations");
const prisma = createRequire(path.resolve("package.json")).resolve("prisma/build/index.js");

function migrate(url: string, args: string[]) {
  return spawnSync(process.execPath, [prisma, "migrate", ...args], {
    encoding: "utf8", env: { ...process.env, DATABASE_URL: url }, timeout: 900_000,
  });
}

function output(result: ReturnType<typeof migrate>) {
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}\n${result.error ?? ""}`;
}

test("T-10-db · CA-10 · a migração recusa nulo sem perda e aplica quando não há nulos", { timeout: 1_800_000 }, async () => {
  const matches = readdirSync(migrations).filter((name) => /^\d{14}_yard_branch_required$/.test(name));
  const migration = "20270110141500_yard_branch_required";
  assert.deepEqual(matches, [migration], "deve existir exatamente a migração de fechamento F3");

  const sourceUrl = process.env.DATABASE_URL;
  assert.ok(sourceUrl, "T-10-db exige DATABASE_URL de Postgres descartável");
  const admin = new pg.Client({ connectionString: sourceUrl });
  await admin.connect();
  const databases: string[] = [];
  try {
    async function createDatabase() {
      const name = `filial_f3_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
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
      // Reconstitui o esquema e histórico anteriores somente no banco descartável.
      await client.query('ALTER TABLE "yards" ALTER COLUMN "branch_id" DROP NOT NULL');
      const removed = await client.query('DELETE FROM "_prisma_migrations" WHERE migration_name = $1', [migration]);
      assert.equal(removed.rowCount, 1);
    }
    async function seedTenant(client: pg.Client): Promise<string> {
      const result = await client.query<{ id: string }>(
        "INSERT INTO tenants (name, slug) VALUES ('Drill F3', $1) RETURNING id", [randomUUID()],
      );
      return result.rows[0]!.id;
    }
    async function readYard(client: pg.Client, yard: string) {
      const result = await client.query("SELECT row_to_json(y) AS row FROM yards y WHERE id = $1", [yard]);
      assert.equal(result.rowCount, 1);
      return result.rows[0];
    }
    const states = async (client: pg.Client) => {
      const result = await client.query(
        `SELECT count(*)::int AS total,
           count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)::int AS failed,
           count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS finished,
           count(*) FILTER (WHERE rolled_back_at IS NOT NULL)::int AS rolled_back
         FROM _prisma_migrations WHERE migration_name = $1`, [migration],
      );
      return result.rows[0];
    };

    const broken = await createDatabase();
    try {
      await revert(broken.client);
      const tenant = await seedTenant(broken.client);
      const yard = (await broken.client.query("INSERT INTO yards (tenant_id, name, address) VALUES ($1, 'Drill F3', 'Teste') RETURNING id", [tenant])).rows[0].id;
      const before = await readYard(broken.client, yard);
      // O schema-engine pode ocultar a causa original ao reportar a transação abortada.
      // Prova independente do SQLSTATE exato no mesmo estado pré-migração, sem alterar o banco.
      await broken.client.query("BEGIN");
      await assert.rejects(
        broken.client.query('ALTER TABLE "yards" ALTER COLUMN "branch_id" SET NOT NULL'),
        (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "23502",
      );
      await broken.client.query("ROLLBACK");
      const failed = migrate(broken.connectionString, ["deploy"]);
      assert.notEqual(failed.status, 0, output(failed));
      assert.ok(output(failed).includes("Applying migration `" + migration + "`"));
      assert.match(output(failed), /23502|contains null values|current transaction is aborted/i);
      assert.deepEqual(await readYard(broken.client, yard), before);
      assert.deepEqual(await states(broken.client), { total: 1, failed: 1, finished: 0, rolled_back: 0 });
      const blocked = migrate(broken.connectionString, ["deploy"]);
      assert.notEqual(blocked.status, 0, output(blocked));
      assert.match(output(blocked), /P3009/);
      const resolved = migrate(broken.connectionString, ["resolve", "--rolled-back", migration]);
      assert.equal(resolved.status, 0, output(resolved));
      assert.deepEqual(await states(broken.client), { total: 1, failed: 0, finished: 0, rolled_back: 1 });
      assert.deepEqual(await readYard(broken.client, yard), before);
    } finally { await broken.client.end(); }

    const clean = await createDatabase();
    try {
      await revert(clean.client);
      const tenant = await seedTenant(clean.client);
      const branch = (await clean.client.query<{ id: string }>(
        "INSERT INTO branches (tenant_id, name, code) VALUES ($1, 'Filial F3', 'F3') RETURNING id", [tenant],
      )).rows[0]!.id;
      const yard = (await clean.client.query<{ id: string }>(
        "INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1, $2, 'Drill F3', 'Teste') RETURNING id",
        [tenant, branch],
      )).rows[0]!.id;
      const before = await readYard(clean.client, yard);
      for (const phase of ["sobe", "volta e sobe"]) {
        const deploy = migrate(clean.connectionString, ["deploy"]);
        assert.equal(deploy.status, 0, phase + ": " + output(deploy));
        assert.deepEqual(await states(clean.client), { total: 1, failed: 0, finished: 1, rolled_back: 0 }, phase);
        assert.deepEqual(await readYard(clean.client, yard), before, phase);
        await assert.rejects(
          clean.client.query("INSERT INTO yards (tenant_id, name, address) VALUES ($1, 'Drill F3', 'Teste')", [tenant]),
          { code: "23502" },
        );
        await assert.rejects(
          clean.client.query("UPDATE yards SET branch_id = NULL WHERE tenant_id = $1 AND id = $2", [tenant, yard]),
          { code: "23502" },
        );
        assert.deepEqual(await readYard(clean.client, yard), before, phase);
        if (phase === "sobe") {
          await revert(clean.client);
          assert.deepEqual(await readYard(clean.client, yard), before);
        }
      }
    } finally { await clean.client.end(); }
  } finally {
    for (const name of databases) await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  }
});
