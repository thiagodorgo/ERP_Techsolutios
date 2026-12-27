import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryLetterCadastrosRepository, type SealWrite } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

class ForeignReferenceRepository extends InMemoryLetterCadastrosRepository {
  override async createSeal(_input: SealWrite): Promise<never> { throw { code: "P2003" }; }
}
test("selo com filial ou unidade inacessível responde 404 uniforme", async () => {
  const service = new LetterCadastrosService(new ForeignReferenceRepository(), undefined, async () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]));
  const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
  const body = { branch_id: "00000000-0000-4000-8000-000000000003", authority_unit_id: "00000000-0000-4000-8000-000000000004", authorized_from: "2026-01-01", role_title: "Direção" };
  await assert.rejects(service.createSeal(actor, body), (e: any) => e.statusCode === 404 && e.reason === "not_found");
});
