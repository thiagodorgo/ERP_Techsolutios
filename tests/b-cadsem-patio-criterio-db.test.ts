import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";

const url = process.env.DATABASE_URL;
if (!url) test("T-53 exige banco", { skip: "DATABASE_URL ausente" });
else test("T-53 criação incompleta recusa sem gravar pátio", async () => {
  const db = new PrismaClient({ adapter: createPgAdapter(url) });
  try {
    const slug = `f16-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: slug, slug } });
    const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: slug, code: slug } });
    const account = await db.financialAccount.create({ data: { tenant_id: tenant.id, name: slug } });
    const service = new YardService(new RlsPrismaYardRepository(db));
    const actor = { tenantId: tenant.id, userId: randomUUID(), roles: ["manager"], permissions: ["yard:create"] };
    const body: Record<string, unknown> = { name: slug, address: "Rua", branch_id: branch.id, yard_group_id: randomUUID(), financial_account_id: account.id, city_ibge_code: "3550308", zip_code: "01001000", timezone: "America/Sao_Paulo" };
    for (const field of ["financial_account_id", "city_ibge_code", "zip_code", "timezone"]) {
      await assert.rejects(() => service.create(actor, { ...body, [field]: null }), { statusCode: 422, reason: "yard_incomplete" });
    }
    assert.equal(await db.yard.count({ where: { tenant_id: tenant.id } }), 0);
  } finally { await db.$disconnect(); }
});
