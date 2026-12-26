import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

test("selos de filial fora do alcance são ocultados e retornam 404", async () => {
  const repo = new InMemoryLetterCadastrosRepository();
  const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
  const branchId = "00000000-0000-4000-8000-000000000003";
  const authorityUnitId = "00000000-0000-4000-8000-000000000004";
  const stored = await repo.createSeal({ ...actor, branchId, authorityUnitId, roleTitle: "Direção", attachmentId: null, status: "ACTIVE", authorizedFrom: new Date(), authorizedUntil: null, actorUserId: actor.userId });
  const service = new LetterCadastrosService(repo, undefined, async () => false);
  assert.deepEqual(await service.listSeals(actor), []);
  await assert.rejects(service.getSeal(actor, stored.id), (e: any) => e.statusCode === 404 && e.reason === "not_found");
  await assert.rejects(service.createSeal(actor, { branch_id: branchId, authority_unit_id: authorityUnitId, role_title: "Secretaria", authorized_from: "2026-01-01" }), (e: any) => e.statusCode === 404 && e.reason === "not_found");
  await assert.rejects(service.updateSeal(actor, stored.id, { role_title: "Outra" }), (e: any) => e.statusCode === 404 && e.reason === "not_found");
});
