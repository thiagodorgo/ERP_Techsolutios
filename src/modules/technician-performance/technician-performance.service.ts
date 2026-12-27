import { canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { env } from "../../config/env.js";
import type { WorkOrderListReadScope } from "../work-orders/work-order.types.js";
import {
  InMemoryTechnicianPerformanceRepository,
  type TechnicianPerformanceRepository,
} from "./technician-performance.repository.js";
import {
  TechnicianPerformanceError,
  type TechnicianPerformanceActorContext,
  type TechnicianPerformanceResult,
  type TechnicianPerformanceRow,
} from "./technician-performance.types.js";
import { parseOptionalDate, parseOptionalUuid } from "./technician-performance.validators.js";

type RawRecord = Record<string, unknown>;

/** B-SEG-OS-PATIO (F2) — o recorte da lista de OS, para o número bater com ela. Falha ao resolver é 503, nunca número menor. */
export type TechnicianPerformanceReadScopeResolver = (actor: TechnicianPerformanceActorContext) => Promise<WorkOrderListReadScope>;

const defaultReadScopeFor: TechnicianPerformanceReadScopeResolver = async (actor) =>
  (await (await import("../work-orders/work-order.service.js")).createDefaultWorkOrderService()).listReadScopeFor(actor);

export class TechnicianPerformanceService {
  constructor(
    private readonly repository: TechnicianPerformanceRepository,
    private readonly readScopeFor: TechnicianPerformanceReadScopeResolver,
    private readonly reachUsers: typeof resolveUsersReach = resolveUsersReach,
  ) {}

  async getPerformance(
    actor: TechnicianPerformanceActorContext,
    query: RawRecord = {},
  ): Promise<TechnicianPerformanceResult> {
    const operatorUserId = parseOptionalUuid(query.operatorUserId, "invalid_operator_user_id", "operatorUserId");
    const from = parseOptionalDate(query.from, "invalid_from", "from");
    const to = parseOptionalDate(query.to, "invalid_to", "to");

    if (from && to && from > to) {
      throw new TechnicianPerformanceError(
        400,
        "TECHNICIAN_PERFORMANCE_FILTER_INVALID",
        "invalid_window",
        "from must be before or equal to to.",
      );
    }

    const readScope = await this.readScopeFor(actor);
    const result = await this.repository.getPerformance({
      tenantId: actor.tenantId, operatorUserId, from, to, readScope,
      readableUsers: async (userIds) => {
        const reach = await this.reachUsers({ tenantId: actor.tenantId, actorUserId: actor.userId, userIds });
        return userIds.filter(id => canReadUserTarget(reach.actorScope, reach.scopeOf(id), isSamePerson(id, actor.userId))); // usuario-alvo=desempenho-tecnico
      },
    });

    // Técnico pedido EXPLICITAMENTE sem OS atribuída na janela → linha zerada com completionRate=null
    // (nunca 0 fabricado, nunca lista vazia enganosa). NÃO se aplica quando operatorUserId não foi pedido
    // (aí a lista vazia é honesta: nenhum técnico tem OS atribuída).
    if (operatorUserId && result.items.length === 0) {
      const zero: TechnicianPerformanceRow = {
        operatorUserId,
        assignedCount: 0,
        completedCount: 0,
        cancelledCount: 0,
        completionRate: null,
      };

      return { items: [zero] };
    }

    return result;
  }
}

const memoryRepository = new InMemoryTechnicianPerformanceRepository();
let defaultServicePromise: Promise<TechnicianPerformanceService> | undefined;

export function createMemoryTechnicianPerformanceService(): TechnicianPerformanceService {
  return new TechnicianPerformanceService(memoryRepository, defaultReadScopeFor);
}

export async function createDefaultTechnicianPerformanceService(): Promise<TechnicianPerformanceService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryTechnicianPerformanceService();
  }

  defaultServicePromise ??= createPrismaTechnicianPerformanceService();

  return defaultServicePromise;
}

// O InMemory é STATELESS (lê o singleton de work_orders, resetado por resetWorkOrderRuntimeForTests) — só
// o cache do service Prisma precisa ser limpo aqui.
export function resetTechnicianPerformanceRuntimeForTests(): void {
  defaultServicePromise = undefined;
}

async function createPrismaTechnicianPerformanceService(): Promise<TechnicianPerformanceService> {
  const { createPrismaTechnicianPerformanceRepository } = await import("./technician-performance-prisma.repository.js");

  return new TechnicianPerformanceService(await createPrismaTechnicianPerformanceRepository(), defaultReadScopeFor);
}
