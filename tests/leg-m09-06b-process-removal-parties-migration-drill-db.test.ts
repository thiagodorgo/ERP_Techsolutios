import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

// B-LEG-M09-06 — drill da 20270113100000_process_removal_parties: aditiva, em transação única, e cada prefixo volta inteiro.
const MIGRATION = "20270113100000_process_removal_parties";
const sql = readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), "utf8");
const statements = sql.replace(/^\s*--.*$/gm, "").split(";").map((statement) => statement.trim()).filter(Boolean);

test("migração dos vínculos da remoção é aditiva e transacional, com chaves pela organização", () => {
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-1), "COMMIT");
  assert.equal(statements.filter((statement) => /^(BEGIN|COMMIT|ROLLBACK|END)\b/i.test(statement)).length, 2);
  for (const [column, target] of [["supplier_id", "suppliers"], ["tow_driver_id", "tow_drivers"], ["authority_credential_id", "authority_credentials"]]) {
    assert.match(sql, new RegExp(`FOREIGN KEY \\("tenant_id", "${column}"\\) REFERENCES "${target}"\\("tenant_id", "id"\\)\\s+ON DELETE RESTRICT`));
  }
  assert.doesNotMatch(statements.join(";"), /\b(DROP|TRUNCATE|DELETE FROM|ALTER COLUMN|NOT NULL)\b/i);
});

const url = process.env.DATABASE_URL;
test("cada prefixo da migração volta inteiro e o fim tem as colunas e as travas", { skip: url ? false : "Executado no backend-postgres do CI." }, async () => {
  const db = createPrismaClient(url!);
  const rollback = new Error("rollback do drill");
  try {
    const schema = `m0906b_${randomUUID().replaceAll("-", "")}`;
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      for (const table of ["suppliers", "tow_drivers", "authority_credentials", "impound_processes", "provider_vehicles"]) {
        await tx.$executeRawUnsafe(`CREATE TABLE "${table}" (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id))`);
      }
      const objects = async () => (await tx.$queryRaw<Array<{ name: string }>>`
        SELECT table_name || '.' || column_name AS name FROM information_schema.columns WHERE table_schema = ${schema}
        UNION ALL SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = ${schema}
        UNION ALL SELECT indexname FROM pg_indexes WHERE schemaname = ${schema}
        ORDER BY 1`).map((row) => row.name);
      const initial = await objects();
      const writes = statements.slice(1, -1);
      for (let length = 1; length <= writes.length; length++) {
        await tx.$executeRaw`SAVEPOINT prefixo`;
        for (const write of writes.slice(0, length)) await tx.$executeRawUnsafe(write);
        await assert.rejects(tx.$queryRaw`SELECT 1 / 0`, /division by zero/);
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT prefixo`;
        await tx.$executeRaw`RELEASE SAVEPOINT prefixo`;
        assert.deepEqual(await objects(), initial, `prefixo ${length}`);
      }
      for (const write of writes) await tx.$executeRawUnsafe(write);
      assert.equal((await objects()).length, initial.length + 6 + 4 + 3);

      const indexes = await tx.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE schemaname = ${schema} AND tablename = 'impound_processes'
          AND indexname IN (
            'impound_processes_tenant_id_authority_credential_id_idx',
            'impound_processes_tenant_id_supplier_id_idx',
            'impound_processes_tenant_id_tow_driver_id_idx'
          )
        ORDER BY indexname
      `;
      const indexDefinitions = indexes.map(({ indexname, indexdef }) => ({
        indexname,
        indexdef: indexdef
          .replaceAll(`"${schema}".`, "")
          .replaceAll(`${schema}.`, "")
          .replace(/\s+/g, " ")
          .trim(),
      }));
      assert.deepEqual(indexDefinitions, ["authority_credential_id", "supplier_id", "tow_driver_id"].map((column) => {
        const indexname = `impound_processes_tenant_id_${column}_idx`;
        return { indexname, indexdef: `CREATE INDEX ${indexname} ON impound_processes USING btree (tenant_id, ${column})` };
      }));

      const [tenant, otherTenant, supplier] = [randomUUID(), randomUUID(), randomUUID()];
      await tx.$executeRaw`INSERT INTO suppliers (id, tenant_id) VALUES (${supplier}::uuid, ${tenant}::uuid)`;
      const refused = async (write: () => Promise<unknown>, message: RegExp) => {
        await tx.$executeRaw`SAVEPOINT recusa`;
        await assert.rejects(write(), message);
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT recusa`;
      };
      await tx.$executeRaw`INSERT INTO impound_processes (id, tenant_id, supplier_id) VALUES (gen_random_uuid(), ${tenant}::uuid, ${supplier}::uuid)`;
      await refused(() => tx.$executeRaw`INSERT INTO impound_processes (id, tenant_id, supplier_id) VALUES (gen_random_uuid(), ${otherTenant}::uuid, ${supplier}::uuid)`, /impound_processes_tenant_id_supplier_id_fkey/);
      await refused(() => tx.$executeRaw`INSERT INTO provider_vehicles (id, tenant_id, trailer_plate) VALUES (gen_random_uuid(), ${tenant}::uuid, 'abc-1')`, /provider_vehicles_trailer_plate_chk/);
      await refused(() => tx.$executeRaw`INSERT INTO provider_vehicles (id, tenant_id, trailer_plate) VALUES (gen_random_uuid(), ${tenant}::uuid, 'A123')`, /provider_vehicles_trailer_plate_chk/);
      await tx.$executeRaw`INSERT INTO provider_vehicles (id, tenant_id, trailer_plate) VALUES (gen_random_uuid(), ${tenant}::uuid, 'AB123')`;
      throw rollback;
    }, { timeout: 60_000 }), (error: unknown) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
