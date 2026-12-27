import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { Prisma } from "@prisma/client";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";

const migration = "20270104100000_fiscal_manual_documents";
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("drill da nota fiscal manual exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  const client = createPrismaClient(connectionString);
  after(() => client.$disconnect());

  test("cada prefixo da migração da nota manual reverte por inteiro", async () => {
    const source = readFileSync(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
    const statements = splitStatements(source);
    assert.equal(statements[0]?.code, "BEGIN");
    assert.equal(statements.at(-1)?.code, "COMMIT");
    const body = statements.slice(1, -1);
    assert.ok(body.length > 1);
    const schema = `n9_drill_${randomUUID().replaceAll("-", "")}`;

    for (let length = 1; length <= body.length; length += 1) {
      await assert.rejects(client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}", pg_catalog`);
        await tx.$executeRaw`CREATE TABLE tenants (id uuid PRIMARY KEY)`;
        await tx.$executeRaw`CREATE TABLE impound_processes (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id))`;
        await tx.$executeRaw`CREATE TABLE yards (tenant_id uuid, id uuid, PRIMARY KEY (tenant_id, id))`;
        for (const statement of body.slice(0, length)) {
          await tx.$executeRawUnsafe(statement.text);
        }
        const [table] = await tx.$queryRaw<[{ name: string | null }]>`
          SELECT to_regclass('fiscal_manual_documents')::text AS name
        `;
        assert.equal(table.name, "fiscal_manual_documents");
        await tx.$queryRaw`SELECT 1 / 0`;
      }), (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2010" &&
        (error.meta?.driverAdapterError as { cause?: { originalCode?: string } } | undefined)?.cause?.originalCode === "22012", `prefixo ${length} chega ao erro injetado`);
      const [table] = await client.$queryRaw<[{ name: string | null }]>`
        SELECT to_regclass(${`${schema}.fiscal_manual_documents`})::text AS name
      `;
      assert.equal(table.name, null, `prefixo ${length} não deixa tabela`);
    }
  });
}
