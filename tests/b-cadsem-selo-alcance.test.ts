import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

test("lista de signatários usa o alcance de filial do cadastro da carta", async () => {
  const repo = new InMemoryLetterCadastrosRepository();
  const actor = { tenantId: "tenant", userId: "operator" };
  const branches = ["filial-atribuida", "filial-distinta"];
  for (const branchId of branches) {
    await repo.createSignatory({
      tenantId: actor.tenantId, branchId, authorityUnitId: null, signatoryRole: "REPRESENTATIVE",
      documentType: "NOTIFICATION_LETTER", fullName: "Representante", position: "Gestão",
      registrationNumber: null, functionalCard: null, attachmentId: null, status: "ACTIVE",
      validFrom: new Date("2026-01-01"), validUntil: new Date("2027-01-01"), actorUserId: actor.userId,
    });
  }
  const service = new LetterCadastrosService(repo, undefined, async () => resolveUserAccessScope([{ type: "BRANCH", resourceId: branches[0] }]));
  assert.deepEqual((await service.listSignatories(actor)).map(({ branchId }) => branchId), [branches[0]]);
});

test("selo invisível retorna 404 e criação sem escrita na filial retorna 403", async () => {
  const repo = new InMemoryLetterCadastrosRepository();
  const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
  const branchId = "00000000-0000-4000-8000-000000000003";
  const authorityUnitId = "00000000-0000-4000-8000-000000000004";
  const stored = await repo.createSeal({ ...actor, branchId, authorityUnitId, roleTitle: "Direção", attachmentId: null, status: "ACTIVE", authorizedFrom: new Date(), authorizedUntil: null, actorUserId: actor.userId });
  const service = new LetterCadastrosService(repo, undefined, async () => resolveUserAccessScope([]));
  assert.deepEqual(await service.listSeals(actor), []);
  await assert.rejects(service.getSeal(actor, stored.id), (e: any) => e.statusCode === 404 && e.reason === "not_found");
  await assert.rejects(service.createSeal(actor, { branch_id: branchId, authority_unit_id: authorityUnitId, role_title: "Secretaria", authorized_from: "2026-01-01" }),
    { statusCode: 403, reason: "branch_write_forbidden" });
  await assert.rejects(service.updateSeal(actor, stored.id, { role_title: "Outra" }), (e: any) => e.statusCode === 404 && e.reason === "not_found");
});
