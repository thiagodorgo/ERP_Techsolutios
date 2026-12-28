// B-LEG-M01-13 · 13a2/R2 — fábrica com a flag DESLIGADA por padrão (EM-FECHA-PATIO-R2-2112, R2-2).
// T-13P-01..03 (CA-13P-01..03; plano-B-LEG-M01-13.md :1604-1621, :1641-1684):
//  - T-13P-01: flag AUSENTE ou FALSA, mesmo com todos os parâmetros sintéticos presentes → provedor
//    pendente: as duas consultas (veículo e proprietário, como tenant_admin) respondem 503
//    provider_unavailable sem reservar cota e com ZERO requisição ao servidor falso;
//  - T-13P-02: NODE_ENV=production com flag ligada e configuração incompleta → a validação do
//    ambiente recusa a subida, e nenhuma mensagem ecoa valor de variável;
//  - T-13P-03: flag ligada e configuração pronta (SÓ no ensaio) → provedor HTTP: rotas de veículo e
//    proprietário no servidor falso (ficha §4), um único login, custo CONFIGURADO gravado (nunca
//    zero) e credencial ausente de resposta, opaqueResult, log de chamada e erro; flag desligada ou
//    custo ausente com o resto pronto mantém o pendente, sem requisição adicional.
// Servidor HTTP FALSO em 127.0.0.1 (porta efêmera), fechado junto com o teste (afterEach). Dados
// 100% fictícios (placas sintéticas, token sintético, CPF fictício); nenhuma credencial real, host
// real, segredo ou banco. O ambiente é validado DIRETAMENTE pelo envSchema (o `env` congela no
// import — Recomendações R2 do plano).
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import test, { afterEach } from "node:test";
import { envSchema } from "../../src/config/env.js";
import { deriveBusinessDate } from "../../src/config/business-time.js";
import { selectVehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.factory.js";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";
import { ExternalVehicleLookupService } from "../../src/modules/parties/external-lookup/external-vehicle-lookup.service.js";
import { ExternalLookupError } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import type { VehicleRegistryProvider } from "../../src/modules/parties/external-lookup/external-lookup.types.js";

const LOGIN = { username: "usuario-teste", password: "senha-teste" }; // sintético (ficha §4)
const ACCOUNT = "999"; // idConta sintético (ficha §4)
const TOKEN = "tok-sintetico-1"; // token sintético (ficha §4; não é JWT real)
const CPF_FICTICIO = "529.982.247-25"; // CPF fictício com dígitos válidos (mesmo dos testes dos decodificadores)
const OWNER_COST = "2.000000"; // custo unitário CONFIGURADO do proprietário (sintético)
const VEHICLE_COST = "1.500000"; // custo unitário CONFIGURADO do veículo (sintético)
const PENDING_SOURCE = "vehicle_registry_pending_m01_13";
const HTTP_SOURCE = "vehicle_registry_checktudo_http_m01_13";
const GATE_MESSAGE = "VEHICLE_REGISTRY_ENABLED=true em produção exige endereço, credencial e custos configurados.";

// Base de produção sem segredo real (molde: tests/ass-06-env-gates.test.ts).
const PROD_BASE = {
  NODE_ENV: "production",
  JWT_SECRET: "a-real-production-secret-with-32-plus-chars",
  JWT_REFRESH_SECRET: "a-real-production-refresh-secret",
  CORS_ORIGIN: "https://app.exemplo.com",
  PORTAL_SESSION_SECRET: "a-real-production-portal-session-secret",
  PORTAL_LOG_SECRET: "a-real-production-portal-log-secret",
  PORTAL_AUTHORITY_SESSION_SECRET: "a-real-production-authority-session-secret",
  PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: "a-real-production-authority-mobile-session-secret",
  PORTAL_TENANT_ID: "00000000-0000-0000-0000-000000000001",
  PORTAL_CORS_ORIGIN: "https://consulta.exemplo.com",
  CORE_SAAS_PERSISTENCE: "prisma",
  DATABASE_URL: "postgresql://erp:erp@db.interno.exemplo.com:5432/erp?schema=public",
  JOBS_WORKER_ENABLED: "true",
  REDIS_URL: "redis://redis.interno.exemplo.com:6379",
};

type FakeCounters = { logins: number; vehicle: number; owner: number; unauthorized: number };
type Fake = { readonly url: string; readonly counters: FakeCounters; close(): Promise<void> };

let fake: Fake | null = null;
afterEach(async () => {
  await fake?.close();
  fake = null;
});

function head(querycode: number, placa: string) {
  return { queryid: "q-sint-1", name: querycode === 2070 ? "Proprietario Atual" : "Base Estadual", code: querycode, date: "2026-01-01T12:00:00.000Z", keys: { placa }, additionalQueries: [], isAsyncQuery: false };
}

// Envelopes no formato CheckTudo (ficha §1/§4), idênticos em forma aos do teste do adaptador (H1–H6).
function vehicleEnvelope(placa: string) {
  return {
    status: { cod: 200, msg: "ok" },
    body: {
      headerInfos: head(4, placa),
      customQuery: false,
      servicesBroken: [],
      type: "Vehicular Query",
      data: {
        chassi: "9BWSINTETICO00001",
        numMotor: "MOTOR-SINT-1",
        marcaModelo: "MARCA/MODELO TESTE",
        anoFabricacao: "2020",
        anoModelo: "2021",
        baseEstadual: {
          placa,
          renavam: "00000000001",
          cor: "PRATA",
          comunicacaoVenda: "NADA CONSTA",
          debitoIpva: "1.234,56",
          debitoMultas: "0,00",
          outrasRestricoes1: "",
          outrasRestricoes2: "",
          outrasRestricoes3: "",
          outrasRestricoes4: "",
          restricaoAdminisrativa: "",
        },
      },
      billing: { success: true, cost: 1.5 },
      error: null,
    },
  };
}

function ownerEnvelope(placa: string) {
  return {
    status: { cod: 200, msg: "ok" },
    body: {
      headerInfos: head(2070, placa),
      customQuery: false,
      servicesBroken: [],
      type: "Owner Query",
      data: {
        proprietarioAtual: {
          placa,
          nomeProprietario: "PESSOA FICTICIA TESTE",
          docProprietario: CPF_FICTICIO,
          municipioEmplacamento: "CIDADE TESTE",
          ufJurisdicao: "PR",
        },
      },
      billing: { success: true, cost: 2.0 },
      error: null,
    },
  };
}

function errorEnvelope(querycode: number, placa: string) {
  return { status: { cod: 200, msg: "ok" }, body: { headerInfos: head(querycode, placa), customQuery: false, servicesBroken: [], type: "Vehicular Query", data: null, billing: { success: true, cost: 0 }, error: { querycode, msg: "Consulta momentaneamente indisponível (teste)", type: "QUERY_EXECUTION_ERROR" } } };
}

function readBody(raw: string): { querycode: number; placa: string; username: string; password: string } {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const keys = typeof parsed.keys === "object" && parsed.keys !== null ? (parsed.keys as Record<string, unknown>) : {};
    return {
      querycode: typeof parsed.querycode === "number" ? parsed.querycode : 0,
      placa: typeof keys.placa === "string" ? keys.placa : "",
      username: typeof parsed.username === "string" ? parsed.username : "",
      password: typeof parsed.password === "string" ? parsed.password : "",
    };
  } catch {
    return { querycode: 0, placa: "", username: "", password: "" };
  }
}

