// B-LEG-M01-13 · 13a2 — H1–H6 do transporte HTTP CheckTudo (external-lookup.http-provider.ts)
// e dos dois envelopes (veículo, querycode 4; proprietário, querycode 2070), compostos pelos
// decodificadores existentes (checktudo-vehicle-response.ts, checktudo-owner-response.ts).
//
// Contrato medido: plano-B-LEG-M01-13.md, ficha `api13a2-claude-2035` §1 (:1516-1534), §3 (ct1-ct3)
// e §4 servidor falso (:1561-1577); emenda EMENDA-13A2-DEEPSEEK-2017 P-1 item 5 (timeout → `.name`
// /timeout/i; resto → provider_unavailable). Servidor HTTP FALSO em 127.0.0.1 (porta efêmera), só
// durante o teste, com TEARDOWN no afterEach. Dados totalmente fictícios (placas sintéticas, token
// sintético `tok-sintetico-N`, CPF fictício); nenhuma credencial, host real ou dado pessoal.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test, { afterEach } from "node:test";
import { HttpVehicleRegistryProvider, type HttpVehicleRegistryConfig } from "../../src/modules/parties/external-lookup/external-lookup.http-provider.js";

const LOGIN = { username: "usuario-teste", password: "senha-teste" }; // sintético (ficha §4)
const ACCOUNT = "999"; // idConta sintético (ficha §4)
const CPF_FICTICIO = "529.982.247-25"; // CPF fictício com dígitos válidos (mesmo dos testes dos decodificadores)

type FakeCounters = { logins: number; queries: number; authorizations: string[]; bodies: unknown[] };
type Fake = {
  readonly url: string;
  readonly counters: FakeCounters;
  staleToken(): void;
  setMode(mode: "normal" | "always401"): void;
  close(): Promise<void>;
};

let fake: Fake | null = null;

function head(querycode: number, placa: string) {
  return { queryid: "q-sint-1", name: querycode === 2070 ? "Proprietario Atual" : "Base Estadual", code: querycode, date: "2026-01-01T12:00:00.000Z", keys: { placa }, additionalQueries: [], isAsyncQuery: false };
}

