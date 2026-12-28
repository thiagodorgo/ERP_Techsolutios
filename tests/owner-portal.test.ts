import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createPortalApp } from "../src/portal-app.js";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/index.js";
import { OwnerPortalService } from "../src/modules/owner-portal/owner-portal.service.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  hasLeadingZeroNibbles,
  issueChallenge,
  powDigest,
  solveChallenge,
  verifySolution,
  type AntiAbuseConfig,
} from "../src/modules/portal-shared/index.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import {
  createMemoryChargeService,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import {
  createMemoryYardService,
  resetYardRuntimeForTests,
} from "../src/modules/yard/yard.service.js";
import { criarPatioComFilial } from "./helpers/yard-branch-seed.js";
import {
  createMemoryJurisdictionService,
  resetJurisdictionRuntimeForTests,
} from "../src/modules/jurisdiction/jurisdiction.service.js";
import { InMemoryPortalReleaseRequestRepository } from "../src/modules/owner-portal/index.js";
import type { ImpoundActorContext, ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { InMemoryPartyRepository } from "../src/modules/parties/party.repository.js";
import { InMemoryProcessPartyRoleRepository } from "../src/modules/parties/process-party.repository.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

const TENANT = randomUUID();
const parties = new InMemoryPartyRepository();
const ownerRoles = new InMemoryProcessPartyRoleRepository();
const VEHICLE_RENAVAM = "98765432109";
const LOG_SECRET = "test-portal-log-secret";
const SESSION_SECRET = "test-portal-session-secret";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const INTERNAL_SESSION_FIELDS = ["credential_id", "credentialid", "process_id", "processid", "tenant_id", "tenantid", "hash", "failed_login_count", "locked_until"];

function assertOpaqueSession(value: unknown): asserts value is string {
  assert.ok(typeof value === "string", "a sessão pública deve ser uma string opaca");
  const segments = value.split(".");
  assert.equal(segments.length, 5, "a sessão deve usar serialização JWE compacta");
  const decodedJsonSegments = segments.flatMap((segment) => {
    try {
      return [JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as unknown];
    } catch {
      return [];
    }
  });
  const decodedJsonText = JSON.stringify(decodedJsonSegments).toLowerCase();
  for (const field of INTERNAL_SESSION_FIELDS) {
    assert.equal(decodedJsonText.includes(field), false, `a sessão não pode decodificar ${field} como JSON público`);
  }
}

function wrongSolutionFor(salt: string, difficulty: number): string {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const candidate = `wrong-${attempt}`;
    if (!hasLeadingZeroNibbles(powDigest(salt, candidate), difficulty)) {
      assert.equal(hasLeadingZeroNibbles(powDigest(salt, candidate), difficulty), false);
      return candidate;
    }
  }
  assert.fail("não foi possível construir uma solução comprovadamente errada em 10.000 tentativas");
}

function actor(tenantId = TENANT): ImpoundActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create"],
  };
}

const BASE_ANTI_ABUSE: AntiAbuseConfig = {
  ipBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  plateBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  baseDifficulty: 2, // 2 nibbles — solve instantâneo em teste
  maxDifficulty: 5,
  failuresPerStep: 1,
  failureWindowMs: 60_000,
};

type Harness = {
  readonly accessLog: InMemoryPortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly service: OwnerPortalService;
  readonly challengeStore: InMemoryChallengeStore;
};

function buildHarness(overrides: { antiAbuse?: Partial<AntiAbuseConfig>; minLatencyMs?: number; tenantId?: string } = {}): Harness {
  parties.reset();
  ownerRoles.reset();
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetYardRuntimeForTests();
  resetJurisdictionRuntimeForTests();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const antiAbuse = new AntiAbuse({ ...BASE_ANTI_ABUSE, ...overrides.antiAbuse });
  const challengeStore = new InMemoryChallengeStore();
  const service = new OwnerPortalService({
    tenantId: overrides.tenantId ?? TENANT,
    impound: createMemoryImpoundService(),
    parties,
    ownerRoles,
    charge: createMemoryChargeService(),
    yard: createMemoryYardService(),
    jurisdiction: createMemoryJurisdictionService(),
    releaseRequests: new InMemoryPortalReleaseRequestRepository(),
    accessLog,
    antiAbuse,
    challengeStore,
    logSecret: LOG_SECRET,
    sessionSecret: SESSION_SECRET,
    minLatencyMs: overrides.minLatencyMs ?? 15,
    challengeTtlMs: 120_000,
  });
  return { accessLog, antiAbuse, service, challengeStore };
}

