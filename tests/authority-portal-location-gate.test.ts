import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

// B-GRAVE-LOC-GATE-AUTORIDADE — porta do "aviso de localização" no authority-portal (login + consulta + aceite +
// censo 403 + superfícies separadas). Bateria VERDE sobre a suíte VERMELHA: T-LG-01..07 (instância real da pilha).
// O tenant é "" (default dev do portal) e o serviço de login usa o repositório COMPARTILHADO da runtime — porque o
// gate (login-service) e as rotas de negócio (queue default factory) DEVEM enxergar a MESMA credencial.

const TENANT = "";
const LOG_SECRET = "test-locgate-log-secret";
const AUTHORITY_SECRET = "test-locgate-authority-session-secret";

// ESM: os assigns de ambiente PRECEDEM os imports do app (o `env` é snapshot de importação; tsx executa em ordem).
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.PORTAL_TENANT_ID = TENANT;
process.env.PORTAL_LOG_SECRET = LOG_SECRET;
process.env.PORTAL_AUTHORITY_SESSION_SECRET = AUTHORITY_SECRET;
process.env.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET = "authority-mobile-location-gate-secret";

import { createPortalApp } from "../src/portal-app.js";
import { AuthorityPortalService } from "../src/modules/authority/authority-portal.service.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import {
  getMemoryAuthorityCredentialRepository,
  type InMemoryAuthorityCredentialRepository,
} from "../src/modules/authority/authority-credential.repository.js";
import {
  AUTHORITY_LOCATION_NOTICE_TEXT,
  AUTHORITY_LOCATION_NOTICE_VERSION,
} from "../src/modules/authority/authority-location-notice.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  normalizeUsername,
  signAuthoritySession,
  solveChallenge,
  type AntiAbuseConfig,
} from "../src/modules/portal-shared/index.js";
import { hashPassword, type ScryptParams } from "../src/modules/authority/authority-password.js";
import { resetAuthorityPortalRuntimeForTests } from "../src/modules/authority/authority-portal.runtime.js";
import {
  AuthorityPortalQueueService,
  getMemoryAuthorityPortalQueueRepositoryForTests,
  resetAuthorityPortalQueueRuntimeForTests,
} from "../src/modules/authority/authority-portal-queue.service.js";
import { getMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import type { AuthorityCredentialStatus } from "../src/modules/authority/authority-credential.types.js";
import type { AppendPortalAccessLogInput } from "../src/modules/portal-shared/portal-access-log.types.js";

const FAST_PARAMS: ScryptParams = { N: 2 ** 10, r: 8, p: 1, keylen: 32 };

// Buckets largos: o censo (16 + régua) fica MUITO abaixo do limite — nenhum 429 interfere nas asserções.
const BASE_ANTI_ABUSE: AntiAbuseConfig = {
  ipBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  plateBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  loginBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  challengeBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  baseDifficulty: 2,
  maxDifficulty: 5,
  failuresPerStep: 1,
  failureWindowMs: 60_000,
};

type Harness = {
  readonly repo: InMemoryAuthorityCredentialRepository;
  readonly accessLog: InMemoryPortalAccessLogRepository;
  readonly service: AuthorityPortalService;
};

function buildHarness(): Harness {
  resetAuthorityPortalRuntimeForTests();
  resetAuthorityPortalQueueRuntimeForTests();
  const repo = getMemoryAuthorityCredentialRepository();
  repo.reset();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const antiAbuse = new AntiAbuse({ ...BASE_ANTI_ABUSE });
  const challengeStore = new InMemoryChallengeStore();
  const service = new AuthorityPortalService({
    tenantId: TENANT,
    credentials: repo,
    accessLog,
    antiAbuse,
    challengeStore,
    logSecret: LOG_SECRET,
    sessionSecret: AUTHORITY_SECRET,
    minLatencyMs: 0,
    challengeTtlMs: 120_000,
    lockThreshold: 3,
    lockDurationMs: 3_600_000,
    scryptParams: FAST_PARAMS,
  });
  return { repo, accessLog, service };
}

async function seedCredential(
  repo: InMemoryAuthorityCredentialRepository,
  input: { username: string; password: string; status?: AuthorityCredentialStatus; authorityName?: string },
): Promise<string> {
  const passwordHash = await hashPassword(input.password, FAST_PARAMS);
  const credential = await repo.create({
    tenantId: TENANT,
    authorityName: input.authorityName ?? "Órgão Municipal de Trânsito",
    username: normalizeUsername(input.username),
    passwordHash,
    createdBy: null,
  });
  if (input.status && input.status !== "ACTIVE") {
    await repo.updateStatus(TENANT, credential.id, input.status);
  }
  return credential.id;
}

// ── harness HTTP (createPortalApp com authorityRouter injetado) ──────────────────────────────────────────────
async function withApp(service: AuthorityPortalService, run: (baseUrl: string) => Promise<void>): Promise<void> {
  // O gate (login-service) e as rotas de negócio (aqui, o queue-service) DEVEM assinar/verificar com o MESMO
  // secret E a MESMA credencial. O default factory do queue lê env.PORTAL_AUTHORITY_SESSION_SECRET (snapshot de
  // importação que aqui NÃO é AUTHORITY_SECRET), então injetamos um queue-service explícito no repositório
  // COMPARTILHADO da runtime (mesmo padrão do tests/authority-portal-queue.test.ts).
  const queueService = new AuthorityPortalQueueService({
    tenantId: TENANT,
    credentials: getMemoryAuthorityCredentialRepository(),
    units: getMemoryAuthorityUnitRepository(),
    queue: getMemoryAuthorityPortalQueueRepositoryForTests(),
    accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse(BASE_ANTI_ABUSE),
    logSecret: LOG_SECRET,
    sessionSecret: AUTHORITY_SECRET,
    minLatencyMs: 0,
  });
  const router = createAuthorityPortalRouter(
    () => Promise.resolve(service),
    undefined,
    undefined,
    undefined,
    undefined,
    async () => queueService,
  );
  const app = createPortalApp({ authorityRouter: router });
  const server = app.listen(0, "127.0.0.1");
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

async function raw(
  baseUrl: string,
  path: string,
  method: "GET" | "POST",
  token?: string,
  body?: unknown,
): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

function getRaw(baseUrl: string, path: string, token?: string): Promise<{ status: number; text: string }> {
  return raw(baseUrl, path, "GET", token);
}

function postJson(
  baseUrl: string,
  path: string,
  body: unknown,
  token?: string,
): Promise<{ status: number; text: string }> {
  return raw(baseUrl, path, "POST", token, body);
}

// Fluxo completo do login: /challenge → resolve PoW → /login.
async function loginFlow(
  baseUrl: string,
  input: { username: string; password: string },
): Promise<{ status: number; text: string }> {
  const ch = await postJson(baseUrl, "/portal/v1/authority/challenge", {});
  const challenge = JSON.parse(ch.text).data as { challengeId: string; salt: string; difficulty: number };
  const solution = solveChallenge(challenge.salt, challenge.difficulty);
  return postJson(baseUrl, "/portal/v1/authority/login", {
    username: input.username,
    password: input.password,
    challengeId: challenge.challengeId,
    solution,
  });
}

// ── T-LG-01 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-LG-01: login responde allowlist {session, authorityName, locationNoticeRequired} — required=true p/ colunas ausentes", async () => {
  const { repo, service } = buildHarness();
  await seedCredential(repo, { username: "gate.login", password: "senha-ok-1234", authorityName: "Órgão do Gate" });
  await withApp(service, async (baseUrl) => {
    const res = await loginFlow(baseUrl, { username: "gate.login", password: "senha-ok-1234" });
    assert.equal(res.status, 200, res.text);
    const parsed = JSON.parse(res.text) as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(parsed.data).sort(), ["authorityName", "locationNoticeRequired", "session"].sort());
    assert.equal(parsed.data.authorityName, "Órgão do Gate");
    assert.equal(parsed.data.locationNoticeRequired, true);
    assert.equal(typeof parsed.data.session, "string");
    // sem credencial id/tenant/hash na resposta pública
    assert.equal(res.text.toLowerCase().includes("tenant"), false);
    assert.equal(res.text.toLowerCase().includes("hash"), false);
  });
});

