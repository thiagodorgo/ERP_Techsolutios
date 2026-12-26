import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemorySupplierService,
  getMemorySupplierRepositoryForTests,
  resetSupplierRuntimeForTests,
} from "../src/modules/suppliers/supplier.service.js";
import { SupplierError, type SupplierActorContext } from "../src/modules/suppliers/supplier.types.js";

// CA-F12-4: prestador novo sempre leva documento, um contato e ao menos um pátio ou filial, mesmo quando
// o autor alcança a organização inteira. Roda em memória.
function cenario() {
  resetSupplierRuntimeForTests();
  const directory = getMemorySupplierRepositoryForTests().accessDirectory;
  const actor: SupplierActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"], permissions: ["suppliers:read", "suppliers:create"] };
  directory.grant(actor.tenantId, actor.userId, { type: "ORGANIZATION", resourceId: null });
  const branchId = randomUUID();
  directory.registerTarget(actor.tenantId, "BRANCH", branchId);
  return { service: createMemorySupplierService(), actor, scopes: [{ type: "BRANCH", resourceId: branchId }] };
}

const recusa = (reason: string) => (error: unknown) => error instanceof SupplierError && error.statusCode === 422 && error.reason === reason;

test("T-31a autor de organização inteira também informa o vínculo", async () => {
  const { service, actor } = cenario();
  await assert.rejects(() => service.create(actor, { name: "Sem vínculo", document: "12345678000190", phone: "11999990000" }), recusa("access_scope_required"));
});

test("T-31b sem documento ou sem contato não nasce", async () => {
  const { service, actor, scopes } = cenario();
  await assert.rejects(() => service.create(actor, { name: "Sem documento", phone: "11999990000", accessScopes: scopes }), recusa("supplier_incomplete"));
  await assert.rejects(() => service.create(actor, { name: "Sem contato", document: "12345678000190", accessScopes: scopes }), recusa("supplier_incomplete"));
});

test("T-31c completo nasce", async () => {
  const { service, actor, scopes } = cenario();
  const supplier = await service.create(actor, { name: "Completo", document: "12345678000190", email: "a@b.example", accessScopes: scopes });
  assert.equal(supplier.name, "Completo");
});