async function seedProcess(input: { plate: string; ownerDocument?: string; yardId?: string; originAuthority?: string }): Promise<ImpoundProcess> {
  const impound = createMemoryImpoundService();
  const process = await impound.create(actor(), withVehicleType(actor(), {
    profile_id: randomUUID(),
    origin_authority: input.originAuthority ?? "Órgão Autuante XPTO",
    vehicle_plate: input.plate,
    vehicle_renavam: VEHICLE_RENAVAM,
    // B-LEG-M12-12 — mínimo da entrada manual (RN-PP-016) exigido pelo servidor.
    vehicle_brand: "VW",
    vehicle_model: "Gol",
    vehicle_color: "Prata", owner_name: "Proprietario Teste",
    removal_document_number: "REM-2026-0001",
    yard_id: input.yardId ?? randomUUID(),
  }));
  const party = await parties.create({
    tenantId: TENANT,
    kind: "PERSON",
    displayName: "Pessoa Teste",
    documentType: input.ownerDocument ? "CPF" : "NONE",
    documentKey: input.ownerDocument,
    identityConfidence: input.ownerDocument ? "CONFIRMED" : "PROVISIONAL",
    isActive: true,
    documents: [],
    contacts: [],
    kinds: [],
  });
  await ownerRoles.create({
    tenantId: TENANT,
    processId: process.id,
    partyId: party.id,
    role: "OWNER",
    source: "manual",
    snapshot: {
      displayName: party.displayName,
      documentType: party.documentType,
      documentKey: party.documentKey,
      documents: [],
      contacts: [],
      recordedAt: new Date().toISOString(),
    },
  });
  return process;
}

async function seedYard(name: string, address: string): Promise<string> {
  const yardService = createMemoryYardService();
  const yard = await criarPatioComFilial(yardService, actor(), { name, address });
  return yard.id;
}

// ── harness HTTP (createPortalApp com router injetado) ─────────────────────────────────────────────────────────
async function withApp(service: OwnerPortalService, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const router = createOwnerPortalRouter(() => Promise.resolve(service));
  const app = createPortalApp({ ownerRouter: router });
  const server = app.listen(0);
  try {
    await run(await getBaseUrl(server));
  } finally {
    await closeServer(server);
  }
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}
function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

async function postRaw(baseUrl: string, path: string, body: unknown): Promise<{ status: number; text: string }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

// Um fluxo completo: /challenge → resolve o PoW → /lookup.
async function lookupFlow(baseUrl: string, input: { plate: string; ownerDocument: string }): Promise<{ status: number; text: string }> {
  const ch = await postRaw(baseUrl, "/portal/v1/owner/challenge", {});
  const challenge = JSON.parse(ch.text).data as { challengeId: string; salt: string; difficulty: number };
  const solution = solveChallenge(challenge.salt, challenge.difficulty);
  return postRaw(baseUrl, "/portal/v1/owner/lookup", {
    plate: input.plate,
    ownerDocument: input.ownerDocument,
    challengeId: challenge.challengeId,
    solution,
  });
}

// ── (1) ANTI-ENUMERAÇÃO: placa-existe+documento do proprietário-errado ≡ placa-inexistente (byte-idêntico) ────────────────────────
test("enumeração: placa existente + documento do proprietário errado devolve resposta BYTE-IDÊNTICA a placa inexistente", async () => {
  const { service } = buildHarness();
  await seedProcess({ plate: "ABC1D23", ownerDocument: "12345678901" });
  await withApp(service, async (baseUrl) => {
    const mismatch = await lookupFlow(baseUrl, { plate: "ABC1D23", ownerDocument: "00000000000" }); // existe, documento do proprietário errado
    const absent = await lookupFlow(baseUrl, { plate: "ZZZ9Z99", ownerDocument: "00000000000" }); // não existe
    assert.equal(mismatch.status, 200);
    assert.equal(absent.status, 200);
    assert.equal(mismatch.text, absent.text, "os dois desfechos negativos devem ser byte-idênticos");
    assert.equal(mismatch.text, JSON.stringify({ data: { found: false, process: null, session: null } }));
  });
});

