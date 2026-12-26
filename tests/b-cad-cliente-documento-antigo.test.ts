import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryCustomerRepository } from "../src/modules/customers/customer.repository.js";
import { CustomerService } from "../src/modules/customers/customer.service.js";
import { RepoPartyBridge } from "../src/modules/financial-titles/financial-title-party-bridge.js";
import { parseQuickPartyPayload } from "../src/modules/financial-titles/financial-title.validators.js";

// Documento de cadastro antigo: a ponte do título e a busca de repetido não criam um segundo cliente.
const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };

function bridgeOver(customers: InMemoryCustomerRepository) {
  return new RepoPartyBridge(customers, undefined as never);
}

const quick = (document: string) => parseQuickPartyPayload({ name: "Cliente Fictício", document, phone: "11999990000" }, "customer");
const stored = (customers: InMemoryCustomerRepository, document: string) =>
  customers.create({ tenantId: actor.tenantId, name: document, document, isActive: true });

test("documento gravado idêntico ao texto enviado, fora das duas formas, é reaproveitado", async () => {
  const customers = new InMemoryCustomerRepository();
  const old = await stored(customers, "111444777-35");

  const result = await bridgeOver(customers).resolveOrCreate(actor, "customer", quick("111444777-35"));
  assert.deepEqual([result.id, result.created], [old.id, false]);
  await assert.rejects(
    new CustomerService(customers).create(actor, { name: "Outro", document: "111444777-35", phone: "11999990000" }),
    { reason: "duplicate_document" },
  );
});
