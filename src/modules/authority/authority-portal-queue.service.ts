import { env } from "../../config/env.js";
import { PORTAL_QUEUE_IDS, PORTAL_QUEUE_METADATA, PORTAL_QUEUE_STATUSES, type PortalQueueId } from "./authority-portal-queue.contract.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  createPrismaPortalAccessLogRepository,
  type PortalAccessLogRepository,
} from "../portal-shared/index.js";
import { getMemoryAuthorityCredentialRepository } from "./authority-credential.repository.js";
import { AuthorityPortalReadContextResolver, createAuthorityCurrentProcessAccess } from "./authority-portal-read-context.js";
import {
  InMemoryAuthorityPortalQueueRepository,
  type AuthorityPortalQueueCredentialReader,
  type AuthorityPortalQueueRepository,
  type PortalPresentationHistoryItem,
  type PortalPresentationSubject,
  type PortalQueuePresentationInput,
  type PortalQueuePresentationRow,
  type PortalQueueProcessRow,
} from "./authority-portal-queue.repository.js";

// B-LEG-M09-02 — filas SÓ-LEITURA do portal da autoridade (A-6..A-9 + A-6a da Emenda E1). Isolamento (§5.2):
// (1) sessão JWE authority a CADA requisição (nunca token owner/ERP); (2) credencial ACTIVE por-requisição
// (suspendeu/revogou ⇒ a sessão JÁ EMITIDA para de ler na próxima leitura — A-13); (3) escopo = unidade da
// credencial + descendentes (P-M09-05=C, recursão com teto/dedup no repositório); SEM unidade ⇒ escopo VAZIO
// (fail-closed — A-14: fila vazia e dashboard zerado, NUNCA a organização inteira); (4) 401 uniforme sem
// oráculo; (5) anti-abuso por sessão+IP e log QUEUE_LISTED/DASHBOARD_VIEWED sem placa/unitId/PII (§5.2.6).

export { isPortalQueueId, PORTAL_QUEUE_IDS, PORTAL_QUEUE_METADATA, PORTAL_QUEUE_STATUSES } from "./authority-portal-queue.contract.js";
export type { PortalQueueId } from "./authority-portal-queue.contract.js";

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

// Sanear antes do cast uuid da consulta, mantendo o mesmo resultado de um ID inexistente.
const PRESENTATION_ROUTE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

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

export class AuthorityPortalQueueService {
  private readonly clock: () => number;
  private readonly readContext: AuthorityPortalReadContextResolver;

  constructor(private readonly deps: AuthorityPortalQueueDeps) {
    this.clock = deps.now ?? (() => Date.now());
    this.readContext = new AuthorityPortalReadContextResolver({
      tenantId: deps.tenantId,
      credentials: deps.credentials,
      units: deps.units,
      accessLog: deps.accessLog,
      antiAbuse: deps.antiAbuse,
      logSecret: deps.logSecret,
      sessionSecret: deps.sessionSecret,
      now: deps.now,
    });
  }

