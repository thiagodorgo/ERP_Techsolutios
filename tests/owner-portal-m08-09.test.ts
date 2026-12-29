import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express, { type Request } from "express";
import { InMemoryOwnerPortalPartyRepository } from "../src/modules/owner-portal/owner-portal.party.repository.js";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/owner-portal.routes.js";

import { OwnerPortalController } from "../src/modules/owner-portal/owner-portal.controller.js";
import { OwnerPortalService, type OwnerPortalDeps } from "../src/modules/owner-portal/owner-portal.service.js";
import { PhotoConcurrencyGuard } from "../src/modules/owner-portal/photo-concurrency-guard.js";
import { PhotoLruCache } from "../src/modules/owner-portal/owner-portal.photo-cache.js";
import { InMemoryPortalReleaseRequestRepository } from "../src/modules/owner-portal/index.js";
import { InMemoryPartyRepository } from "../src/modules/parties/party.repository.js";
import { InMemoryProcessPartyRoleRepository } from "../src/modules/parties/process-party.repository.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  InMemoryTokenBucketStore,
  OWNER_ANTI_ABUSE_DEFAULTS,
  TokenBucket,
  solveChallenge,
  signOwnerSession,
} from "../src/modules/portal-shared/index.js";
import { createMemoryImpoundService } from "../src/modules/impound/impound.service.js";
import { createMemoryChargeService } from "../src/modules/charging/charge.service.js";
import { createMemoryYardService } from "../src/modules/yard/yard.service.js";
import { createMemoryJurisdictionService } from "../src/modules/jurisdiction/jurisdiction.service.js";
import { CepService } from "../src/modules/registry/geo/cep.service.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

const plate = "DOC1A23";
const cpf = "52998224725";
const cnpj = "11222333000181";
const ownerName = "Pessoa Exemplo";
const sessionSecret = "test-owner-document-session-secret";
const negative = { status: 200, body: { data: { found: false, process: null, session: null } } };

