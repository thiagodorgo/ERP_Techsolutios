import { env } from "../../config/env.js";
import type { ImpoundStatus } from "../impound/impound.types.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  createPrismaPortalAccessLogRepository,
  ipHash,
  sessionRateKey,
  type PortalAccessLogRepository,
  type PortalAction,
  type PortalOutcome,
} from "../portal-shared/index.js";
import { getMemoryAuthorityCredentialRepository } from "./authority-credential.repository.js";
import { resolveAuthoritySession } from "./authority-portal.session.js";
import {
  InMemoryAuthorityPortalQueueRepository,
  type AuthorityPortalQueueCredentialReader,
  type AuthorityPortalQueueRepository,
  type PortalQueuePresentationRow,
  type PortalQueueProcessRow,
} from "./authority-portal-queue.repository.js";

// B-LEG-M09-02 — filas SÓ-LEITURA do portal da autoridade (A-6..A-9 + A-6a da Emenda E1). Isolamento (§5.2):
// (1) sessão JWE authority a CADA requisição (nunca token owner/ERP); (2) credencial ACTIVE por-requisição
// (suspendeu/revogou ⇒ a sessão JÁ EMITIDA para de ler na próxima leitura — A-13); (3) escopo = unidade da
// credencial + descendentes (P-M09-05=C, recursão com teto/dedup no repositório); SEM unidade ⇒ escopo VAZIO
// (fail-closed — A-14: fila vazia e dashboard zerado, NUNCA a organização inteira); (4) 401 uniforme sem
// oráculo; (5) anti-abuso por sessão+IP e log QUEUE_LISTED/DASHBOARD_VIEWED sem placa/unitId/PII (§5.2.6).

// Partição EXCLUSIVA por estado (leitura declarada do orquestrador, §A6 — o plano cita "estados E1" sem
// definir E1): Em Pátio = estados de permanência física MENOS os que têm fila própria (JUDICIAL_HOLD →
// Oficial de Justiça; AUCTION_CLOSED/CLOSED/DIRECT_RECYCLING → Outros Destinos; RELEASED/RELEASED_FOR_REPAIR
// → Liberados). IN_REMOVAL (ainda não entrou) e RELEASE_IN_PROGRESS (transitório de liberação) não
// pertencem a nenhuma fila — o veículo não está fisicamente exposto em nenhuma delas.
export const PORTAL_QUEUE_STATUSES = {
  "impound-queue": ["RECEPTION", "ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED"],
  released: ["RELEASED", "RELEASED_FOR_REPAIR"],
  "other-destinations": ["CLOSED", "DIRECT_RECYCLING", "AUCTION_CLOSED"],
  "official-justice": ["JUDICIAL_HOLD"],
} as const satisfies Record<string, readonly ImpoundStatus[]>;

export type PortalQueueId = keyof typeof PORTAL_QUEUE_STATUSES;
export const PORTAL_QUEUE_IDS = Object.keys(PORTAL_QUEUE_STATUSES) as readonly PortalQueueId[];

export function isPortalQueueId(value: string): value is PortalQueueId {
  return (PORTAL_QUEUE_IDS as readonly string[]).includes(value);
}

// Metadados das filas (E1/T-003a): o portal DESCOBRE as filas por GET /queues — nunca hardcode. 5 filas +
// dashboard; endpoint RELATIVO (o portal monta a base). Labels PT-BR (rótulo de UI, §B3).
export const PORTAL_QUEUE_METADATA = [
  { id: "impound-queue", label: "Em Pátio", endpoint: "/portal/v1/authority/impound-queue" },
  { id: "released", label: "Liberados", endpoint: "/portal/v1/authority/released" },
  { id: "other-destinations", label: "Outros Destinos", endpoint: "/portal/v1/authority/other-destinations" },
  { id: "official-justice", label: "Oficial de Justiça", endpoint: "/portal/v1/authority/official-justice" },
  { id: "presentations", label: "Veículos a Apresentar", endpoint: "/portal/v1/authority/presentations" },
  { id: "dashboard", label: "Dashboard", endpoint: "/portal/v1/authority/dashboard" },
] as const;

export type PortalQueuePagination = { readonly limit: number; readonly offset: number };

export type AuthorityPortalQueueDeps = {
  readonly tenantId: string; // binding de deploy (PORTAL_TENANT_ID) — NUNCA do corpo/query
  readonly credentials: AuthorityPortalQueueCredentialReader;
  readonly units: { descendantUnitIds(tenantId: string, rootId: string): Promise<readonly string[]> };
  readonly queue: AuthorityPortalQueueRepository;
  readonly accessLog: PortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly logSecret: string;
  readonly sessionSecret: string;
  readonly minLatencyMs: number;
  readonly now?: () => number;
};

export type PortalQueueRequestContext = {
  readonly authorization?: string;
  readonly ip: string;
  readonly userAgent?: string;
  readonly pagination: PortalQueuePagination;
};

export type PortalQueueResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" };

