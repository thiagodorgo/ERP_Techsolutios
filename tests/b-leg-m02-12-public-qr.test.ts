import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import * as qr from "../src/modules/impound/impound.qr-code.js";
import {
  toImpoundDocumentDto,
  toImpoundDocumentListDto,
  toImpoundDocumentVersionsDto,
  toIssuedDocumentPrintDto,
} from "../src/modules/impound/impound.document.dto.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const { env } = await import("../src/config/env.js");
const { coreSaasService } = await import("../src/modules/core-saas/core-saas-singleton.js");
const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
const { getMemoryBranchRepositoryForTests } = await import("../src/modules/branches/branch.service.js");
const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
const { createMemoryImpoundDocumentService, getMemoryImpoundDocumentRepositoryForTests } =
  await import("../src/modules/impound/impound.document.service.js");
const { getMemoryPartyRepositoryForTests } = await import("../src/modules/parties/party.service.js");
const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../src/modules/parties/process-party.service.js");

const { getMemoryProviderVehicleRepositoryForTests } = await import("../src/modules/provider-vehicles/provider-vehicle.service.js");
const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/supplier.service.js");

const type = "TRANSPORT_AUTHORIZATION";
const plate = "SYN0A01";
const email = "transporte@example.invalid";
const cpf = "12345678909";

async function fixture() {
  const { id: tenantId } = coreSaasService.createTenant({ name: "Organização de teste", modules: [] });
  const { id: userId } = coreSaasService.createUser({
    tenantId, name: "Operador sintético", email: `${randomUUID()}@example.invalid`, roles: ["tenant_admin"],
  });
  const actor: ImpoundActorContext = {
    tenantId, userId, roles: ["tenant_admin"],
    permissions: ["release:process", "screen:patios:termos:imprimir", "parties:read_personal"],
  };
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const branch = await getMemoryBranchRepositoryForTests().create({
    tenantId, name: "Filial de teste", code: "TESTE", kind: "FILIAL", status: "active",
    cnpj: null, tradeName: null, stateRegistration: null, phone: null, companyEmail: null, postalCode: null,
    street: null, number: null, complement: null, district: null, city: null, cityIbge: null, state: null,
    contactName: null, contactEmail: null, contactPhone: null, accountantName: null, accountantEmail: null, accountantPhone: null,
  });
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId, branchId: branch.id, name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo",
  });
  const processId = randomUUID();
  const now = new Date();
  const profileId = randomUUID();
  getMemoryImpoundRepositoryForTests().seedProcessForTests({
    id: processId, tenantId, vehicleUnidentified: false, vehiclePlate: plate, profileId, status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade de teste", yardId: yard.id, custodySeqHead: 7, enteredAt: now, createdAt: now, updatedAt: now,
  });
  const repo = getMemoryImpoundDocumentRepositoryForTests();
  repo.registerProcessForTests(tenantId, processId, { yardId: yard.id, authorityId: profileId });
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId, kind: "PERSON", displayName: "Transportador sintético", documentType: "CPF", documentKey: cpf,
    identityConfidence: "CONFIRMED", isActive: true, documents: [], kinds: ["AUTHORIZED_TRANSPORTER"],
    contacts: [{ kind: "EMAIL", email, source: "MANUAL" }],
  });
  await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId, processId, partyId: party.id, role: "TRANSPORTER", source: "MANUAL",
    snapshot: { displayName: party.displayName, documentType: "CPF", documents: [], contacts: [], recordedAt: now.toISOString() },
  });
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, userId, { type: "ORGANIZATION", resourceId: null });
  getMemoryProviderVehicleRepositoryForTests().seedLegacyForTests({
    tenantId, yardId: yard.id, plate: "SYN2A12", kind: "RAMPA",
    transporterPartyId: party.id, authorizedUntil: new Date(now.getTime() + 7 * 86_400_000),
  });
  const service = createMemoryImpoundDocumentService();
  const issue = async (documentId?: string) => {
    const selectors = documentId ? { documentId } : { partyId: party.id };
    const result = await service.issueAndRegisterDocumentPrint(actor, processId, type, selectors);
    return { result, dto: toIssuedDocumentPrintDto(result) };
  };
  return { actor, processId, party, repo, service, issue };
}