// ── T-LG-02 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-LG-02: GET /location-notice por JWE → {version, notice, accepted:false, required:true} sem PII e ignora query", async () => {
  const { repo, service } = buildHarness();
  const id = await seedCredential(repo, { username: "consulta.notice", password: "senha-ok-1234" });
  await withApp(service, async (baseUrl) => {
    const token = await signAuthoritySession({ credentialId: id }, { secret: AUTHORITY_SECRET });
    const res = await getRaw(baseUrl, "/portal/v1/authority/location-notice", token);
    assert.equal(res.status, 200, res.text);
    const parsed = JSON.parse(res.text) as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(parsed.data).sort(), ["accepted", "locationNoticeRequired", "notice", "version"].sort());
    assert.equal(parsed.data.version, AUTHORITY_LOCATION_NOTICE_VERSION);
    assert.equal(parsed.data.notice, AUTHORITY_LOCATION_NOTICE_TEXT);
    assert.equal(parsed.data.accepted, false);
    assert.equal(parsed.data.locationNoticeRequired, true);
    // sem PII/internos — nem credentialId, nem tenant, nem hash
    const lower = res.text.toLowerCase();
    assert.equal(lower.includes(id.toLowerCase()), false, "credentialId não vaza");
    assert.equal(lower.includes("tenant"), false);
    assert.equal(lower.includes("hash"), false);
    // query/body NÃO alteram o estado: versão/org/credencial vindos de fora são ignorados
    const withQuery = await raw(
      baseUrl,
      "/portal/v1/authority/location-notice?version=2000-01-01.v0&organizacao=x&credencial=y",
      "GET",
      token,
    );
    assert.equal(withQuery.status, 200, withQuery.text);
    const q = JSON.parse(withQuery.text) as { data: Record<string, unknown> };
    assert.equal(q.data.version, AUTHORITY_LOCATION_NOTICE_VERSION);
    assert.equal(q.data.accepted, false);
  });
});

