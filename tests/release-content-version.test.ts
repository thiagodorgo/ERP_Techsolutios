import assert from "node:assert/strict";
import test from "node:test";

import {
  ALL_CONTENT,
  RECIPIENT_GROUP,
  TRANSPORT_GROUP,
  ReleaseVersionConflictError,
  assertReleaseFresh,
  planContentWrite,
  releaseVersionToken,
  sameValue,
  staleFields,
} from "../src/modules/release/release-version.js";
import type { ImpoundRelease } from "../src/modules/release/release.types.js";

// B-LIBERACAO-VERSAO (F1) — fatia de função pura da regra de versão, comum a memória e Prisma. As provas
// de rota (T-01/T-03/T-05/T-06/T-07 por HTTP) e de corrida no banco (T-02/T-04/T-14/T-15) ficam nas suítes
// de integração e -db; aqui fica o contrato da função pura que as duas suítes exercitam.

function release(overrides: Partial<ImpoundRelease> = {}): ImpoundRelease {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    tenantId: "22222222-2222-4222-8222-222222222222",
    processId: "33333333-3333-4333-8333-333333333333",
    kind: "STANDARD",
    status: "IN_PROGRESS",
    contentVersion: 1,
    fieldVersions: {},
    createdAt: new Date("2026-12-25T00:00:00.000Z"),
    updatedAt: new Date("2026-12-25T00:00:00.000Z"),
    ...overrides,
  };
}