async function startFake(): Promise<Fake> {
  const counters: FakeCounters = { logins: 0, vehicle: 0, owner: 0, unauthorized: 0 };
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(typeof value === "string" ? value : JSON.stringify(value));
      };
      const notFound = { status: { cod: 404, msg: "not found" }, body: "" };
      const pathname = (req.url ?? "/").split("?")[0];
      if (req.method !== "POST") { send(404, notFound); return; }
      if (pathname === "/auth/login") {
        counters.logins += 1;
        const body = readBody(raw);
        if (body.username === LOGIN.username && body.password === LOGIN.password) {
          send(200, { status: { cod: 200, msg: "ok" }, body: { token: TOKEN } }); // ficha §1/§4
        } else {
          send(400, { status: { cod: 400, msg: "bad request" }, body: "Bad Request" }); // ficha §1 (ct3)
        }
        return;
      }
      if (pathname !== `/api/vehicle/${ACCOUNT}`) { send(404, notFound); return; } // sem idConta → 404 (ficha §1, ct1)
      if (req.headers.authorization !== TOKEN) {
        counters.unauthorized += 1;
        send(401, { status: { cod: 401, msg: "unauthorized" }, body: "Token inválido ou expirado" }); // ficha §1 (ct2)
        return;
      }
      const body = readBody(raw);
      if (body.querycode === 4) counters.vehicle += 1;
      else if (body.querycode === 2070) counters.owner += 1;
      if (body.placa === "ERR0A00") { send(200, errorEnvelope(body.querycode, body.placa)); return; } // ficha §4: erro do provedor
      if (body.querycode === 2070) { send(200, ownerEnvelope(body.placa)); return; } // ficha §4: proprietário
      if (body.querycode === 4) { send(200, vehicleEnvelope(body.placa)); return; } // ficha §4: veículo
      send(404, notFound);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("endereço do servidor falso indisponível");
  return {
    url: `http://127.0.0.1:${address.port}`,
    counters,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Ambiente sintético COMPLETO (só valores fictícios); overrides simulam as combinações do teste. */
function registryEnv(baseUrl: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    NODE_ENV: "development",
    VEHICLE_REGISTRY_ENABLED: "true",
    VEHICLE_REGISTRY_BASE_URL: baseUrl,
    VEHICLE_REGISTRY_ACCOUNT_ID: ACCOUNT,
    VEHICLE_REGISTRY_USERNAME: LOGIN.username,
    VEHICLE_REGISTRY_PASSWORD: LOGIN.password,
    VEHICLE_REGISTRY_OWNER_UNIT_COST: OWNER_COST,
    VEHICLE_REGISTRY_VEHICLE_UNIT_COST: VEHICLE_COST,
    ...overrides,
  };
}

