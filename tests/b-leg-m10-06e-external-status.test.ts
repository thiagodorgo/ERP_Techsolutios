import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, request as nodeRequest } from "node:http";
import { Writable } from "node:stream";
import test from "node:test";

import { createExternalStatusAuthenticator, EXTERNAL_CREDENTIAL_HEADER } from "../src/modules/external-vehicle-status/external-status.auth.js";
import type { ExternalStatusProcess } from "../src/modules/external-vehicle-status/external-status.repository.js";
import { ExternalStatusService } from "../src/modules/external-vehicle-status/external-status.service.js";
import type { AppendPortalAccessLogInput } from "../src/modules/portal-shared/portal-access-log.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.PORTAL_TENANT_ID = "";
process.env.LOG_LEVEL = "info";

const contract = JSON.parse(readFileSync(
  new URL("./fixtures/census-contracts/portal/external-vehicle-status.json", import.meta.url),
  "utf8",
));
const tenantId = randomUUID();
const id = randomUUID();
const secret = randomBytes(32).toString("base64url");
const key = `${id}.${secret}`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const orderId = randomUUID();
const yardId = randomUUID();
const processId = randomUUID();
const logSecret = randomBytes(32).toString("hex");
const entry = new Date("2026-12-27T01:00:00.000Z");
const fixedNow = new Date("2026-12-27T20:12:34.000Z").getTime();
const requestBody = contract.request as { workOrderCode: string; plate: string };
const negative = JSON.stringify(contract.responses[200].notFound);

function world() {
  const logs: AppendPortalAccessLogInput[] = [];
  const orders: string[] = [];
  const yards: string[] = [];
  const proof = { id, tenantId, secretHash: hash(secret), createdAt: new Date(0), revokedAt: null as Date | null };
  let process: ExternalStatusProcess | null = {
    id: processId, tenantId, serviceOrderId: orderId, vehiclePlate: requestBody.plate, status: "JUDICIAL_HOLD",
    voidedAt: null, enteredAt: entry, yardId,
  };
  let now = fixedNow;
  const options = {
    tenantId, logSecret, now: () => now,
    credentials: {
      async findForAuthentication(tenant: string, credentialId: string) {
        assert.equal(tenant, tenantId);
        return credentialId === id ? proof : null;
      },
    },
    accessLog: { async append(event: AppendPortalAccessLogInput) { logs.push(event); } },
    repository: {
      async findOrder(tenant: string, code: string) {
        assert.equal(tenant, tenantId);
        orders.push(code);
        return code === requestBody.workOrderCode ? { id: orderId, process } : null;
      },
      async findYard(tenant: string, yard: string) {
        assert.equal(tenant, tenantId);
        yards.push(yard);
        return { name: "Pátio público" };
      },
    },
  };
  return {
    logs, orders, yards, proof, options,
    get process() { return process!; },
    setProcess(next: ExternalStatusProcess | null) { process = next; },
    advanceWindow() { now += 5 * 60 * 1000; },
  };
}