// ── T-LG-03 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-LG-03: aceite 204 · idempotente re-carimba · 1 ato/request · colunas carimbadas · log sem credentialId", async () => {
  const { repo, accessLog, service } = buildHarness();
  const id = await seedCredential(repo, { username: "aceite.notice", password: "senha-ok-1234" });
  await withApp(service, async (baseUrl) => {
    const token = await signAuthoritySession({ credentialId: id }, { secret: AUTHORITY_SECRET });
    const body = { version: AUTHORITY_LOCATION_NOTICE_VERSION };
    const r1 = await postJson(baseUrl, "/portal/v1/authority/location-notice/accept", body, token);
    assert.equal(r1.status, 204, r1.text);
    assert.equal(r1.text, "", "204 sem corpo");
    const r2 = await postJson(baseUrl, "/portal/v1/authority/location-notice/accept", body, token);
    assert.equal(r2.status, 204, r2.text);

    const accepts = accessLog.readForTests().filter((row) => row.action === "LOCATION_NOTICE_ACCEPTED");
    assert.equal(accepts.length, 2, "um ato por request aceito (idempotência re-carimba e re-loga)");
    for (const row of accepts) {
      assert.equal(row.portal, "AUTHORITY");
      assert.equal(row.outcome, "AUTHORIZED");
      assert.equal(row.processId, undefined);
      assert.match(row.queryFingerprint ?? "", /^[0-9a-f]{64}$/);
      assert.match(row.ipHash, /^[0-9a-f]{64}$/);
    }
    assert.equal(JSON.stringify(accepts).includes(id), false, "credentialId nunca no log");

    const after = await repo.findById(TENANT, id);
    assert.equal(after?.locationNoticeVersion, AUTHORITY_LOCATION_NOTICE_VERSION);
    assert.ok(after?.locationNoticeAcceptedAt instanceof Date);
    // o aviso se fecha para a sessão após o aceite
    const notice = await getRaw(baseUrl, "/portal/v1/authority/location-notice", token);
    const n = JSON.parse(notice.text) as { data: { accepted: boolean; locationNoticeRequired: boolean } };
    assert.equal(n.data.accepted, true);
    assert.equal(n.data.locationNoticeRequired, false);
  });
});