/** Memória (sem banco): processo semeado + espiã que captura o unitCost entregue à gravação. */
function buildFixture(provider: VehicleRegistryProvider, plate = "ABC1D23") {
  const repository = new InMemoryExternalLookupRepository();
  const tenant = randomUUID();
  const user = randomUUID();
  const processId = randomUUID();
  repository.seedProcess({ tenantId: tenant, processId, plate });
  const costs: { owner: string[]; vehicle: string[] } = { owner: [], vehicle: [] };
  const recordResult = repository.recordResult.bind(repository);
  repository.recordResult = (input: Parameters<typeof recordResult>[0]) => {
    costs.owner.push(input.unitCost);
    return recordResult(input);
  };
  const recordVehicleResult = repository.recordVehicleResult.bind(repository);
  repository.recordVehicleResult = (input: Parameters<typeof recordVehicleResult>[0]) => {
    costs.vehicle.push(input.unitCost);
    return recordVehicleResult(input);
  };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const actor = { tenantId: tenant, userId: user, roles: ["tenant_admin"] as const, permissions: ["parties:external_lookup"] as const };
  return {
    repository,
    costs,
    tenant,
    user,
    processId,
    actor,
    vehicleService: new ExternalVehicleLookupService(repository, provider, scopes),
    ownerService: new ExternalLookupService(repository, provider, scopes),
  };
}

const errorIs = (status: number, reason: string) => (error: unknown) => error instanceof ExternalLookupError && error.statusCode === status && error.reason === reason;

test("T-13P-01: flag desligada mantém 503 provider_unavailable sem reservar cota e sem requisição, mesmo configurado", async () => {
  fake = await startFake();
  const completo = registryEnv(fake.url);
  const semFlag: Record<string, unknown> = { ...completo };
  delete semFlag.VEHICLE_REGISTRY_ENABLED; // ausente
  for (const [rotulo, raw] of [["ausente", semFlag], ["falsa", { ...completo, VEHICLE_REGISTRY_ENABLED: "false" }]] as const) {
    const parsed = envSchema.parse(raw);
    assert.equal(parsed.VEHICLE_REGISTRY_ENABLED, false, `flag ${rotulo} → padrão desligado (R2-2)`);
    const provider = selectVehicleRegistryProvider(parsed);
    assert.equal(provider.ready, false, rotulo);
    assert.equal(provider.source, PENDING_SOURCE, rotulo);
    const fx = buildFixture(provider);
    await fx.repository.setDailyLimit(fx.tenant, fx.user, 5, fx.user);
    // as duas consultas respondem 503 provider_unavailable (CA-13P-01), como tenant_admin.
    await assert.rejects(() => fx.vehicleService.lookupVehicle(fx.actor, fx.processId, randomUUID()), errorIs(503, "provider_unavailable"), rotulo);
    await assert.rejects(() => fx.ownerService.lookupOwner(fx.actor, fx.processId), errorIs(503, "provider_unavailable"), rotulo);
    // cota intacta: nada consumido, nenhuma reserva presa, nenhuma chamada gravada além da falha liberada.
    assert.equal(fx.repository.usageCount(fx.tenant, fx.user, deriveBusinessDate(new Date())), 0, `${rotulo}: uso líquido zero`);
    assert.ok([...fx.repository.reservations.values()].every((reservation) => reservation.status === "RELEASED"), `${rotulo}: nenhuma reserva pendente ou consumida`);
    assert.ok(fx.repository.calls.every((call) => call.status === "FAILED"), `${rotulo}: só falha liberada (provedor pendente), nenhuma consulta gravada como sucesso`);
    assert.deepEqual(fx.costs.vehicle, [], rotulo);
    assert.deepEqual(fx.costs.owner, [], rotulo);
  }
  assert.deepEqual(fake.counters, { logins: 0, vehicle: 0, owner: 0, unauthorized: 0 }, "zero requisição ao servidor falso (CA-13P-01)");
});

