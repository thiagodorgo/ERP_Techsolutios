import type { LegacyInspectionConfirmation as ConfirmationRow, Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { ChecklistError } from "../checklists/checklist.types.js";
import { createChecklistStorageProviderByName } from "../checklists/storage/checklist-storage.factory.js";
import { legacyArchiveNotFound } from "../legacy-archive/legacy-archive.service.js";
import { LegacyProcessPhotoGateway } from "../legacy-archive/legacy-process-photos.js";
import {
  sameLegacyInspectionPosition,
  type LegacyInspectionConfirmation,
  type LegacyInspectionPosition,
  type LegacyInspectionRepository,
  type LegacyInspectionSnapshot,
  type SaveLegacyInspection,
} from "./impound.legacy-inspection.service.js";

export class PrismaLegacyInspectionRepository implements LegacyInspectionRepository {
  constructor(private readonly client: PrismaClient) {}

  findCurrent(tenantId: string, processId: string): Promise<LegacyInspectionSnapshot | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const position = await readPosition(tx, tenantId, processId);
      if (!position) return null;
      return { ...position, confirmation: await findConfirmation(tx, tenantId, processId, position) };
    }, { isolationLevel: "RepeatableRead" });
  }

  save(input: SaveLegacyInspection): Promise<LegacyInspectionConfirmation | null> {
    const { tenantId, processId } = input;
    return withTenantRls(this.client, tenantId, async (tx) => {
      // A mesma linha que a transferência trava. A verificação dos arquivos já terminou.
      await tx.$queryRaw`
        SELECT id FROM impound_processes
        WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
        FOR UPDATE
      `;
      const position = await readPosition(tx, tenantId, processId);
      if (!position || !sameLegacyInspectionPosition(input, position)) return null;
      const existing = await findConfirmation(tx, tenantId, processId, position);
      if (existing) return existing;

      const data = {
        yard_id: position.yardId,
        transfer_seq: position.transferSeq,
        confirmed_by: input.userId,
        confirmed_at: new Date(),
        available_photo_count: input.availablePhotoCount,
        opened_photo_count: input.openedPhotoCount,
      };
      const row = await tx.legacyInspectionConfirmation.upsert({
        where: { tenant_id_process_id: { tenant_id: tenantId, process_id: processId } },
        create: { tenant_id: tenantId, process_id: processId, ...data },
        update: data,
      });
      await tx.auditLog.create({ data: {
        tenant_id: tenantId,
        actor_user_id: input.userId,
        action: "impound.legacy_inspection_confirmed",
        entity: "impound_process",
        entity_id: processId,
        metadata: {
          yard_id: data.yard_id,
          transfer_seq: data.transfer_seq,
          available_photo_count: data.available_photo_count,
          opened_photo_count: data.opened_photo_count,
        },
      } });
      return toConfirmation(row);
    });
  }
}

async function readPosition(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<LegacyInspectionPosition | null> {
  // O número do evento evita revalidar uma conferência antiga quando o carro retorna ao pátio anterior.
  // O evento antigo de mudança de vaga entre pátios não tem `phase`; o fluxo atual registra `received`.
  const [position] = await tx.$queryRaw<LegacyInspectionPosition[]>`
    SELECT p.yard_id AS "yardId",
      COALESCE((
        SELECT MAX(e.seq) FROM custody_events e
        WHERE e.tenant_id = p.tenant_id AND e.process_id = p.id AND e.type = 'YARD_TRANSFER'
          AND (e.payload->>'phase' IS NULL OR e.payload->>'phase' = 'received')
      ), 0) AS "transferSeq"
    FROM impound_processes p
    WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${processId}::uuid AND p.yard_id IS NOT NULL
  `;
  return position ?? null;
}

async function findConfirmation(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  position: LegacyInspectionPosition,
): Promise<LegacyInspectionConfirmation | null> {
  const row = await tx.legacyInspectionConfirmation.findUnique({
    where: { tenant_id_process_id: { tenant_id: tenantId, process_id: processId } },
  });
  const confirmation = row && toConfirmation(row);
  return confirmation && sameLegacyInspectionPosition(confirmation, position) ? confirmation : null;
}

function toConfirmation(row: ConfirmationRow): LegacyInspectionConfirmation {
  return {
    id: row.id, yardId: row.yard_id, transferSeq: row.transfer_seq,
    userId: row.confirmed_by, confirmedAt: row.confirmed_at,
    availablePhotoCount: row.available_photo_count, openedPhotoCount: row.opened_photo_count,
  };
}

export async function createLegacyInspectionPhotoGateway(client: PrismaClient): Promise<LegacyProcessPhotoGateway> {
  const { PrismaLegacyArchiveReadRepository } = await import("../legacy-archive/legacy-archive-prisma.repository.js");
  return new LegacyProcessPhotoGateway(new PrismaLegacyArchiveReadRepository(client), async (provider, storageKey) => {
    try {
      return await createChecklistStorageProviderByName(provider).getObject({ storageKey });
    } catch (error) {
      if (error instanceof ChecklistError && error.statusCode === 404) throw legacyArchiveNotFound();
      throw error;
    }
  });
}
