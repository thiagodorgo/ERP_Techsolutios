import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";

test("DTO nunca expõe tenant_id, storage key, path, base64 ou binário", async () => {
  const dto = await import("../src/modules/letter-cadastros/letter-cadastros.dto.js");
  const output = dto.toSignatoryDto({
    id: "00000000-0000-4000-8000-000000000001",
    tenantId: "00000000-0000-4000-8000-000000000002",
    branchId: "00000000-0000-4000-8000-000000000003",
    authorityUnitId: null,
    signatoryRole: "REPRESENTATIVE",
    documentType: "NOTIFICATION_LETTER",
    fullName: "Pessoa de Teste",
    position: "Representante",
    registrationNumber: null,
    functionalCard: null,
    attachmentId: null,
    status: "ACTIVE",
    validFrom: new Date("2026-01-01T00:00:00Z"),
    validUntil: new Date("2027-01-01T00:00:00Z"),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  }, true);
  const serialized = JSON.stringify(output).toLowerCase();
  for (const forbidden of ["tenant_id", "tenantid", "storage_key", "storagekey", "path", "base64", "binary"]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});
test("auditoria grava classe/purpose sem valor pessoal", async () => {
  const repository = new InMemoryLetterCadastrosRepository();
  const tenantId = randomUUID(); const actorUserId = randomUUID();
  const signatory = await repository.createSignatory({
    tenantId, branchId: randomUUID(), authorityUnitId: null, signatoryRole: "REPRESENTATIVE",
    documentType: "NOTIFICATION_LETTER", fullName: "Nome pessoal sentinela", position: "Cargo",
    registrationNumber: "registro-sentinela", functionalCard: "carteira-sentinela", attachmentId: null,
    status: "ACTIVE", validFrom: new Date("2026-01-01Z"), validUntil: new Date("2026-12-31Z"), actorUserId,
  });
  await repository.updateSignatory(tenantId, signatory.id, { fullName: "Nome alterado" }, actorUserId);
  const serialized = JSON.stringify(repository.listAuditMetadataForTests());
  assert.match(serialized, /official_signatory/); assert.match(serialized, /notification_letter/);
  for (const forbidden of ["Nome pessoal", "Nome alterado", "registro-sentinela", "carteira-sentinela"]) assert.doesNotMatch(serialized, new RegExp(forbidden));
});
