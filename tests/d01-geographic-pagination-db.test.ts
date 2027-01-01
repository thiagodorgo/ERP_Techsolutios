import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryGeographicCodeRepository, type GeographicCodeRepository } from "../src/modules/registry/geographic-codes/geographic-code.repository.js";

async function provePages(repository: GeographicCodeRepository, tenantId: string) {
  const name = `Exemplo ${randomUUID()}`;
  for (const version of ["2026", "2025"]) await repository.create({
    tenantId, rlsTenantId: tenantId, kind: "MUNICIPIO", code: "3550308", name, uf: "SP", version, isAttended: true,
  });
  const pages = [];
  for (const offset of [0, 1]) pages.push(await repository.list({ tenantId, search: name, limit: 1, offset }));
  assert.deepEqual(pages.map((page) => page.total), [2, 2]);
  assert.deepEqual(pages.map((page) => page.items[0]?.version), ["2025", "2026"]);
  assert.equal(new Set(pages.flatMap((page) => page.items.map((item) => item.id))).size, 2);
}

test("d01: versões geográficas paginam sem repetição (memória ou PostgreSQL na janela)", async () => {
  const tenantId = randomUUID();
  if (process.env.CORE_SAAS_PERSISTENCE === "memory") {
    await provePages(new InMemoryGeographicCodeRepository(), tenantId);
    return;
  }
  assert.ok(process.env.DATABASE_URL, "A janela PostgreSQL exige DATABASE_URL do banco descartável.");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { PrismaGeographicCodeRepository } = await import("../src/modules/registry/geographic-codes/geographic-code-prisma.repository.js");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const rollback = new Error("rollback_test_fixture");
  try {
    await assert.rejects(withTenantRls(client, tenantId, async (tx) => {
      await tx.tenant.create({ data: { id: tenantId, name: "Organização sintética", slug: `d01-pages-${tenantId}` } });
      await provePages(new PrismaGeographicCodeRepository(tx), tenantId);
      throw rollback;
    }), (error) => error === rollback);
  } finally { await client.$disconnect(); }
});
