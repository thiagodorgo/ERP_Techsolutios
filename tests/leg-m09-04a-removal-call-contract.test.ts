import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createPortalApp } from "../src/portal-app.js";
import { AuthorityRemovalService } from "../src/modules/authority/authority-removal.service.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { parseRemovalRequest } from "../src/modules/authority/authority-removal.validators.js";
import { AuthorityRemovalConsumptionAdapter, InMemoryAuthorityRemovalRepository } from "../src/modules/authority/authority-removal.repository.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { InMemoryWorkOrderRepository } from "../src/modules/work-orders/work-order.repository.js";
import { AntiAbuse, InMemoryPortalAccessLogRepository, signAuthoritySession, type AntiAbuseConfig } from "../src/modules/portal-shared/index.js";

// B-LEG-M09-04a — contrato completo E-204 (memória). T-01 (validadores), T-04 (resposta genérica nos 3 desfechos)
// e T-06 (requestedAt hostil ignorado). As colunas/transação no banco real são provadas no arquivo -db.

const TENANT = randomUUID();
const LOG_SECRET = "test-m09-04a-log-secret";
const AUTHORITY_SECRET = "test-m09-04a-session-secret";

const BASE_ANTI_ABUSE: AntiAbuseConfig = {
  ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
  plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
  readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
  baseDifficulty: 2,
  maxDifficulty: 5,
  failuresPerStep: 1,
  failureWindowMs: 60_000,
};

type Harness = {
  readonly service: AuthorityRemovalService;
  readonly removals: InMemoryAuthorityRemovalRepository;
  readonly credentials: InMemoryAuthorityCredentialRepository;
};

function buildHarness(catalogId: string | null): Harness {
  const workOrders = new InMemoryWorkOrderRepository();
  const removals = new InMemoryAuthorityRemovalRepository(workOrders);
  const credentials = new InMemoryAuthorityCredentialRepository();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const consumption = new AuthorityRemovalConsumptionAdapter(credentials, async () => catalogId);
  const service = new AuthorityRemovalService({
    tenantId: TENANT,
    consumption,
    removals,
    accessLog,
    antiAbuse: new AntiAbuse(BASE_ANTI_ABUSE),
    logSecret: LOG_SECRET,
    sessionSecret: AUTHORITY_SECRET,
    minLatencyMs: 0,
  });
  return { service, removals, credentials };
}

async function seedCredential(credentials: InMemoryAuthorityCredentialRepository): Promise<string> {
  const cred = await credentials.create({
    tenantId: TENANT,
    authorityName: "Órgão Municipal de Trânsito",
    username: `u-${randomUUID().slice(0, 8)}`,
    passwordHash: "scrypt$1024$8$1$c2FsdA$aGFzaA",
    createdBy: null,
  });
  return cred.id;
}

async function makeSession(credentialId: string): Promise<string> {
  return signAuthoritySession({ credentialId }, { secret: AUTHORITY_SECRET });
}

