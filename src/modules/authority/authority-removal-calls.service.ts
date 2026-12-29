import { env } from "../../config/env.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryPortalAccessLogRepository,
  createPrismaPortalAccessLogRepository,
  type PortalAccessLogRepository,
} from "../portal-shared/index.js";
import {
  AuthorityPortalReadContextResolver,
  type AuthorityPortalReadContextDeps,
  type AuthorityPortalReadContextRequest,
  type AuthorityReadDenial,
} from "./authority-portal-read-context.js";
import type {
  AuthorityCallSituation,
  AuthorityCallsPage,
  AuthorityRemovalCallsRepository,
  ConfirmAuthorityArrivalOutcome,
} from "./authority-removal-calls.types.js";

// B-LEG-M10-02a — "Meus chamados" do portal: lista e confirmação de chegada. A organização vem do deploy e quem confirma, da
// sessão; corpo e query nunca escolhem organização, credencial nem horário.

const CALL_REF = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type AuthorityRemovalCallsDeps = AuthorityPortalReadContextDeps & {
  readonly calls: AuthorityRemovalCallsRepository;
  readonly minLatencyMs: number;
};

export type AuthorityCallsListResult =
  | { readonly kind: "ok"; readonly value: AuthorityCallsPage; readonly now: Date }
  | AuthorityReadDenial;

export type AuthorityArrivalConfirmationResult = ConfirmAuthorityArrivalOutcome | AuthorityReadDenial;

export class AuthorityRemovalCallsService {
  private readonly clock: () => number;
  private readonly readContext: AuthorityPortalReadContextResolver;

  constructor(private readonly deps: AuthorityRemovalCallsDeps) {
    this.clock = deps.now ?? (() => Date.now());
    this.readContext = new AuthorityPortalReadContextResolver(deps);
  }

  async listRemovalCalls(
    ctx: AuthorityPortalReadContextRequest,
    query: { readonly limit: number; readonly offset: number; readonly situation?: AuthorityCallSituation },
  ): Promise<AuthorityCallsListResult> {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "REMOVAL_CALLS_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const value = await this.deps.calls.listPortalCalls({ ...query, tenantId: this.deps.tenantId, unitIds: authorized.unitIds });
    await this.readContext.log("REMOVAL_CALLS_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value, now: new Date(this.clock()) });
  }

  async confirmRemovalArrival(ctx: AuthorityPortalReadContextRequest, callRef: string): Promise<AuthorityArrivalConfirmationResult> {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "REMOVAL_ARRIVAL_CONFIRMED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const confirmedAt = new Date(this.clock());
    const outcome: ConfirmAuthorityArrivalOutcome = CALL_REF.test(callRef)
      ? await this.deps.calls.confirmArrivalAtomic({
          tenantId: this.deps.tenantId,
          unitIds: authorized.unitIds,
          callRef: callRef.toLowerCase(),
          credentialId: authorized.credentialId,
          confirmedAt,
          accessEntry: this.readContext.logEntry("REMOVAL_ARRIVAL_CONFIRMED", "AUTHORIZED", authorized),
        })
      : { kind: "not_found" };
    if (outcome.kind !== "confirmed" && outcome.kind !== "already_confirmed") {
      await this.readContext.log("REMOVAL_ARRIVAL_CONFIRMED", LOG_OUTCOME[outcome.kind], authorized);
    }
    return this.settle(startMs, outcome);
  }

  // Piso de latência das leituras do portal: o tempo de resposta não conta se o chamado existe em outra unidade.
  private async settle<T>(startMs: number, result: T): Promise<T> {
    const remaining = this.deps.minLatencyMs - (this.clock() - startMs);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    return result;
  }
}

const LOG_OUTCOME = {
  call_cancelled: "CONFLICT",
  call_not_dispatched: "CONFLICT",
  not_found: "NOT_FOUND",
} as const;

const MIN_LATENCY_MS = 200;
let singleton: Promise<AuthorityRemovalCallsService> | undefined;

export function createDefaultAuthorityRemovalCallsService(): Promise<AuthorityRemovalCallsService> {
  singleton ??= buildDefaultService();
  return singleton;
}

export function resetAuthorityRemovalCallsRuntimeForTests(): void {
  singleton = undefined;
}

async function buildDefaultService(): Promise<AuthorityRemovalCallsService> {
  const usePrisma = env.CORE_SAAS_PERSISTENCE === "prisma";
  const [credentialModule, unitModule] = await Promise.all([
    import("./authority-credential.repository.js"),
    import("./authority-unit.repository.js"),
  ]);
  const [credentials, units, accessLog] = await Promise.all([
    usePrisma ? credentialModule.createPrismaAuthorityCredentialRepository() : credentialModule.getMemoryAuthorityCredentialRepository(),
    usePrisma ? unitModule.createPrismaAuthorityUnitRepository() : unitModule.getMemoryAuthorityUnitRepository(),
    usePrisma ? createPrismaPortalAccessLogRepository() : new InMemoryPortalAccessLogRepository(),
  ]);
  const calls = await (usePrisma ? createPrismaCallsRepository() : createMemoryCallsRepository(accessLog));
  return new AuthorityRemovalCallsService({
    tenantId: env.PORTAL_TENANT_ID,
    credentials,
    units,
    calls,
    accessLog,
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret: env.PORTAL_LOG_SECRET,
    sessionSecret: env.PORTAL_AUTHORITY_SESSION_SECRET,
    minLatencyMs: MIN_LATENCY_MS,
  });
}

async function createPrismaCallsRepository(): Promise<AuthorityRemovalCallsRepository> {
  const [{ prisma }, { PrismaAuthorityRemovalCallsRepository }] = await Promise.all([
    import("../../database/prisma.js"),
    import("./authority-removal-calls.repository.js"),
  ]);
  return new PrismaAuthorityRemovalCallsRepository(prisma);
}

export async function createMemoryCallsRepository(accessLog: PortalAccessLogRepository): Promise<AuthorityRemovalCallsRepository> {
  const [workOrders, dispatches, removals, { InMemoryAuthorityRemovalCallsRepository }] = await Promise.all([
    import("../work-orders/work-order.service.js").then((module) => module.getMemoryWorkOrderRepositoryForTests()),
    import("../field-dispatch/field-dispatch.service.js").then((module) => module.getMemoryFieldDispatchRepositoryForTests()),
    import("./authority-removal.repository.js"),
    import("./authority-removal-calls.repository.js"),
  ]);
  return new InMemoryAuthorityRemovalCallsRepository(
    removals.getMemoryAuthorityRemovalRepository(workOrders), workOrders, dispatches, accessLog,
  );
}