function vehicleEnvelope(placa: string, restricted: boolean) {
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
          comunicacaoVenda: restricted ? "CONSTA COMUNICACAO DE VENDAS" : "NADA CONSTA",
          debitoIpva: "1.234,56",
          debitoMultas: "0,00",
          outrasRestricoes1: restricted ? "ROUBO/FURTO" : "",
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

function notFoundEnvelope(querycode: number, placa: string) {
  return { status: { cod: 200, msg: "ok" }, body: { headerInfos: head(querycode, placa), customQuery: false, servicesBroken: [], type: "Vehicular Query", data: {}, billing: { success: true, cost: 0 }, error: null } };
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
  const counters: FakeCounters = { logins: 0, queries: 0, authorizations: [], bodies: [] };
  let currentToken = "";
  let mode: "normal" | "always401" = "normal";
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
        counters.bodies.push({ username: body.username, password: "<redigido>" });
        if (body.username === LOGIN.username && body.password === LOGIN.password) {
          currentToken = `tok-sintetico-${counters.logins}`;
          send(200, { status: { cod: 200, msg: "ok" }, body: { token: currentToken } }); // ficha §1/§4
        } else {
          send(400, { status: { cod: 400, msg: "bad request" }, body: "Bad Request" }); // ficha §1 (ct3)
        }
        return;
      }
      if (pathname === "/api/vehicle/" || pathname !== `/api/vehicle/${ACCOUNT}`) { send(404, notFound); return; } // ficha §1 (ct1): sem id → 404
      counters.queries += 1;
      counters.authorizations.push(typeof req.headers.authorization === "string" ? req.headers.authorization : "");
      const body = readBody(raw);
      try { counters.bodies.push(JSON.parse(raw) as unknown); } catch { counters.bodies.push(null); } // corpo cru: prova o envelope do pedido (ficha §1)
      if (mode === "always401" || !req.headers.authorization || req.headers.authorization !== currentToken) {
        send(401, { status: { cod: 401, msg: "unauthorized" }, body: "Token inválido ou expirado" }); // ficha §1 (ct2)/§4
        return;
      }
      const { placa, querycode } = body;
      if (placa === "DLY0A00") return; // nunca responde: o timeout do H4 dispara sem sleep estabilizador
      if (placa === "BDY0A00") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write('{"status":');
        return; // headers e início do JSON chegam, mas o corpo não termina
      }
      if (placa === "ECH0A00") {
        send(200, { ...ownerEnvelope(placa), diagnostic: `Authorization: ${currentToken}, senha: ${LOGIN.password}` });
        return;
      }
      if (placa === "MAL0A00") { send(200, "isto não é json{{{"); return; } // 2xx ilegível → H5
      if (placa === "SRV0A00") { send(500, { status: { cod: 500, msg: "internal error" }, body: "" }); return; } // HTTP 500 → H5
      if (placa === "DIV0A00") { send(200, notFoundEnvelope(querycode, "OUT0A00")); return; } // placa divergente da consultada → H5
      if (placa === "ERR0A00") { send(200, errorEnvelope(querycode, placa)); return; } // ficha §4: erro do provedor
      if (placa === "NEX0A00") { send(200, notFoundEnvelope(querycode, placa)); return; } // ficha §4: não encontrado PROVISÓRIO
      if (querycode === 2070) { send(200, ownerEnvelope(placa)); return; } // ficha §4: proprietário
      if (querycode === 4) { send(200, vehicleEnvelope(placa, placa === "RFT0A00")); return; } // ficha §4: veículo e variante com restrição
      send(200, notFoundEnvelope(querycode, placa));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("endereço do servidor falso indisponível");
  const instance: Fake = {
    url: `http://127.0.0.1:${address.port}`,
    counters,
    staleToken() { currentToken = "tok-vencido"; }, // o servidor invalida a sessão (ficha §4: "token velho")
    setMode(next) { mode = next; },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  fake = instance;
  return instance;
}

afterEach(async () => {
  await fake?.close();
  fake = null;
});

function provider(overrides: Partial<HttpVehicleRegistryConfig> = {}): HttpVehicleRegistryProvider {
  if (!fake) throw new Error("servidor falso não iniciado");
  return new HttpVehicleRegistryProvider({ baseUrl: fake.url, accountId: ACCOUNT, username: LOGIN.username, password: LOGIN.password, ownerUnitCost: "2.00", vehicleUnitCost: "1.50", timeoutMs: 5000, ...overrides });
}

/** Credencial, token, URL e idConta nunca aparecem na saída, no opaqueResult, no log nem no erro. */
function assertNoLeak(value: unknown, extra: readonly string[] = []): void {
  const text = `${JSON.stringify(value ?? null)} ${extra.join(" ")}`;
  for (const secret of ["tok-sintetico", "tok-vencido", LOGIN.password, LOGIN.username, "127.0.0.1", `:${new URL(fake?.url ?? "http://127.0.0.1:1").port}`, ACCOUNT]) {
    assert.ok(!text.includes(secret), `a saída não contém "${secret}"`);
  }
}

test("H1: lookupOwnerByPlate devolve FOUND do dublê sem vazar credencial", async () => {
  await startFake();
  const result = await provider().lookupOwnerByPlate("ABC1D23");
  assert.equal(result.status, "FOUND");
  if (result.status !== "FOUND") throw new Error("esperado FOUND");
  assert.equal(result.owner.displayName, "PESSOA FICTICIA TESTE");
  assert.equal(result.owner.documentType, "CPF");
  assert.equal(result.owner.documentKey, "52998224725");
  assert.equal(fake!.counters.queries, 1); // exatamente UMA requisição de consulta
  assert.equal(fake!.counters.logins, 1); // autenticação sintética (ficha §1) antes da consulta
  assert.equal(fake!.counters.authorizations[0], "tok-sintetico-1"); // token cru, SEM prefixo Bearer (ficha §1)
  assert.deepEqual(fake!.counters.bodies[1], { querycode: 2070, duplicity: true, keys: { placa: "ABC1D23" } }); // corpo da ficha §1
  assertNoLeak(result);
});