async function harness(options: {
  minLatencyMs?: number;
  plateCapacity?: number;
  readCapacity?: number;
  lookupCep?: OwnerPortalDeps["lookupCep"];
} = {}) {
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:create"] };
  const impound = createMemoryImpoundService();
  const parties = new InMemoryPartyRepository();
  const ownerRoles = new InMemoryProcessPartyRoleRepository();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const minLatencyMs = options.minLatencyMs ?? 0;
  const service = new OwnerPortalService({
    tenantId,
    impound,
    parties,
    ownerRoles,
    lookupCep: options.lookupCep,
    payerRepository: new InMemoryOwnerPortalPartyRepository(
      async (scope, id) => Boolean(await impound.findByIdForPortal(scope, id)),
      { parties, roles: ownerRoles, appendAudit: (audit) => accessLog.append(audit) },
    ),
    charge: createMemoryChargeService(),
    yard: createMemoryYardService(),
    jurisdiction: createMemoryJurisdictionService(),
    releaseRequests: new InMemoryPortalReleaseRequestRepository(),
    accessLog,
    antiAbuse: new AntiAbuse({
      ...OWNER_ANTI_ABUSE_DEFAULTS,
      baseDifficulty: 1,
      readBucket: { capacity: options.readCapacity ?? 20, refillTokens: 1, refillIntervalMs: 60_000 },
      plateBucket: { capacity: options.plateCapacity ?? 20, refillTokens: 1, refillIntervalMs: 60_000 },
    }),
    challengeStore: new InMemoryChallengeStore(),
    logSecret: "test-owner-document-log-secret",
    sessionSecret,
    minLatencyMs,
    challengeTtlMs: 120_000,
    photoRateLimiter: new TokenBucket(new InMemoryTokenBucketStore(), OWNER_ANTI_ABUSE_DEFAULTS.ipBucket),
    photoConcurrencyGuard: new PhotoConcurrencyGuard(),
    photoCache: new PhotoLruCache(),
  });
  const controller = new OwnerPortalController(async () => service);
  const request = { ip: "127.0.0.1", headers: {} } as Request;
  const process = await impound.create(actor, withVehicleType(actor, {
    profile_id: randomUUID(),
    origin_authority: "Órgão de Teste",
    vehicle_plate: plate,
    vehicle_renavam: "12345678901",
    vehicle_brand: "VW",
    vehicle_model: "Gol",
    vehicle_color: "Prata",
    owner_name: "Nome Legado",
    removal_document_number: "REM-2026-0001",
    yard_id: randomUUID(),
  }));

  async function addOwner(
    documentKey: string | undefined,
    documentType: "CPF" | "CNPJ" | "NONE" = documentKey === undefined ? "NONE" : "CPF",
  ) {
    const party = await parties.create({
      tenantId,
      kind: documentType === "CNPJ" ? "COMPANY" : "PERSON",
      displayName: ownerName,
      documentType,
      documentKey,
      identityConfidence: "CONFIRMED",
      isActive: true,
      documents: [],
      contacts: [],
      kinds: [],
    });
    return ownerRoles.create({
      tenantId,
      processId: process.id,
      partyId: party.id,
      role: "OWNER",
      source: "manual",
      snapshot: {
        displayName: "Nome Histórico",
        documentType,
        documentKey,
        documents: [],
        contacts: [],
        recordedAt: new Date().toISOString(),
      },
    });
  }

  async function payload(ownerDocument: string, queriedPlate = plate) {
    const issued = await service.challenge({ ip: request.ip! });
    assert.equal(issued.kind, "issued");
    const { challengeId, salt, difficulty } = issued.challenge;
    return { plate: queriedPlate, ownerDocument, challengeId, solution: solveChallenge(salt, difficulty) };
  }

  function lookup(body: Record<string, unknown>) {
    return controller.lookup({ ...request, body } as Request).then((result) => ({
      ...result,
      body: result.body as { data?: { found: boolean; process: Record<string, unknown>; session: string } },
    }));
  }

  return {
    addOwner,
    accessLog,
    lookup,
    payload,
    parties,
    ownerRoles,
    tenantId,
    process,
    service,
    ip: request.ip!,
    endOwner: (id: string) => ownerRoles.end(tenantId, id),
  };
}

test("T-01 consulta por CPF e CNPJ e emite sessão", async () => {
  for (const [documentKey, documentType, formatted] of [
    [cpf, "CPF", "529.982.247-25"],
    [cnpj, "CNPJ", "11.222.333/0001-81"],
  ] as const) {
    const ctx = await harness();
    await ctx.addOwner(documentKey, documentType);
    const result = await ctx.lookup(await ctx.payload(formatted));
    assert.equal(result.status, 200);
    const { data } = result.body;
    assert.ok(data);
    assert.equal(data.found, true);
    assert.equal(data.session.split(".").length, 5);
    const plain = await ctx.lookup(await ctx.payload(documentKey, "doc-1a23"));
    assert.equal(plain.body.data?.found, true);
    const logs = ctx.accessLog.readForTests().filter((entry) => entry.action === "LOOKUP");
    assert.equal(logs.length, 2);
    assert.match(logs[0].queryFingerprint ?? "", /^[a-f0-9]{64}$/);
    assert.equal(logs[0].queryFingerprint, logs[1].queryFingerprint);
    assert.equal(JSON.stringify(logs).includes(documentKey), false);
  }
});

test("T-02 projeta as iniciais do cadastro atual do OWNER", async () => {
  const ctx = await harness();
  await ctx.addOwner(cpf);
  const { body } = await ctx.lookup(await ctx.payload(cpf));
  assert.equal(body.data?.process?.ownerNameMasked, "P. E.");
});