// ── (2) TIMING: o piso constante normaliza a latência (negativa e FOUND ≥ piso) ─────────────────────────────────
test("timing: lookup FOUND e NOT_FOUND respeitam o piso mínimo de latência (normaliza o oráculo de timing)", async () => {
  const floor = 160;
  const { service } = buildHarness({ minLatencyMs: floor });
  await seedProcess({ plate: "TIM1I11", ownerDocument: "22222222222" });
  await withApp(service, async (baseUrl) => {
    const t0 = Date.now();
    const found = await lookupFlow(baseUrl, { plate: "TIM1I11", ownerDocument: "22222222222" });
    const foundMs = Date.now() - t0;
    const t1 = Date.now();
    const miss = await lookupFlow(baseUrl, { plate: "NOP0Q00", ownerDocument: "22222222222" });
    const missMs = Date.now() - t1;
    assert.equal(JSON.parse(found.text).data.found, true);
    assert.equal(JSON.parse(miss.text).data.found, false);
    assert.ok(foundMs >= floor - 25, `FOUND deve respeitar o piso (~${floor}ms), levou ${foundMs}ms`);
    assert.ok(missMs >= floor - 25, `NOT_FOUND deve respeitar o piso (~${floor}ms), levou ${missMs}ms`);
  });
});

// ── (3) RATE-LIMIT por IP → 429 genérico ────────────────────────────────────────────────────────────────────────
test("rate-limit por IP: estourar o balde do IP → 429 genérico + RATE_LIMITED no log", async () => {
  const { service, accessLog } = buildHarness({
    antiAbuse: { ipBucket: { capacity: 2, refillTokens: 2, refillIntervalMs: 3_600_000 } },
  });
  await withApp(service, async (baseUrl) => {
    const r1 = await lookupFlow(baseUrl, { plate: "AAA1A11", ownerDocument: "1" });
    const r2 = await lookupFlow(baseUrl, { plate: "BBB2B22", ownerDocument: "2" });
    const r3 = await lookupFlow(baseUrl, { plate: "CCC3C33", ownerDocument: "3" });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429, "o 3º pedido do mesmo IP estoura o balde");
    assert.equal(JSON.parse(r3.text).error.code, "RATE_LIMITED");
    assert.ok(accessLog.readForTests().some((row) => row.outcome === "RATE_LIMITED"));
  });
});

// ── (3b) RATE-LIMIT por PLACA → 429 genérico ────────────────────────────────────────────────────────────────────
test("rate-limit por PLACA: repetir a MESMA placa → 429 (o brute-force de documento do proprietário numa placa é barrado)", async () => {
  const { service } = buildHarness({
    antiAbuse: {
      ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 3_600_000 },
      plateBucket: { capacity: 2, refillTokens: 2, refillIntervalMs: 3_600_000 },
    },
  });
  await withApp(service, async (baseUrl) => {
    // MESMA placa, documento do proprietário variando (o atacante tentando adivinhar o 2º fator) — a chave de placa é a mesma.
    const r1 = await lookupFlow(baseUrl, { plate: "DDD4D44", ownerDocument: "1" });
    const r2 = await lookupFlow(baseUrl, { plate: "DDD-4D44", ownerDocument: "2" }); // hífen → mesma chave normalizada
    const r3 = await lookupFlow(baseUrl, { plate: "ddd4d44", ownerDocument: "3" }); // caixa → mesma chave
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429, "3 palpites na mesma placa estouram o balde por-placa");
    assert.equal(JSON.parse(r3.text).error.code, "RATE_LIMITED");
  });
});

