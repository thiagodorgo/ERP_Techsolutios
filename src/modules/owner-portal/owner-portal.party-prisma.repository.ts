import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { PrismaPartyRepository } from "../parties/party-prisma.repository.js";
import { PartyError } from "../parties/party.types.js";
import { PrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { recordPayerForProcess } from "./owner-portal.party.repository.js";
import type { OwnerPortalPartyRepository, OwnerPortalPayerWriteResult, RecordOwnerPortalPayer } from "./owner-portal.party.types.js";

export class PrismaOwnerPortalPartyRepository implements OwnerPortalPartyRepository {
  constructor(private readonly client: PrismaClient) {}

  async record(input: RecordOwnerPortalPayer) {
    try {
      return await this.recordInTransaction(input);
    } catch (error) {
      // Processos distintos podem tentar cadastrar o mesmo documento. A restrição de documento
      // único decide quem cria a pessoa. Reabra a unidade para reutilizar a pessoa já persistida.
      if (!(error instanceof PartyError) || error.reason !== "duplicate_document") throw error;
      return this.recordInTransaction(input);
    }
  }

  private recordInTransaction(input: RecordOwnerPortalPayer): Promise<OwnerPortalPayerWriteResult> {
    const { tenantId, processId } = input;
    return withTenantRls(this.client, tenantId, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM impound_processes
        WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) return "refused";
      return recordPayerForProcess(input, {
        parties: new PrismaPartyRepository(tx),
        findPartyId: async (scope, payer) => {
          const known = await tx.party.findFirst({
            where: { tenant_id: scope, document_type: payer.documentType, document_key: payer.documentKey },
            select: { id: true, canonical_party_id: true },
          });
          return known?.canonical_party_id ?? known?.id;
        },
        roles: new PrismaProcessPartyRoleRepository(tx),
        appendAudit: async (audit) => {
          await tx.portalAccessLog.create({
            data: {
              tenant_id: tenantId,
              portal: audit.portal,
              action: audit.action,
              outcome: audit.outcome,
              process_id: processId,
              ip_hash: audit.ipHash,
              user_agent: audit.userAgent,
              occurred_at: audit.occurredAt,
            },
          });
        },
      });
    }, { isolationLevel: "ReadCommitted" });
  }
}