test("T-12B-11: QR acompanha a versão gravada, sobrevive à reimpressão e rejeita outro tipo ou adulteração", async () => {
  const { actor, processId, repo, service, issue } = await fixture();
  const first = await issue();
  const { document, print } = first.result;
  const code = first.dto.qrCode;
  assert.equal(typeof code, "string");
  assert.equal(print.versionedDocumentId, document.id);
  assert.equal(code, qr.signTransportAuthorizationQrCode(env.PORTAL_LOG_SECRET, document.id));
  const reprint = await issue(document.documentId);
  assert.notEqual(reprint.result.print.id, print.id);
  assert.equal(reprint.dto.qrCode, code);
  const second = await issue();
  assert.notEqual(second.dto.qrCode, code);

  // A mesma série com outra linha de versão distingue documentId de versionedDocumentId.
  const next = await repo.createDocumentVersion({ ...document, reason: "Correção de teste" }, 2);
  const revised = await issue(document.documentId);
  assert.equal(revised.result.print.versionedDocumentId, next.id);
  assert.notEqual(revised.dto.qrCode, code);
  assert.equal(revised.dto.qrCode, qr.signTransportAuthorizationQrCode(env.PORTAL_LOG_SECRET, next.id));

  const verify = (value: string) => qr.verifyTransportAuthorizationQrCode(env.PORTAL_LOG_SECRET, value);
  const [tag, reference, signature] = code.split(".");
  assert.equal(verify(code), reference);
  const change = (value: string) => (value.startsWith("A") ? "B" : "A") + value.slice(1);
  assert.equal(verify(`${tag}.${change(reference)}.${signature}`), undefined);
  assert.equal(verify(`${tag}.${reference}.${change(signature)}`), undefined);
  const processCode = await service.issueQrCode(actor, processId);
  assert.equal(await service.resolveQrCode(actor, processCode), processId);
  assert.equal(verify(processCode), undefined);
  const processSignature = processCode.split(".")[2];
  assert.equal(verify(`${tag}.${reference}.${processSignature}`), undefined);
  await assert.rejects(service.resolveQrCode(actor, code), { statusCode: 404, reason: "qr_invalid" });
});

test("T-12B-12: apenas o imprimível autorizado traz QR opaco, sem identificadores nem dados pessoais", async () => {
  const { actor, processId, party, service, issue } = await fixture();
  const { result, dto } = await issue();
  const { document, print } = result;
  const code = dto.qrCode;
  assert.match(code, /^ta1\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
  const decoded = code.split(".").slice(1).map((part) => Buffer.from(part, "base64url").toString("utf8"));
  for (const value of [code, ...decoded]) {
    assert.doesNotMatch(value, /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i);
    for (const field of [actor.tenantId, actor.userId, processId, document.documentId, document.id, print.id,
      party.id, party.displayName, cpf, email, plate]) {
      assert.equal(value.includes(field), false);
    }
  }
  const documents = await service.listDocuments(actor, processId);
  const versions = await service.listDocumentVersions(actor, processId, document.documentId);
  const detail = await service.getDocument(actor, processId, document.documentId);
  const history = [toImpoundDocumentListDto(documents), toImpoundDocumentVersionsDto(document, versions)];
  for (const collection of history) {
    const json = JSON.stringify(collection);
    assert.doesNotMatch(json, /qrCode|tenantId|documentFields|Transportador sintético|12345678909|transporte@example\.invalid/);
    for (const field of [code, document.id, actor.tenantId, actor.userId, party.id, print.id, plate]) {
      assert.equal(json.includes(field), false);
    }
  }
  assert.equal("qrCode" in toImpoundDocumentDto(detail), false);
  assert.equal("qrCode" in dto.print, false);
  await assert.rejects(service.issueAndRegisterDocumentPrint(
    { ...actor, permissions: ["release:process", "parties:read_personal"] }, processId, type, { documentId: document.documentId },
  ), { statusCode: 403 });
  const other = await service.issueAndRegisterDocumentPrint(actor, processId, "DRIVER_TERM", {});
  assert.equal("qrCode" in toIssuedDocumentPrintDto(other), false);
});