// ── (4) PoW inválida/expirada/reusada → falha; dificuldade progressiva ──────────────────────────────────────────
test("PoW: solução errada → wrong_solution; expirada → expired; reusada → reused (uso único)", () => {
  const store = new InMemoryChallengeStore();

  const expiring = issueChallenge(store, 2, 1_000, 0);
  assert.equal(verifySolution(store, { challengeId: expiring.challengeId, solution: "0" }, 2_000).ok, false);
  assert.equal(
    verifySolution(store, { challengeId: issueChallenge(store, 2, 1_000, 0).challengeId, solution: "0" }, 2_000).reason,
    "expired",
  );

  for (let attempt = 0; attempt < 5_000; attempt += 1) {
    const challenge = issueChallenge(store, 2, 100_000, 0);
    const solution = wrongSolutionFor(challenge.salt, challenge.difficulty);
    const wrong = verifySolution(store, { challengeId: challenge.challengeId, solution }, 1);
    assert.equal(wrong.ok, false);
    assert.equal(wrong.reason, "wrong_solution");
  }

  const c = issueChallenge(store, 2, 100_000, 0);
  const wrongSolution = wrongSolutionFor(c.salt, c.difficulty);
  const wrong = verifySolution(store, { challengeId: c.challengeId, solution: wrongSolution }, 1);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.reason, "wrong_solution");
  // uso único: mesmo com a solução CORRETA agora, o desafio já foi consumido.
  const correct = solveChallenge(c.salt, c.difficulty);
  assert.equal(verifySolution(store, { challengeId: c.challengeId, solution: correct }, 2).reason, "reused");

  // desconhecido/forjado → unknown.
  assert.equal(verifySolution(store, { challengeId: "forged", solution: "0" }, 1).reason, "unknown");
});

test("PoW: o literal antigo é rejeitado pelo canário de sal fixo", () => {
  const store = new InMemoryChallengeStore();
  const salt = "pow-canary-268";
  const difficulty = 2;
  assert.equal(hasLeadingZeroNibbles(powDigest(salt, "definitely-not-a-solution"), difficulty), true);
  store.put("fixed-salt-canary", { salt, difficulty, expiresAtMs: 100_000, consumed: false });

  const result = verifySolution(store, { challengeId: "fixed-salt-canary", solution: wrongSolutionFor(salt, difficulty) }, 1);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "wrong_solution");
});

test("PoW no lookup: challengeId forjado → 400 CHALLENGE_FAILED + log + dificuldade do IP SOBE", async () => {
  const { service, accessLog } = buildHarness({ antiAbuse: { baseDifficulty: 2, failuresPerStep: 1 } });
  await withApp(service, async (baseUrl) => {
    const before = JSON.parse((await postRaw(baseUrl, "/portal/v1/owner/challenge", {})).text).data.difficulty as number;
    const failed = await postRaw(baseUrl, "/portal/v1/owner/lookup", {
      plate: "EEE5E55",
      ownerDocument: "9",
      challengeId: "forged-challenge-id",
      solution: "0",
    });
    assert.equal(failed.status, 400);
    assert.equal(JSON.parse(failed.text).error.code, "CHALLENGE_FAILED");
    const after = JSON.parse((await postRaw(baseUrl, "/portal/v1/owner/challenge", {})).text).data.difficulty as number;
    assert.ok(after > before, `a dificuldade deve subir após falha (${before} → ${after})`);
    assert.ok(accessLog.readForTests().some((row) => row.outcome === "CHALLENGE_FAILED"));
  });
});

test("PoW reusado no lookup: mesmo challengeId+solução 2× → 2ª vez 400 CHALLENGE_FAILED", async () => {
  const { service } = buildHarness();
  await seedProcess({ plate: "FFF6F66", ownerDocument: "33333333333" });
  await withApp(service, async (baseUrl) => {
    const ch = JSON.parse((await postRaw(baseUrl, "/portal/v1/owner/challenge", {})).text).data as {
      challengeId: string;
      salt: string;
      difficulty: number;
    };
    const solution = solveChallenge(ch.salt, ch.difficulty);
    const body = { plate: "FFF6F66", ownerDocument: "33333333333", challengeId: ch.challengeId, solution };
    const first = await postRaw(baseUrl, "/portal/v1/owner/lookup", body);
    const second = await postRaw(baseUrl, "/portal/v1/owner/lookup", body);
    assert.equal(JSON.parse(first.text).data.found, true);
    assert.equal(second.status, 400);
    assert.equal(JSON.parse(second.text).error.code, "CHALLENGE_FAILED");
  });
});

