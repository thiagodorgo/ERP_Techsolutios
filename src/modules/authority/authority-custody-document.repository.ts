import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { InMemoryAuthorityRemovalRepository } from "./authority-removal.repository.js";
import type { AuthorityCustodyDocumentScopeRepository } from "./authority-custody-document.types.js";

// O escopo da autoridade é PROVENIÊNCIA, nunca texto livre nem campo do corpo:
// credencial -> solicitação de remoção -> OS -> custódia.
export class InMemoryAuthorityCustodyDocumentScopeRepository implements AuthorityCustodyDocumentScopeRepository {
  constructor(
    private readonly removals: InMemoryAuthorityRemovalRepository,
    private readonly impound: Pick<ImpoundRepository, "findProcessById">,
  ) {}

  async hasProcessAccess(tenantId: string, credentialId: string, processId: string): Promise<boolean> {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process?.serviceOrderId) return false;
    return this.removals
      .readForTests()
      .some(
        (row) =>
          row.tenantId === tenantId &&
          row.credentialId === credentialId &&
          row.workOrderId === process.serviceOrderId,
      );
  }
}

export class PrismaAuthorityCustodyDocumentScopeRepository implements AuthorityCustodyDocumentScopeRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  async hasProcessAccess(tenantId: string, credentialId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ found: boolean }>>`
        SELECT true AS found
        FROM impound_processes ip
        JOIN authority_removal_requests arr
          ON arr.tenant_id = ip.tenant_id
         AND arr.work_order_id = ip.service_order_id
         AND arr.credential_id = ${credentialId}::uuid
        WHERE ip.tenant_id = ${tenantId}::uuid
          AND ip.id = ${processId}::uuid
        LIMIT 1
      `;
      return rows.length === 1;
    });
  }
}
