import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryFaqRepository } from "../src/modules/support/faq/faq.repository.js";
import { FaqService } from "../src/modules/support/faq/faq.service.js";

const actor = { tenantId: "tenant-a", userId: "user-a", roles: [], permissions: [] } as const;
test("FAQ lista apenas tópicos ativos duplicados para completar dados antigos", async () => {
  const repo = new InMemoryFaqRepository();
  for (const topic of ["Repetido", "Repetido", "Único"]) await repo.create({ tenantId: actor.tenantId, topic, subject: "S", answer: "A", createdBy: actor.userId });
  const result = await new FaqService(repo).list(actor, { duplicate_topics: true });
  assert.equal(result.total, 2);
  assert.deepEqual(result.items.map(x => x.topic), ["Repetido", "Repetido"]);
});
