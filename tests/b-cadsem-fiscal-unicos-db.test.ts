import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";

test("T-62 PostgreSQL protege o código do rascunho por pátio e libera o código após retirada", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const input = (yardId: string) => ({
    tenant_id: tenantId, yard_id: yardId, scope_type: "YARD", tax_level: "MUNICIPAL",
    tax_code: "ISS", rate_percent: "5", regime: "1", source: "Lei municipal",
    effective_from: new Date("2026-01-01T00:00:00Z"), created_by: actorId, status: "DRAFT",
  });
  let seeded = false;
  try {
    await db.tenant.create({ data: { id: tenantId, name: "Fiscal T-62", slug: `fiscal-${tenantId}` } });
    seeded = true;
    const { first, second } = await withTenantRls(db, tenantId, async (tx) => {
      const a = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio A", address: "Rua A, 1" } });
      const b = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio B", address: "Rua B, 1" } });
      return {
        first: await tx.fiscalTaxRule.create({ data: input(a.id) }),
        second: await tx.fiscalTaxRule.create({ data: input(b.id) }),
      };
    });
    assert.equal(first.status, "DRAFT");
    assert.equal(second.status, "DRAFT");

    await assert.rejects(
      withTenantRls(db, tenantId, (tx) => tx.fiscalTaxRule.create({ data: input(first.yard_id!) })),
      { code: "P2002" },
    );
    await withTenantRls(db, tenantId, async (tx) => {
      assert.equal(await tx.fiscalTaxRule.count({ where: { tenant_id: tenantId } }), 2);
      await tx.fiscalTaxRule.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: first.id } },
        data: { status: "RETIRED", approved_by: actorId, approved_at: new Date() },
      });
      const replacement = await tx.fiscalTaxRule.create({ data: input(first.yard_id!) });
      assert.equal(replacement.status, "DRAFT");
      assert.notEqual(replacement.id, first.id);
    });
  } finally {
    try {
      if (seeded) {
        await withTenantRls(db, tenantId, async (tx) => {
          await tx.fiscalTaxRule.deleteMany({ where: { tenant_id: tenantId } });
          await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
        });
        await db.branch.deleteMany({ where: { tenant_id: tenantId } });
        await db.tenant.delete({ where: { id: tenantId } });
      }
    } finally {
      await db.$disconnect();
    }
  }
});
