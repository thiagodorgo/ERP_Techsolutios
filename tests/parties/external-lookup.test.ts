import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";
import type { ExternalLookupRepository, ExternalOwner, VehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { ExternalLookupError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { deriveBusinessDate } from "../../src/config/business-time.js";

const tenantA = randomUUID();
const tenantB = randomUUID();
const tenantC = randomUUID();
const userA = randomUUID();
const userB = randomUUID();
const processA = randomUUID();

// B-LEG-M08-10C: a normalização (§3.1) só aceita CPF/CNPJ com dígito verificador válido; os documentos são
// SINTÉTICOS, gerados por função (nunca documento real).
function syntheticCpf(base9: string): string {
  const digits = base9.split("").map(Number);
  for (const length of [9, 10]) {
    const rest = (digits.slice(0, length).reduce((total, digit, index) => total + digit * (length + 1 - index), 0) * 10) % 11;
    digits.push(rest === 10 ? 0 : rest);
  }
  return digits.join("");
}
function syntheticCnpj(base12: string): string {
  const digits = base12.split("").map(Number);
  for (const weights of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) {
    const rest = weights.reduce((total, weight, index) => total + digits[index]! * weight, 0) % 11;
    digits.push(rest < 2 ? 0 : 11 - rest);
  }
  return digits.join("");
}
const CPF_A = syntheticCpf("900000002");
const CPF_A_PONTUADO = `${CPF_A.slice(0, 3)}.${CPF_A.slice(3, 6)}.${CPF_A.slice(6, 9)}-${CPF_A.slice(9)}`;
const CPF_B = syntheticCpf("900000003");
const CNPJ_A = syntheticCnpj("900000000002");

function actor(tenantId = tenantA, userId = userA) {
  return { tenantId, userId, roles: ["operator"] as const, permissions: ["parties:external_lookup"] as const };
}

function provider(counter: { calls: number }): VehicleRegistryProvider {
  return {
    ready: true,
    source: "fake-registry",
    unitCost: "1.250000",
    currency: "BRL",
    async lookupOwnerByPlate(plate) {
      counter.calls += 1;
      assert.equal(plate, "ABC1D23");
      return {
        status: "FOUND",
        owner: {
          displayName: "Pessoa Sintética da Base",
          documentType: "NONE",
          address: { street: "Via Sintética", city: "Cidade Sintética", state: "SP", postalCode: "01001000" },
          phone: "00000000000",
        },
        opaqueResult: { providerReference: "fixture-1", privateField: "never-returned" },
      };
    },
  };
}

function providerWithOwner(owner: ExternalOwner, counter: { calls: number }): VehicleRegistryProvider {
  return {
    ready: true,
    source: "fake-registry",
    unitCost: "1.250000",
    currency: "BRL",
    async lookupOwnerByPlate() {
      counter.calls += 1;
      return { status: "FOUND", owner, opaqueResult: { providerReference: "fixture-3", privateField: "never-returned" } };
    },
  };
}

test("consulta falha fechada sem teto e não chama o provedor pago", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, provider(counter), organizationWide);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 403 && error.reason === "daily_limit_not_configured");
  assert.equal(counter.calls, 0);
});

test("B-LEG-M08-10A provider indisponível recusa proprietário antes de reservar cota", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  const now = new Date("2026-12-03T15:00:00.000Z");
  const service = new ExternalLookupService(
    repository, { ...provider(counter), ready: false }, organizationWide, () => now,
  );
  await service.configureDailyLimit(actor(), userA, 1);

  await assert.rejects(
    () => service.lookupOwner(actor(), processA),
    (error: unknown) => error instanceof ExternalLookupError
      && error.statusCode === 503 && error.reason === "provider_unavailable",
  );
  assert.equal(counter.calls, 0);
  assert.equal(repository.reservations.size, 0);
  assert.equal(repository.calls.length, 0);
  assert.equal(repository.usageCount(tenantA, userA, deriveBusinessDate(now)), 0);
});

