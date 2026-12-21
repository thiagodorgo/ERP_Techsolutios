import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
delete process.env.PORTAL_AUTHORITY_MOBILE_SESSION_SECRET;

import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { composeRuntimeApps, type ComposeRuntimeAppsDeps } from "../src/runtime-apps.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { InMemoryAuthorityMobileSessionRepository } from "../src/modules/authority/authority-mobile-session.repository.js";
import { AuthorityMobileAuthService } from "../src/modules/authority/authority-mobile-auth.js";
import { hashPassword, type ScryptParams } from "../src/modules/authority/authority-password.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  normalizeUsername,
  solveChallenge,
  type AntiAbuseConfig,
} from "../src/modules/portal-shared/index.js";
import type { AuthorityCredentialStatus } from "../src/modules/authority/authority-credential.types.js";

export const MOBILE_SECRET = "test-authority-mobile-session-secret";
export const LOG_SECRET = "test-mobile-log-secret";

// Params scrypt REDUZIDOS para o pipeline (rápido); o OWASP/maxmem já é provado em authority-portal.test.ts.
export const FAST_PARAMS: ScryptParams = { N: 2 ** 10, r: 8, p: 1, keylen: 32 };

export const BASE_ANTI_ABUSE: AntiAbuseConfig = {
  ipBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  plateBucket: { capacity: 100, refillTokens: 100, refillIntervalMs:60_000 },
  loginBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  challengeBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
  baseDifficulty: 2,
  maxDifficulty: 5,
  failuresPerStep: 1,
  failureWindowMs: 60_000,
};

const INTERNAL_SESSION_FIELDS = [
  "credential_id", "credentialid", "process_id", "processid", "tenant_id", "tenantid",
  "hash", "failed_login_count", "locked_until", "jti",
];

export function assertOpaqueSession(value: unknown): asserts value is string {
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

export type MobileHarness = {
  readonly tenantId: string;
  readonly repo: InMemoryAuthorityCredentialRepository;
  readonly sessionStore: InMemoryAuthorityMobileSessionRepository;
  readonly accessLog: InMemoryPortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly challengeStore: InMemoryChallengeStore;
  readonly service: AuthorityMobileAuthService;
  readonly deps: ComposeRuntimeAppsDeps;
};

export function buildMobileHarness(
  overrides: {
    antiAbuse?: Partial<AntiAbuseConfig>;
    minLatencyMs?: number;
    lockThreshold?: number;
    lockDurationMs?: number;
    challengeTtlMs?: number;
  } = {},
): MobileHarness {
  const tenantId = randomUUID();
  const repo = new InMemoryAuthorityCredentialRepository();
  const sessionStore = new InMemoryAuthorityMobileSessionRepository();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const antiAbuse = new AntiAbuse({ ...BASE_ANTI_ABUSE, ...overrides.antiAbuse });
  const challengeStore = new InMemoryChallengeStore();
  const minLatencyMs = overrides.minLatencyMs ?? 15;
  const challengeTtlMs = overrides.challengeTtlMs ?? 120_000;
  const lockThreshold = overrides.lockThreshold ?? 3;
  const lockDurationMs = overrides.lockDurationMs ?? 3_600_000;
  const service = new AuthorityMobileAuthService({
    tenantId,
    credentials: repo,
    accessLog,
    antiAbuse,
    challengeStore,
    sessionStore,
    logSecret: LOG_SECRET,
    sessionSecret: MOBILE_SECRET,
    minLatencyMs,
    challengeTtlMs,
    lockThreshold,
    lockDurationMs,
    scryptParams: FAST_PARAMS,
  });
  const deps: ComposeRuntimeAppsDeps = {
    sessionSecret: MOBILE_SECRET,
    tenantId,
    logSecret: LOG_SECRET,
    credentials: repo,
    accessLog,
    sessionStore,
    antiAbuse,
    challengeStore,
    minLatencyMs,
    challengeTtlMs,
    lockThreshold,
    lockDurationMs,
    scryptParams: FAST_PARAMS,
  };
  return { tenantId, repo, sessionStore, accessLog, antiAbuse, challengeStore, service, deps };
}

export async function seedCredential(
  repo: InMemoryAuthorityCredentialRepository,
  tenantId: string,
  input: { username: string; password: string; status?: AuthorityCredentialStatus; authorityName?: string },
): Promise<string> {
  const passwordHash = await hashPassword(input.password, FAST_PARAMS);
  const credential = await repo.create({
    tenantId,
    authorityName: input.authorityName ?? "Órgão Municipal de Trânsito",
    username: normalizeUsername(input.username),
    passwordHash,
    createdBy: null,
  });
  if (input.status && input.status !== "ACTIVE") {
    await repo.updateStatus(tenantId, credential.id, input.status);
  }
  return credential.id;
}

// Login DIRETO no serviço (sem HTTP) — devolve a sessão JWE já cunhada pelo emissor móvel. Usado por T-02/T-03
// para obter uma sessão real sem passar pelo login único HTTP.
export async function mintAuthoritySession(
  service: AuthorityMobileAuthService,
  input: { username: string; password: string; ip: string },
): Promise<string> {
  const ch = await service.challenge({ ip: input.ip });
  assert.equal(ch.kind, "issued", "o challenge deve ser emitido para o login de teste");
  const solution = solveChallenge(ch.challenge.salt, ch.challenge.difficulty);
  const result = await service.login({
    username: input.username,
    password: input.password,
    challengeId: ch.challenge.challengeId,
    solution,
    ip: input.ip,
  });
  assert.equal(result.kind, "authenticated", "o login de teste deve autenticar");
  return result.response.session;
}

// Fluxo HTTP do login único: challenge móvel → solve → POST /api/v1/auth/login no shape autoridade (sem email).
export async function mobileLoginFlow(
  bases: { erp: string; portal: string },
  cred: { username: string; password: string },
): Promise<{ status: number; text: string; body: any }> {
  const ch = await request(bases.portal, "/portal/v1/authority-mobile/challenge", { method: "POST", body: {} });
  assert.equal(ch.status, 200, "o challenge deve emitir no fluxo de login móvel");
  const challenge = (ch.body as { data: { challengeId: string; salt: string; difficulty: number } }).data;
  const solution = solveChallenge(challenge.salt, challenge.difficulty);
  return request(bases.erp, "/api/v1/auth/login", {
    method: "POST",
    body: { username: cred.username, password: cred.password, challengeId: challenge.challengeId, solution },
  });
}

// ── HTTP via app principal (createApp com getAuthorityMobileAuthService injetado) ───────────────────────────────
export async function withComposedApps(
  deps: ComposeRuntimeAppsDeps,
  run: (bases: { erp: string; portal: string }) => Promise<void>,
): Promise<void> {
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { app, portalApp } = composeRuntimeApps(new MemoryCoreSaasAdapter(core), deps);
  const server = app.listen(0);
  const portalServer = portalApp.listen(0);
  try {
    const [erp, portal] = await Promise.all([getBaseUrl(server), getBaseUrl(portalServer)]);
    await run({ erp, portal });
  } finally {
    await Promise.all([closeServer(server), closeServer(portalServer)]);
  }
}

export async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

export async function request(
  baseUrl: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; text: string; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, text, body };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}