// ── T-LG-04 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-LG-04: rejeição não grava — versão errada 409 · corpo 400 · sem qualquer escrita", async () => {
  const { repo, accessLog, service } = buildHarness();
  const id = await seedCredential(repo, { username: "rejeicao.notice", password: "senha-ok-1234" });
  await withApp(service, async (baseUrl) => {
    const token = await signAuthoritySession({ credentialId: id }, { secret: AUTHORITY_SECRET });

    const wrong = await postJson(baseUrl, "/portal/v1/authority/location-notice/accept", { version: "2000-01-01.v0" }, token);
    assert.equal(wrong.status, 409, wrong.text);
    const wrongBody = JSON.parse(wrong.text) as { error: { code: string; message: string } };
    assert.equal(wrongBody.error.code, "LOCATION_NOTICE_VERSION_MISMATCH");
    assert.deepEqual(Object.keys(wrongBody.error).sort(), ["code", "message"].sort());
    assert.equal(typeof wrongBody.error.message, "string");
    assert.ok(wrongBody.error.message.length > 0);

    // corpo extra / tipo errado / ausente / versão vazia → 400 BAD_REQUEST
    for (const bad of [
      { version: AUTHORITY_LOCATION_NOTICE_VERSION, extra: 1 },
      { version: 123 },
      {},
      null,
      { version: "" },
    ]) {
      const r = await postJson(baseUrl, "/portal/v1/authority/location-notice/accept", bad, token);
      assert.equal(r.status, 400, JSON.stringify(bad));
      const b = JSON.parse(r.text) as { error: { code: string } };
      assert.equal(b.error.code, "BAD_REQUEST");
    }

    const after = await repo.findById(TENANT, id);
    assert.equal(after?.locationNoticeVersion, null);
    assert.equal(after?.locationNoticeAcceptedAt, null);
    assert.equal(accessLog.readForTests().filter((row) => row.action === "LOCATION_NOTICE_ACCEPTED").length, 0);
  });
});