test("H2: lookupVehicleByPlate devolve FOUND do dublê com e sem restrição", async () => {
  await startFake();
  const result = await provider().lookupVehicleByPlate("ABC1D23");
  assert.deepEqual(result, {
    status: "FOUND",
    vehicle: { brand: "MARCA", model: "MODELO TESTE", color: "PRATA", year: 2021, chassis: "9BWSINTETICO00001", renavam: "00000000001" },
    restrictions: [],
    observedAt: new Date("2026-01-01T12:00:00.000Z"),
  });
  assert.deepEqual(fake!.counters.bodies[1], { querycode: 4, duplicity: true, keys: { placa: "ABC1D23" } });
  const restricted = await provider().lookupVehicleByPlate("RFT0A00"); // ficha §4: variante com restrição
  assert.equal(restricted.status, "FOUND");
  if (restricted.status !== "FOUND") throw new Error("esperado FOUND");
  assert.deepEqual(restricted.restrictions.map((item) => [item.code, item.description]), [["comunicacaoVenda", "CONSTA COMUNICACAO DE VENDAS"], ["outrasRestricoes1", "ROUBO/FURTO"]]);
  assertNoLeak(restricted);
});

test("H3: não encontrado é PROVISÓRIO e fail-closed nos dois envelopes", async () => {
  await startFake();
  // Forma única permitida pela ficha §1/§4: body.error == null com data ausente/vazio (marca PROVISÓRIA
  // até a 1ª consulta de prova ligada — R2-3 passo 6). Qualquer outra forma vira erro (H5).
  const owner = await provider().lookupOwnerByPlate("NEX0A00");
  assert.equal(owner.status, "NOT_FOUND");
  if (owner.status !== "NOT_FOUND") throw new Error("esperado NOT_FOUND");
  assert.equal(typeof owner.opaqueResult, "object"); // resultado opaco preservado
  const vehicle = await provider().lookupVehicleByPlate("NEX0A00");
  assert.deepEqual(vehicle, { status: "NOT_FOUND" });
  assert.equal(fake!.counters.queries, 2);
  assertNoLeak(owner);
});

test("H4: timeout produz erro com .name casando /timeout/i", async () => {
  await startFake();
  const registry = provider({ timeoutMs: 500 });
  for (const plate of ["DLY0A00", "BDY0A00"]) {
    const error = await registry.lookupVehicleByPlate(plate).then(() => null, (value: unknown) => value);
    assert.ok(error instanceof Error, `a falha de timeout de ${plate} é um Error`);
    assert.match(error.name, /timeout/i, `classificação do timeout de ${plate}`);
    assert.equal(error.message, "checktudo_request_timeout");
    assertNoLeak(null, [error.name, error.message]);
  }
  assert.equal(fake!.counters.queries, 2);
});

test("H5: erro do provedor, 2xx ilegível, HTTP 500, placa divergente e credencial ecoada são recusados", async () => {
  await startFake();
  const captures: string[] = [];
  const capture = async (promise: Promise<unknown>, expected: RegExp) => {
    const error = await promise.then(() => null, (value: unknown) => value);
    assert.ok(error instanceof Error, "a falha é um Error");
    assert.ok(!/timeout/i.test(error.name), "falha não-timeout → a camada de serviço publica provider_unavailable");
    assert.match(error.message, expected);
    captures.push(error.name, error.message);
  };
  // Envelope de erro do provedor NUNCA é "não encontrado" nem "veículo sem restrição" (ficha §1/§4).
  await capture(provider().lookupVehicleByPlate("ERR0A00"), /checktudo_provider_error_or_incomplete_response/);
  await capture(provider().lookupOwnerByPlate("ERR0A00"), /checktudo_owner_provider_error/);
  // 2xx com corpo ilegível e HTTP 500 → erro não-timeout com mensagem fixa (sem concatenar URL/credencial).
  await capture(provider().lookupVehicleByPlate("MAL0A00"), /^checktudo_/);
  await capture(provider().lookupOwnerByPlate("SRV0A00"), /^checktudo_/);
  // Placa divergente da consultada → erro (EMENDA-13A2 P-1 item 5).
  await capture(provider().lookupVehicleByPlate("DIV0A00"), /checktudo_plate_divergence/);
  await capture(provider().lookupOwnerByPlate("ECH0A00"), /^checktudo_sensitive_response$/);
  assertNoLeak(null, captures);
});