async function withPortal(
  options: ReturnType<typeof world>["options"] | undefined,
  run: (url: string) => Promise<void>,
  logDestination?: Writable,
) {
  const { createPortalApp } = await import("../src/portal-app.js");
  const { createExternalStatusRouter } = await import("../src/modules/external-vehicle-status/external-status.routes.js");
  const server = createServer(createPortalApp({
    externalRouter: options && createExternalStatusRouter(options),
    logDestination,
  })).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    await run(`http://127.0.0.1:${address.port}${contract.path}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function post(url: string, rawBody: string, accessKey = key, extraHeaders = {}) {
  const response = await fetch(url, {
    method: contract.method,
    headers: { "content-type": "application/json", [contract.credentialHeader]: accessKey, ...extraHeaders },
    body: rawBody,
  });
  return signature(response.status, response.headers, await response.text());
}

function signature(status: number, headers: Headers, body: string) {
  return {
    status, body,
    cacheControl: headers.get("cache-control"),
    contentType: headers.get("content-type"),
    contentLength: headers.get("content-length"),
    etag: headers.get("etag"),
  };
}

test("consulta credenciada interrompida pelo corte conserva a entrada para reenviar", async () => {
  const fixture = world();
  let frozen = true;
  const options = {
    ...fixture.options,
    cutoverAdmission: {
      async begin(organization: string) {
        assert.equal(organization, tenantId);
        return frozen ? undefined : null;
      },
      async complete() { throw new Error("baixa sem recibo"); },
    },
  };
  await withPortal(options, async (url) => {
    const body = JSON.stringify(requestBody);
    const refused = await post(url, body);
    assert.equal(refused.status, 409);
    assert.equal(JSON.parse(refused.body).error.reason, "cutover_in_progress");
    assert.deepEqual(fixture.logs, []);
    assert.deepEqual(fixture.orders, []);
    frozen = false;
    assert.equal((await post(url, body)).status, 200);
    assert.equal(fixture.logs.length, 1);
    assert.deepEqual(fixture.orders, [requestBody.workOrderCode]);
  });
});

function postDuplicatedHeader(url: string, accessKey: string): Promise<ReturnType<typeof signature>> {
  return new Promise((resolve, reject) => {
    const request = nodeRequest(url, {
      method: contract.method,
      headers: { "content-type": "application/json", [contract.credentialHeader]: [accessKey, accessKey] },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          for (const item of [value].flat()) if (item !== undefined) headers.append(name, item);
        }
        resolve(signature(response.statusCode!, headers, Buffer.concat(chunks).toString("utf8")));
      });
    });
    request.on("error", reject);
    request.end(JSON.stringify(requestBody));
  });
}

test("T-5 sem organização configurada responde 401 antes de interpretar JSON", async () => {
  await withPortal(undefined, async (url) => {
    const result = await post(url, "{");
    assert.equal(result.status, 401);
    assert.equal(result.cacheControl, contract.cacheControl);
    assert.equal(result.body, JSON.stringify(contract.responses[401]));
  });
});

test("T-4 credencial antiga segue válida até o cancelamento; T-5 recusas têm bytes e cabeçalhos iguais", async () => {
  const w = world();
  const rawBody = JSON.stringify(requestBody);
  await withPortal(w.options, async (url) => {
    assert.equal((await post(url, rawBody)).status, 200);
    const unknown = await post(url, rawBody, `${randomUUID()}.${secret}`);
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body, JSON.stringify(contract.responses[401]));
    assert.equal(unknown.cacheControl, contract.cacheControl);
    assert.deepEqual(await post(url, rawBody, `${id}.${randomBytes(32).toString("base64url")}`), unknown);
    assert.deepEqual(await postDuplicatedHeader(url, key), unknown);
    assert.deepEqual(await post(url, rawBody, key, { Authorization: "Bearer sintético" }), unknown);
    assert.deepEqual(await post(`${url}?key=${encodeURIComponent(key)}`, rawBody), unknown);
    // A porta de credenciais devolve um registro inconsistente: a autenticação aplica seu próprio escopo.
    w.proof.tenantId = randomUUID();
    assert.deepEqual(await post(url, rawBody), unknown);
    w.proof.tenantId = tenantId;
    w.proof.revokedAt = new Date(fixedNow);
    assert.deepEqual(await post(url, rawBody), unknown);
  });
});

test("T-5 faz uma comparação de digests fixos para cada id conhecido ou desconhecido", async () => {
  const w = world();
  let compared = 0;
  const authenticate = createExternalStatusAuthenticator(tenantId, w.options.credentials, (a, b) => {
    compared++;
    assert.equal(a.byteLength, 32);
    assert.equal(b.byteLength, 32);
    return timingSafeEqual(a, b);
  });
  const auth = (accessKey: string) => authenticate({
    headers: { [EXTERNAL_CREDENTIAL_HEADER]: accessKey },
    rawHeaders: [EXTERNAL_CREDENTIAL_HEADER, accessKey],
    originalUrl: contract.path,
  });
  assert.deepEqual(await auth(key), { id, tenantId });
  assert.equal(compared, 1);
  assert.equal(await auth(`${randomUUID()}.${secret}`), null);
  assert.equal(compared, 2);
});

test("T-6 negativos da mesma organização usam os mesmos bytes e pátio só é lido após a prova", async () => {
  const w = world();
  const eligible = w.process;
  await withPortal(w.options, async (url) => {
    const mismatch = await post(url, JSON.stringify({ ...requestBody, plate: "XYZ1234" }));
    assert.equal(mismatch.status, 200);
    assert.equal(mismatch.body, negative);
    assert.equal(mismatch.cacheControl, contract.cacheControl);
    for (const process of [
      null,
      { ...eligible, enteredAt: null, status: "IN_REMOVAL", declaredEnteredAt: entry },
      { ...eligible, yardId: null },
      { ...eligible, voidedAt: entry },
      { ...eligible, status: "CANCELLED" },
      { ...eligible, vehiclePlate: null },
      { ...eligible, tenantId: randomUUID() },
      { ...eligible, serviceOrderId: randomUUID() },
    ] satisfies Array<ExternalStatusProcess | null | (ExternalStatusProcess & { declaredEnteredAt: Date })>) {
      w.setProcess(process);
      assert.deepEqual(await post(url, JSON.stringify(requestBody)), mismatch);
    }
    assert.deepEqual(await post(url, JSON.stringify({ ...requestBody, workOrderCode: "OS-123" })), mismatch);
    w.setProcess(eligible);
    const before = w.orders.length;
    for (const plate of [undefined, null, "   "]) {
      assert.deepEqual(await post(url, JSON.stringify({ workOrderCode: requestBody.workOrderCode, plate })), mismatch);
    }
    assert.equal(w.orders.length, before);
    assert.deepEqual(w.yards, []);
  });
});

test("T-6 rejeita JSON e campos inválidos com 400 e sem consultar custódia", async () => {
  const w = world();
  await withPortal(w.options, async (url) => {
    for (const raw of [
      "{", "[]", "null", "{}", JSON.stringify({ ...requestBody, extra: true }),
      JSON.stringify({ ...requestBody, workOrderCode: "OS-00\n123" }),
      JSON.stringify({ ...requestBody, workOrderCode: "A".repeat(257) }),
      JSON.stringify({ ...requestBody, plate: 123 }),
      JSON.stringify({ ...requestBody, plate: "@@@" }), JSON.stringify({ extra: "A".repeat(16 * 1024) }),
    ]) {
      const result = await post(url, raw);
      assert.equal(result.status, 400);
      assert.equal(result.body, JSON.stringify(contract.responses[400]));
      assert.equal(result.cacheControl, contract.cacheControl);
    }
    assert.deepEqual(w.orders, []);
    assert.deepEqual(new Set(w.logs.map(({ outcome }) => outcome)), new Set(["INVALID_REQUEST"]));
  });
});

test("T-7 projeção fechada preserva o código, a data de negócio e os rótulos públicos", async () => {
  const w = world();
  await withPortal(w.options, async (url) => {
    const raw = JSON.stringify({ workOrderCode: "  OS-000123 ", plate: " abc-1d23 " });
    const found = await post(url, raw);
    assert.equal(found.status, 200);
    assert.equal(found.cacheControl, contract.cacheControl);
    assert.deepEqual(JSON.parse(found.body), contract.responses[200].found);
    assert.deepEqual(w.orders, ["OS-000123"]);
    assert.deepEqual(w.yards, [yardId]);
    w.setProcess({ ...w.process, status: "RELEASED_BY_COURT" });
    const released = await post(url, raw);
    assert.deepEqual(JSON.parse(released.body), { ...contract.responses[200].found, situation: "Liberado" });
  });
});

test("T-8 cotas fixas consomem negativos e inválidos, são independentes e precedem a leitura", async () => {
  const w = world();
  const service = new ExternalStatusService(w.options);
  const credential = { id, tenantId };
  const address = "192.0.2.1";
  for (let index = 0; index < 60; index++) {
    const body = index % 2
      ? { workOrderCode: `OS-${index}`, plate: `AAA${String(index).padStart(4, "0")}` }
      : { workOrderCode: "", plate: requestBody.plate };
    const result = await service.query(credential, `192.0.2.${1 + index % 2}`, async () => body);
    assert.equal(result.status, index % 2 ? 200 : 400);
  }
  const readBody = async () => { assert.fail("a cota esgotada não pode iniciar o parser"); };
  assert.deepEqual(await service.query(credential, address, readBody), { status: 429, body: contract.responses[429] });
  assert.equal(w.orders.length, 30);
  for (let index = 0; index < 30; index++) {
    assert.equal((await service.query(null, address, readBody)).status, 401);
  }
  assert.equal((await service.query(null, address, readBody)).status, 429);
  assert.equal((await service.query(null, "192.0.2.2", readBody)).status, 401);
  assert.equal((await service.query({ id: randomUUID(), tenantId }, address, async () => requestBody)).status, 200);
  w.advanceWindow();
  assert.equal((await service.query(credential, address, async () => requestBody)).status, 200);
  assert.equal((await service.query(null, address, readBody)).status, 401);
});

test("T-9 trilha minimizada com HMAC e falha da escrita gera 500 genérico", async () => {
  const w = world();
  await withPortal(w.options, async (url) => {
    assert.equal((await post(url, JSON.stringify(requestBody))).status, 200);
    assert.equal((await post(url, JSON.stringify({ ...requestBody, plate: "XYZ1234" }))).status, 200);
    const hmac = (value: string) => createHmac("sha256", logSecret).update(value).digest("hex");
    assert.deepEqual(w.logs[0], {
      tenantId, portal: "EXTERNAL", action: "EXTERNAL_STATUS_QUERIED", outcome: "FOUND", processId,
      sessionId: id, ipHash: hmac("ip\x1e127.0.0.1"),
      queryFingerprint: hmac(JSON.stringify(["external-status:v1", requestBody.workOrderCode, requestBody.plate])),
      occurredAt: new Date(fixedNow),
    });
    assert.equal(w.logs[1].outcome, "NOT_FOUND");
    assert.equal(w.logs[1].processId, undefined);
    assert.equal(w.logs[1].queryFingerprint, hmac(JSON.stringify(["external-status:v1", requestBody.workOrderCode, "XYZ1234"])));
    const attemptedOutcomes: string[] = [];
    w.options.accessLog.append = async (event) => { attemptedOutcomes.push(event.outcome); throw new Error(key); };
    for (const [outcome, body, credential] of [
      ["FOUND", JSON.stringify(requestBody), key],
      ["NOT_FOUND", JSON.stringify({ ...requestBody, plate: "XYZ1234" }), key],
      ["INVALID_REQUEST", JSON.stringify({ ...requestBody, plate: "@@@" }), key],
      ["CREDENTIAL_INVALID", JSON.stringify(requestBody), `${randomUUID()}.${secret}`],
    ]) {
      const result = await post(url, body, credential);
      assert.equal(attemptedOutcomes.at(-1), outcome);
      assert.equal(result.status, 500, outcome);
      assert.equal(result.body, JSON.stringify(contract.responses[500]), outcome);
      assert.equal(result.cacheControl, contract.cacheControl, outcome);
    }
  });
});

test("T-9 chamadas bloqueadas aguardam a mesma escrita; falha libera nova gravação", async () => {
  const w = world();
  const service = new ExternalStatusService(w.options);
  const credential = { id, tenantId };
  const attempt = () => service.query(credential, "192.0.2.1", async () => ({ workOrderCode: requestBody.workOrderCode }));
  for (let index = 0; index < 60; index++) await attempt();

  let failWrite!: (error: Error) => void;
  const blockedWrite = new Promise<void>((_resolve, reject) => { failWrite = reject; });
  let writes = 0;
  w.options.accessLog.append = async () => { writes++; await blockedWrite; };
  const first = attempt();
  const second = attempt();
  const failures = Promise.allSettled([first, second]);
  await Promise.resolve();
  assert.equal(writes, 1);
  failWrite(new Error("Falha sintética"));
  assert.deepEqual((await failures).map(({ status }) => status), ["rejected", "rejected"]);

  w.options.accessLog.append = async (event) => { w.logs.push(event); };
  assert.deepEqual((await Promise.all([attempt(), attempt()])).map(({ status }) => status), [429, 429]);
  assert.equal((await attempt()).status, 429);
  assert.equal(w.logs.filter(({ outcome }) => outcome === "RATE_LIMITED").length, 1);
});

test("T-1 redact dos dois apps inclui a credencial; T-9 log efetivo omite dados do pedido", async () => {
  assert.equal(EXTERNAL_CREDENTIAL_HEADER, contract.credentialHeader);
  for (const app of ["app", "portal-app"]) {
    const source = readFileSync(new URL(`../src/${app}.ts`, import.meta.url), "utf8");
    assert.match(source, /redact:\s*\[[^]*?`req\.headers\["\$\{EXTERNAL_CREDENTIAL_HEADER\}"\]`/);
  }
  let log = "";
  const destination = new Writable({ write(chunk, _encoding, done) { log += chunk.toString(); done(); } });
  await withPortal(world().options, async (url) => {
    assert.equal((await post(url, JSON.stringify(requestBody))).status, 200);
    assert.equal((await post(url, `{ "${requestBody.plate}`)).status, 400);
    assert.equal((await post(`${url}?key=${key}`, "{}")).status, 401);
  }, destination);
  const lines = log.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(lines.map(({ res }) => res.statusCode), [200, 400, 401]);
  for (const text of [key, requestBody.plate, requestBody.workOrderCode, "127.0.0.1", "SyntaxError"]) {
    assert.equal(log.includes(text), false);
  }
});