// ── T-LG-05 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-LG-05: censo das 35 rotas de negócio = 403 sem aceite vigente · régua 401/401/401/pass", async () => {
  const { repo, service } = buildHarness();
  const id = await seedCredential(repo, { username: "censo.notice", password: "senha-ok-1234" });

  const router = createAuthorityPortalRouter(() => Promise.resolve(service));
  const excluded = new Set(["/challenge", "/login", "/access-link/redeem", "/location-notice", "/location-notice/accept"]);
  const business = (
    router as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }
  ).stack.flatMap((layer) => {
    if (!layer.route || excluded.has(layer.route.path)) return [];
    return Object.entries(layer.route.methods)
      .filter(([method, on]) => on && method !== "_all")
      .map(([method]) => ({ method: method.toUpperCase(), path: layer.route!.path }));
  });
  assert.equal(business.length, 35, "35 rotas de negócio reordenadas DEPOIS do gate");
  for (const path of [
    "/yards",
    "/reports/monthly-information",
    "/reports/monthly-information/export",
    "/reports/monthly-information/exports/:exportJobId",
  ]) {
    assert.ok(business.some((route) => route.method === "GET" && route.path === path), `GET ${path} no censo`);
  }
  assert.ok(business.some(({ method, path }) => method === "GET" && path === "/removals"));
  assert.ok(business.some(({ method, path }) => method === "POST" && path === "/removals/:callId/arrival-confirmation"));
  for (const path of ["/location/address", "/removals/:photoTargetRef/photos"]) {
    assert.ok(business.some((route) => route.method === "POST" && route.path === path), `POST ${path} no censo`);
  }

  await withApp(service, async (baseUrl) => {
    const token = await signAuthoritySession({ credentialId: id }, { secret: AUTHORITY_SECRET });

    // censo das 35 rotas: ACTIVE sem aceite vigente → 403 em TODAS as rotas de negócio (gate ANTES do handler; corpo irrelevante)
    for (const { method, path } of business) {
      const concrete = path
        .replace(":processId", randomUUID())
        .replace(":callId", randomUUID())
        .replace(":presentationId", randomUUID())
        .replace(":attachmentId", randomUUID())
        .replace(":exportJobId", randomUUID())
        .replace(":opaqueRef", "opaque-ref-teste").replace(":photoTargetRef", "photo-target-ref-teste").replace(":photoRef", "photo-ref-teste")
        .replace(":cep", "01001000");
      const res = await raw(baseUrl, `/portal/v1/authority${concrete}`, method as "GET" | "POST", token, method === "POST" ? {} : undefined);
      assert.equal(res.status, 403, `${method} ${path}`);
      const err = JSON.parse(res.text) as { error: { code: string; message: string } };
      assert.equal(err.error.code, "LOCATION_NOTICE_REQUIRED");
      assert.equal(err.error.message, "Aceite o aviso de localização para continuar.");
    }

    // régua — representante GET /queues (gate deixa passar os casos "rota responde seu próprio 401")
    const noToken = await getRaw(baseUrl, "/portal/v1/authority/queues");
    assert.equal(noToken.status, 401, "sem token → 401 uniforme da rota");

    const absentToken = await signAuthoritySession({ credentialId: randomUUID() }, { secret: AUTHORITY_SECRET });
    const absent = await getRaw(baseUrl, "/portal/v1/authority/queues", absentToken);
    assert.equal(absent.status, 401, "credencial ausente → 401 (gate não decide)");

    await repo.updateStatus(TENANT, id, "SUSPENDED");
    const suspended = await getRaw(baseUrl, "/portal/v1/authority/queues", token);
    assert.equal(suspended.status, 401, "credencial não-ACTIVE → 401 (gate não decide)");
    await repo.updateStatus(TENANT, id, "ACTIVE");

    const accept = await postJson(baseUrl, "/portal/v1/authority/location-notice/accept", { version: AUTHORITY_LOCATION_NOTICE_VERSION }, token);
    assert.equal(accept.status, 204, accept.text);
    const pass = await getRaw(baseUrl, "/portal/v1/authority/queues", token);
    assert.equal(pass.status, 200, pass.text);
  });
});

function makeAcceptedLogEntry(): AppendPortalAccessLogInput {
  return {
    tenantId: TENANT,
    portal: "AUTHORITY",
    action: "LOCATION_NOTICE_ACCEPTED",
    outcome: "AUTHORIZED",
    queryFingerprint: "a".repeat(64),
    ipHash: "a".repeat(64),
    occurredAt: new Date(),
  };
}

test("G8-MEM-ATOMICIDADE: falha do append preserva credencial sem aceite e log vazio", async () => {
  const { repo } = buildHarness();
  const id = await seedCredential(repo, { username: "atomicidade.notice", password: "senha-ok-1234" });
  const failingAccessLog = new (class extends InMemoryPortalAccessLogRepository {
    override async append(_input: AppendPortalAccessLogInput): Promise<void> {
      throw new Error("log_fail");
    }
  })();
  repo.bindAccessLog(failingAccessLog);

  await assert.rejects(
    repo.acceptLocationNotice({
      tenantId: TENANT,
      id,
      version: AUTHORITY_LOCATION_NOTICE_VERSION,
      acceptedAt: new Date(Date.UTC(2026, 11, 16, 0, 0, 0)),
      logEntry: makeAcceptedLogEntry(),
    }),
    /log_fail/,
  );

  const credential = await repo.findById(TENANT, id);
  assert.equal(credential?.locationNoticeVersion, null);
  assert.equal(credential?.locationNoticeAcceptedAt, null);
  assert.equal(failingAccessLog.readForTests().length, 0);
});