// ── (5) §2.8 — a resposta do lookup NÃO contém tenant_id/origem/storage_key/UUID; allowlist de campos ────────────
test("§2.8: resposta FOUND minimizada — allowlist de 7 campos, SEM UUID/origem/documento do proprietário/tenant_id", async () => {
  const { service } = buildHarness();
  const yardId = await seedYard("Pátio Municipal Central", "Av. das Custódias, 1000 - Centro");
  await seedProcess({ plate: "GGG7G77", ownerDocument: "44444444444", yardId, originAuthority: "Delegacia-Fantasma-SECRETA" });
  await withApp(service, async (baseUrl) => {
    const res = await lookupFlow(baseUrl, { plate: "GGG7G77", ownerDocument: "44444444444" });
    assert.equal(res.status, 200);
    const parsed = JSON.parse(res.text) as { data: { found: boolean; process: Record<string, unknown>; session: string } };
    assert.equal(parsed.data.found, true);
    // allowlist EXATA dos campos do process minimizado.
    assert.deepEqual(
      Object.keys(parsed.data.process).sort(),
      ["enteredAt", "ownerNameMasked", "statusLabel", "status", "totalDueLabel", "yardPublicAddress", "yardPublicName"].sort(),
    );
    assert.equal(parsed.data.process.yardPublicName, "Pátio Municipal Central");
    const { session, ...publicData } = parsed.data;
    assertOpaqueSession(session);
    const publicText = JSON.stringify({ data: publicData });
    // A sessão JWE é aleatória e foi provada opaca acima; o restante do corpo não pode conter UUID interno.
    assert.equal(UUID_RE.test(publicText), false, "a resposta pública fora da sessão não pode conter UUID");
    assert.equal(parsed.data.process.ownerNameMasked, "P. T.");
    assert.equal(res.text.includes(VEHICLE_RENAVAM), false);
    // Origem, documento do proprietário e tenant_id ficam fora da resposta.
    assert.equal(res.text.includes("Delegacia-Fantasma-SECRETA"), false);
    assert.equal(res.text.includes("44444444444"), false);
    assert.equal(publicText.toLowerCase().includes("tenant"), false);
    assert.equal(res.text.includes(TENANT), false);
  });
});

test("T-13: lookup e dossie publicos rotulam TRANSFERRED_OUT sem expor o ato privado", async () => {
  const { service } = buildHarness();
  const privateRef = "DESTINO-PRIVADO-NAO-PODE-VAZAR";
  const privateReason = "Motivo privado da transferencia";
  const process = await seedProcess({ plate: "TRF1A23", ownerDocument: "12345678901" });
  getMemoryImpoundRepositoryForTests().seedProcessForTests({ ...process, status: "TRANSFERRED_OUT" });

  await withApp(service, async (baseUrl) => {
    const lookup = await lookupFlow(baseUrl, { plate: "TRF1A23", ownerDocument: "12345678901" });
    assert.equal(lookup.status, 200, lookup.text);
    const found = JSON.parse(lookup.text) as {
      data: { found: boolean; process: Record<string, unknown>; session: string };
    };
    assert.equal(found.data.found, true);
    assert.equal(found.data.process.status, "TRANSFERRED_OUT");
    assert.equal(found.data.process.statusLabel, "Transferido");
    assert.deepEqual(
      Object.keys(found.data.process).sort(),
      ["enteredAt", "ownerNameMasked", "statusLabel", "status", "totalDueLabel", "yardPublicAddress", "yardPublicName"].sort(),
    );

    const dossierResponse = await fetch(`${baseUrl}/portal/v1/owner/dossier`, {
      headers: { authorization: `Bearer ${found.data.session}` },
    });
    const dossierText = await dossierResponse.text();
    assert.equal(dossierResponse.status, 200, dossierText);
    const dossier = JSON.parse(dossierText) as { data: Record<string, unknown> };
    assert.equal(dossier.data.status, "TRANSFERRED_OUT");
    assert.equal(dossier.data.statusLabel, "Transferido");

    const publicText = JSON.stringify({ lookup: found.data.process, dossier: dossier.data });
    assert.equal(UUID_RE.test(publicText), false, "lookup/dossie nao podem expor UUID interno");
    assert.equal(publicText.includes(TENANT), false);
    assert.equal(publicText.includes(privateRef), false);
    assert.equal(publicText.includes(privateReason), false);
    assert.equal(publicText.toLowerCase().includes("tenant_id"), false);
    assert.equal(publicText.toLowerCase().includes("destination_ref"), false);
    assert.equal(publicText.toLowerCase().includes("reason"), false);
  });
});

