import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";

import {
  NationalNfseHttpClient,
  type NationalNfseHttpLogEntry,
  type NationalNfseTransportRequest,
} from "../src/modules/fiscal/providers/national/national-nfse.http-client.js";
import {
  NATIONAL_ERROR_CODE_UNKNOWN,
  NATIONAL_MAX_REQUEST_BODY_BYTES,
} from "../src/modules/fiscal/providers/national/national-nfse.contract.js";
import { FIXTURE_DPS_V102 } from "./helpers/fake-providers/nfse-national.js";

const UNKNOWN = { kind: "unknown", code: NATIONAL_ERROR_CODE_UNKNOWN };

test("T-NAC-02 HTTP | emissão e consulta usam somente os destinos do Swagger do Ambiente 2", async () => {
  const calls: Array<Pick<NationalNfseTransportRequest, "method" | "url" | "body">> = [];
  const client = new NationalNfseHttpClient(async ({ method, url, body }) => {
    calls.push({ method, url, body });
    return method === "POST"
      ? new Response("resposta opaca", { status: 201 })
      : new Response(null, { status: 404 });
  });

  assert.deepEqual(await client.issue(FIXTURE_DPS_V102), {
    kind: "response", status: 201, body: "resposta opaca",
  });
  assert.deepEqual(await client.lookup("DPS/série?#%"), {
    kind: "response", status: 404, body: "",
  });
  assert.deepEqual(calls, [
    { method: "POST", url: "https://sefin.nfse.gov.br/v2/nfse", body: FIXTURE_DPS_V102 },
    { method: "GET", url: "https://sefin.nfse.gov.br/v2/dps/DPS%2Fs%C3%A9rie%3F%23%25", body: undefined },
  ]);

  for (const invalid of ["", ".", ".."]) {
    await assert.rejects(client.lookup(invalid), { kind: "malformed_dps_identifier" });
  }
  assert.equal(calls.length, 2);
});

test("T-NAC-06 HTTP | recusa redirecionamento sem segunda chamada", async () => {
  const calls: string[] = [];
  const client = new NationalNfseHttpClient(async ({ url, redirect }) => {
    calls.push(url);
    const response = Response.redirect("https://example.invalid/destino", 307);
    if (redirect === "follow") {
      calls.push(response.headers.get("location")!);
      return new Response("segundo destino", { status: 201 });
    }
    return response;
  });

  const result = await client.issue(FIXTURE_DPS_V102);
  assert.equal(calls.length, 1, "o transporte não deve seguir o redirecionamento");
  assert.deepEqual(result, UNKNOWN);
});

test("T-NAC-06 HTTP | cancela resposta acima do limite em bytes e registra só metadados", async () => {
  const logs: NationalNfseHttpLogEntry[] = [];
  const encoder = new TextEncoder();
  const chunks = [encoder.encode("é".repeat(NATIONAL_MAX_REQUEST_BODY_BYTES / 2)), encoder.encode("nota sigilosa")];
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  const client = new NationalNfseHttpClient(
    async () => new Response(stream, { status: 201 }),
    { log: (entry) => logs.push(entry) },
  );

  assert.deepEqual(await client.issue(FIXTURE_DPS_V102), UNKNOWN);
  assert.equal(cancelled, true);
  assert.equal(logs.length, 1);
  const [entry] = logs;
  assert.deepEqual(Object.keys(entry).sort(), ["latencyMs", "operation", "requestId", "status"]);
  assert.equal(entry.operation, "issue");
  assert.equal(entry.status, 201);
  assert.ok(Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0);
  assert.match(entry.requestId, /^[0-9a-f-]{36}$/);
  assert.doesNotMatch(JSON.stringify(entry), /nota sigilosa|<Dps/);
});

test("T-NAC-06 HTTP | aceita resposta no limite e recusa emissão maior antes do contato", async () => {
  const body = "é".repeat(NATIONAL_MAX_REQUEST_BODY_BYTES / 2);
  let calls = 0;
  const client = new NationalNfseHttpClient(async () => {
    calls += 1;
    return new Response(body, { status: 201 });
  });

  assert.deepEqual(await client.issue(body), { kind: "response", status: 201, body });
  await assert.rejects(client.issue(body + "x"), { kind: "payload_too_large" });
  assert.equal(calls, 1);
});