test("teto é por organização e usuário e reinicia no dia de negócio seguinte (t1-08: dia America/Sao_Paulo, não UTC)", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  let now = new Date("2026-12-03T10:00:00.000Z");
  const service = new ExternalLookupService(repository, provider(counter), organizationWide, () => now);
  await service.configureDailyLimit(actor(), userA, 1);
  await service.configureDailyLimit(actor(), userB, 1);
  assert.equal((await service.lookupOwner(actor(), processA)).remainingToday, 0);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 429);
  assert.equal((await service.lookupOwner(actor(tenantA, userB), processA)).remainingToday, 0);
  now = new Date("2026-12-04T10:00:00.000Z"); // 07:00 SP de 04/12 — dia de negócio seguinte
  assert.equal((await service.lookupOwner(actor(), processA)).remainingToday, 0);
  assert.equal(counter.calls, 3);
});

test("resultado externo com MESMA identidade acrescenta contato sem sobrescrever cadastro do operador e fica privado", async () => {
  // Reescrito no conserto t1-14 (E-M08-10-achados-do-designer): o positivo passa a exigir documento
  // coincidente (a versão anterior usava documento NONE e esperava anexação — política revogada pela
  // emenda). As provas de não-sobrescrita e de privacidade do opaco foram MANTIDAS.
  const repository = new InMemoryExternalLookupRepository();
  const partyId = randomUUID();
  repository.seedParty({ id: partyId, tenantId: tenantA, displayName: "Pessoa Informada pela Operação", documentType: "CPF", documentKey: CPF_A, contacts: [{ kind: "PHONE", source: "operator", phone: "11111111111" }] });
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23", ownerPartyId: partyId });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, providerWithOwner({ displayName: "Pessoa Sintética da Base", documentType: "CPF", documentKey: CPF_A_PONTUADO, address: { street: "Via Sintética", city: "Cidade Sintética", state: "SP", postalCode: "01001000" }, phone: "00000000000" }, counter), organizationWide);
  await service.configureDailyLimit(actor(), userA, 2);
  const result = await service.lookupOwner(actor(), processA);
  const party = repository.parties.get(partyId)!;
  assert.equal(result.partyId, partyId);
  assert.equal(result.partyCreated, false);
  assert.equal(result.contactsAdded, 2, "documento normalizado igual (111.222.333-44 == 11122233344) permite mesclar");
  assert.equal(result.ownerSuggestion, undefined);
  assert.equal(party.displayName, "Pessoa Informada pela Operação");
  assert.deepEqual(party.contacts[0], { kind: "PHONE", source: "operator", phone: "11111111111" });
  assert.equal(JSON.stringify(result).includes("privateField"), false);
  assert.equal(repository.privateResults[0]?.privateField, "never-returned");
});

test("documento externo divergente preserva proprietário e todos os contatos (t1-14)", async () => {
  const repository = new InMemoryExternalLookupRepository();
  const partyId = randomUUID();
  repository.seedParty({ id: partyId, tenantId: tenantA, displayName: "Proprietário Cadastrado", documentType: "CPF", documentKey: CPF_A, contacts: [{ kind: "PHONE", source: "operator", phone: "11111111111" }] });
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23", ownerPartyId: partyId });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, providerWithOwner({ displayName: "Outra Pessoa da Base", documentType: "CPF", documentKey: CPF_B, phone: "22222222222", email: "outra@example.invalid" }, counter), organizationWide);
  await service.configureDailyLimit(actor(), userA, 2);
  const result = await service.lookupOwner(actor(), processA);
  const party = repository.parties.get(partyId)!;
  assert.equal(result.contactsAdded, 0, "nenhum contato de outra pessoa entra no proprietário");
  assert.deepEqual(party.contacts, [{ kind: "PHONE", source: "operator", phone: "11111111111" }], "contatos intactos");
  assert.equal(party.displayName, "Proprietário Cadastrado");
  assert.equal(result.partyId, partyId, "o vínculo OWNER existente não é substituído");
  assert.equal(result.partyCreated, false);
  assert.equal(result.status, "FOUND", "a chamada em si continua registrada");
  assert.ok(result.ownerSuggestion, "sugestão devolvida para ação explícita do operador");
  assert.equal(result.ownerSuggestion.reason, "IDENTITY_MISMATCH");
  assert.equal(result.ownerSuggestion.partyId, partyId);
  assert.equal(result.ownerSuggestion.externalDocumentMasked, "*".repeat(8) + CPF_B.slice(-3), "documento mascarado no padrão do DTO de pessoas");
  assert.equal(JSON.stringify(result).includes(CPF_B), false, "PII bruta não trafega na resposta");
  assert.equal(JSON.stringify(result).includes("Outra Pessoa da Base"), false, "nome bruto não trafega na resposta");
  assert.equal(counter.calls, 1);
});