test("T-03 sucesso tem somente os campos públicos e sessão opaca", async () => {
  const ctx = await harness();
  await ctx.addOwner(cpf);
  const { body } = await ctx.lookup(await ctx.payload(cpf));
  assert.deepEqual(Object.keys(body), ["data"]);
  assert.ok(body.data);
  assert.deepEqual(Object.keys(body.data).sort(), ["found", "process", "session"]);
  assert.deepEqual(Object.keys(body.data.process).sort(), [
    "enteredAt", "ownerNameMasked", "status", "statusLabel", "totalDueLabel", "yardPublicAddress", "yardPublicName",
  ]);
  for (const value of Object.values(body.data.process)) {
    assert.ok(typeof value === "string" || value === null);
  }
  for (const privateValue of [ownerName, cpf, ctx.process.id, ctx.process.tenantId, "12345678901"]) {
    assert.equal(JSON.stringify(body).includes(privateValue), false);
  }
});

test("T-04 negativas de consulta têm o mesmo corpo, status e piso", async () => {
  const floor = 20;
  const ctx = await harness({ minLatencyMs: floor });
  const expectNegative = async (ownerDocument: string, checkedPlate = plate) => {
    const input = await ctx.payload(ownerDocument, checkedPlate);
    const start = Date.now();
    assert.deepEqual(await ctx.lookup(input), negative);
    assert.ok(Date.now() - start >= floor - 1);
  };

  await expectNegative(cpf, "DOC9Z99");
  await expectNegative(cpf);
  const role = await ctx.addOwner(cpf);
  await expectNegative(cnpj);
  const second = await ctx.addOwner(cnpj, "CNPJ");
  await expectNegative(cpf);
  await ctx.endOwner(role.id);
  await ctx.endOwner(second.id);
  await expectNegative(cpf);
});

test("T-05 rejeita documento vazio e exige exatamente os quatro campos do lookup", async () => {
  const ctx = await harness();
  const valid = await ctx.payload(cpf);
  for (const input of [
    { ...valid, ownerDocument: "" },
    { ...valid, ownerDocument: "  .-/ " },
    { ...valid, renavam: "12345678901" },
    { plate, renavam: "12345678901", challengeId: valid.challengeId, solution: valid.solution },
  ]) {
    assert.deepEqual(await ctx.lookup(input), {
      status: 400,
      body: { error: { code: "BAD_REQUEST", message: "Requisição inválida." } },
    });
  }
});

test("T-05 serviço não autentica documento normalizado vazio para OWNER sem documento", async () => {
  const ctx = await harness();
  await ctx.addOwner(undefined);
  const input = await ctx.payload("  .-/ ");

  assert.deepEqual(await ctx.service.lookup({ ...input, ip: ctx.ip }), { kind: "not_found" });
});

test("T-06 preserva uso único de desafio e limite por placa", async () => {
  const ctx = await harness({ plateCapacity: 1 });
  await ctx.addOwner(cpf);
  const input = await ctx.payload(cpf);
  assert.equal((await ctx.lookup(input)).status, 200);
  assert.deepEqual(await ctx.lookup(input), {
    status: 400,
    body: { error: { code: "CHALLENGE_FAILED", message: "Verificação de segurança inválida. Recarregue e tente novamente." } },
  });
  assert.equal((await ctx.lookup(await ctx.payload(cpf, "doc-1a23"))).status, 429);
});

const payerForm = {
  payerName: "Pessoa Pagadora",
  payerDocument: "529.982.247-25",
  phone: "(11) 98888-0000",
  postalCode: "01234-567",
  street: "Rua Exemplo",
  number: "12",
  neighborhood: "Centro",
  city: "São Paulo",
  state: "sp",
};