test("efetivar reparo por HTTP exige versão e recusa versão velha sem sair", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const { randomUUID } = await import("node:crypto");
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, yards, impounds, releases, charges, { attachReleaseDocument }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/release/release.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("./helpers/release-approval-document.js"),
  ]);
  yards.resetYardRuntimeForTests();
  impounds.resetImpoundRuntimeForTests();
  releases.resetReleaseRuntimeForTests();
  charges.resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const store = new InMemoryCoreSaasStore();
  const registry = new CoreSaasRegistry(store);
  store.saveTenant({ id: tenantId, name: "Organização de teste", status: "active", modules: ["dashboard", "patios"], createdAt: new Date("2026-01-01T00:00:00.000Z") });
  const user = registry.createUser({ tenantId, name: "Operador de teste", email: `${randomUUID()}@example.test`, roles: ["manager"] });
  const other = registry.createUser({ tenantId, name: "Outro operador", email: `${randomUUID()}@example.test`, roles: ["manager"] });
  const revoker = registry.createUser({ tenantId, name: "Gestor de teste", email: `${randomUUID()}@example.test`, roles: ["legacy_unit_manager"] });
  const yard = await yards.getMemoryYardRepositoryForTests().createYard({ tenantId, branchId: randomUUID(), name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo" });
  const impound = impounds.getMemoryImpoundRepositoryForTests();
  const processId = (await impound.createProcess({
    tenantId, profileId: randomUUID(), yardId: yard.id, vehicleUnidentified: false,
    vehiclePlate: "ABC1D23", vehicleChassis: `CH-${randomUUID()}`, ownerName: "Pessoa de teste", originAuthority: "Autoridade de teste",
    openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: new Date() },
  })).id;
  const event = (from: string, to: string) => ({ type: "STATUS_CHANGE" as const, payload: { from, to, reason: null }, occurredAt: new Date() });
  await impound.applyTransition({ tenantId, processId, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: event("IN_REMOVAL", "RECEPTION") });
  await impound.applyTransition({ tenantId, processId, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: event("RECEPTION", "ACTIVE_CUSTODY") });
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Servidor de teste sem porta");
    const base = `http://127.0.0.1:${address.port}/api/v1/impound-processes/${processId}/release`;
    const postTo = async (id: string, suffix: string, body: Record<string, unknown>, userId = user.id, permissions?: string, role = "manager") => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/impound-processes/${id}/release${suffix}`, { method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role, ...(permissions ? { "x-permissions": permissions } : {}) }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as any };
    };
    const post = (suffix: string, body: Record<string, unknown>, userId = user.id) => postTo(processId, suffix, body, userId);
    const mounted = await post("/for-repair/start", { recipient_name: "Pessoa de teste", repair_deadline: new Date(Date.now() + 20 * 86_400_000).toISOString() });
    assert.equal(mounted.status, 201, JSON.stringify(mounted.body));
    const initialVersion = mounted.body.data.version as string;
    const replacedRepair = await post("/for-repair/start", { expected_version: `${randomUUID()}:1` });
    assert.deepEqual([replacedRepair.status, replacedRepair.body.error.reason], [409, "release_replaced"]);
    assert.equal((await impound.findProcessById(tenantId, processId))?.status, "ACTIVE_CUSTODY");
    const document = await attachReleaseDocument({ tenantId }, processId);
    const approved = await post("/approve", { authority_reference: "OFICIO-TESTE", ...document });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.data.version, initialVersion);
    const undone = await post("/approve/undo", { reason: "Documento precisa de nova conferência", approved_at: approved.body.data.authorityApprovedAt, client_action_id: randomUUID() });
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.equal(undone.body.data.version, initialVersion);
    const reapproved = await post("/approve", { authority_reference: "OFICIO-TESTE", ...document });
    assert.equal(reapproved.status, 200, JSON.stringify(reapproved.body));
    assert.equal(reapproved.body.data.version, initialVersion);
    const missing = await post("/for-repair/start", {});
    assert.deepEqual([missing.status, missing.body.error.reason], [422, "release_version_required"]);
    // A forma malformada é recusada igualmente nas quatro rotas, sem alcançar a gravação.
    const invalidBodies = [
      await post("/recipient", { expected_version: "invalida", recipient_phone: "11888880000" }),
      await post("/transport", { expected_version: "invalida", transport_mode: "CONVENIADO" }),
      await post("/consume", { expected_version: "invalida" }),
      await post("/for-repair/start", { expected_version: "invalida" }),
    ];
    for (const invalid of invalidBodies) {
      assert.equal(invalid.status, 422);
      assert.deepEqual(invalid.body, invalidBodies[0]!.body);
    }
    assert.equal((await impound.findProcessById(tenantId, processId))?.status, "ACTIVE_CUSTODY");
    // Tokens do futuro e malformed têm a mesma resposta em todas as quatro portas.
    const routeInputs = [
      ["/recipient", { recipient_phone: "11888880000" }],
      ["/transport", { transport_mode: "CONVENIADO" }],
      ["/consume", {}],
      ["/for-repair/start", {}],
    ] as const;
    const future = `${initialVersion.split(":")[0]}:999999999`;
    for (const [suffix, data] of routeInputs) {
      const absent = await post(suffix, data);
      assert.equal(absent.status, 422, suffix);
      assert.deepEqual(absent.body, invalidBodies[0]!.body, suffix);
      const response = await post(suffix, { ...data, expected_version: future });
      assert.equal(response.status, 422, suffix);
      assert.deepEqual(response.body, invalidBodies[0]!.body, suffix);
    }
    const foreignTenant = randomUUID();
    const foreignYard = await yards.getMemoryYardRepositoryForTests().createYard({ tenantId: foreignTenant, branchId: randomUUID(), name: "Outro pátio", address: "Rua de teste", timezone: "America/Sao_Paulo" });
    const foreignProcess = await impound.createProcess({
      tenantId: foreignTenant, profileId: randomUUID(), yardId: foreignYard.id, vehicleUnidentified: false, vehiclePlate: "XYZ1A23", vehicleChassis: `CH-${randomUUID()}`, ownerName: "Outra pessoa", originAuthority: "Autoridade de teste",
      openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: new Date() },
    });
    for (const [suffix, data] of routeInputs) {
      const malformed = await postTo(foreignProcess.id, suffix, { ...data, expected_version: "invalida" });
      assert.equal(malformed.status, 422, suffix);
      assert.deepEqual(malformed.body, invalidBodies[0]!.body, suffix);
      const inaccessible = await postTo(foreignProcess.id, suffix, { ...data, expected_version: initialVersion });
      assert.equal(inaccessible.status, 404, suffix);
    }
    assert.equal((await impound.findProcessById(foreignTenant, foreignProcess.id))?.status, "IN_REMOVAL");
    const changed = await post("/recipient", { expected_version: initialVersion, recipient_phone: "11999990000" });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    // Mesma pessoa, mesmo valor e leitura pessoal: reenvio não grava; outro ator não ganha essa exceção.
    const repeated = await post("/recipient", { expected_version: initialVersion, recipient_phone: "11999990000" });
    assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
    assert.equal(repeated.body.data.version, changed.body.data.version);
    const otherRepeat = await post("/recipient", { expected_version: initialVersion, recipient_phone: "11999990000" }, other.id);
    assert.deepEqual([otherRepeat.status, otherRepeat.body.error.reason], [409, "release_version_stale"]);
    assert.deepEqual(Object.keys(otherRepeat.body.error.details).sort(), ["changedFields", "currentVersion"]);
    assert.deepEqual(otherRepeat.body.error.details.changedFields, ["recipientPhone"]);
    assert.equal(JSON.stringify(otherRepeat.body).includes("11999990000"), false);
    const expectedConflict = { error: { code: "RELEASE_CONFLICT", reason: "release_version_stale", message: "Esta liberação foi alterada depois que você abriu a tela. Confira e tente de novo.", details: { currentVersion: changed.body.data.version, changedFields: ["recipientPhone"] } } };
    assert.deepEqual(otherRepeat.body, expectedConflict);
    const restrictedHeaders = { "x-tenant-id": tenantId, "x-user-id": user.id, "x-role": "manager", "x-permissions": "impound:read,release:process" };
    const restrictedRead = await fetch(base, { headers: restrictedHeaders });
    const masked = await restrictedRead.json() as any;
    assert.equal(restrictedRead.status, 200);
    assert.notEqual(masked.data.recipientPhone, "11999990000");
    // O mesmo ator sem parties:read_personal não recebe a exceção da repetição nem o valor.
    const restrictedRepeat = await postTo(processId, "/recipient", { expected_version: initialVersion, recipient_phone: "11999990000" }, user.id, "impound:read,release:process");
    assert.deepEqual([restrictedRepeat.status, restrictedRepeat.body.error.reason], [409, "release_version_stale"]);
    assert.deepEqual(restrictedRepeat.body.error.details, { currentVersion: changed.body.data.version, changedFields: ["recipientPhone"] });
    assert.equal(JSON.stringify(restrictedRepeat.body).includes("11999990000"), false);
    assert.deepEqual(restrictedRepeat.body, expectedConflict);
    const stale = await post("/for-repair/start", { expected_version: initialVersion });
    assert.deepEqual([stale.status, stale.body.error.reason], [409, "release_version_stale"]);
    assert.deepEqual(stale.body.error.details, { currentVersion: changed.body.data.version, changedFields: ["recipientPhone"] });
    assert.equal((await impound.findProcessById(tenantId, processId))?.status, "ACTIVE_CUSTODY");
    // T-01 (parte): cada campo abaixo é gravado por uma pessoa e rejeita outra com a versão anterior.
    let version = changed.body.data.version as string;
    const fields: ReadonlyArray<readonly [string, string, string]> = [
      ["recipient_name", "recipientName", "Pessoa atual"],
      ["recipient_document", "recipientDocument", "12345678900"],
      ["recipient_relationship", "recipientRelationship", "OWNER"],
      ["recipient_postal_code", "recipientPostalCode", "12345-678"],
      ["recipient_street", "recipientStreet", "Rua atual"],
      ["recipient_number", "recipientNumber", "42"],
      ["recipient_complement", "recipientComplement", "Sala 1"],
      ["recipient_neighborhood", "recipientNeighborhood", "Bairro"],
      ["recipient_city", "recipientCity", "Cidade"],
      ["recipient_state", "recipientState", "SP"],
      ["release_date_informed", "releaseDateInformed", "2020-01-02"],
    ];
    for (const [input, field, value] of fields) {
      const previous = version;
      const saved = await post("/recipient", { expected_version: previous, [input]: value });
      assert.equal(saved.status, 200, `${field}: ${JSON.stringify(saved.body)}`);
      version = saved.body.data.version;
      assert.notEqual(version, previous);
      const rejected = await post("/recipient", { expected_version: previous, [input]: value }, other.id);
      assert.deepEqual([rejected.status, rejected.body.error.reason], [409, "release_version_stale"], field);
      assert.deepEqual(rejected.body.error.details, { currentVersion: version, changedFields: [field] });
      const read = await fetch(base, { headers: { "x-tenant-id": tenantId, "x-user-id": user.id, "x-role": "manager" } });
      const current = await read.json() as any;
      assert.equal(read.status, 200);
      assert.equal(current.data.version, version, field);
      assert.equal(current.data[field], value, field);
    }
    // T-01/G1: trocar quem retira nunca devolve a nota antiga por cima da escolha de outra pessoa.
    const parties = (await import("../src/modules/parties/process-party.service.js")).createMemoryProcessPartyService();
    const partyActor = { tenantId, userId: user.id, roles: ["tenant_admin"], permissions: ["parties:read", "parties:create", "parties:update", "parties:read_personal", "impound:read", "impound:update"] } as never;
    const owner = await parties.register(partyActor, processId, { role: "OWNER", display_name: "Proprietário sintético", document_type: "CPF", document: "52998224725", contacts: [{ kind: "PHONE", source: "operator", phone: "62999990000" }, { kind: "ADDRESS", source: "operator", street: "Rua Um", number: "1", neighborhood: "Centro", city: "Goiânia", state: "GO", postal_code: "74000000", ibge_code: "5208707" }] });
    const driver = await parties.register(partyActor, processId, { role: "DRIVER", display_name: "Condutor sintético", document_type: "CPF", document: "11144477735", contacts: [{ kind: "PHONE", source: "operator", phone: "62988880000" }, { kind: "ADDRESS", source: "operator", street: "Rua Dois", number: "2", neighborhood: "Centro", city: "Goiânia", state: "GO", postal_code: "74000000", ibge_code: "5208707" }] });
    const selected = await post("/recipient", { expected_version: version, recipient_party_id: owner.party.id, invoice_recipient: "OWNER" });
    assert.equal(selected.status, 200, JSON.stringify(selected.body));
    const note = await post("/recipient", { expected_version: selected.body.data.version, invoice_recipient: "DRIVER" }, other.id);
    assert.equal(note.status, 200, JSON.stringify(note.body));
    const stalePerson = await post("/recipient", { expected_version: selected.body.data.version, recipient_party_id: driver.party.id, invoice_recipient: "OWNER" });
    assert.deepEqual([stalePerson.status, stalePerson.body.error.reason], [409, "release_version_stale"]);
    assert.deepEqual(stalePerson.body.error.details, { currentVersion: note.body.data.version, changedFields: ["invoiceRecipientRole"] });
    const confirmed = await post("/recipient", { expected_version: note.body.data.version, recipient_party_id: driver.party.id });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(confirmed.body.data.recipientPartyId, driver.party.id);
    assert.equal(confirmed.body.data.invoiceRecipientRole, "DRIVER");
    const staleParty = await post("/recipient", { expected_version: note.body.data.version, recipient_party_id: owner.party.id }, other.id);
    assert.deepEqual([staleParty.status, staleParty.body.error.reason], [409, "release_version_stale"]);
    assert.ok(staleParty.body.error.details.changedFields.includes("recipientPartyId"));
    const afterStaleParty = await fetch(base, { headers: { "x-tenant-id": tenantId, "x-user-id": user.id, "x-role": "manager" } });
    const sameParty = await afterStaleParty.json() as any;
    assert.equal(afterStaleParty.status, 200);
    assert.deepEqual([sameParty.data.version, sameParty.data.recipientPartyId, sameParty.data.invoiceRecipientRole], [confirmed.body.data.version, driver.party.id, "DRIVER"]);
    version = confirmed.body.data.version;
    // Um cartão não conflita com a mudança do outro cartão.
    const transport = await post("/transport", { expected_version: initialVersion, transport_mode: "CONVENIADO" });
    assert.equal(transport.status, 200, JSON.stringify(transport.body));
    const transportRepeat = await postTo(processId, "/transport", { expected_version: initialVersion, transport_mode: "CONVENIADO" }, user.id, "impound:read,release:process");
    assert.equal(transportRepeat.status, 200, JSON.stringify(transportRepeat.body));
    assert.equal(transportRepeat.body.data.version, transport.body.data.version);
    const transportStale = await post("/transport", { expected_version: version, transport_mode: "THIRD_PARTY", carrier_plate: "XYZ1A23" }, other.id);
    assert.deepEqual([transportStale.status, transportStale.body.error.reason], [409, "release_version_stale"]);
    assert.deepEqual(transportStale.body.error.details, { currentVersion: transport.body.data.version, changedFields: ["transportMode", "carrierPlate"] });
    const accepted = await post("/for-repair/start", { expected_version: transport.body.data.version });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal((await impound.findProcessById(tenantId, processId))?.status, "RELEASED_FOR_REPAIR");

    // T-03 (requisito): uma alteração do checklist não incrementa o conteúdo e não torna velha a edição.
    const profile = randomUUID();
    const second = await impound.createProcess({
      tenantId, profileId: profile, yardId: yard.id, vehicleUnidentified: false, vehiclePlate: "GHI1J23", vehicleChassis: `CH-${randomUUID()}`, ownerName: "Pessoa de teste", originAuthority: "Autoridade de teste",
      openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: new Date() },
    });
    await impound.applyTransition({ tenantId, processId: second.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: event("IN_REMOVAL", "RECEPTION") });
    await impound.applyTransition({ tenantId, processId: second.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: event("RECEPTION", "ACTIVE_CUSTODY") });
    const requirements = [{ code: "MANUAL_RELEASE_CHECK", label: "Documento de teste", required: true }];
    const standard = await releases.getMemoryReleaseRepositoryForTests().startReleaseAtomic({
      tenantId, processId: second.id, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements, recipientName: "Pessoa de teste", occurredAt: new Date(), actorId: user.id,
      chargeBasis: { expectedDailyCount: 0, enteredAt: (await impound.findProcessById(tenantId, second.id))?.enteredAt ?? null, frozenAt: null },
    });
    const standardVersion = releaseVersionToken(standard.release);
    const check = await postTo(second.id, "/checks", { code: "MANUAL_RELEASE_CHECK", satisfied: true });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    const readStandard = await fetch(`http://127.0.0.1:${address.port}/api/v1/impound-processes/${second.id}/release`, { headers: { "x-tenant-id": tenantId, "x-user-id": user.id, "x-role": "manager" } });
    const viewStandard = await readStandard.json() as any;
    assert.equal(readStandard.status, 200);
    assert.equal(viewStandard.data.version, standardVersion);
    assert.equal(viewStandard.checks.find((item: any) => item.code === "MANUAL_RELEASE_CHECK").satisfied, true);
    const independent = await postTo(second.id, "/recipient", { expected_version: standardVersion, recipient_city: "Cidade de teste" });
    assert.equal(independent.status, 200, JSON.stringify(independent.body));

    // T-04 suplementar em memória: revoga por HTTP, reabre e só a nova liberação pode receber o pedido.
    const oldVersion = independent.body.data.version;
    const approvedStandard = await postTo(second.id, "/approve", { authority_reference: "OFICIO-TESTE", ...(await attachReleaseDocument({ tenantId }, second.id)) });
    assert.equal(approvedStandard.status, 200, JSON.stringify(approvedStandard.body));
    releases.getMemoryReleaseRepositoryForTests().seedAuthorityDecisionForTests(tenantId, standard.release.id, randomUUID());
    const revoked = await postTo(second.id, "/revert", { reason: "Reanálise necessária", reference: "OFICIO-TESTE", client_action_id: randomUUID() }, revoker.id, undefined, "legacy_unit_manager");
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    const reopened = await releases.getMemoryReleaseRepositoryForTests().startReleaseAtomic({
      tenantId, processId: second.id, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements, recipientName: "Outra pessoa de teste", occurredAt: new Date(), actorId: user.id,
      chargeBasis: { expectedDailyCount: 0, enteredAt: (await impound.findProcessById(tenantId, second.id))?.enteredAt ?? null, frozenAt: null },
    });
    assert.notEqual(reopened.release.id, standard.release.id);
    const replaced = await postTo(second.id, "/recipient", { expected_version: oldVersion, recipient_name: "Não deve gravar" });
    assert.deepEqual([replaced.status, replaced.body.error.reason], [409, "release_replaced"]);
    const afterReplaced = await releases.getMemoryReleaseRepositoryForTests().getActiveReleaseView(tenantId, second.id);
    assert.equal(afterReplaced?.release.id, reopened.release.id);
    assert.equal(afterReplaced?.release.recipientName, "Outra pessoa de teste");
    assert.equal(afterReplaced?.release.contentVersion, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-08 · validade com data lida velha não apaga a data gravada", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  const { randomUUID } = await import("node:crypto");
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { signAccessToken }, suppliers, tow, yards, vehicles] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/suppliers/supplier.service.js"),
    import("../src/modules/tow-drivers/tow-driver.service.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/provider-vehicles/provider-vehicle.service.js"),
  ]);
  tow.resetTowRuntimeForTests();
  vehicles.resetDefaultProviderVehicleService();
  const store = new InMemoryCoreSaasStore();
  const registry = new CoreSaasRegistry(store);
  const tenant = registry.createTenant({ name: "Organização de teste", modules: ["patios"] } as never);
  const user = registry.createUser({ tenantId: tenant.id, name: "Supervisor de teste", email: `${randomUUID()}@example.test`, roles: ["legacy_yard_supervisor"] } as never);
  suppliers.getMemorySupplierRepositoryForTests().accessDirectory.grant(tenant.id, user.id, { type: "ORGANIZATION", resourceId: null });
  const supplier = await suppliers.getMemorySupplierRepositoryForTests().create({ tenantId: tenant.id, name: "Prestador de teste", status: "active" });
  const yard = await yards.getMemoryYardRepositoryForTests().createYard({ tenantId: tenant.id, branchId: randomUUID(), name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo" });
  const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["legacy_yard_supervisor"] } as never);
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Servidor de teste sem porta");
    const patch = async (id: string, body: Record<string, unknown>) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles/${id}`, {
        method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/cadastros/reboques" }, body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() as any };
    };
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/cadastros/reboques" };
    const create = async (plate: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles`, {
        method: "POST", headers, body: JSON.stringify({ plate, kind: "RAMPA", supplier_id: supplier.id, yard_id: yard.id, authorized_until: "2099-01-10" }),
      });
      const body = await response.json() as any;
      assert.equal(response.status, 201, JSON.stringify(body));
      return body.data.id as string;
    };
    const read = async (id: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/provider-vehicles/${id}`, { headers });
      const body = await response.json() as any;
      assert.equal(response.status, 200, JSON.stringify(body));
      return body.data;
    };
    const withDate = await create("ABC1D23");
    const noDate = await create("DEF1G23");
    assert.equal((await patch(noDate, { authorized_until: null })).status, 200);
    for (const invalid of [42, false, {}, [], "1", "12/25/2026", "2099-02-30"]) {
      const rejected = await patch(noDate, { expected_authorized_until: invalid, authorized_until: "2099-07-01" });
      assert.deepEqual([rejected.status, rejected.body.error.reason], [400, "invalid_date"]);
      assert.equal((await read(noDate)).authorizedUntil, null);
    }
    const original = (await read(withDate)).authorizedUntil;
    for (const expected of ["2099-01-09", null]) {
      const rejected = await patch(withDate, { expected_authorized_until: expected, authorized_until: "2099-02-12" });
      assert.deepEqual([rejected.status, rejected.body.error.reason], [409, "authorization_changed"]);
      assert.equal((await read(withDate)).authorizedUntil, original);
    }
    const sameDay = await patch(withDate, { expected_authorized_until: "2099-01-10", authorized_until: "2099-02-12" });
    assert.equal(sameDay.status, 200, JSON.stringify(sameDay.body));
    assert.equal(sameDay.body.data.authorizedUntil.slice(0, 10), "2099-02-12");
    const oldClient = await patch(withDate, { authorized_until: "2099-03-01" });
    assert.equal(oldClient.status, 200, JSON.stringify(oldClient.body));
    assert.equal(oldClient.body.data.authorizedUntil.slice(0, 10), "2099-03-01");
    const firstDate = await patch(noDate, { expected_authorized_until: null, authorized_until: "2099-04-01" });
    assert.equal(firstDate.status, 200, JSON.stringify(firstDate.body));
    const staleNone = await patch(noDate, { expected_authorized_until: null, authorized_until: "2099-05-01" });
    assert.deepEqual([staleNone.status, staleNone.body.error.reason], [409, "authorization_changed"]);
    assert.equal((await read(noDate)).authorizedUntil.slice(0, 10), "2099-04-01");
    const renewal = await patch(withDate, { expected_authorized_until: "2099-03-01", renew_authorization: true });
    assert.deepEqual([renewal.status, renewal.body.error.reason], [400, "renewal_conflicting_fields"]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("planContentWrite recusa gravação de outra pessoa com os campos que mudaram", () => {
  const current = release({ contentVersion: 5, fieldVersions: { recipientPhone: { v: 5, by: "outra-pessoa" } } });
  try {
    planContentWrite(current, { recipientPhone: "(11) 90000-0000" }, `${current.id}:4`, RECIPIENT_GROUP, { id: "eu", readsPersonal: true });
    assert.fail("deveria recusar a versão velha");
  } catch (error) {
    assert.ok(error instanceof ReleaseVersionConflictError, String(error));
    assert.equal(error.reason, "release_version_stale");
    assert.equal(error.currentVersion, `${current.id}:5`);
    assert.deepEqual([...error.changedFields], ["recipientPhone"]);
  }
});

test("planContentWrite deixa repetir a própria gravação só com leitura de dado pessoal e nada mudado", () => {
  const current = release({ contentVersion: 5, recipientPhone: "(11) 90000-0000", fieldVersions: { recipientPhone: { v: 5, by: "eu" } } });
  // Quem lê dado pessoal e repete o próprio valor: 200 sem gravar (null), versão não sobe.
  assert.equal(planContentWrite(current, { recipientPhone: "(11) 90000-0000" }, `${current.id}:4`, RECIPIENT_GROUP, { id: "eu", readsPersonal: true }), null);
  // Quem NÃO lê dado pessoal: 409 mesmo na própria gravação (não pode comparar o valor).
  assert.throws(
    () => planContentWrite(current, { recipientPhone: "(11) 90000-0000" }, `${current.id}:4`, RECIPIENT_GROUP, { id: "eu", readsPersonal: false }),
    (error: unknown) => error instanceof ReleaseVersionConflictError,
  );
});

test("planContentWrite sobe a versão e carimba só os campos enviados", () => {
  const current = release({ contentVersion: 2, fieldVersions: {} });
  const plan = planContentWrite(current, { recipientPhone: "(11) 90000-0000", transportMode: "CONVENIADO" }, `${current.id}:2`, RECIPIENT_GROUP, { id: "eu", readsPersonal: true });
  assert.ok(plan);
  assert.equal(plan.contentVersion, 3);
  assert.deepEqual(plan.fieldVersions.recipientPhone, { v: 3, by: "eu" });
  assert.equal(plan.fieldVersions.transportMode, undefined, "transporte não pertence ao cartão de quem retira");
});

test("planContentWrite sem campo nenhum não sobe a versão", () => {
  const current = release({ contentVersion: 7, fieldVersions: {} });
  assert.equal(planContentWrite(current, {}, `${current.id}:7`, RECIPIENT_GROUP, { id: "eu", readsPersonal: true }), null);
});

test("conflito é por cartão: transporte velho não conflita com mudança em quem retira", () => {
  const current = release({ contentVersion: 6, fieldVersions: { recipientPhone: { v: 6, by: "outra-pessoa" } } });
  const plan = planContentWrite(current, { transportMode: "THIRD_PARTY" }, `${current.id}:5`, TRANSPORT_GROUP, { id: "eu", readsPersonal: false });
  assert.ok(plan, "o cartão do transporte não enxerga a mudança do cartão de quem retira");
  assert.equal(plan.contentVersion, 7);
});

test("staleFields: número do futuro → versão obrigatória; id de outra liberação → release_replaced", () => {
  const current = release({ contentVersion: 3, fieldVersions: {} });
  assert.throws(
    () => staleFields(current, `${current.id}:4`, ALL_CONTENT),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "release_version_required",
  );
  assert.throws(
    () => assertReleaseFresh(current, "99999999-9999-4999-8999-999999999999:1", ALL_CONTENT),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "release_replaced",
  );
});

test("assertReleaseFresh sem versão (chamada interna) não recusa", () => {
  const current = release({ contentVersion: 9, fieldVersions: {} });
  assert.doesNotThrow(() => assertReleaseFresh(current, undefined, ALL_CONTENT));
});

test("sameValue trata null/undefined como iguais e datas por instante", () => {
  assert.equal(sameValue(null, undefined), true);
  assert.equal(sameValue(undefined, null), true);
  assert.equal(sameValue("a", "a"), true);
  assert.equal(sameValue("a", "b"), false);
  assert.equal(sameValue(new Date("2026-12-25T00:00:00.000Z"), new Date("2026-12-25T00:00:00.000Z")), true);
  assert.equal(sameValue(new Date("2026-12-25T00:00:00.000Z"), new Date("2026-12-25T00:00:01.000Z")), false);
  assert.equal(sameValue(null, "b"), false);
});

test("releaseVersionToken carrega o id e a versão", () => {
  assert.equal(releaseVersionToken(release({ contentVersion: 5 })), "11111111-1111-4111-8111-111111111111:5");
});

test("o grupo de quem retira cobre todos os campos digitados do cartão", () => {
  const esperados = [
    "recipientPartyId", "recipientName", "recipientDocument", "recipientRelationship",
    "invoiceRecipientRole", "releaseDateInformed", "recipientPhone", "recipientPostalCode",
    "recipientStreet", "recipientNumber", "recipientComplement", "recipientNeighborhood",
    "recipientCity", "recipientState",
  ];
  assert.deepEqual([...RECIPIENT_GROUP].sort(), [...esperados].sort());
  assert.deepEqual([...TRANSPORT_GROUP], ["transportMode", "carrierPlate"]);
  assert.equal(new Set(ALL_CONTENT).size, ALL_CONTENT.length, "sem campo repetido entre os cartões");
});

// A função pura nunca vaza valor de dado pessoal: o conflito devolve só nomes de campo e o token.
test("ReleaseVersionConflictError expõe versão e nomes de campo, nunca valor", () => {
  const current = release({ contentVersion: 5, fieldVersions: { recipientPhone: { v: 5, by: "outra-pessoa" } }, recipientPhone: "(11) 99999-9999" });
  try {
    assertReleaseFresh(current, `${current.id}:4`, RECIPIENT_GROUP);
    assert.fail("deveria ter recusado");
  } catch (error) {
    assert.ok(error instanceof ReleaseVersionConflictError);
    assert.deepEqual([...error.changedFields], ["recipientPhone"], "só nomes de campo");
    assert.equal(JSON.stringify(error.changedFields).includes("(11) 99999-9999"), false, "valor não pode vazar nos campos");
    assert.equal(error.currentVersion.includes("(11) 99999-9999"), false, "valor não pode vazar no token");
    assert.equal(error.reason, "release_version_stale");
  }
});
test("expected_authorized_until recusa tipos e texto vazio", async () => {
  const { parseExpectedAuthorizedUntil } = await import("../src/modules/provider-vehicles/provider-vehicle.validators.js");
  for (const value of [123, false, {}, [], ""]) {
    assert.throws(() => parseExpectedAuthorizedUntil({ expected_authorized_until: value }), (error: any) => error.statusCode === 400 && error.reason === "invalid_date");
  }
  assert.equal(parseExpectedAuthorizedUntil({ expected_authorized_until: null }), null);
});