test("proprietário sem documento confirmado não recebe contato externo (t1-14 UNCONFIRMED)", async () => {
  const repository = new InMemoryExternalLookupRepository();
  const partyId = randomUUID();
  repository.seedParty({ id: partyId, tenantId: tenantA, displayName: "Proprietário Provisório", documentType: "NONE", contacts: [] });
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23", ownerPartyId: partyId });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, providerWithOwner({ displayName: "Pessoa da Base", documentType: "CPF", documentKey: "11122233344", phone: "00000000000" }, counter), organizationWide);
  await service.configureDailyLimit(actor(), userA, 2);
  const result = await service.lookupOwner(actor(), processA);
  assert.equal(result.contactsAdded, 0, "ausência de documento NÃO comprova identidade");
  assert.deepEqual(repository.parties.get(partyId)!.contacts, []);
  assert.equal(result.ownerSuggestion?.reason, "IDENTITY_UNCONFIRMED");
});

test("mesmo documento com tipo ou país diferentes não mescla (t1-14)", async () => {
  const repository = new InMemoryExternalLookupRepository();
  const partyId = randomUUID();
  repository.seedParty({ id: partyId, tenantId: tenantA, displayName: "Estrangeiro Cadastrado", documentType: "FOREIGN", documentKey: "ABC123", documentCountry: "US", contacts: [] });
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23", ownerPartyId: partyId });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, providerWithOwner({ displayName: "Mesma Chave Outro País", documentType: "FOREIGN", documentKey: "ABC123", documentCountry: "CA", phone: "33333333333" }, counter), organizationWide);
  await service.configureDailyLimit(actor(), userA, 2);
  const result = await service.lookupOwner(actor(), processA);
  assert.equal(result.contactsAdded, 0);
  assert.equal(result.ownerSuggestion?.reason, "IDENTITY_MISMATCH");
  const tipoDiferente = new ExternalLookupService(repository, providerWithOwner({ displayName: "CNPJ da Base", documentType: "CNPJ", documentKey: CNPJ_A, phone: "44444444444" }, counter), organizationWide);
  const resultado2 = await tipoDiferente.lookupOwner(actor(), processA);
  assert.equal(resultado2.contactsAdded, 0, "tipo diferente com dígitos iguais não mescla");
  assert.equal(resultado2.ownerSuggestion?.reason, "IDENTITY_MISMATCH");
});

test("processo de outra organização é 404 e não consome nem chama o provedor", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, provider(counter), organizationWide);
  await service.configureDailyLimit(actor(tenantB), userA, 1);
  await service.configureDailyLimit(actor(tenantC), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(tenantB), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 404);
  await assert.rejects(() => service.lookupOwner(actor(tenantC), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 404);
  assert.equal(counter.calls, 0);
});

test("falha do provedor é registrada sem segredo ou payload e devolve 503 sanitizado", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const failing: VehicleRegistryProvider = { ready: true, source: "fake-registry", unitCost: "1.250000", currency: "BRL", async lookupOwnerByPlate() { throw new Error("secret-value-from-provider"); } };
  const service = new ExternalLookupService(repository, failing, organizationWide);
  await service.configureDailyLimit(actor(), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 503 && !error.message.includes("secret-value"));
  assert.equal(repository.outcomes[0]?.status, "FAILED");
});