test("T-13P-02: produção com flag ligada e configuração incompleta não sobe, sem ecoar valor", () => {
  const sentinels = {
    base: "https://placa.sentinela.invalid",
    accountId: "conta-sentinela",
    username: "usuario-sentinela",
    password: "senha-sentinela",
    ownerCost: "9.990001",
    vehicleCost: "8.880002",
  };
  const base = {
    ...PROD_BASE,
    VEHICLE_REGISTRY_ENABLED: "true",
    VEHICLE_REGISTRY_BASE_URL: sentinels.base,
    VEHICLE_REGISTRY_ACCOUNT_ID: sentinels.accountId,
    VEHICLE_REGISTRY_USERNAME: sentinels.username,
    VEHICLE_REGISTRY_PASSWORD: sentinels.password,
    VEHICLE_REGISTRY_OWNER_UNIT_COST: sentinels.ownerCost,
    VEHICLE_REGISTRY_VEHICLE_UNIT_COST: sentinels.vehicleCost,
  };
  const incompletos: ReadonlyArray<[string, Record<string, unknown>]> = [
    ["custos ausentes", { VEHICLE_REGISTRY_OWNER_UNIT_COST: undefined, VEHICLE_REGISTRY_VEHICLE_UNIT_COST: undefined }],
    ["custo do veículo inválido", { VEHICLE_REGISTRY_VEHICLE_UNIT_COST: "zero" }],
    ["endereço ausente", { VEHICLE_REGISTRY_BASE_URL: "" }],
    ["endereço não-http", { VEHICLE_REGISTRY_BASE_URL: "ftp://placa.sentinela.invalid" }],
    ["usuário ausente", { VEHICLE_REGISTRY_USERNAME: "" }],
    ["senha ausente", { VEHICLE_REGISTRY_PASSWORD: "" }],
    ["idConta ausente", { VEHICLE_REGISTRY_ACCOUNT_ID: "" }],
  ];
  for (const [rotulo, ajuste] of incompletos) {
    const result = envSchema.safeParse({ ...base, ...ajuste });
    if (result.success) assert.fail(`CA-13P-02: o schema aceitou em produção (${rotulo})`);
    const issues = result.error.issues;
    const gate = issues.filter((issue) => issue.path.join(".") === "VEHICLE_REGISTRY_ENABLED");
    assert.equal(gate.length, 1, `${rotulo}: exatamente o portão R2-2`);
    assert.equal(gate[0].message, GATE_MESSAGE, rotulo);
    // nenhuma mensagem ecoa valor de variável (CA-13P-02): só texto fixo que nomeia a variável.
    for (const issue of issues) {
      for (const sentinela of Object.values(sentinels)) {
        assert.equal(issue.message.includes(sentinela), false, `${rotulo}: mensagem ecoa valor`);
      }
    }
  }
  // Combinação COMPLETA em produção: o portão não dispara (a validação aceita; ligar é ato do dono, R2-3).
  const completo = envSchema.safeParse(base);
  const restantes = completo.success ? [] : completo.error.issues.filter((issue) => String(issue.path[0] ?? "").startsWith("VEHICLE_REGISTRY"));
  assert.deepEqual(restantes, [], "configuração completa não dispara nenhum portão VEHICLE_REGISTRY");
});

