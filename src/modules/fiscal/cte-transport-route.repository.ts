import { withTenantRls } from "../../database/rls.js";
import { canAccessScopedResource, scopeFromPersistedRows } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { Prisma, type PrismaClient } from "@prisma/client";
import type {
  CTeTransportRouteRepository,
  CTeTransportRouteScope,
  StoredCteTransportRoute,
} from "./cte-transport-route.js";
import { FiscalDocumentError } from "./fiscal-document.types.js";
import { lockFiscalActorScope } from "./fiscal.service.js";

// Recebe o tx escopado do ato autorizado. Confirmação e reserva usam a mesma trava de processo.
export class PrismaCteTransportRouteRepository implements CTeTransportRouteRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async lockProcess(scope: CTeTransportRouteScope): Promise<void> {
    await this.readProcessYard(scope, true);
  }

  async readProcessYard({ tenantId, processId }: CTeTransportRouteScope, lock: boolean): Promise<string | null> {
    const [process] = await this.tx.$queryRaw<Array<{ yard_id: string | null }>>`
      SELECT yard_id FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
      ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
    `;
    if (!process) {
      throw cteRouteProcessNotFound();
    }
    return process.yard_id;
  }

  async findLatest({ tenantId, processId }: CTeTransportRouteScope): Promise<StoredCteTransportRoute | null> {
    const row = await this.tx.fiscalCteTransportConfirmation.findFirst({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: { version: "desc" },
    });
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      processId: row.process_id,
      version: row.version,
      confirmedByUserId: row.confirmed_by_user_id,
      confirmedAt: row.confirmed_at,
      origin: { city: row.origin_city, uf: row.origin_uf, ibge: row.origin_ibge },
      destination: { city: row.destination_city, uf: row.destination_uf, ibge: row.destination_ibge },
    };
  }

  async insert(confirmation: StoredCteTransportRoute): Promise<void> {
    await this.tx.fiscalCteTransportConfirmation.create({
      data: {
        tenant_id: confirmation.tenantId,
        process_id: confirmation.processId,
        version: confirmation.version,
        confirmed_by_user_id: confirmation.confirmedByUserId,
        confirmed_at: confirmation.confirmedAt,
        origin_city: confirmation.origin.city,
        origin_uf: confirmation.origin.uf,
        origin_ibge: confirmation.origin.ibge,
        destination_city: confirmation.destination.city,
        destination_uf: confirmation.destination.uf,
        destination_ibge: confirmation.destination.ibge,
      },
    });
  }
}

export type CteTransportRouteAction<T> = (repository: CTeTransportRouteRepository) => Promise<T>;

export type CteTransportRouteWork = <T>(
  scope: CTeTransportRouteScope,
  userId: string,
  write: boolean,
  action: CteTransportRouteAction<T>,
) => Promise<T>;

export function prismaCteTransportRouteWork(client: PrismaClient): CteTransportRouteWork {
  return (scope, userId, write, action) => withTenantRls(client, scope.tenantId,
    (tx) => runCteTransportRouteInTx(tx, scope, userId, write, action), { isolationLevel: "ReadCommitted" });
}

export async function runCteTransportRouteInTx<T>(
  tx: Prisma.TransactionClient,
  scope: CTeTransportRouteScope,
  userId: string,
  write: boolean,
  action: CteTransportRouteAction<T>,
): Promise<T> {
  const repository = new PrismaCteTransportRouteRepository(tx);
  const yardId = await repository.readProcessYard(scope, write);
  if (!yardId || (write && !await lockFiscalActorScope(tx, { tenantId: scope.tenantId, userId }, yardId))) {
    throw cteRouteProcessNotFound();
  }
  const reach = await resolveCanonicalUserAccessScopes(tx, userId, scope.tenantId)
    .then(scopeFromPersistedRows).catch(() => { throw cteRouteProcessNotFound(); });
  if (!canAccessScopedResource(reach, { yardId })) throw cteRouteProcessNotFound();
  return action(repository);
}

function cteRouteProcessNotFound() {
  return new FiscalDocumentError(404, "NOT_FOUND", "cte_route_process_not_found",
    "Processo não encontrado para confirmação do trajeto.");
}