test("A01: toda rejeição do provedor (Error, ExternalLookupError, não-Error) sai no envelope público sanitizado (t1-10)", async () => {
  const rejections: ReadonlyArray<unknown> = [
    new Error("upstream-detail-synthetic"),
    new ExternalLookupError(503, "SYNTHETIC_UPSTREAM_CODE", "synthetic_upstream_reason", "upstream-detail-synthetic"),
    { detail: "upstream-detail-synthetic" },
  ];
  for (const rejection of rejections) {
    const repository = new InMemoryExternalLookupRepository();
    repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
    const failing: VehicleRegistryProvider = { ready: true, source: "fake-registry", unitCost: "1.250000", currency: "BRL", async lookupOwnerByPlate() { throw rejection; } };
    const service = new ExternalLookupService(repository, failing, organizationWide, () => new Date("2026-12-04T15:00:00.000Z"));
    await service.configureDailyLimit(actor(), userA, 1);
    await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => {
      assert.ok(error instanceof ExternalLookupError, "o erro público é do domínio, nunca a classe do provedor");
      assert.equal(error.statusCode, 503);
      assert.equal(error.code, "EXTERNAL_LOOKUP_UNAVAILABLE");
      assert.equal(error.reason, "provider_unavailable");
      assert.equal(error.message, "External lookup is temporarily unavailable.");
      return true;
    });
  }
});

test("A01: erro estruturado grava FAILED, libera a reserva original e a consulta seguinte chega ao provedor (t1-10)", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  const intermitente: VehicleRegistryProvider = {
    ready: true,
    source: "fake-registry",
    unitCost: "1.250000",
    currency: "BRL",
    async lookupOwnerByPlate() {
      counter.calls += 1;
      if (counter.calls === 1) throw new ExternalLookupError(503, "SYNTHETIC_UPSTREAM_CODE", "synthetic_upstream_reason", "upstream-detail-synthetic");
      return { status: "NOT_FOUND", opaqueResult: {} };
    },
  };
  const service = new ExternalLookupService(repository, intermitente, organizationWide, () => new Date("2026-12-04T15:00:00.000Z"));
  await service.configureDailyLimit(actor(), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 503);
  assert.deepEqual(repository.outcomes.map((outcome) => outcome.status), ["FAILED"], "a tentativa fica registrada");
  const [primeira] = [...repository.reservations.values()];
  assert.equal(primeira.status, "RELEASED", "a reserva da falha volta para a cota");
  assert.equal(repository.usageCount(tenantA, userA, "2026-12-04"), 0, "o contador devolveu a cota no dia congelado");
  const segunda = await service.lookupOwner(actor(), processA);
  assert.equal(segunda.status, "NOT_FOUND");
  assert.equal(segunda.remainingToday, 0);
  assert.equal(counter.calls, 2, "a consulta seguinte chega ao provedor");
  assert.equal(repository.usageCount(tenantA, userA, "2026-12-04"), 1, "consumo final 1, nunca negativo nem 2");
});

test("A01: falha ao PERSISTIR um sucesso externo não chama recordFailure nem devolve a cota", async () => {
  const base = new InMemoryExternalLookupRepository();
  base.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  let failureCalls = 0;
  const repository: ExternalLookupRepository = {
    getContext: (tenantId, processId) => base.getContext(tenantId, processId),
    setDailyLimit: (tenantId, userId, dailyLimit, actorId) => base.setDailyLimit(tenantId, userId, dailyLimit, actorId),
    reserve: (tenantId, userId, now, processId) => base.reserve(tenantId, userId, now, processId),
    getQuotaState: (tenantId, userId, now) => base.getQuotaState(tenantId, userId, now),
    listLimitUserIds: (tenantId) => base.listLimitUserIds(tenantId),
    listLimits: (tenantId, now, page) => base.listLimits(tenantId, now, page),
    listCallsByProcess: (tenantId, processId, page) => base.listCallsByProcess(tenantId, processId, page),
    async recordResult() { throw new Error("persistencia-indisponivel"); },
    recordUnappliedResult: (input) => base.recordUnappliedResult(input),
    recordFailure: (input, reason) => { failureCalls += 1; return base.recordFailure(input, reason); },
  };
  const service = new ExternalLookupService(repository, provider(counter), organizationWide, () => new Date("2026-12-04T15:00:00.000Z"));
  await service.configureDailyLimit(actor(), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof Error && error.message === "persistencia-indisponivel");
  assert.equal(counter.calls, 1, "a consulta externa aconteceu");
  assert.equal(failureCalls, 0, "falha de persistência NÃO é falha do provedor");
  assert.equal(base.usageCount(tenantA, userA, "2026-12-04"), 1, "a cota permanece consumida");
  const [reserva] = [...base.reservations.values()];
  // B-LEG-M08-10C (A15, §3.4): a busca paga fica registrada como "não aplicada" — a reserva é CONSUMIDA (nunca
  // compensada) e há UMA chamada FOUND com application NOT_APPLIED e o resultado privado guardado.
  assert.equal(reserva.status, "CONSUMED", "a reserva de sucesso não é compensada: fica consumida pelo registro não aplicado");
  assert.deepEqual(base.outcomes.map((outcome) => [outcome.status, outcome.application]), [["FOUND", "NOT_APPLIED"]], "nenhum FAILED fabricado; o registro é o não aplicado");
  assert.equal(base.privateResults.length, 1, "o resultado pago fica guardado (privado)");
});

