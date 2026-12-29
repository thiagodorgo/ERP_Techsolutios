import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createPortalApp } from "../../src/portal-app.js";
import { createOwnerPortalRouter } from "../../src/modules/owner-portal/index.js";
import { OwnerPortalService } from "../../src/modules/owner-portal/owner-portal.service.js";
import {
  AntiAbuse,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  solveChallenge,
  type AntiAbuseConfig,
} from "../../src/modules/portal-shared/index.js";
import {
  createMemoryImpoundService,
  resetImpoundRuntimeForTests,
} from "../../src/modules/impound/impound.service.js";
import {
  createMemoryChargeService,
  resetChargeRuntimeForTests,
} from "../../src/modules/charging/charge.service.js";
import {
  createMemoryYardService,
  resetYardRuntimeForTests,
} from "../../src/modules/yard/yard.service.js";
import { criarPatioComFilial } from "./yard-branch-memory-seed.js";
import {
  createMemoryJurisdictionService,
  resetJurisdictionRuntimeForTests,
} from "../../src/modules/jurisdiction/jurisdiction.service.js";
import { InMemoryPortalReleaseRequestRepository } from "../../src/modules/owner-portal/index.js";
import type { ImpoundActorContext, ImpoundProcess } from "../../src/modules/impound/impound.types.js";
import { InMemoryPartyRepository } from "../../src/modules/parties/party.repository.js";
import { InMemoryProcessPartyRoleRepository } from "../../src/modules/parties/process-party.repository.js";
import { withVehicleType } from "./tipo-de-veiculo.js";

export const TENANT = randomUUID();
const parties = new InMemoryPartyRepository();
const ownerRoles = new InMemoryProcessPartyRoleRepository();
export const VEHICLE_RENAVAM = "98765432109";
const LOG_SECRET = "test-portal-log-secret";
const SESSION_SECRET = "test-portal-session-secret";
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

export function buildHarness(overrides: { antiAbuse?: Partial<AntiAbuseConfig>; minLatencyMs?: number; tenantId?: string } = {}): Harness {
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

export async function seedProcess(input: { plate: string; ownerDocument?: string; yardId?: string; originAuthority?: string }): Promise<ImpoundProcess> {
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

export async function seedYard(name: string, address: string): Promise<string> {
  const yardService = createMemoryYardService();
  const yard = await criarPatioComFilial(yardService, actor(), { name, address });
  return yard.id;
}

// ── harness HTTP (createPortalApp com router injetado) ─────────────────────────────────────────────────────────
export async function withApp(service: OwnerPortalService, run: (baseUrl: string) => Promise<void>): Promise<void> {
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

export async function postRaw(baseUrl: string, path: string, body: unknown): Promise<{ status: number; text: string }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

// Um fluxo completo: /challenge → resolve o PoW → /lookup.
export async function lookupFlow(baseUrl: string, input: { plate: string; ownerDocument: string }): Promise<{ status: number; text: string }> {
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
