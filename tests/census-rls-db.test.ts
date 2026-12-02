import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { evaluateRlsCensus, readRegistry, tenantModels, type RlsCatalogRow } from "./helpers/census-db.js";

const databaseUrl = process.env.DATABASE_URL?.trim();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const exceptions = readRegistry(path.join(root, "tests/fixtures/census-contracts/rls/exceptions"), "exceptions");
const sqlOnly = readRegistry(path.join(root, "tests/fixtures/census-contracts/rls/sql-only"), "tables");

test(
  "censo RLS: identidade e flags das tabelas tenant-scoped",
  { skip: !databaseUrl && "DATABASE_URL ausente", timeout: 120_000 },
  async () => {
    assert.ok(databaseUrl);
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
    try {
      const rows = await client.$queryRaw<RlsCatalogRow[]>`
        SELECT c.relname AS table,
               bool_or(a.attname = 'tenant_id' AND a.attnotnull) AS tenant_required,
               c.relrowsecurity AS enabled,
               c.relforcerowsecurity AS forced
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND NOT a.attisdropped
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
         GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity
         ORDER BY c.relname`;
      const exceptionNames = new Set(exceptions.map(({ table }) => table));
      const knownForceWithoutRequired = new Set(sqlOnly.map(({ table }) => table));
      const census = evaluateRlsCensus(
        tenantModels(path.join(root, "prisma/schema.prisma")),
        rows,
        exceptionNames,
        knownForceWithoutRequired,
      );
      assert.deepEqual(census.missing, [], "model tenant obrigatório precisa existir no catálogo migrado");
      assert.deepEqual(census.unprotected, [], "censo RLS: tabela protegida sem ENABLE/FORCE");
      assert.deepEqual(census.unknownTenantRequired, [], "tabela tenant do catálogo sem model/classificação nominal");
      assert.deepEqual(census.unknownForceWithoutRequired, [], "tabela FORCE sem tenant_id obrigatório exige classificação nominal");
      assert.deepEqual(census.unknownExceptions, [], "exceção RLS precisa nomear model tenant obrigatório");
    } finally {
      await client.$disconnect();
    }
  },
);
