import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { workOrderReadWhere } from "../work-orders/work-order-yard-scope.js";
import { computeTechnicianPerformance } from "./technician-performance.compute.js";
import type {
  TechnicianPerformanceInput,
  TechnicianPerformanceResult,
  WorkOrderPerformanceRow,
} from "./technician-performance.types.js";
import type { TechnicianPerformanceRepository } from "./technician-performance.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

function performanceWhere(input: TechnicianPerformanceInput) {
  return { tenant_id: input.tenantId, ...workOrderReadWhere(input.readScope) }; // OS-PATIO:desempenho
}

// As duas consultas repetem o recorte da OS. Só os ids agrupados passam à leitura de alcance.
export class PrismaTechnicianPerformanceRepository implements TechnicianPerformanceRepository {
  constructor(private readonly client: PrismaExecutor) {}

  protected read<T>(_tenantId: string, query: (tx: PrismaExecutor) => Promise<T>): Promise<T> {
    return query(this.client);
  }

  private async candidates(input: TechnicianPerformanceInput): Promise<string[]> {
    if (input.operatorUserId) return [input.operatorUserId];
    const groups = await this.read(input.tenantId, tx => tx.workOrder.groupBy({
      by: ["assigned_user_id"],
      where: { ...performanceWhere(input), assigned_user_id: { not: null } },
    }));
    return groups.flatMap(row => row.assigned_user_id ? [row.assigned_user_id] : []);
  }

  async getPerformance(input: TechnicianPerformanceInput): Promise<TechnicianPerformanceResult> {
    // O alcance abre a própria leitura RLS. Não reservar uma conexão enquanto espera outra.
    const allowed = await input.readableUsers(await this.candidates(input));
    const workOrders = await this.read(input.tenantId, tx => tx.workOrder.findMany({
      where: { ...performanceWhere(input), assigned_user_id: { in: [...allowed] } },
      select: { assigned_user_id: true, status: true, created_at: true },
    }));

    const rows: WorkOrderPerformanceRow[] = workOrders.map((workOrder) => ({
      operatorUserId: workOrder.assigned_user_id as string,
      status: workOrder.status,
      createdAt: workOrder.created_at,
    }));

    return {
      items: computeTechnicianPerformance(rows, {
        operatorUserId: input.operatorUserId,
        from: input.from,
        to: input.to,
      }),
    };
  }
}

export class RlsPrismaTechnicianPerformanceRepository extends PrismaTechnicianPerformanceRepository {
  constructor(private readonly prismaClient: PrismaClient) {
    super(prismaClient);
  }

  protected override read<T>(tenantId: string, query: (tx: PrismaExecutor) => Promise<T>): Promise<T> {
    return withTenantRls(this.prismaClient, tenantId, query);
  }
}

export async function createPrismaTechnicianPerformanceRepository(): Promise<RlsPrismaTechnicianPerformanceRepository> {
  const { prisma } = await import("../../database/prisma.js");

  return new RlsPrismaTechnicianPerformanceRepository(prisma);
}
