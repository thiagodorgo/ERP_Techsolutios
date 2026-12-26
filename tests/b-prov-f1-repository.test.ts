import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryProviderConnectionRepository } from "../src/modules/provider-connections/provider-connections.repository.js";

test("F1 repositório mantém conexões em sua organização", async () => {
  const repo = new MemoryProviderConnectionRepository();
  const a = { id: "a", tenantId: "org-a", kind: "payment", provider: "stripe", environment: "sandbox", label: "Teste", status: "draft" } as const;
  const b = { ...a, id: "b", tenantId: "org-b" };
  await repo.create(a);
  await repo.create(b);
  assert.deepEqual(await repo.list("org-a"), [a]);
  assert.equal(await repo.find("org-b", "a"), null);
  assert.deepEqual(await repo.find("org-a", "a"), a);
});