test("T-NAC-02 HTTP | prazo encerra emissão mesmo se o transporte não responder", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal: AbortSignal | undefined;
  let calls = 0;
  const logs: NationalNfseHttpLogEntry[] = [];
  const client = new NationalNfseHttpClient(
    (request) => {
      calls += 1;
      signal = request.signal;
      return new Promise<Response>(() => {});
    },
    { timeoutMs: 20, log: (entry) => logs.push(entry) },
  );

  const pending = client.issue(FIXTURE_DPS_V102);
  t.mock.timers.tick(19);
  assert.equal(signal?.aborted, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await pending, UNKNOWN);
  assert.equal(signal?.aborted, true);
  assert.equal(calls, 1);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].status, null);
});

test("T-NAC-02 HTTP | prazo inclui leitura do corpo e cancela o fluxo pendente", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let cancelled = false;
  let startReading!: () => void;
  const reading = new Promise<void>((resolve) => { startReading = resolve; });
  const stream = new ReadableStream<Uint8Array>({
    pull() { startReading(); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const client = new NationalNfseHttpClient(async () => new Response(stream), { timeoutMs: 20 });

  const pending = client.lookup("DPS1");
  await reading;
  t.mock.timers.tick(20);
  assert.deepEqual(await pending, UNKNOWN);
  assert.equal(cancelled, true);
});

test("T-NAC-02 HTTP | falha de rede e 5xx preservam resultado desconhecido sem retransmitir", async () => {
  let calls = 0;
  const logs: NationalNfseHttpLogEntry[] = [];
  const client = new NationalNfseHttpClient(async () => {
    calls += 1;
    if (calls === 1) throw new Error("segredo em exceção externa");
    return new Response("nota sigilosa", { status: 503 });
  }, { log: (entry) => logs.push(entry) });

  assert.deepEqual(await client.issue(FIXTURE_DPS_V102), UNKNOWN);
  assert.equal(calls, 1);
  assert.deepEqual(await client.lookup("DPS1"), UNKNOWN);
  assert.equal(calls, 2);
  assert.deepEqual(logs.map(({ status }) => status), [null, 503]);
  assert.doesNotMatch(JSON.stringify(logs), /segredo|nota sigilosa|DPS1/);
});

test("consultas por chave | nota e eventos validam a chave, usam caminhos distintos e registram só metadados", async () => {
  const key = "Ab1234567890".repeat(4) + "Z9";
  const calls: NationalNfseTransportRequest[] = [];
  const logs: NationalNfseHttpLogEntry[] = [];
  const client = new NationalNfseHttpClient(async (request) => {
    calls.push(request);
    return new Response(calls.length === 1 ? "<nota/>" : "<eventos/>", { status: 200 });
  }, { log: (entry) => logs.push(entry) });

  for (const invalid of ["", "a".repeat(49), "a".repeat(51), "a".repeat(49) + "/"]) {
    await assert.rejects(client.lookupByAccessKey(invalid), { kind: "invalid_access_key" });
    await assert.rejects(client.lookupEventsByAccessKey(invalid), { kind: "invalid_access_key" });
  }
  assert.equal(calls.length, 0);
  assert.equal(logs.length, 0);
  assert.deepEqual(await client.lookupByAccessKey(key), { kind: "response", status: 200, body: "<nota/>" });
  assert.deepEqual(await client.lookupEventsByAccessKey(key), { kind: "response", status: 200, body: "<eventos/>" });
  assert.deepEqual(calls.map(({ method, url, body, redirect }) => ({ method, url, body, redirect })), [
    { method: "GET", url: `https://sefin.nfse.gov.br/v2/nfse/${key}`, body: undefined, redirect: "manual" },
    { method: "GET", url: `https://sefin.nfse.gov.br/v2/nfse/${key}/eventos`, body: undefined, redirect: "manual" },
  ]);
  assert.deepEqual(logs.map((entry) => entry.operation), ["lookup_nfse", "lookup_events"]);
  for (const entry of logs) {
    assert.deepEqual(Object.keys(entry).sort(), ["latencyMs", "operation", "requestId", "status"]);
    assert.equal(entry.status, 200);
    assert.ok(Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0);
    assert.match(entry.requestId, /^[0-9a-f-]{36}$/);
    assert.doesNotMatch(JSON.stringify(entry), new RegExp(`${key}|https:|<nota|<eventos`));
  }
});

const CANCEL_ACCESS_KEY = "0".repeat(49) + "1";
const CANCEL_ENVELOPE = JSON.stringify({
  pedidoRegistroEventoXmlGZipB64: gzipSync('<pedRegEvento versao="1.02"/>').toString("base64"),
});

test("T-NAC-03 HTTP | envia o envelope v1.02 intacto em um POST para os eventos da chave", async () => {
  const calls: NationalNfseTransportRequest[] = [];
  const logs: NationalNfseHttpLogEntry[] = [];
  const client = new NationalNfseHttpClient(async (request) => {
    calls.push(request);
    return new Response("retorno fiscal opaco", { status: 201 });
  }, { log: (entry) => logs.push(entry) });

  assert.deepEqual(await client.cancel(CANCEL_ACCESS_KEY, CANCEL_ENVELOPE), {
    kind: "response", status: 201, body: "retorno fiscal opaco",
  });
  assert.deepEqual(calls.map(({ method, url, body, redirect }) => ({ method, url, body, redirect })), [
    {
      method: "POST",
      url: `https://sefin.nfse.gov.br/v2/nfse/${CANCEL_ACCESS_KEY}/eventos`,
      body: CANCEL_ENVELOPE,
      redirect: "manual",
    },
  ]);
  assert.equal(logs.length, 1);
  const [entry] = logs;
  assert.deepEqual(Object.keys(entry).sort(), ["latencyMs", "operation", "requestId", "status"]);
  assert.equal(entry.operation, "cancel");
  assert.equal(entry.status, 201);
  assert.ok(Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0);
  assert.match(entry.requestId, /^[0-9a-f-]{36}$/);
});

test("T-NAC-03 HTTP | recusa chave inválida e envelope acima do limite antes do contato", async () => {
  let calls = 0;
  const client = new NationalNfseHttpClient(async () => {
    calls += 1;
    return new Response(null, { status: 201 });
  });

  for (const invalid of ["", "0".repeat(49), "0".repeat(51), "0".repeat(49) + "/"]) {
    await assert.rejects(client.cancel(invalid, CANCEL_ENVELOPE), { kind: "invalid_access_key" });
  }
  await assert.rejects(
    client.cancel(CANCEL_ACCESS_KEY, "é".repeat(NATIONAL_MAX_REQUEST_BODY_BYTES / 2) + "x"),
    { kind: "payload_too_large" },
  );
  assert.equal(calls, 0);
});

test("T-NAC-03 HTTP | mantém timeout do cancelamento desconhecido após um único contato", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: NationalNfseTransportRequest[] = [];
  const client = new NationalNfseHttpClient((request) => {
    calls.push(request);
    return new Promise<Response>(() => {});
  }, { timeoutMs: 20 });

  const pending = client.cancel(CANCEL_ACCESS_KEY, CANCEL_ENVELOPE);
  t.mock.timers.tick(20);
  assert.deepEqual(await pending, UNKNOWN);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);
});

test("T-NAC-03 HTTP | falha de rede, 503 e redirecionamento deixam o cancelamento desconhecido sem reenvio", async () => {
  for (const respond of [
    () => { throw new Error("falha simulada"); },
    () => new Response(null, { status: 503 }),
    () => Response.redirect("https://example.invalid/destino", 307),
  ]) {
    let calls = 0;
    const client = new NationalNfseHttpClient(async () => {
      calls += 1;
      return respond();
    });

    assert.deepEqual(await client.cancel(CANCEL_ACCESS_KEY, CANCEL_ENVELOPE), UNKNOWN);
    assert.equal(calls, 1);
  }
});