// B-LEG-M01-01b (T-13/T-16) — o portal público rotula RELEASED_BY_COURT ("Ordem judicial") sem expor o ato
// judicial privado (número da ordem, vara, oficial, referência, saldo). Mesma allowlist byte a byte do 01a.
test("T-13: lookup e dossie publicos rotulam RELEASED_BY_COURT sem expor o ato judicial privado", async () => {
  const { service } = buildHarness();
  const privateCourt = "0009999-88.2026.8.26.0100";
  const privateOfficer = "Oficial Sigiloso de Justica";
  const privateOrder = "Oficio Sigiloso 999/2026";
  const process = await seedProcess({ plate: "JUD1A23", ownerDocument: "22345678901" });
  getMemoryImpoundRepositoryForTests().seedProcessForTests({ ...process, status: "RELEASED_BY_COURT" });

  await withApp(service, async (baseUrl) => {
    const lookup = await lookupFlow(baseUrl, { plate: "JUD1A23", ownerDocument: "22345678901" });
    assert.equal(lookup.status, 200, lookup.text);
    const found = JSON.parse(lookup.text) as {
      data: { found: boolean; process: Record<string, unknown>; session: string };
    };
    assert.equal(found.data.found, true);
    assert.equal(found.data.process.status, "RELEASED_BY_COURT");
    assert.equal(found.data.process.statusLabel, "Ordem judicial");
    assert.deepEqual(
      Object.keys(found.data.process).sort(),
      ["enteredAt", "ownerNameMasked", "statusLabel", "status", "totalDueLabel", "yardPublicAddress", "yardPublicName"].sort(),
    );

    const dossierResponse = await fetch(`${baseUrl}/portal/v1/owner/dossier`, {
      headers: { authorization: `Bearer ${found.data.session}` },
    });
    const dossierText = await dossierResponse.text();
    assert.equal(dossierResponse.status, 200, dossierText);
    const dossier = JSON.parse(dossierText) as { data: Record<string, unknown> };
    assert.equal(dossier.data.status, "RELEASED_BY_COURT");
    assert.equal(dossier.data.statusLabel, "Ordem judicial");

    const publicText = JSON.stringify({ lookup: found.data.process, dossier: dossier.data });
    assert.equal(UUID_RE.test(publicText), false, "lookup/dossie nao podem expor UUID interno");
    assert.equal(publicText.includes(TENANT), false);
    assert.equal(publicText.includes(privateCourt), false);
    assert.equal(publicText.includes(privateOfficer), false);
    assert.equal(publicText.includes(privateOrder), false);
    assert.equal(publicText.toLowerCase().includes("tenant_id"), false);
    assert.equal(publicText.toLowerCase().includes("court_case_number"), false);
    assert.equal(publicText.toLowerCase().includes("officer_name"), false);
    assert.equal(publicText.toLowerCase().includes("order_reference"), false);
  });
});

// ── (6) PortalAccessLog — 1 linha/tentativa, sem placa/documento do proprietário/IP crus (só fingerprint/hash) ────────────────────
test("PortalAccessLog: 1 linha por tentativa; NUNCA placa/documento do proprietário/IP crus (só HMAC fingerprint/ip_hash)", async () => {
  const { service, accessLog } = buildHarness();
  await seedProcess({ plate: "HHH8H88", ownerDocument: "55555555555" });
  await withApp(service, async (baseUrl) => {
    await lookupFlow(baseUrl, { plate: "HHH8H88", ownerDocument: "55555555555" }); // 1 CHALLENGE_ISSUED + 1 LOOKUP(FOUND)
    await lookupFlow(baseUrl, { plate: "HHH8H88", ownerDocument: "00000000000" }); // 1 CHALLENGE_ISSUED + 1 LOOKUP(FACTOR_MISMATCH)
  });
  const rows = accessLog.readForTests();
  assert.equal(rows.length, 4, "2 fluxos = 2 challenge + 2 lookup = 4 linhas");
  const outcomes = rows.map((r) => r.outcome).sort();
  assert.deepEqual(outcomes, ["FACTOR_MISMATCH", "FOUND", "ISSUED", "ISSUED"]);
  const blob = JSON.stringify(rows);
  assert.equal(blob.includes(VEHICLE_RENAVAM), false, "Renavam cru não pode aparecer no log");
  assert.equal(blob.includes("HHH8H88"), false, "placa crua não pode aparecer no log");
  assert.equal(blob.includes("55555555555"), false, "documento do proprietário cru não pode aparecer no log");
  assert.equal(blob.includes("127.0.0.1"), false, "IP cru não pode aparecer no log");
  // toda linha tem ip_hash (HMAC hex 64); os LOOKUP têm query_fingerprint HMAC hex 64.
  for (const row of rows) {
    assert.match(row.ipHash, /^[0-9a-f]{64}$/);
    if (row.action === "LOOKUP") assert.match(row.queryFingerprint ?? "", /^[0-9a-f]{64}$/);
  }
  // process_id só na linha FOUND (I9).
  assert.equal(rows.filter((r) => r.processId).length, 1);
  assert.equal(rows.find((r) => r.processId)?.outcome, "FOUND");
});

