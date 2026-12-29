import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createMemoryYardService, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { seedMemoryFilial } from "./helpers/yard-branch-memory-seed.js";

test("F16 edição não apaga município, CEP ou fuso", async () => {
  resetYardRuntimeForTests();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["yard:read", "yard:create", "yard:update"] };
  const service = createMemoryYardService();
  const yard = await service.create(actor, { name: "Pátio", address: "Rua", branch_id: seedMemoryFilial(actor.tenantId), yard_group_id: randomUUID(), financial_account_id: randomUUID(), city_ibge_code: "3550308", zip_code: "01001000", timezone: "America/Sao_Paulo" });
  for (const field of ["city_ibge_code", "zip_code", "timezone"]) {
    await assert.rejects(() => service.update(actor, yard.id, { [field]: null }), (error: any) => error.statusCode === 422 && error.reason === "yard_incomplete");
  }
});
