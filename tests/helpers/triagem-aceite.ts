import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

/** Completa o pedido como a triagem faria e o aceita pelo serviço de verdade. Devolve a OS que nasceu. */
export async function completarEAceitar(client: PrismaClient, tenantId: string, callId: string): Promise<string> {
  const { withTenantRls } = await import("../../src/database/rls.js");
  const { AuthorityRemovalQueueService } = await import("../../src/modules/authority/authority-removal-queue.service.js");
  const userId = await withTenantRls(client, tenantId, async (tx) => {
    const [user] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email) VALUES (${tenantId}::uuid, 'Quem aceita', ${`aceite-${randomUUID()}@example.test`}) RETURNING id::text`;
    await tx.$executeRaw`
      INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
      VALUES (${tenantId}::uuid, ${user!.id}::uuid, 'ORGANIZATION', ${user!.id}::uuid, ${user!.id}::uuid)`;
    await tx.$executeRaw`
      UPDATE authority_removal_requests SET owner_name = COALESCE(owner_name, 'Pessoa Sintética'),
             vehicle_model = COALESCE(vehicle_model, 'Modelo Sintético'), vehicle_color = COALESCE(vehicle_color, 'Prata'),
             address = CASE WHEN address IS NULL AND location_note IS NULL AND (latitude IS NULL OR longitude IS NULL)
                            THEN 'Rua Sintética, 1' ELSE address END
       WHERE tenant_id = ${tenantId}::uuid AND id = ${callId}::uuid`;
    return user!.id;
  });
  const service = new AuthorityRemovalQueueService(client);
  const actor = { tenantId, userId, canReceive: true, canReadPersonal: false };
  const { updatedAt } = await service.get(actor, callId);
  const aceito = await service.receive(actor, callId, new Date(updatedAt));
  if (!aceito.workOrderId) throw new Error("O aceite não criou a OS.");
  return aceito.workOrderId;
}