async function withPayerRoute(service: OwnerPortalService, run: (post: (
  body: object,
  session?: string,
  action?: "payer" | "release-request",
) => Promise<Response>, getCep: (cep: string, session?: string) => Promise<Response>) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use("/portal/v1/owner", createOwnerPortalRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve).once("error", reject);
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await run((body, session, action = "payer") => fetch(`http://127.0.0.1:${address.port}/portal/v1/owner/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(session ? { authorization: `Bearer ${session}` } : {}) },
      body: JSON.stringify(body),
    }), (cep, session) => fetch(`http://127.0.0.1:${address.port}/portal/v1/owner/payer/cep/${cep}`, {
      headers: session ? { authorization: `Bearer ${session}` } : {},
    }));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("CEP do pagador exige sessao, minimiza endereco e compartilha a cota do cadastro", async () => {
  const calls: string[] = [];
  const cepService = new CepService({
    lookup: async (cep) => {
      calls.push(cep);
      if (cep === "00000000") return { status: "not_found" };
      if (cep === "99999999") return { status: "unavailable" };
      return {
        status: "found",
        address: { cep, logradouro: "Rua Exemplo", complemento: "", bairro: "Centro", cidade: "Exemplo", uf: "SP", ibge: "0000000" },
      };
    },
  });
  const ctx = await harness({ readCapacity: 4, lookupCep: (cep) => cepService.lookupByCep(cep) });
  const session = await payerSession(ctx.process.id);
  await withPayerRoute(ctx.service, async (post, getCep) => {
    assert.equal((await getCep("01001-000")).status, 401);
    assert.equal((await getCep("01001-000", "invalid-token")).status, 401);
    assert.deepEqual(calls, []);

    const result = await getCep("01001-000", session);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), {
      data: { cep: "01001000", logradouro: "Rua Exemplo", complemento: "", bairro: "Centro", cidade: "Exemplo", uf: "SP" },
    });
    assert.equal((await getCep("1234", session)).status, 400);
    assert.equal((await getCep("00000000", session)).status, 404);
    assert.equal((await getCep("99999999", session)).status, 503);
    assert.equal((await post(payerForm, session)).status, 429);
    assert.equal((await getCep("01001-000", session)).status, 429);
    assert.deepEqual(calls, ["01001000", "00000000", "99999999"]);
  });
});

test("T-07 · POST payer recusa campos de domínio e corpo inválido", async () => {
  const { service } = await harness();
  await withPayerRoute(service, async (post) => {
    for (const field of ["tenantId", "processId", "partyId", "role", "source", "actorId"]) {
      assert.equal((await post({ ...payerForm, [field]: randomUUID() })).status, 400, field);
    }
    assert.equal((await post([payerForm])).status, 400);
    assert.equal((await post({ ...payerForm, payerDocument: "000.000.000-00" })).status, 400);
  });
});

async function payerSession(processId: string) {
  return signOwnerSession({ processId }, { secret: sessionSecret });
}

test("T-08 · POST payer usa o processo da sessão e recusa identificador no corpo", async () => {
  const ctx = await harness();
  const session = await payerSession(ctx.process.id);
  const missingSession = await payerSession(randomUUID());
  await withPayerRoute(ctx.service, async (post) => {
    assert.equal((await post(payerForm)).status, 401);
    assert.equal((await post(payerForm, missingSession)).status, 409);
    assert.equal((await post({ ...payerForm, processId: randomUUID() }, session)).status, 400);
    assert.equal((await post(payerForm, session)).status, 200);
  });
  const roles = await ctx.ownerRoles.findActiveByRole(ctx.tenantId, ctx.process.id, "PAYER");
  assert.equal(roles.length, 1);
});

test("T-09 · POST payer devolve apenas received:true", async () => {
  const ctx = await harness();
  const session = await payerSession(ctx.process.id);
  await withPayerRoute(ctx.service, async (post) => {
    const received = await post(payerForm, session);
    assert.equal(received.status, 200);
    assert.deepEqual(await received.json(), { data: { received: true } });
  });
});

