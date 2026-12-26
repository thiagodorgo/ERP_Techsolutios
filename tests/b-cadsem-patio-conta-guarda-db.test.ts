import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";
import { PrismaFinancialCashSessionUow } from "../src/modules/financial-cash-sessions/financial-cash-session-prisma.repository.js";
import { FinancialCashSessionService } from "../src/modules/financial-cash-sessions/financial-cash-session.service.js";
import { YardCashSessionService } from "../src/modules/financial-cash-sessions/yard-cash-session.service.js";

const url = process.env.DATABASE_URL;
if (!url) test("T-55 exige banco", { skip: "DATABASE_URL ausente" });
else test("T-55 pátio antigo é listado para completar e caixa sem conta é recusado", async () => {
  const db = new PrismaClient({ adapter: createPgAdapter(url) });
  try {
    const slug = `f16-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: slug, slug } });
    const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: slug, code: slug } });
    const user = await db.user.create({ data: { tenant_id: tenant.id, name: slug, email: `${slug}@example.invalid` } });
    await db.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: slug, address: "Rua" } });
    const actor = { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: ["yard:read"] };
    const service = new YardService(new RlsPrismaYardRepository(db));
    const list = await service.list(actor, { missing_complete: true });
    assert.deepEqual(list.items.map((item) => item.id), [yard.id]);
    const uow = new PrismaFinancialCashSessionUow(db);
    const cash = new YardCashSessionService(uow, new FinancialCashSessionService(uow));
    await assert.rejects(() => cash.open(actor as never, { yard_id: yard.id, opening_amount: 0 }), { statusCode: 422, reason: "yard_account_missing" });
    assert.equal(await db.financialCashSession.count({ where: { tenant_id: tenant.id, yard_id: yard.id } }), 0);
  } finally { await db.$disconnect(); }
});