test("cadastro do proprietário sem documento não autentica", async () => {
  const { service } = buildHarness();
  await seedProcess({ plate: "PWN1E11" });
  await withApp(service, async (baseUrl) => {
    const res = await lookupFlow(baseUrl, { plate: "PWN1E11", ownerDocument: "52998224725" });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text), { data: { found: false, process: null, session: null } });
  });
});

test("consulta com documento ausente rejeita formato e não emite sessão", async () => {
  const { service } = buildHarness();
  await seedProcess({ plate: "PWN1E11" });
  await withApp(service, async (baseUrl) => {
    const res = await postRaw(baseUrl, "/portal/v1/owner/lookup", {
      plate: "PWN1E11",
      ownerDocument: "N/A",
      challengeId: "any-non-empty-id",
      solution: "0",
    });
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.text).error.code, "BAD_REQUEST");
    assert.equal(res.text.includes("session"), false);
  });
});

// ── (8) HIGH-1 — /challenge com rate-limit por IP (contenção de flood/exaustão) ──────────────────────────────────
test("HIGH-1: flood de /challenge do mesmo IP → 429 após o teto; log limitado ao teto (não cresce sem limite)", async () => {
  const { service, accessLog } = buildHarness({
    antiAbuse: { challengeBucket: { capacity: 3, refillTokens: 3, refillIntervalMs: 3_600_000 } },
  });
  await withApp(service, async (baseUrl) => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      statuses.push((await postRaw(baseUrl, "/portal/v1/owner/challenge", {})).status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429, 429], "o 4º /challenge do mesmo IP estoura o balde");
    // O rate-limit também bounda a ESCRITA no log: só os desafios EMITIDOS (dentro do teto) geram linha.
    const issued = accessLog.readForTests().filter((r) => r.action === "CHALLENGE_ISSUED");
    assert.equal(issued.length, 3, "os /challenge barrados por rate-limit NÃO gravam PortalAccessLog");
  });
});

// ── (9) HIGH-1 — InMemoryChallengeStore com cap + eviction (o Map não cresce indefinidamente) ────────────────────
test("HIGH-1: InMemoryChallengeStore aplica cap FIFO + sweep de expirados (store não cresce indefinidamente)", () => {
  // (a) cap FIFO: 50 desafios VIVOS num store de teto 5 → o tamanho nunca ultrapassa 5.
  const capped = new InMemoryChallengeStore(5);
  for (let i = 0; i < 50; i += 1) issueChallenge(capped, 2, 120_000, Date.now());
  assert.ok(capped.size() <= 5, `cap FIFO deve segurar o tamanho (<=5), tem ${capped.size()}`);

  // (b) sweep de expirados: um store cheio de desafios EXPIRADOS abre espaço no próximo put (não estoura o teto).
  const sweeping = new InMemoryChallengeStore(3);
  issueChallenge(sweeping, 2, 1, 0); // expiresAtMs = 1
  issueChallenge(sweeping, 2, 1, 0);
  issueChallenge(sweeping, 2, 1, 0);
  issueChallenge(sweeping, 2, 120_000, Date.now()); // dispara evict → varre os 3 expirados
  assert.ok(sweeping.size() <= 3, `store deve respeitar o teto após sweep, tem ${sweeping.size()}`);
  assert.ok(sweeping.size() >= 1, "o desafio novo (vivo) permanece");
});