  // GET /queues (E1) — metadados das filas. Credencial SEM unidade ⇒ array VAZIO (fail-closed; MU-04a).
  async queues(ctx: PortalQueueRequestContext): Promise<PortalQueueResult<{ queues: readonly unknown[] }>> {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const queues = authorized.unitIds.length === 0 ? [] : PORTAL_QUEUE_METADATA;
    await this.readContext.log("QUEUE_LISTED", "AUTHORIZED", authorized);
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
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const page = await this.deps.queue.listProcesses({
      tenantId: this.deps.tenantId,
      unitIds: authorized.unitIds,
      statuses: PORTAL_QUEUE_STATUSES[queueId],
      limit: ctx.pagination.limit,
      offset: ctx.pagination.offset,
    });
    await this.readContext.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value: { ...page, limit: ctx.pagination.limit, offset: ctx.pagination.offset } });
  }

  // Sem filtro, a fila e o dashboard continuam contando somente as obrigações pendentes.
  async presentations(
    ctx: PortalQueueRequestContext,
    state?: PortalQueuePresentationInput["state"],
  ): Promise<PortalQueueResult<PortalQueuePageDto<PortalQueuePresentationRow> & { readonly canUploadRepairPhotos: boolean }>> {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const page = await this.deps.queue.listPresentations({
      tenantId: this.deps.tenantId,
      unitIds: authorized.unitIds,
      limit: ctx.pagination.limit,
      offset: ctx.pagination.offset,
      now: new Date(this.clock()),
      state,
    });
    await this.readContext.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    // A tela precisa saber da permissão de envio ANTES de mostrar a entrada das fotos; o envio segue conferido no servidor.
    const canUploadRepairPhotos = authorized.canUploadPhotos === true;
    return this.settle(startMs, { kind: "ok", value: { ...page, limit: ctx.pagination.limit, offset: ctx.pagination.offset, canUploadRepairPhotos } });
  }

  async presentation(
    ctx: Omit<PortalQueueRequestContext, "pagination">,
    subject: Pick<PortalPresentationSubject, "processId" | "presentationId">,
    includeHistory: boolean,
  ): Promise<PortalQueueResult<{ row: PortalQueuePresentationRow; history: readonly PortalPresentationHistoryItem[] }> | { kind: "not_found" }> {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const result = authorized.unitIds.length > 0
      && PRESENTATION_ROUTE_ID.test(subject.processId) && PRESENTATION_ROUTE_ID.test(subject.presentationId)
      ? await this.deps.queue.findPresentation({
          processId: subject.processId.toLowerCase(), presentationId: subject.presentationId.toLowerCase(),
          tenantId: this.deps.tenantId, unitIds: authorized.unitIds, now: new Date(this.clock()),
        }, includeHistory)
      : undefined;
    await this.readContext.log("QUEUE_LISTED", result ? "AUTHORIZED" : "NOT_FOUND", authorized);
    return this.settle(startMs, result ? { kind: "ok", value: result } : { kind: "not_found" });
  }

  // GET /dashboard (A-9) — contadores das MESMAS consultas das filas (soma byte-a-byte: T-009 compara o
  // contador com o total de cada fila). Credencial sem unidade ⇒ tudo zerado (fail-closed).
  async dashboard(ctx: PortalQueueRequestContext): Promise<PortalQueueResult<{ queues: readonly PortalDashboardEntry[] }>> {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "DASHBOARD_VIEWED");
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
    await this.readContext.log("DASHBOARD_VIEWED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value: { queues: entries } });
  }

  // Busca de CEP do formulário do portal da autoridade. Só confere a sessão e o limite
  // de abuso; não lê dado da organização.
  async allowCepLookup(ctx: PortalQueueRequestContext): Promise<PortalQueueResult<null>> {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    return this.settle(startMs, { kind: "ok", value: null });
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

async function buildQueueScope() {
  const usePrisma = env.CORE_SAAS_PERSISTENCE === "prisma";
  return Promise.all([
    usePrisma
      ? import("./authority-unit.repository.js").then((m) => m.createPrismaAuthorityUnitRepository())
      : getMemoryAuthorityUnitRepositoryForWiring(),
    usePrisma
      ? import("./authority-portal-queue.repository.js").then((m) => m.createPrismaAuthorityPortalQueueRepository())
      : Promise.resolve(memoryQueueRepository),
  ]);
}

export async function createDefaultAuthorityCurrentProcessAccess() {
  const [units, queue] = await buildQueueScope();
  return createAuthorityCurrentProcessAccess(env.PORTAL_TENANT_ID, units, queue);
}

export async function createDefaultAuthorityPortalQueueService(): Promise<AuthorityPortalQueueService> {
  singleton ??= (async () => {
    const usePrisma = env.CORE_SAAS_PERSISTENCE === "prisma";
    const [accessLog, credentials, [units, queue]] = await Promise.all([
      usePrisma ? createPrismaPortalAccessLogRepository() : Promise.resolve(new InMemoryPortalAccessLogRepository()),
      usePrisma
        ? import("./authority-credential.repository.js").then((m) => m.createPrismaAuthorityCredentialRepository())
        : Promise.resolve(getMemoryAuthorityCredentialRepository()),
      buildQueueScope(),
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