test("T-13P-03: flag ligada e pronta consulta uma vez, grava o custo configurado e não vaza credencial", async () => {
  fake = await startFake();
  const segredos = [LOGIN.username, LOGIN.password, TOKEN, fake.url, `/api/vehicle/${ACCOUNT}`];
  const parsed = envSchema.parse(registryEnv(fake.url));
  const provider = selectVehicleRegistryProvider(parsed);
  assert.equal(provider.ready, true, "flag verdadeira + configuração completa → HTTP pronto (R2-2)");
  assert.equal(provider.source, HTTP_SOURCE);
  assert.equal(provider.unitCost, OWNER_COST, "custo do proprietário vem da configuração");
  assert.equal(provider.vehicleUnitCost, VEHICLE_COST, "custo do veículo vem da configuração");

  const fx = buildFixture(provider);
  await fx.repository.setDailyLimit(fx.tenant, fx.user, 5, fx.user);
  const vehicleResult = await fx.vehicleService.lookupVehicle(fx.actor, fx.processId, randomUUID());
  assert.equal(vehicleResult.status, "FOUND");
  assert.equal(fake.counters.vehicle, 1, "rota de veículo exercitada UMA vez no servidor falso");
  const ownerResult = await fx.ownerService.lookupOwner(fx.actor, fx.processId);
  assert.equal(ownerResult.status, "FOUND");
  assert.equal(fake.counters.owner, 1, "rota de proprietário exercitada UMA vez no servidor falso");
  assert.equal(fake.counters.logins, 1, "token em memória reutilizado: um único login para as duas rotas");
  // CA-13P-03: o custo gravado é o CONFIGURADO (do provedor para a gravação), nunca zero.
  assert.deepEqual(fx.costs.vehicle, [VEHICLE_COST], "gravação do veículo recebe o custo configurado");
  assert.deepEqual(fx.costs.owner, [OWNER_COST], "gravação do proprietário recebe o custo configurado");

  // Erro do provedor (ficha §4, placa ERR0A00): 503 com mensagem FIXA, sem credencial no erro.
  const errFx = buildFixture(provider, "ERR0A00");
  await errFx.repository.setDailyLimit(errFx.tenant, errFx.user, 5, errFx.user);
  await assert.rejects(() => errFx.vehicleService.lookupVehicle(errFx.actor, errFx.processId, randomUUID()), (error: unknown) => {
    assert.ok(error instanceof ExternalLookupError, "o erro público é do domínio");
    assert.equal(error.statusCode, 503);
    assert.equal(error.reason, "provider_unavailable");
    assert.equal(error.message, "External lookup is temporarily unavailable.");
    const serializado = JSON.stringify({ message: error.message, reason: error.reason, code: error.code });
    for (const segredo of segredos) assert.equal(serializado.includes(segredo), false, "erro não vaza credencial");
    return true;
  });
  assert.deepEqual(errFx.costs.vehicle, [], "falha do provedor não grava custo de sucesso");

  // Flag desligada — ou custo ausente — com o resto pronto: a fábrica mantém o PENDENTE (nunca HTTP
  // com custo zero/vazio), e nenhuma requisição adicional sai (CA-13P-01/CA-13P-03).
  const antes = { ...fake.counters };
  const desligado = selectVehicleRegistryProvider(envSchema.parse(registryEnv(fake.url, { VEHICLE_REGISTRY_ENABLED: "false" })));
  const semCusto = selectVehicleRegistryProvider(envSchema.parse(registryEnv(fake.url, { VEHICLE_REGISTRY_OWNER_UNIT_COST: "", VEHICLE_REGISTRY_VEHICLE_UNIT_COST: "" })));
  for (const [rotulo, candidate] of [["flag desligada", desligado], ["custo ausente", semCusto]] as const) {
    assert.equal(candidate.source, PENDING_SOURCE, `${rotulo} mantém o provedor pendente`);
    assert.equal(candidate.ready, false, rotulo);
  }
  const offFx = buildFixture(desligado);
  await offFx.repository.setDailyLimit(offFx.tenant, offFx.user, 5, offFx.user);
  await assert.rejects(() => offFx.vehicleService.lookupVehicle(offFx.actor, offFx.processId, randomUUID()), errorIs(503, "provider_unavailable"));
  await assert.rejects(() => offFx.ownerService.lookupOwner(offFx.actor, offFx.processId), errorIs(503, "provider_unavailable"));
  assert.deepEqual(fake.counters, antes, "nenhuma requisição adicional ao servidor falso com a flag desligada");

  // CA-13P-03: credencial, token, idConta e endereço ausentes de TODA saída (resposta, opaqueResult,
  // chamadas gravadas, resultados privados e erros).
  const saida = JSON.stringify({
    vehicleResult,
    ownerResult,
    calls: fx.repository.calls,
    outcomes: fx.repository.outcomes,
    privateResults: fx.repository.privateResults,
    vehicleCalls: fx.repository.vehicleCalls,
    errCalls: errFx.repository.calls,
    offCalls: offFx.repository.calls,
  });
  for (const segredo of segredos) assert.equal(saida.includes(segredo), false, `saída não contém ${segredo === LOGIN.password ? "senha" : "credencial/token/endereço"}`);
});