test("T-10 · pagador novo cria pessoa e snapshot normalizados com fonte portal", async () => {
  const ctx = await harness();
  const session = await payerSession(ctx.process.id);
  await withPayerRoute(ctx.service, async (post) => {
    assert.equal((await post(payerForm, session)).status, 200);
  });
  const [payer, ...extra] = await ctx.ownerRoles.listByProcess(ctx.tenantId, ctx.process.id);
  assert.equal(extra.length, 0);
  assert.ok(payer);
  assert.equal(payer.role, "PAYER");
  assert.equal(payer.source, "portal");
  assert.equal(payer.createdBy, undefined);
  assert.equal(payer.snapshot.displayName, payerForm.payerName);
  assert.equal(payer.snapshot.documentType, "CPF");
  assert.equal(payer.snapshot.documentKey, cpf);
  assert.deepEqual(payer.snapshot.contacts, [{
    kind: "ADDRESS", source: "portal", phone: "11988880000", postalCode: "01234567",
    street: "Rua Exemplo", number: "12", neighborhood: "Centro", city: "São Paulo", state: "SP",
  }]);
  const party = await ctx.parties.findById(ctx.tenantId, payer.partyId);
  assert.equal(party?.documentKey, cpf);
  assert.equal(party?.identityConfidence, "CONFIRMED");
  assert.equal(party?.contacts.length, 1);
  assert.equal(party.contacts[0]?.phone, "11988880000");
});

test("T-11 · pagador que já é proprietário reutiliza a pessoa e preserva OWNER", async () => {
  const ctx = await harness();
  const owner = await ctx.addOwner(cpf);
  const partyBefore = await ctx.parties.findById(ctx.tenantId, owner.partyId);
  const session = await payerSession(ctx.process.id);
  await withPayerRoute(ctx.service, async (post) => {
    assert.equal((await post(payerForm, session)).status, 200);
  });
  const [payer] = await ctx.ownerRoles.findActiveByRole(ctx.tenantId, ctx.process.id, "PAYER");
  assert.equal(payer?.partyId, owner.partyId);
  assert.equal(payer?.snapshot.contacts[0]?.phone, "11988880000");
  assert.deepEqual(await ctx.parties.findById(ctx.tenantId, owner.partyId), partyBefore);
  assert.deepEqual(await ctx.ownerRoles.findActiveByRole(ctx.tenantId, ctx.process.id, "OWNER"), [owner]);
});

test("T-12 · replay equivalente mantém contagens e alteração não substitui o PAYER", async () => {
  const ctx = await harness();
  const session = await payerSession(ctx.process.id);
  await withPayerRoute(ctx.service, async (post) => {
    assert.equal((await post(payerForm, session)).status, 200);
    const roles = await ctx.ownerRoles.findActiveByRole(ctx.tenantId, ctx.process.id, "PAYER");
    const parties = await ctx.parties.list({ tenantId: ctx.tenantId });
    assert.equal((await post({ ...payerForm, phone: "11988880000", payerDocument: cpf }, session)).status, 200);
    const changed = await post({ ...payerForm, number: "13" }, session);
    assert.equal(changed.status, 409);
    assert.deepEqual(await changed.json(), {
      error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." },
    });
    assert.deepEqual(await ctx.ownerRoles.findActiveByRole(ctx.tenantId, ctx.process.id, "PAYER"), roles);
    assert.deepEqual(await ctx.parties.list({ tenantId: ctx.tenantId }), parties);
  });
  const log = ctx.accessLog.readForTests();
  assert.equal(log.length, 1);
  assert.equal(log[0]?.action, "PAYER_RECORDED");
  assert.equal(log[0]?.outcome, "AUTHORIZED");
  assert.equal(log[0]?.processId, ctx.process.id);
  assert.equal(log[0]?.queryFingerprint, undefined);
  assert.equal(log[0]?.sessionId, undefined);
  assert.doesNotMatch(JSON.stringify(log), /Pessoa Pagadora|52998224725|11988880000|127\.0\.0\.1/);
});

test("T-06 · POST payer compartilha o balde de sessão e IP com release-request", async () => {
  const ctx = await harness({ readCapacity: 1 });
  const session = await payerSession(ctx.process.id);
  await withPayerRoute(ctx.service, async (post) => {
    assert.equal((await post({}, session, "release-request")).status, 200);
    assert.equal((await post(payerForm, session)).status, 429);
  });
  assert.deepEqual(await ctx.ownerRoles.findActiveByRole(ctx.tenantId, ctx.process.id, "PAYER"), []);
  assert.deepEqual(await ctx.parties.list({ tenantId: ctx.tenantId }), []);
});
