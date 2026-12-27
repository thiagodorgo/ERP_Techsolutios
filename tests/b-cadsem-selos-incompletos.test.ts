import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

test("selos legados sem papel são listados para completar sem afetar operação", async () => {
  const repo = new InMemoryLetterCadastrosRepository();
  const actor = { tenantId: "t", userId: "u" };
  const old = { tenantId: "t", branchId: "b", authorityUnitId: "a", attachmentId: null, status: "ACTIVE" as const, authorizedFrom: new Date("2026-01-01"), authorizedUntil: null, actorUserId: "u" };
  await repo.createSeal(old);
  await repo.createSeal({ ...old, roleTitle: "Direção" });
  const result = await new LetterCadastrosService(repo, undefined, async () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }])).listSeals(actor, { missing_role: true });
  assert.equal(result.length, 1);
  assert.equal(result[0].roleTitle ?? null, null);
});
