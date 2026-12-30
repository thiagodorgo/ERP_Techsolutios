import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, afterEach, before, mock } from "node:test";

import type { User } from "../src/modules/core-saas/types/core-saas.types.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

// B-LEG-M01-06a — transportador autorizado, pela ROTA real (createApp) em memória. T-01, T-02, T-03, T-08 (parte de
// memória), T-11 e T-22. A parte de banco (T-04, T-05, T-06, T-17, T-18, T-19, T-23) está em release-carrier-db.
// O relógio é injetado (mock só de Date): nenhum teste depende do dia em que roda.

type Json = Record<string, any>;
type Papel = "manager" | "auditor";

const ORG_A = randomUUID();
const ORG_B = randomUUID();
const ORG_C = randomUUID();
const TELEFONE = "(11) 98765-4321";
const RUA = "Rua das Acácias Sentinela";
const PLACA = "ABC1D23";

let server: Server;
let baseUrl = "";
const users = new Map<string, User>();
let m: Awaited<ReturnType<typeof carregar>>;

async function carregar() {
  const [yards, impounds, releases, charges, contas, hash, repo] = await Promise.all([
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/release/release.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/financial-accounts/financial-account.service.js"),
    import("../src/modules/impound/impound.hashchain.js"),
    import("../src/modules/release/release.repository.js"),
  ]);
  return { yards, impounds, releases, charges, contas, hash, repo };
}

before(async () => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  m = await carregar();
  m.yards.resetYardRuntimeForTests();
  m.impounds.resetImpoundRuntimeForTests();
  m.charges.resetChargeRuntimeForTests();
  m.releases.resetReleaseRuntimeForTests();
  const store = new InMemoryCoreSaasStore();
  const registry = new CoreSaasRegistry(store);
  for (const id of [ORG_A, ORG_B, ORG_C]) {
    store.saveTenant({ id, name: `Organização ${id.slice(0, 4)}`, status: "active", modules: ["dashboard", "patios"], createdAt: new Date("2026-01-01T00:00:00.000Z") });
    for (const papel of ["manager", "auditor"] as const) {
      users.set(`${id}:${papel}`, registry.createUser({ tenantId: id, name: `Usuário ${papel}`, email: `${papel}-${id.slice(0, 8)}@example.test`, roles: [papel] }));
    }
  }
  server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  mock.timers.reset();
  m.repo.setMemoryReleaseCarrierVehiclesForTests([]);
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

function relogio(iso: string): void {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: new Date(iso) });
}

const readVersions = new Map<string, string>();

