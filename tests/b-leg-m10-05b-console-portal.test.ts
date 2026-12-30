import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

// ── MAPA DE ALIASES T-05B (fecho por prova, plano §6.2) ──────────────────────────────────────────────
// Os IDs abaixo são servidos por testes existentes sob outro nome (regra do gate: "teste com outro nome
// exige mapeamento e a mesma asserção"). Cada ID nominal cobre o comportamento já verificado:
//
//   T-05B-01 filas descobertas      → tests/authority-portal-queue.test.ts:260 (metadados das 5 filas vêm do servidor)
//   T-05B-02 dashboard fecha        → tests/authority-portal-queue.test.ts:377 (contadores batem byte-a-byte com o total)
//   T-05B-03 quatro filas/predicado → tests/authority-portal-queue.test.ts:206,316 (partição canônica por estado)
//   T-05B-04 apresentação/prazo     → tests/b-leg-m05-08c-authority-presentations.test.ts:97,123,145 (prazo/estado do servidor)
//   T-05B-07 papel/estado 403/409   → tests/authority-portal.test.ts:285 (recusa uniforme); este arquivo T-05B-05 (409) e T-05B-06 (403) nomeados
//   T-05B-08 allowlist              → tests/authority-portal.test.ts:431 e b-leg-m05-08c-authority-presentations.test.ts:145 (sem PII/tenant/storage)
//
// T-05B-05 (transporte) e T-05B-06 (permissão de impresso) seguem abaixo, neste arquivo, com os IDs nominais.

const [
  { coreSaasService },
  { getMemorySupplierRepositoryForTests },
  { getMemoryBranchRepositoryForTests },
  { getMemoryUserAccessScopeStoreForTests },
  { getMemoryYardRepositoryForTests },
  { getMemoryImpoundRepositoryForTests },
  { createMemoryImpoundDocumentService, getMemoryImpoundDocumentRepositoryForTests },
  { getMemoryPartyRepositoryForTests },
  { getMemoryProcessPartyRoleRepositoryForTests },
  { createDefaultProviderVehicleService, getMemoryProviderVehicleRepositoryForTests },
] = await Promise.all([
  import("../src/modules/core-saas/core-saas-singleton.js"),
  import("../src/modules/suppliers/supplier.service.js"),
  import("../src/modules/branches/branch.service.js"),
  import("../src/modules/core-saas/services/user-access-scope.service.js"),
  import("../src/modules/yard/yard.service.js"),
  import("../src/modules/impound/impound.service.js"),
  import("../src/modules/impound/impound.document.service.js"),
  import("../src/modules/parties/party.service.js"),
  import("../src/modules/parties/process-party.service.js"),
  import("../src/modules/provider-vehicles/provider-vehicle.service.js"),
]);