// ── T-LG-07 ──────────────────────────────────────────────────────────────────────────────────────────────────
test("T-LG-07: versão nova reabre o aviso — aceite ANTIGO não conta como vigente", async () => {
  const { repo, service } = buildHarness();
  const id = await seedCredential(repo, { username: "reabre.notice", password: "senha-ok-1234" });
  // Semeia um aceite ANTIGO direto no repositório: a régua de "vigente" mora no SERVIÇO; o repo grava a versão dada.
  await repo.acceptLocationNotice({
    tenantId: TENANT,
    id,
    version: "2000-01-01.v0",
    acceptedAt: new Date(Date.UTC(2026, 11, 1, 12, 0, 0)),
    logEntry: makeAcceptedLogEntry(),
  });

  await withApp(service, async (baseUrl) => {
    const token = await signAuthoritySession({ credentialId: id }, { secret: AUTHORITY_SECRET });

    const notice = await getRaw(baseUrl, "/portal/v1/authority/location-notice", token);
    assert.equal(notice.status, 200, notice.text);
    const n = JSON.parse(notice.text) as { data: { accepted: boolean; locationNoticeRequired: boolean; version: string } };
    assert.equal(n.data.accepted, false, "aceite velho ≠ aceite vigente");
    assert.equal(n.data.locationNoticeRequired, true);
    assert.equal(n.data.version, AUTHORITY_LOCATION_NOTICE_VERSION);

    const q = await getRaw(baseUrl, "/portal/v1/authority/queues", token);
    assert.equal(q.status, 403, q.text);
    assert.equal((JSON.parse(q.text) as { error: { code: string } }).error.code, "LOCATION_NOTICE_REQUIRED");
  });
});

// ── T-LG-06 (por último: ergue o app ERP completo, mais pesado) ──────────────────────────────────────────────
test("T-LG-06: superfícies separadas — /api/v1 não conhece o aviso; JWE authority não alcança o ERP", async () => {
  const [{ createApp }, memory, coreSaas, store, jwt] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const registry = new coreSaas.CoreSaasRegistry(new store.InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Org do gate" });
  const user = registry.createUser({
    tenantId: tenant.id,
    name: "Admin do gate",
    email: `locgate-${randomUUID()}@example.com`,
    roles: ["tenant_admin"],
  });
  const server: Server = createApp(new memory.MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const erpJwt = await jwt.signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["tenant_admin"] });

  try {
    // (a) JWT ERP válido no caminho "authority" do /api/v1 → prefixo SEM_CLASSE → 403 route_module_unclassified
    const classified = await raw(baseUrl, "/api/v1/authority/location-notice", "GET", erpJwt);
    assert.equal(classified.status, 403, classified.text);
    const c = JSON.parse(classified.text) as { error: { code: string; reason: string } };
    assert.equal(c.error.code, "FORBIDDEN");
    assert.equal(c.error.reason, "route_module_unclassified");

    // (b) sem token → a rota NÃO EXISTE no ERP → 404 route_not_found (a fronteira authority vive SÓ no portal)
    const noToken = await raw(baseUrl, "/api/v1/authority/location-notice", "GET");
    assert.equal(noToken.status, 404, noToken.text);
    const n = JSON.parse(noToken.text) as { error: { code: string; reason: string } };
    assert.equal(n.error.code, "NOT_FOUND");
    assert.equal(n.error.reason, "route_not_found");

    // (c) JWE authority → rejeitada pelo ERP como token inválido (nunca explora as rotas /api/v1)
    const authorityJwe = await signAuthoritySession({ credentialId: randomUUID() }, { secret: AUTHORITY_SECRET });
    const me = await raw(baseUrl, "/api/v1/me", "GET", authorityJwe);
    assert.equal(me.status, 401, me.text);
    assert.equal((JSON.parse(me.text) as { error: { code: string } }).error.code, "INVALID_TOKEN");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
