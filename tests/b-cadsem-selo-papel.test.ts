import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const body = { branch_id: "00000000-0000-4000-8000-000000000003", authority_unit_id: "00000000-0000-4000-8000-000000000004", authorized_from: "2026-01-01" };

test("selo exige papel escrito ao criar e editar, e impede papel ativo repetido", async () => {
  const service = new LetterCadastrosService(new InMemoryLetterCadastrosRepository(), undefined, async () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]));
  await assert.rejects(service.createSeal(actor, body), (error: any) => error.statusCode === 422 && error.reason === "seal_role_required");
  const seal = await service.createSeal(actor, { ...body, role_title: "Diretor" });
  assert.equal(seal.roleTitle, "Diretor");
  await assert.rejects(service.createSeal(actor, { ...body, role_title: "Diretor" }), (error: any) => error.statusCode === 409);
  await assert.rejects(service.updateSeal(actor, seal.id, { role_title: " " }), (error: any) => error.statusCode === 422 && error.reason === "seal_role_required");
});