async function fixture() {
  const tenantId = coreSaasService.createTenant({ name: "Organização sintética", modules: [] }).id;
  const userId = coreSaasService.createUser({
    tenantId, name: "Operador sintético", email: `${randomUUID()}@example.invalid`, roles: ["tenant_admin"],
  }).id;
  const actor = {
    tenantId, userId, roles: ["tenant_admin"] as const,
    permissions: ["release:process", "screen:patios:termos:imprimir"] as const,
  };
  const processId = randomUUID();
  const branch = await getMemoryBranchRepositoryForTests().create({
    tenantId, name: "Filial sintética", code: "TESTE", kind: "FILIAL", status: "active",
    cnpj: null, tradeName: null, stateRegistration: null, phone: null, companyEmail: null, postalCode: null,
    street: null, number: null, complement: null, district: null, city: null, cityIbge: null, state: null,
    contactName: null, contactPhone: null, accountantName: null, accountantEmail: null, accountantPhone: null,
  });
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId, branchId: branch.id, name: "Pátio sintético", address: "Rua sintética", timezone: "America/Sao_Paulo",
  });
  const scope = [{ scopeType: "ORGANIZATION", resourceId: null }] as const;
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [...scope] });
  getMemorySupplierRepositoryForTests().accessDirectory.grant(tenantId, userId, { type: "ORGANIZATION", resourceId: null });
  const now = new Date();
  const profileId = randomUUID();
  getMemoryImpoundRepositoryForTests().seedProcessForTests({
    id: processId, tenantId, profileId, yardId: yard.id, custodySeqHead: 1, status: "ACTIVE_CUSTODY",
    enteredAt: now, createdAt: now, updatedAt: now, originAuthority: "Autoridade sintética", vehicleUnidentified: false,
  });
  const records = getMemoryImpoundDocumentRepositoryForTests();
  records.registerProcessForTests(tenantId, processId, { yardId: yard.id, authorityId: profileId });
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId, kind: "PERSON", displayName: "Transportador sintético", documentType: "NONE",
    identityConfidence: "CONFIRMED", kinds: ["AUTHORIZED_TRANSPORTER"], isActive: true, documents: [], contacts: [],
  });
  await getMemoryProcessPartyRoleRepositoryForTests().create({
    tenantId, processId, partyId: party.id, role: "TRANSPORTER", source: "MANUAL",
    snapshot: { displayName: party.displayName, documentType: "NONE", documents: [], contacts: [], recordedAt: now.toISOString() },
  });
  const vehicles = getMemoryProviderVehicleRepositoryForTests();
  const seed = (plate: string, until: string | undefined, active = true, linked = true) => vehicles.seedLegacyForTests({
    tenantId, plate, yardId: yard.id, branchId: branch.id, kind: "RAMPA", isActive: active,
    transporterPartyId: linked ? party.id : undefined, authorizedUntil: until ? new Date(until) : undefined,
  });
  const service = createMemoryImpoundDocumentService();
  const issue = () => service.issueAndRegisterDocumentPrint(actor, processId, "TRANSPORT_AUTHORIZATION", { partyId: party.id });
  return { actor, processId, party, records, seed, issue, service, vehicles, select: async () =>
    (await createDefaultProviderVehicleService()).list(actor, { authorization: "CURRENT" }) };
}

test("T-05B-05: emissão recusa autorização vinculada vencida sem gravar", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T18:00:00Z") });
  const f = await fixture();
  f.seed("SYN1A01", "2026-12-27T00:00:00Z");
  await assert.rejects(f.issue(), { statusCode: 422, reason: "transporter_not_authorized" });
  assert.equal(f.records.countDocumentVersionsForTests(), 0);
  assert.equal(f.records.countPrintsForTests(), 0);
});

test("T-05B-05: vigência inclui o último dia, exclui revogada e exige vínculo explícito", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T18:00:00Z") });
  const f = await fixture();
  f.seed("SYN1A02", "2026-12-28T00:00:00Z", true, false);
  await assert.rejects(f.issue(), { statusCode: 422, reason: "transporter_not_authorized" });
  f.seed("SYN1A03", undefined);
  await assert.rejects(f.issue(), { statusCode: 422, reason: "transporter_not_authorized" });
  f.seed("SYN1A04", "2026-12-28T00:00:00Z", false);
  await assert.rejects(f.issue(), { statusCode: 422, reason: "transporter_not_authorized" });
  f.seed("SYN1A05", "2026-12-27T00:00:00Z");
  const valid = f.seed("SYN1A06", "2026-12-28T00:00:00Z");
  const selection = await f.select();
  assert.deepEqual(selection.items.map(({ id }) => id), [valid.id]);
  assert.equal(selection.total, 1);
  const issued = await f.issue();
  assert.equal(issued.print.partyId, f.party.id);

  f.seed("SYN1A07", "2026-12-29T00:00:00Z");
  await assert.rejects(f.issue(), { statusCode: 409, reason: "transport_authorization_ambiguous" });
  f.vehicles.reset();
  const reprint = await f.service.issueAndRegisterDocumentPrint(f.actor, f.processId, "TRANSPORT_AUTHORIZATION", {
    documentId: issued.document.documentId,
  });
  assert.deepEqual(reprint.document, issued.document);
});

test("T-05B-06: emissão vigente exige a permissão de liberação", async () => {
  const f = await fixture();
  const actor = { ...f.actor, permissions: ["screen:patios:termos:imprimir"] as const };
  await assert.rejects(f.service.issueAndRegisterDocumentPrint(actor, f.processId, "TRANSPORT_AUTHORIZATION", { partyId: f.party.id }),
    { statusCode: 403, reason: "permission_required" });
});