async function http(method: string, tenantId: string, path: string, body?: Json, papel: Papel = "manager") {
  const versioned = method === "POST" && /^([^/]+)\/release\/(?:recipient|transport|consume)$/.exec(path);
  if (versioned) {
    const key = `${tenantId}:${versioned[1]}`;
    const current = await http("GET", tenantId, `${versioned[1]}/release`);
    if (current.status === 200 && typeof current.body.data?.version === "string") {
      readVersions.set(key, current.body.data.version);
    }
    const version = readVersions.get(key);
    if (!version || (current.status !== 200 && current.status !== 404)) {
      throw new Error(`Não foi possível ler a versão da liberação: ${current.status} ${current.text}`);
    }
    body = { ...body, expected_version: version };
  }
  const response = await fetch(`${baseUrl}/api/v1/impound-processes/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": users.get(`${tenantId}:${papel}`)!.id, "x-role": papel },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Json, text };
}

function motivo(resposta: { body: Json }): string | undefined {
  return resposta.body.error?.reason ?? resposta.body.reason ?? resposta.body.error?.details?.reason;
}

type Veiculo = { tenantId?: string; plate?: string; isActive?: boolean; until?: string | null; id?: string };
function cadastrar(...veiculos: Veiculo[]): void {
  m.repo.setMemoryReleaseCarrierVehiclesForTests(veiculos.map((v) => ({
    tenantId: v.tenantId ?? ORG_A,
    id: v.id ?? randomUUID(),
    plate: v.plate ?? PLACA,
    isActive: v.isActive ?? true,
    authorizedUntil: v.until ? new Date(v.until) : null,
  })));
}

/** Processo em custódia ativa, num pátio com o fuso pedido, com a remoção lançada. */
async function emCustodia(tenantId: string, timezone = "America/Sao_Paulo"): Promise<string> {
  const impound = m.impounds.getMemoryImpoundRepositoryForTests();
  const yard = await m.yards.getMemoryYardRepositoryForTests().createYard({ tenantId, name: `Pátio ${randomUUID().slice(0, 6)}`, address: "Rua A, 1", timezone });
  const profileId = randomUUID();
  const entrada = new Date(Date.now() - 60_000);
  const evento = (from: string | null, to: string) => ({ type: "STATUS_CHANGE" as const, payload: { from, to, reason: null }, occurredAt: entrada });
  const process = await impound.createProcess({
    tenantId, profileId, yardId: yard.id, vehicleUnidentified: false, vehiclePlate: `V${randomUUID().slice(0, 6).toUpperCase()}`, vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    vehicleChassis: `CH-${randomUUID().slice(0, 8)}`, ownerName: "Dono Teste", originAuthority: "Autoridade de teste", openingEvent: evento(null, "IN_REMOVAL"),
  });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: evento("IN_REMOVAL", "RECEPTION") });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: evento("RECEPTION", "ACTIVE_CUSTODY") });
  const chargeRepo = m.charges.getMemoryChargeRepositoryForTests();
  // Carência de permanência pública igual à do molde (release.test.ts): só a remoção é exigível.
  chargeRepo.setProfileForTests(tenantId, profileId, { scope: "PRIVATE", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: undefined as never });
  m.releases.getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  await chargeRepo.createManualCharge({ tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
  return process.id;
}

/** Processo congelado, quitado, aprovado, com quem retira identificado: falta SÓ o que o teste mede. */
async function prontaParaLiberar(options: { tenantId?: string; timezone?: string; contato?: boolean } = {}): Promise<{ processId: string; releaseId: string }> {
  const tenantId = options.tenantId ?? ORG_A;
  const processId = await emCustodia(tenantId, options.timezone);
  const iniciada = await http("POST", tenantId, `${processId}/release/start`, recipientForStart);
  assert.equal(iniciada.status, 201, iniciada.text);
  if (options.contato !== false) {
    const contato = await http("POST", tenantId, `${processId}/release/recipient`, { recipient_phone: TELEFONE, recipient_street: RUA });
    assert.equal(contato.status, 200, contato.text);
  } else {
    // Retrato de liberação aberta antes da exigência de contato na abertura.
    const repo = m.releases.getMemoryReleaseRepositoryForTests() as unknown as { releases: Array<{ id: string; recipientPhone?: string; recipientStreet?: string }> };
    const legacy = repo.releases.find((release) => release.id === iniciada.body.data.id)!;
    legacy.recipientPhone = undefined;
    legacy.recipientStreet = undefined;
  }
  const conta = await m.contas.getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: `Caixa ${randomUUID()}`, kind: "cash", currency: "BRL", openingBalance: 0, status: "active" });
  await setProcessYardAccount(tenantId, processId, conta.id);
  const charge = m.charges.createMemoryChargeService();
  const due = await charge.getSettleableDueCents(tenantId, processId);
  await charge.settle(
    { tenantId, userId: users.get(`${tenantId}:manager`)!.id, roles: ["manager"], permissions: ["charging:settle", "impound:read"] } as never,
    processId,
    { account_id: conta.id, payment_method: "cash", amount: ((due?.dueCents ?? 0) / 100).toFixed(2), client_action_id: randomUUID() },
  );
  const aprovada = await http("POST", tenantId, `${processId}/release/approve`, { authority_reference: "OFICIO-1", ...(await attachReleaseDocument({ tenantId }, processId)) });
  assert.equal(aprovada.status, 200, aprovada.text);
  return { processId, releaseId: iniciada.body.data.id as string };
}

const transporte = (tenantId: string, processId: string, body: Json, papel: Papel = "manager") => http("POST", tenantId, `${processId}/release/transport`, body, papel);
const consumir = (tenantId: string, processId: string) => http("POST", tenantId, `${processId}/release/consume`, {});
const consultar = (tenantId: string, processId: string, plate: string, papel: Papel = "manager") =>
  http("GET", tenantId, `${processId}/release/carrier-check?plate=${encodeURIComponent(plate)}`, undefined, papel);

async function situacao(tenantId: string, processId: string, releaseId: string) {
  const process = await m.impounds.getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
  const release = await m.releases.getMemoryReleaseRepositoryForTests().findReleaseById(tenantId, releaseId);
  const eventos = await m.impounds.getMemoryImpoundRepositoryForTests().listEvents(tenantId, processId);
  return { processo: process?.status, liberacao: release?.status, carrierVehicleId: release?.carrierVehicleId, saidas: eventos.filter((e) => e.type === "RELEASE").length };
}
const INTACTA = { processo: "RELEASE_IN_PROGRESS", liberacao: "AUTHORIZED", carrierVehicleId: undefined, saidas: 0 };

test("release transport route normalizes plate, enforces permission and closes after consume", async () => {
  const { processId } = await prontaParaLiberar();
  cadastrar({ until: "2099-12-31T00:00:00.000Z" });
  const negada = await transporte(ORG_A, processId, { transport_mode: "THIRD_PARTY", carrier_plate: PLACA }, "auditor");
  assert.equal(negada.status, 403, "sem release:process a rota recusa");
  assert.equal((await consultar(ORG_A, processId, PLACA, "auditor")).status, 403, "o carrier-check exige a mesma chave");

  const gravada = await transporte(ORG_A, processId, { transport_mode: "THIRD_PARTY", carrier_plate: "abc-1d23" });
  assert.equal(gravada.status, 200, gravada.text);
  assert.equal(gravada.body.data.transportMode, "THIRD_PARTY");
  assert.equal(gravada.body.data.transportModeLabel, "Transporte por terceiro");
  assert.equal(gravada.body.data.carrierPlate, PLACA);
  assert.deepEqual(gravada.body.data.carrierCheck, { registered: true, authorized: true, authorizedUntil: "2099-12-31T23:59:59.999-03:00", reason: null }, "a situação volta na resposta");
  const repetida = await transporte(ORG_A, processId, { transport_mode: "THIRD_PARTY", carrier_plate: PLACA });
  assert.equal(repetida.body.data.id, gravada.body.data.id, "repetir não cria estado novo");

  for (const plate of ["ABC12", "ABC1D234", "ABC1D2é", 1234567]) {
    const invalida = await transporte(ORG_A, processId, { transport_mode: "THIRD_PARTY", carrier_plate: plate });
    assert.equal(invalida.status, 400, String(plate));
    assert.equal(motivo(invalida), "invalid_carrier_plate");
  }
  for (const mode of ["REBOQUE", undefined]) {
    const invalido = await transporte(ORG_A, processId, { transport_mode: mode, carrier_plate: PLACA });
    assert.equal(invalido.status, 400);
    assert.equal(motivo(invalido), "invalid_transport_mode");
  }

  const conveniado = await transporte(ORG_A, processId, { transport_mode: "CONVENIADO" });
  assert.equal(conveniado.status, 200, conveniado.text);
  assert.equal(conveniado.body.data.carrierPlate, null, "sobrescrever para conveniado apaga a placa do terceiro");
  assert.equal(conveniado.body.data.carrierCheck, null);
  const semPlaca = await transporte(ORG_A, processId, { transport_mode: "THIRD_PARTY" });
  assert.equal(semPlaca.status, 422);
  assert.equal(motivo(semPlaca), "carrier_plate_missing");

  assert.equal((await consumir(ORG_A, processId)).status, 200);
  const depois = await transporte(ORG_A, processId, { transport_mode: "CONVENIADO" });
  assert.equal(depois.status, 409);
  assert.equal(motivo(depois), "release_completed");
});

test("carrier check distinguishes active, expired, missing and inactive vehicles", async () => {
  relogio("2026-12-28T15:00:00.000Z");
  const { processId } = await prontaParaLiberar();
  cadastrar(
    { plate: "VIG1A11", until: "2026-12-31T00:00:00.000Z" },
    { plate: "VEN1A11", until: "2026-12-27T00:00:00.000Z" },
    { plate: "INA1A11", isActive: false },
  );
  const vigente = { registered: true, authorized: true, authorizedUntil: "2026-12-31T23:59:59.999-03:00", reason: null };
  for (const digitada of ["VIG1A11", "vig-1a11", " vig1a11 "]) {
    const resposta = await consultar(ORG_A, processId, digitada);
    assert.equal(resposta.status, 200, resposta.text);
    assert.deepEqual(resposta.body.data, vigente, digitada);
  }
  assert.deepEqual((await consultar(ORG_A, processId, "VEN1A11")).body.data,
    { registered: true, authorized: false, authorizedUntil: "2026-12-27T23:59:59.999-03:00", reason: "authorization_expired" });
  const ausente = { registered: false, authorized: false, authorizedUntil: null, reason: "not_registered" };
  assert.deepEqual((await consultar(ORG_A, processId, "NAO1A11")).body.data, ausente);
  assert.deepEqual((await consultar(ORG_A, processId, "INA1A11")).body.data, ausente, "inativo conta como não cadastrado");
  assert.equal(motivo(await consultar(ORG_A, processId, "")), "invalid_carrier_plate");
  assert.equal((await consultar(ORG_A, randomUUID(), "VIG1A11")).status, 404);
});

test("consume enforces third-party carrier without relying on carrier-check", async () => {
  relogio("2026-12-28T15:00:00.000Z");
  const id = randomUUID();
  const casos: Array<[Veiculo[], string, string]> = [
    [[{ until: "2026-12-27T00:00:00.000Z" }], "carrier_authorization_expired", "Autorização do transportador vencida"],
    [[], "carrier_not_registered", "Transportador não autorizado"],
    [[{ isActive: false }], "carrier_not_registered", "Transportador não autorizado"],
  ];
  for (const [veiculos, reason, mensagem] of casos) {
    const pronta = await prontaParaLiberar();
    cadastrar(...veiculos);
    assert.equal((await transporte(ORG_A, pronta.processId, { transport_mode: "THIRD_PARTY", carrier_plate: PLACA })).status, 200, "a declaração grava; a trava é do consume");
    const recusada = await consumir(ORG_A, pronta.processId);
    assert.equal(recusada.status, 409, recusada.text);
    assert.equal(motivo(recusada), reason);
    assert.ok(recusada.text.includes("IMPOUND_GUARD_FAILED"), recusada.text);
    assert.ok(recusada.text.includes(mensagem), recusada.text);
    assert.deepEqual(await situacao(ORG_A, pronta.processId, pronta.releaseId), INTACTA);
  }
  const vigente = await prontaParaLiberar();
  cadastrar({ id, until: "2026-12-28T00:00:00.000Z" });
  await transporte(ORG_A, vigente.processId, { transport_mode: "THIRD_PARTY", carrier_plate: PLACA });
  const liberada = await consumir(ORG_A, vigente.processId);
  assert.equal(liberada.status, 200, liberada.text);
  assert.equal(liberada.body.data.carrierAuthorizedUntil, "2026-12-28T23:59:59.999-03:00");
  assert.deepEqual(await situacao(ORG_A, vigente.processId, vigente.releaseId), { processo: "RELEASED", liberacao: "COMPLETED", carrierVehicleId: id, saidas: 1 });

  cadastrar();
  for (const modo of ["CONVENIADO", null]) {
    const pronta = await prontaParaLiberar();
    if (modo) assert.equal((await transporte(ORG_A, pronta.processId, { transport_mode: modo })).status, 200);
    assert.equal((await consumir(ORG_A, pronta.processId)).status, 200, `${modo}: sem exigência de transportador`);
  }

  // O contato de quem retira vale para toda liberação, com ou sem terceiro (EM-M01-06a, opção A).
  const semContato = await prontaParaLiberar({ contato: false });
  const barrada = await consumir(ORG_A, semContato.processId);
  assert.equal(barrada.status, 409);
  assert.equal(motivo(barrada), "recipient_contact_missing");
  assert.deepEqual(await situacao(ORG_A, semContato.processId, semContato.releaseId), INTACTA);
});

test("carrier authorization is tenant-isolated under application and NOBYPASSRLS roles (memória)", async () => {
  relogio("2026-12-28T15:00:00.000Z");
  const deA = await prontaParaLiberar();
  const deC = await prontaParaLiberar({ tenantId: ORG_C });
  cadastrar({ tenantId: ORG_B, until: "2027-06-30T00:00:00.000Z" });
  const ausente = { registered: false, authorized: false, authorizedUntil: null, reason: "not_registered" };
  assert.deepEqual((await consultar(ORG_A, deA.processId, PLACA)).body.data, ausente, "a placa de B não existe para A");
  assert.deepEqual((await consultar(ORG_C, deC.processId, PLACA)).body.data, ausente, "nem para C");
  assert.equal((await consultar(ORG_B, deA.processId, PLACA)).status, 404, "o processo de A não existe para B");
  const forjada = await transporte(ORG_A, deA.processId, { transport_mode: "THIRD_PARTY", carrier_plate: PLACA, tenant_id: ORG_B, tenantId: ORG_B });
  assert.deepEqual(forjada.body.data.carrierCheck, ausente, "tenant_id do corpo não tem autoridade");
  assert.equal(motivo(await consumir(ORG_A, deA.processId)), "carrier_not_registered");
  assert.deepEqual(await situacao(ORG_A, deA.processId, deA.releaseId), INTACTA);
});

test("carrier without an authorization date cannot leave by release or repair", async () => {
  relogio("2026-12-28T15:00:00.000Z");
  const semData = { registered: true, authorized: false, authorizedUntil: null, reason: "authorization_missing" };
  const terceiro = { transport_mode: "THIRD_PARTY", carrier_plate: PLACA };
  const erroDaRota = { code: "IMPOUND_GUARD_FAILED", reason: "carrier_authorization_missing", message: "Reboque sem autorização cadastrada" };
  const recusaNaTransacao = (error: unknown) => {
    const e = error as { statusCode?: number; code?: string; reason?: string; message?: string };
    assert.deepEqual([e.statusCode, e.code, e.reason, e.message], [409, "RELEASE_GUARD_FAILED", erroDaRota.reason, erroDaRota.message]);
    return true;
  };
  const [id, outro] = [randomUUID(), randomUUID()];
  const repo = m.releases.getMemoryReleaseRepositoryForTests();

  cadastrar({ id, until: null });
  const pronta = await prontaParaLiberar();
  assert.deepEqual((await transporte(ORG_A, pronta.processId, terceiro)).body.data.carrierCheck, semData);
  assert.deepEqual((await consultar(ORG_A, pronta.processId, PLACA)).body.data, semData);
  const recusada = await consumir(ORG_A, pronta.processId);
  assert.deepEqual([recusada.status, recusada.body.error], [409, erroDaRota]);
  await assert.rejects(repo.consumeReleaseAtomic({
    tenantId: ORG_A, processId: pronta.processId, releaseId: pronta.releaseId, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: "150.00",
    overAccruedDailyIds: [], eventPayload: {}, occurredAt: new Date(), chargeBasis: { expectedDailyCount: 0, enteredAt: null, frozenAt: null },
  }), recusaNaTransacao);
  assert.deepEqual(await situacao(ORG_A, pronta.processId, pronta.releaseId), INTACTA);

  const reparoId = await emCustodia(ORG_A);
  const sair = (body: Json) => http("POST", ORG_A, `${reparoId}/release/for-repair/start`, body);
  const montado = await sair({ ...terceiro, repair_deadline: "2027-01-15T12:00:00.000Z", recipient_name: "Quem Transporta" });
  assert.equal(montado.status, 201, montado.text);
  assert.equal((await situacao(ORG_A, reparoId, montado.body.data.id)).liberacao, "IN_PROGRESS");
  assert.equal((await http("POST", ORG_A, `${reparoId}/release/approve`, { authority_reference: "AUT", ...(await attachReleaseDocument({ tenantId: ORG_A }, reparoId)) })).status, 200);
  assert.equal((await situacao(ORG_A, reparoId, montado.body.data.id)).liberacao, "AUTHORIZED");
  const barrada = await sair({ expected_version: montado.body.data.version });
  assert.deepEqual([barrada.status, barrada.body.error], [409, erroDaRota]);
  await assert.rejects(
    repo.exitForRepairAtomic({ tenantId: ORG_A, processId: reparoId, releaseId: montado.body.data.id, expectedFrom: "ACTIVE_CUSTODY", occurredAt: new Date() }),
    recusaNaTransacao,
  );
  assert.equal((await situacao(ORG_A, reparoId, montado.body.data.id)).processo, "ACTIVE_CUSTODY");

  // Mais de uma linha da placa: a que tem data ganha da que não tem, nas duas ordens.
  for (const inverter of [false, true]) {
    const linhas = (until: string): Veiculo[] => (inverter ? [{ id: outro, until: null }, { id, until }] : [{ id, until }, { id: outro, until: null }]);
    cadastrar(...linhas("2026-12-27T00:00:00.000Z"));
    assert.equal(motivo(await consumir(ORG_A, pronta.processId)), "carrier_authorization_expired", "vencida + sem data: vencida");
    cadastrar(...linhas("2026-12-28T00:00:00.000Z"));
    const liberavel = await prontaParaLiberar();
    await transporte(ORG_A, liberavel.processId, terceiro);
    assert.equal((await consumir(ORG_A, liberavel.processId)).status, 200, "válida + sem data: libera");
    assert.equal((await situacao(ORG_A, liberavel.processId, liberavel.releaseId)).carrierVehicleId, id);
  }

  cadastrar({ id, until: null });
  const conveniada = await prontaParaLiberar();
  await transporte(ORG_A, conveniada.processId, { transport_mode: "CONVENIADO" });
  assert.equal((await consumir(ORG_A, conveniada.processId)).status, 200, "conveniado não depende do cadastro");
});

// A parte da auditoria, que só existe com banco, está em tests/release-carrier-db.test.ts com o mesmo nome.
test("release event and audit keep carrier and recipient personal data out", async () => {
  relogio("2026-12-28T15:00:00.000Z");
  const { processId } = await prontaParaLiberar();
  cadastrar({ until: "2026-12-27T00:00:00.000Z" });
  await transporte(ORG_A, processId, { transport_mode: "THIRD_PARTY", carrier_plate: PLACA });
  const recusada = await consumir(ORG_A, processId);
  assert.equal(recusada.status, 409);
  cadastrar({ until: "2026-12-28T00:00:00.000Z" });
  assert.equal((await consumir(ORG_A, processId)).status, 200);

  const sentinelas = [PLACA, TELEFONE, "98765", RUA, "Quem Retira"];
  const eventos = await m.impounds.getMemoryImpoundRepositoryForTests().listEvents(ORG_A, processId);
  const saida = eventos.find((evento) => evento.type === "RELEASE")!;
  assert.deepEqual(Object.keys(saida.payload as Json).sort(),
    ["authorityApprovalRef", "enteredAt", "event", "releaseId", "releasedAt", "requirementCodes", "settledTotal"], "lista de chaves do evento idêntica à de antes do bloco");
  for (const sentinela of sentinelas) {
    assert.equal(JSON.stringify(eventos).includes(sentinela), false, `evento sem ${sentinela}`);
    assert.equal(recusada.text.includes(sentinela), false, `erro sem ${sentinela}`);
  }
  assert.equal(recusada.text.includes(ORG_A), false, "erro sem o id da organização");
  const verificacao = await http("GET", ORG_A, `${processId}/verify`);
  assert.equal(verificacao.status, 200);
  assert.equal(verificacao.body.valid, true, verificacao.text);
});

// As duas formas em que o dia 28/12 está gravado: data pura (tela antiga e carga do velho) e fim do dia de negócio.
const FORMAS_28 = ["2026-12-28T00:00:00.000Z", "2026-12-29T02:59:59.999Z"] as const;

test("carrier validity day is shared by check, consume and public text", async () => {
  const repo = m.releases.getMemoryReleaseRepositoryForTests();
  for (const until of FORMAS_28) {
    for (const [agora, autorizado] of [
      ["2026-12-28T03:00:00.000Z", true],
      ["2026-12-29T02:59:59.999Z", true],
      ["2026-12-29T03:00:00.000Z", false],
    ] as const) {
      relogio(agora);
      const pronta = await prontaParaLiberar();
      cadastrar({ until });
      await transporte(ORG_A, pronta.processId, { transport_mode: "THIRD_PARTY", carrier_plate: PLACA });
      const consulta = (await consultar(ORG_A, pronta.processId, PLACA)).body.data;
      assert.equal(consulta.authorized, autorizado, `carrier-check ${until} em ${agora}`);
      assert.equal(consulta.authorizedUntil, "2026-12-28T23:59:59.999-03:00", "texto público igual nas duas formas");
      const resposta = await consumir(ORG_A, pronta.processId);
      assert.equal(resposta.status, autorizado ? 200 : 409, `consume ${until} em ${agora}: ${resposta.text}`);
      if (!autorizado) {
        assert.equal(motivo(resposta), "carrier_authorization_expired");
        assert.deepEqual(await situacao(ORG_A, pronta.processId, pronta.releaseId), INTACTA);
      }
    }
  }

  // Duplicata da mesma placa: vale a de DIA mais distante, não a de instante maior.
  relogio("2026-12-29T15:00:00.000Z");
  const [curta, longa] = [randomUUID(), randomUUID()];
  for (const ordem of [[curta, longa], [longa, curta]]) {
    cadastrar(...ordem.map((id) => ({ id, until: id === curta ? "2026-12-29T02:59:59.999Z" : "2026-12-29T00:00:00.000Z" })));
    const resolvido = await repo.findAuthorizedCarrier(ORG_A, PLACA, new Date(), "America/Sao_Paulo");
    assert.deepEqual([resolvido.vehicleId, resolvido.authorized], [longa, true]);
  }
  cadastrar({ id: longa, until: "2030-01-01T00:00:00.000Z" }, { id: curta, until: null });
  assert.equal((await repo.findAuthorizedCarrier(ORG_A, PLACA, new Date(), "America/Sao_Paulo")).vehicleId, longa, "a linha com data ganha da linha sem data");

  // O "hoje" do carrier-check é o do pátio do processo.
  relogio("2026-12-28T15:00:00.000Z");
  const manaus = await prontaParaLiberar({ timezone: "America/Manaus" });
  const espiao = mock.method(repo, "findAuthorizedCarrier");
  try {
    await consultar(ORG_A, manaus.processId, PLACA);
    assert.deepEqual(espiao.mock.calls.map((call) => call.arguments[3]), ["America/Manaus"]);
  } finally {
    espiao.mock.restore();
  }
});