async function withApp(service: AuthorityRemovalService, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const router = createAuthorityPortalRouter(undefined, () => Promise.resolve(service));
  const app = createPortalApp({ authorityRouter: router });
  const server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function postRemoval(baseUrl: string, token: string, body: unknown): Promise<{ status: number; text: string }> {
  const response = await fetch(`${baseUrl}/portal/v1/authority/removals`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

// ── T-01 — validadores E-204 ───────────────────────────────────────────────────────────────────────────────
test("T-01 validadores E-204: lat/lng fora da faixa, state e quantity inválidos, string acima do limite → campo vazio, com o original guardado; contrato completo parseia", () => {
  const invalidBodies: Array<{ body: Record<string, unknown>; label: string }> = [
    { body: { plate: "ABC1D23", location: { lat: 91, lng: -46.6 } }, label: "lat > 90" },
    { body: { plate: "ABC1D23", location: { lat: -23.5, lng: 181 } }, label: "lng > 180" },
    { body: { plate: "ABC1D23", location: { lat: "x", lng: -46.6 } }, label: "lat não-numérica" },
    { body: { plate: "ABC1D23", location: { lat: -23.5 } }, label: "lng ausente com lat presente" },
    { body: { plate: "ABC1D23", state: "SP3" }, label: "state ≠ 2 maiúsculas" },
    { body: { plate: "ABC1D23", state: "sp" }, label: "state minúsculo (CHECK ^[A-Z]{2}$)" },
    { body: { plate: "ABC1D23", quantity: 0 }, label: "quantity 0" },
    { body: { plate: "ABC1D23", quantity: 21 }, label: "quantity 21" },
    { body: { plate: "ABC1D23", quantity: 1.5 }, label: "quantity não-inteiro" },
    { body: { plate: "ABC1D23", towType: "x".repeat(31) }, label: "towType 31" },
    { body: { plate: "ABC1D23", city: "x".repeat(81) }, label: "city 81" },
    { body: { plate: "ABC1D23", vehicle: { kind: "x".repeat(41) } }, label: "vehicle.kind 41" },
    { body: { plate: "ABC1D23", vehicle: [] }, label: "vehicle array (não objeto plano)" },
  ];
  for (const { body, label } of invalidBodies) {
    // decisoes-dono.md:3034 — valor inválido nunca recusa o pedido.
    const kept = parseRemovalRequest(body);
    assert.equal(kept.plate, "ABC1D23", label);
    assert.ok(Object.keys(kept.rawInput?.fields ?? {}).length > 1, `${label}: o original fica guardado`);
    assert.deepEqual([kept.latitude, kept.longitude, kept.state, kept.vehicleQuantity, kept.towType, kept.city, kept.vehicleDetail?.kind], Array(7).fill(undefined), label);
  }

  const parsed = parseRemovalRequest({
    plate: "abc-1d23",
    legalBasis: "Art. 269 CTB",
    location: { address: "Rua do Pátio, 100", lat: -23.5505199, lng: -46.6333094 },
    towType: "PLATAFORMA",
    occurrenceType: "ACIDENTE",
    city: "São Paulo",
    state: "SP",
    quantity: 2,
    vehicle: { kind: "AUTOMÓVEL", make: "VW", model: "GOL", note: "Sem estepe" },
  });
  assert.equal(parsed.plate, normalizePlateKeyForTest("abc-1d23"));
  assert.equal(parsed.legalBasis, "Art. 269 CTB");
  assert.equal(parsed.address, "Rua do Pátio, 100");
  assert.equal(parsed.latitude, -23.5505199);
  assert.equal(parsed.longitude, -46.6333094);
  assert.equal(parsed.towType, "PLATAFORMA");
  assert.equal(parsed.occurrenceType, "ACIDENTE");
  assert.equal(parsed.city, "São Paulo");
  assert.equal(parsed.state, "SP");
  assert.equal(parsed.vehicleQuantity, 2);
  assert.deepEqual(parsed.vehicleDetail, { kind: "AUTOMÓVEL", make: "VW", model: "GOL", note: "Sem estepe" });
  assert.ok(parsed.locationNote?.includes("Rua do Pátio"), "location_note mantém o texto colapsado (retrocompat)");
});

test("A-5 endereço estruturado prevalece sobre freeText sem descartar a nota livre", () => {
  const parsed = parseRemovalRequest({
    plate: "ABC1D23",
    location: { address: "Rua Estruturada, 10", lat: -23.5505199, lng: -46.6333094 },
    freeText: "Referência livre ao lado do terminal",
  });

  assert.equal(parsed.address, "Rua Estruturada, 10", "freeText não sobrescreve location.address");
  assert.ok(parsed.locationNote?.includes("Rua Estruturada, 10"));
  assert.ok(parsed.locationNote?.includes("Referência livre ao lado do terminal"));
});

function normalizePlateKeyForTest(plate: string): string {
  // espelha normalizePlateKey para a asserção local (o validador é a fonte real).
  return plate.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// decisoes-dono.md:3034 — só o próprio órgão lê que o pedido dele se somou ao anterior.
// ── T-04 — resposta genérica nos 3 desfechos ─────────────────────────────────────────────────────────────
test("T-04 resposta genérica: com e sem serviço devolvem o MESMO corpo; o repetido do próprio órgão diz que juntou", async () => {
  const originada = buildHarness(randomUUID());
  const enfileirada = buildHarness(null);
  const duplicada = buildHarness(randomUUID());

  const originadaCred = await seedCredential(originada.credentials);
  const enfileiradaCred = await seedCredential(enfileirada.credentials);
  const duplicadaCred = await seedCredential(duplicada.credentials);

  const results: Array<{ status: number; text: string }> = [];
  await withApp(originada.service, async (baseUrl) => {
    results.push(await postRemoval(baseUrl, await makeSession(originadaCred), { plate: "AAA1A11" }));
  });
  await withApp(enfileirada.service, async (baseUrl) => {
    results.push(await postRemoval(baseUrl, await makeSession(enfileiradaCred), { plate: "BBB2B22" }));
  });
  await withApp(duplicada.service, async (baseUrl) => {
    const token = await makeSession(duplicadaCred);
    results.push(await postRemoval(baseUrl, token, { plate: "CCC3C33" }));
    results.push(await postRemoval(baseUrl, token, { plate: "CCC3C33" })); // duplicada (anti-spam)
  });

  assert.equal(duplicada.removals.readForTests().length, 1, "duplicata não cria 2ª linha");
  for (const [index, result] of results.entries()) {
    assert.equal(result.status, 200, `desfecho ${index} → 200`);
    // A referência das fotos é sorteada em todo desfecho: o mesmo formato sempre, e por isso não conta nada a ninguém.
    const { photoTargetRef, ...data } = (JSON.parse(result.text) as { data: Record<string, unknown> }).data;
    assert.match(String(photoTargetRef), /^[0-9a-f-]{36}$/, `desfecho ${index} → referência opaca`);
    assert.equal(JSON.stringify({ data }), JSON.stringify({ data: { received: true, joined: index === 3 } }), `desfecho ${index} → corpo idêntico, sem oráculo`);
  }
});

// ── T-06 — requestedAt hostil é ignorado (instante é do servidor) ──────────────────────────────────────
test("T-06 requestedAt do corpo é IGNORADO: a solicitação grava o instante do servidor", async () => {
  const h = buildHarness(randomUUID());
  const credId = await seedCredential(h.credentials);
  const before = Date.now();
  const result = await h.service.requestRemoval({
    authorization: `Bearer ${await makeSession(credId)}`,
    body: { plate: "DDD4D44", requestedAt: "2000-01-01T00:00:00.000Z" } as never,
    ip: "203.0.113.10",
  });
  assert.equal(result.kind, "ok");
  const rows = h.removals.readForTests();
  assert.equal(rows.length, 1);
  const recorded = rows[0].requestedAt.getTime();
  assert.notEqual(rows[0].requestedAt.toISOString(), "2000-01-01T00:00:00.000Z", "o valor do corpo NÃO vira a coluna");
  assert.ok(recorded >= before - 1000 && recorded <= Date.now() + 1000, "instante próximo do relógio do servidor");
});
