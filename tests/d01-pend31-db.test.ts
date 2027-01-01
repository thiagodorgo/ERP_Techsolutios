import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaGeographicCodeRepository } from "../src/modules/registry/geographic-codes/geographic-code-prisma.repository.js";

const url = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório");

test("P-CIDADES PostgreSQL: paginação estável entre versões e cópias da mesma cidade", async () => {
  const prisma = createPrismaClient(url);
  const rollback = new Error("rollback da fixture");
  try {
    await assert.rejects(prisma.$transaction(async (tx) => {
      const { id: tenantId } = await tx.tenant.create({ data: { name: "Organização de teste", slug: `pend31-${randomUUID()}` } });
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      const repository = new PrismaGeographicCodeRepository(tx);
      const name = `Cidade ${randomUUID()}`;
      const rows = [];
      for (const version of ["2027", "2025", "2026"]) rows.push(await repository.create({
        rlsTenantId: tenantId, tenantId, kind: "MUNICIPIO", name, code: "3550308", version,
      }));
      const ids: string[] = [];
      for (let offset = 0; offset < 3; offset++) {
        const page = await repository.list({ tenantId, search: name, limit: 1, offset });
        assert.equal(page.total, 3);
        ids.push(page.items[0]!.id);
      }
      assert.deepEqual(ids, [...rows].sort((a, b) => a.version.localeCompare(b.version)).map(({ id }) => id));
      const all = await repository.list({ tenantId, search: name, limit: 100, offset: 0 });
      assert.deepEqual(all.items.map(({ id }) => id), ids);
      throw rollback;
    }), (error) => error === rollback);
  } finally { await prisma.$disconnect(); }
});
