import { getMemoryImpoundRepositoryForTests } from "../../src/modules/impound/impound.service.js";
import type { PhotoPosition } from "../../src/modules/impound/impound.intake.types.js";
import type { ImpoundActorContext } from "../../src/modules/impound/impound.types.js";

export async function seedInspectionPhoto(
  actor: ImpoundActorContext,
  processId: string,
  position: PhotoPosition,
  stored: {
    readonly fileUrl?: string;
    readonly fileName?: string;
    readonly contentType?: string;
    readonly sizeBytes?: number;
    readonly checksumSha256?: string;
    readonly storageProvider?: string;
    readonly storageKey?: string;
  } = {},
): Promise<void> {
  const repository = getMemoryImpoundRepositoryForTests();
  const inspection = await repository.findInspectionByProcess(actor.tenantId, processId);
  if (!inspection) throw new Error("test seed requires an intake inspection");
  await repository.addInspectionPhoto({
    tenantId: actor.tenantId,
    processId,
    inspectionId: inspection.id,
    stage: "ENTRY",
    position,
    fileUrl: stored.fileUrl ?? "local://test-fixture",
    fileName: stored.fileName,
    contentType: stored.contentType,
    sizeBytes: stored.sizeBytes,
    checksumSha256: stored.checksumSha256,
    storageProvider: stored.storageProvider,
    storageKey: stored.storageKey,
    actorId: actor.userId,
    occurredAt: new Date(),
  });
}

