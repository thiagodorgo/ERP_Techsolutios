import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createMemoryYardService, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { seedMemoryFilial } from "./helpers/yard-branch-memory-seed.js";

test("F16 criação exige conta, município, CEP e fuso sem gravar", async () => {
  resetYardRuntimeForTests();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["yard:read", "yard:create"] };
  const service = createMemoryYardService();
  const body: Record<string, unknown> = { name: "Pátio", address: "Rua", branch_id: seedMemoryFilial(actor.tenantId), yard_group_id: randomUUID(), financial_account_id: randomUUID(), city_ibge_code: "3550308", zip_code: "01001000", timezone: "America/Sao_Paulo" };
  for (const field of ["financial_account_id", "city_ibge_code", "zip_code", "timezone"]) {
    const incomplete = { ...body, [field]: null };
    await assert.rejects(() => service.create(actor, incomplete), (error: any) => error.statusCode === 422 && error.reason === "yard_incomplete" && error.message.includes(field));
  }
  assert.equal((await service.list(actor, {})).total, 0);
});
