import type { Prisma } from "@prisma/client";
import type {
  CTeTransportRouteRepository,
  CTeTransportRouteScope,
  StoredCteTransportRoute,
} from "./cte-transport-route.js";
import { FiscalDocumentError } from "./fiscal-document.types.js";

// Recebe o tx escopado do ato autorizado. Confirmação e reserva usam a mesma trava de processo.
export class PrismaCteTransportRouteRepository implements CTeTransportRouteRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async lockProcess({ tenantId, processId }: CTeTransportRouteScope): Promise<void> {
    const [process] = await this.tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
      FOR UPDATE
    `;
    if (!process) {
      throw new FiscalDocumentError(404, "NOT_FOUND", "cte_route_process_not_found",
        "Processo não encontrado para confirmação do trajeto.");
    }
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