test("cota reinicia à meia-noite de São Paulo, não à meia-noite UTC (t1-08)", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const counter = { calls: 0 };
  let now = new Date("2026-12-03T23:59:59.000Z"); // 20:59:59 SP de 03/12
  const service = new ExternalLookupService(repository, provider(counter), organizationWide, () => now);
  await service.configureDailyLimit(actor(), userA, 1);
  assert.equal((await service.lookupOwner(actor(), processA)).remainingToday, 0);
  now = new Date("2026-12-04T00:00:00.000Z"); // 21:00 SP de 03/12 — MESMO dia de negócio
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 429);
  now = new Date("2026-12-04T02:59:59.000Z"); // 23:59:59 SP de 03/12 — MESMO dia de negócio
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 429);
  now = new Date("2026-12-04T03:00:00.000Z"); // 00:00 SP de 04/12 — dia de negócio NOVO
  assert.equal((await service.lookupOwner(actor(), processA)).remainingToday, 0);
  assert.equal(counter.calls, 2);
});

// --- B-LEG-M08-10 conserto A1 (VOLTA conf-pr711-seg-7-4, ALTA): escopo operacional do ator ---
function scopeReader(grants: ReadonlyArray<{ scope_type: string; yard_id?: string | null; jurisdiction_profile_id?: string | null }>) {
  return { listByUserForTenant: async () => grants };
}
const organizationWide = scopeReader([{ scope_type: "ORGANIZATION" }]);

test("consulta externa recusa processo fora do escopo antes de cota e provedor", async () => {
  const repository = new InMemoryExternalLookupRepository();
  const yardPermitido = randomUUID();
  const yardDoProcesso = randomUUID();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23", yardId: yardDoProcesso, authorityId: randomUUID() });
  const counter = { calls: 0 };
  const service = new ExternalLookupService(repository, provider(counter), scopeReader([{ scope_type: "YARD", yard_id: yardPermitido }]));
  await service.configureDailyLimit(actor(), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 403 && error.reason === "scope_forbidden");
  assert.equal(counter.calls, 0, "o provedor pago não pode ser chamado fora do escopo");
  assert.equal(repository.outcomes.length, 0, "nenhuma chamada registrada");
  assert.deepEqual([...repository.parties.keys()], [], "nenhuma pessoa criada");
  const liberado = new ExternalLookupService(repository, provider(counter), organizationWide);
  assert.equal((await liberado.lookupOwner(actor(), processA)).remainingToday, 0, "a cota não foi consumida pela recusa: teto 1 segue inteiro");
  assert.equal(counter.calls, 1);
});

test("concessão de pátio, de autoridade e de organização permitem; ausência de concessão nega", async () => {
  const yard = randomUUID();
  const authority = randomUUID();
  const counter = { calls: 0 };
  async function caso(grants: Parameters<typeof scopeReader>[0], esperado: "allow" | "deny") {
    const repository = new InMemoryExternalLookupRepository();
    repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23", yardId: yard, authorityId: authority });
    const service = new ExternalLookupService(repository, provider(counter), scopeReader(grants));
    await service.configureDailyLimit(actor(), userA, 5);
    if (esperado === "allow") {
      await service.lookupOwner(actor(), processA);
    } else {
      await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 403);
    }
  }
  await caso([{ scope_type: "YARD", yard_id: yard }], "allow");
  await caso([{ scope_type: "AUTHORITY", jurisdiction_profile_id: authority }], "allow");
  await caso([{ scope_type: "ORGANIZATION" }], "allow");
  await caso([], "deny");
  await caso([{ scope_type: "YARD", yard_id: randomUUID() }], "deny");
});