test("H6: autenticação sintética renova uma vez no 401, 2º 401 é erro, validade em memória e ready exige configuração completa", async () => {
  await startFake();
  // (a) token velho: o adaptador renova UMA vez e repete (ficha §4).
  const main = provider();
  assert.equal((await main.lookupVehicleByPlate("ABC1D23")).status, "FOUND");
  assert.equal(fake!.counters.logins, 1);
  fake!.staleToken();
  assert.equal((await main.lookupVehicleByPlate("ABC1D23")).status, "FOUND");
  assert.equal(fake!.counters.logins, 2); // renovação
  assert.equal(fake!.counters.queries, 3); // 1 ok + 401 + repetição ok
  // (b) 2º 401 seguido = erro: renova uma vez, nunca uma terceira consulta.
  fake!.setMode("always401");
  await assert.rejects(() => main.lookupVehicleByPlate("ABC1D23"), /checktudo_unauthorized/);
  assert.equal(fake!.counters.queries, 5); // +2 (401 e repetição 401), sem terceira
  assert.equal(fake!.counters.logins, 3);
  fake!.setMode("normal");
  // (c) validade em memória: token expirado pelo relógio injetado → login ANTES da consulta (sem sleep).
  let clock = 1_700_000_000_000;
  const timed = provider({ tokenTtlMs: 60_000, now: () => clock });
  await timed.lookupOwnerByPlate("ABC1D23");
  const logins = fake!.counters.logins;
  clock += 30_000;
  await timed.lookupOwnerByPlate("ABC1D23"); // ainda válido em memória: sem login novo
  assert.equal(fake!.counters.logins, logins);
  clock += 60_000;
  await timed.lookupOwnerByPlate("ABC1D23"); // expirado: renova antes de consultar
  assert.equal(fake!.counters.logins, logins + 1);
  // (d) prontidão: endereço, idConta, credencial e os DOIS custos válidos; custo desconhecido nunca vira zero.
  assert.equal(main.ready, true);
  assert.equal(main.unitCost, "2.00");
  assert.equal(main.vehicleUnitCost, "1.50");
  assert.equal(main.currency, "BRL");
  assert.match(main.source, /^vehicle_registry_checktudo/); // texto estável, sem segredo nem endereço
  assertNoLeak(null, [main.source]);
  for (const broken of [
    { vehicleUnitCost: undefined }, { ownerUnitCost: undefined }, { password: "" }, { username: "" },
    { baseUrl: "não é url" }, { accountId: "" }, { vehicleUnitCost: "abc" }, { ownerUnitCost: "-1" }, { ownerUnitCost: "0.1234567" },
  ]) {
    const pending = provider(broken);
    assert.equal(pending.ready, false, `não pronto com ${JSON.stringify(broken)}`);
    assert.notEqual(pending.unitCost, "0"); // custo desconhecido nunca vira zero
    assert.notEqual(pending.vehicleUnitCost, "0");
  }
  // Fail-closed: provedor não pronto não toca a rede.
  const queries = fake!.counters.queries;
  await assert.rejects(() => provider({ vehicleUnitCost: undefined }).lookupVehicleByPlate("ABC1D23"), /checktudo_provider_not_ready/);
  assert.equal(fake!.counters.queries, queries);
});
