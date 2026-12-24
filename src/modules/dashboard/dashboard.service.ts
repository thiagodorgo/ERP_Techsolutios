import { env } from "../../config/env.js";
import { actorReadsAssignedOnly, type WorkOrderListReadScope } from "../work-orders/work-order.types.js";
import {
  InMemoryDashboardRepository,
  type DashboardRepository,
} from "./dashboard.repository.js";
import type { DashboardActorContext, DashboardSummary } from "./dashboard.types.js";
import { DashboardError } from "./dashboard.types.js";

/** B-WO-LEITURA — o escopo de leitura do ator (o mesmo da lista de OS), injetado por import preguiçoso. */
export type DashboardReadScopeResolver = (actor: DashboardActorContext) => Promise<WorkOrderListReadScope>;

export class DashboardService {
  constructor(
    private readonly repository: DashboardRepository,
    private readonly readScopeFor?: DashboardReadScopeResolver,
  ) {}

  /**
   * Builds the operational dashboard summary for the acting tenant. "now" is
   * pinned once here so every window ("today"/"this week"/"overdue") is computed
   * against a single reference time.
   */
  async getSummary(actor: DashboardActorContext): Promise<DashboardSummary> {
    const readScope = await this.resolveReadScope(actor); // B-WO-LEITURA:painel
    return this.repository.getSummary({ tenantId: actor.tenantId, now: new Date(), ...readScope });
  }

  /** O recorte da lista de OS. Sem a dependência: 503 com banco ou para o papel de campo; em memória não há alcance gravado. */
  private async resolveReadScope(actor: DashboardActorContext): Promise<WorkOrderListReadScope> {
    if (!this.readScopeFor && env.CORE_SAAS_PERSISTENCE !== "prisma" && !actorReadsAssignedOnly(actor)) return {};
    if (!this.readScopeFor) throw new DashboardError(503, "DASHBOARD_SCOPE_UNAVAILABLE", "scope_resolver_unavailable", "Não foi possível montar o seu painel agora. Tente de novo.");
    return this.readScopeFor(actor);
  }
}

// B-WO-LEITURA — o escopo de leitura pelo serviço de OS da composição (import preguiçoso: o painel não importa o
// serviço de OS estaticamente).
const defaultReadScopeFor: DashboardReadScopeResolver = async (actor) =>
  (await (await import("../work-orders/work-order.service.js")).createDefaultWorkOrderService()).listReadScopeFor(actor);

const memoryRepository = new InMemoryDashboardRepository();
let defaultServicePromise: Promise<DashboardService> | undefined;

export function createMemoryDashboardService(): DashboardService {
  return new DashboardService(memoryRepository, defaultReadScopeFor);
}

export function getMemoryDashboardRepositoryForTests(): InMemoryDashboardRepository {
  return memoryRepository;
}

export async function createDefaultDashboardService(): Promise<DashboardService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryDashboardService();
  }

  defaultServicePromise ??= createPrismaDashboardService();

  return defaultServicePromise;
}

/**
 * The in-memory repository is stateless — it reads the cadastro/work-order
 * singletons, which the caller resets directly. Only the cached prisma service
 * promise needs clearing here.
 */
export function resetDashboardRuntimeForTests(): void {
  defaultServicePromise = undefined;
}

async function createPrismaDashboardService(): Promise<DashboardService> {
  const { createPrismaDashboardRepository } = await import("./dashboard-prisma.repository.js");
  const repository = await createPrismaDashboardRepository();

  return new DashboardService(repository, defaultReadScopeFor);
}