export type PortalQueuePageDto<T> = {
  readonly items: readonly T[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type PortalDashboardEntry = {
  readonly id: string;
  readonly label: string;
  readonly endpoint: string;
  readonly count: number;
};

type AuthorizedContext = {
  readonly credentialId: string;
  readonly ip: string;
  readonly ua?: string;
  readonly credKey: string;
  readonly unitIds: readonly string[]; // VAZIO = credencial sem unidade (fail-closed; lê, mas não vê nada)
};

export class AuthorityPortalQueueService {
  private readonly clock: () => number;

  constructor(private readonly deps: AuthorityPortalQueueDeps) {
    this.clock = deps.now ?? (() => Date.now());
  }

  // GET /queues (E1) — metadados das filas. Credencial SEM unidade ⇒ array VAZIO (fail-closed; MU-04a).
  async queues(ctx: PortalQueueRequestContext): Promise<PortalQueueResult<{ queues: readonly unknown[] }>> {
    const startMs = this.clock();
    const authorized = await this.authorize(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const queues = authorized.unitIds.length === 0 ? [] : PORTAL_QUEUE_METADATA;
    await this.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value: { queues } });
  }

  // GET /impound-queue · /released · /other-destinations · /official-justice — UMA implementação, o
  // conjunto de estados é a única diferença (a partição exclusiva garante que um processo não aparece em
  // duas filas). Paginado; allowlist do DTO aplicada aqui (nunca tenant_id/PII do proprietário — T-015).
  async listQueue(
    ctx: PortalQueueRequestContext,
    queueId: PortalQueueId,
  ): Promise<PortalQueueResult<PortalQueuePageDto<PortalQueueProcessRow>>> {
    const startMs = this.clock();
    const authorized = await this.authorize(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const page = await this.deps.queue.listProcesses({
      tenantId: this.deps.tenantId,
      unitIds: authorized.unitIds,
      statuses: PORTAL_QUEUE_STATUSES[queueId],
      limit: ctx.pagination.limit,
      offset: ctx.pagination.offset,
    });
    await this.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value: { ...page, limit: ctx.pagination.limit, offset: ctx.pagination.offset } });
  }

  // GET /presentations (A-8) — obrigações de reapresentação pendentes (OPEN/OVERDUE por due_at) dos
  // processos do escopo.
  async presentations(
    ctx: PortalQueueRequestContext,
  ): Promise<PortalQueueResult<PortalQueuePageDto<PortalQueuePresentationRow>>> {
    const startMs = this.clock();
    const authorized = await this.authorize(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const page = await this.deps.queue.listPresentations({
      tenantId: this.deps.tenantId,
      unitIds: authorized.unitIds,
      limit: ctx.pagination.limit,
      offset: ctx.pagination.offset,
      now: new Date(this.clock()),
    });
    await this.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value: { ...page, limit: ctx.pagination.limit, offset: ctx.pagination.offset } });
  }

  // GET /dashboard (A-9) — contadores das MESMAS consultas das filas (soma byte-a-byte: T-009 compara o
  // contador com o total de cada fila). Credencial sem unidade ⇒ tudo zerado (fail-closed).
  async dashboard(ctx: PortalQueueRequestContext): Promise<PortalQueueResult<{ queues: readonly PortalDashboardEntry[] }>> {
    const startMs = this.clock();
    const authorized = await this.authorize(ctx, "DASHBOARD_VIEWED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const empty = authorized.unitIds.length === 0;
    const entries: PortalDashboardEntry[] = [];
    for (const queueId of PORTAL_QUEUE_IDS) {
      const meta = PORTAL_QUEUE_METADATA.find((candidate) => candidate.id === queueId)!;
      const page = empty
        ? { total: 0 }
        : await this.deps.queue.listProcesses({
            tenantId: this.deps.tenantId,
            unitIds: authorized.unitIds,
            statuses: PORTAL_QUEUE_STATUSES[queueId],
            limit: 0,
            offset: 0,
          });
      entries.push({ id: meta.id, label: meta.label, endpoint: meta.endpoint, count: page.total });
    }
    const presentationsMeta = PORTAL_QUEUE_METADATA.find((candidate) => candidate.id === "presentations")!;
    const presentationsPage = empty
      ? { total: 0 }
      : await this.deps.queue.listPresentations({
          tenantId: this.deps.tenantId,
          unitIds: authorized.unitIds,
          limit: 0,
          offset: 0,
          now: new Date(this.clock()),
        });
    entries.push({
      id: presentationsMeta.id,
      label: presentationsMeta.label,
      endpoint: presentationsMeta.endpoint,
      count: presentationsPage.total,
    });
    await this.log("DASHBOARD_VIEWED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value: { queues: entries } });
  }

  // Autorização por-requisição (padrão custody-document §5.2): sessão JWE → rate-limit → credencial ACTIVE
  // → escopo (unidade + descendentes). Sessão inválida/credencial não-ACTIVE ⇒ 401 UNIFORME (sem oráculo).
  private async authorize(
    ctx: PortalQueueRequestContext,
    action: PortalAction,
  ): Promise<AuthorizedContext | { readonly kind: "session_invalid" | "rate_limited" }> {
    const ip = ipHash(this.deps.logSecret, ctx.ip);
    const ua = ctx.userAgent?.slice(0, 200);
    const session = await resolveAuthoritySession(ctx.authorization, this.deps.sessionSecret);
    if (!session) {
      if (this.deps.antiAbuse.checkReadRate("anon", ip, this.clock()).limited) return { kind: "rate_limited" };
      await this.deps.accessLog.append({
        tenantId: this.deps.tenantId,
        portal: "AUTHORITY",
        action,
        outcome: "SESSION_INVALID",
        ipHash: ip,
        userAgent: ua,
        occurredAt: new Date(),
      });
      return { kind: "session_invalid" };
    }
    const credKey = sessionRateKey(this.deps.logSecret, session.credentialId);
    if (this.deps.antiAbuse.checkReadRate(credKey, ip, this.clock()).limited) {
      await this.log(action, "RATE_LIMITED", { credentialId: session.credentialId, ip, ua, credKey, unitIds: [] });
      return { kind: "rate_limited" };
    }
    const credential = await this.deps.credentials.findById(this.deps.tenantId, session.credentialId);
    if (!credential || credential.status !== "ACTIVE") {
      await this.log(action, "SESSION_INVALID", { credentialId: session.credentialId, ip, ua, credKey, unitIds: [] });
      return { kind: "session_invalid" };
    }
    // Escopo: SEM unidade ⇒ VAZIO (fail-closed — nunca a organização inteira). Raiz inexistente (ex.: unidade
    // de outro tenant — RLS/FK a tornam invisível) ⇒ descendantUnitIds devolve vazio pelo mesmo motivo.
    const unitIds = credential.authorityUnitId
      ? await this.deps.units.descendantUnitIds(this.deps.tenantId, credential.authorityUnitId)
      : [];
    return { credentialId: session.credentialId, ip, ua, credKey, unitIds };
  }

  // Allowlist do log (§2.8/T-015): credKey (HMAC) + ipHash + outcome. NUNCA placa, unitId, processId,
  // tenant_id externo, PII, reference/note, base64 ou storage key.
  private async log(action: PortalAction, outcome: PortalOutcome, ctx: AuthorizedContext): Promise<void> {
    await this.deps.accessLog.append({
      tenantId: this.deps.tenantId,
      portal: "AUTHORITY",
      action,
      outcome,
      queryFingerprint: ctx.credKey,
      ipHash: ctx.ip,
      userAgent: ctx.ua,
      occurredAt: new Date(),
    });
  }

  // Piso de latência constante (normaliza timing — mesmo padrão do login/custody).
  private async settle<T>(startMs: number, result: T): Promise<T> {
    const remaining = this.deps.minLatencyMs - (this.clock() - startMs);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    return result;
  }
}

// ── wiring DEFAULT (memory×prisma pelo env-gate, mesmo padrão authority-portal.runtime.ts) ─────────────────────
const QUEUE_MIN_LATENCY_MS = 200; // piso constante das leituras (normaliza timing)

const memoryQueueRepository = new InMemoryAuthorityPortalQueueRepository();
let singleton: Promise<AuthorityPortalQueueService> | undefined;

export function getMemoryAuthorityPortalQueueRepositoryForTests(): InMemoryAuthorityPortalQueueRepository {
  return memoryQueueRepository;
}

export async function createDefaultAuthorityPortalQueueService(): Promise<AuthorityPortalQueueService> {
  singleton ??= (async () => {
    const usePrisma = env.CORE_SAAS_PERSISTENCE === "prisma";
    const [accessLog, credentials, units, queue] = await Promise.all([
      usePrisma ? createPrismaPortalAccessLogRepository() : Promise.resolve(new InMemoryPortalAccessLogRepository()),
      usePrisma
        ? import("./authority-credential.repository.js").then((m) => m.createPrismaAuthorityCredentialRepository())
        : Promise.resolve(getMemoryAuthorityCredentialRepository()),
      usePrisma
        ? import("./authority-unit.repository.js").then((m) => m.createPrismaAuthorityUnitRepository())
        : Promise.resolve(getMemoryAuthorityUnitRepositoryForWiring()),
      usePrisma
        ? import("./authority-portal-queue.repository.js").then((m) => m.createPrismaAuthorityPortalQueueRepository())
        : Promise.resolve(memoryQueueRepository),
    ]);
    return new AuthorityPortalQueueService({
      tenantId: env.PORTAL_TENANT_ID,
      credentials,
      units,
      queue,
      accessLog,
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      logSecret: env.PORTAL_LOG_SECRET,
      sessionSecret: env.PORTAL_AUTHORITY_SESSION_SECRET,
      minLatencyMs: QUEUE_MIN_LATENCY_MS,
    });
  })();
  return singleton;
}

async function getMemoryAuthorityUnitRepositoryForWiring() {
  const { getMemoryAuthorityUnitRepository } = await import("./authority-unit.repository.js");
  return getMemoryAuthorityUnitRepository();
}

export function resetAuthorityPortalQueueRuntimeForTests(): void {
  memoryQueueRepository.reset();
  singleton = undefined;
}
