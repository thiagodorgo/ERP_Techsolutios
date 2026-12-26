import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) {
  test("migração de duplicatas exige banco", { skip: "DATABASE_URL ausente" });
} else {
  test("migração preserva e identifica duplicatas antigas e protege novas áreas", async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const schema = `f16_${randomUUID().replaceAll("-", "")}`;
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await client.query(`CREATE TABLE yard_areas (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, yard_id uuid NOT NULL, parent_id uuid, name text NOT NULL)`);
      const tenant = randomUUID(), yard = randomUUID(), first = randomUUID(), second = randomUUID();
      await client.query("INSERT INTO yard_areas (id, tenant_id, yard_id, name) VALUES ($1,$3,$4,'duplicada'), ($2,$3,$4,'duplicada')", [first, second, tenant, yard]);
      const migration = await readFile(new URL("../prisma/migrations/20261229120000_yard_area_top_unique/migration.sql", import.meta.url), "utf8");
      await client.query(migration);
      const legacy = await client.query("SELECT id, enforce_top_name_unique FROM yard_areas ORDER BY id");
      assert.deepEqual(legacy.rows.map((row) => row.id).sort(), [first, second].sort());
      assert.ok(legacy.rows.every((row) => row.enforce_top_name_unique === false));
      const flagged = await client.query("SELECT id FROM yard_areas WHERE NOT enforce_top_name_unique ORDER BY id");
      assert.deepEqual(flagged.rows.map((row) => row.id).sort(), [first, second].sort());
      await client.query("INSERT INTO yard_areas (id, tenant_id, yard_id, name) VALUES ($1,$2,$3,'nova')", [randomUUID(), tenant, yard]);
      await assert.rejects(() => client.query("INSERT INTO yard_areas (id, tenant_id, yard_id, name) VALUES ($1,$2,$3,'nova')", [randomUUID(), tenant, yard]), (error: any) => error.code === "23505" && error.constraint === "yard_areas_parent_name_unique");
    } finally {
      await client.end();
    }
  });
}