test("falha externa devolve a mesma reserva e permite a próxima consulta (t1-10)", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  let indisponivel = true;
  const intermitente: VehicleRegistryProvider = {
    ready: true,
    source: "fake-registry",
    unitCost: "1.250000",
    currency: "BRL",
    async lookupOwnerByPlate() {
      if (indisponivel) throw new Error("base-indisponivel");
      return { status: "FOUND", owner: { displayName: "Pessoa Sintética da Base", documentType: "NONE" }, opaqueResult: { providerReference: "fixture-2" } };
    },
  };
  const service = new ExternalLookupService(repository, intermitente, organizationWide);
  await service.configureDailyLimit(actor(), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 503);
  assert.equal(repository.outcomes[0]?.status, "FAILED", "a falha fica registrada");
  const [primeira] = [...repository.reservations.values()];
  assert.equal(primeira.status, "RELEASED", "a reserva da falha volta para a cota");
  assert.equal(repository.usageCount(tenantA, userA, deriveBusinessDate(new Date())), 0, "o contador devolveu a cota");
  indisponivel = false;
  const segunda = await service.lookupOwner(actor(), processA);
  assert.equal(segunda.status, "FOUND");
  assert.equal(segunda.remainingToday, 0);
  assert.equal(repository.usageCount(tenantA, userA, deriveBusinessDate(new Date())), 1, "contador final 1, nunca negativo nem 2");
  const [reservaFinal] = [...repository.reservations.values()].slice(-1);
  assert.equal(reservaFinal.status, "CONSUMED", "sucesso consome a reserva");
  const chamadasAntes = repository.outcomes.length;
  await repository.recordFailure({ tenantId: tenantA, userId: userA, processId: processA, source: "fake-registry", unitCost: "1.250000", currency: "BRL", reservation: primeira }, "provider_unavailable");
  assert.equal(repository.usageCount(tenantA, userA, deriveBusinessDate(new Date())), 1, "repetir a finalização da MESMA reserva não devolve outra cota");
  await repository.recordFailure({ tenantId: tenantA, userId: userA, processId: processA, source: "fake-registry", unitCost: "1.250000", currency: "BRL", reservation: reservaFinal }, "provider_unavailable");
  assert.equal(repository.usageCount(tenantA, userA, deriveBusinessDate(new Date())), 1, "reserva CONSUMED nunca é compensada");
  assert.equal(repository.outcomes.length, chamadasAntes + 2, "o registro de chamada é append-only: nada foi apagado");
});

test("falha atravessando a meia-noite devolve a cota do dia ORIGINAL da reserva (t1-10 + t1-08)", async () => {
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({ tenantId: tenantA, processId: processA, plate: "ABC1D23" });
  const falho: VehicleRegistryProvider = { ready: true, source: "fake-registry", unitCost: "1.250000", currency: "BRL", async lookupOwnerByPlate() { throw new Error("timeout-no-provedor"); } };
  let now = new Date("2026-12-04T02:59:00.000Z"); // 23:59 SP de 03/12
  const service = new ExternalLookupService(repository, falho, organizationWide, () => now);
  await service.configureDailyLimit(actor(), userA, 1);
  await assert.rejects(() => service.lookupOwner(actor(), processA), (error: unknown) => error instanceof ExternalLookupError && error.statusCode === 503);
  assert.equal(repository.usageCount(tenantA, userA, "2026-12-03"), 0, "devolveu no dia congelado da reserva");
  now = new Date("2026-12-04T03:30:00.000Z"); // 00:30 SP de 04/12 — dia seguinte
  assert.equal(repository.usageCount(tenantA, userA, "2026-12-04"), 0, "não tocou no dia novo");
});
