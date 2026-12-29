import { randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import { LegacyArchiveError } from "../legacy-archive/legacy-archive.service.js";
import { LegacyProcessPhotoGateway } from "../legacy-archive/legacy-process-photos.js";
import type { ImpoundRepository } from "./impound.repository.js";
import { getMemoryImpoundRepositoryForTests } from "./impound.service.js";
import { ImpoundError } from "./impound.types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Actor = { readonly tenantId: string; readonly userId: string };

export type LegacyInspectionPosition = {
  readonly yardId: string;
  readonly transferSeq: number;
};

export type LegacyInspectionConfirmation = LegacyInspectionPosition & {
  readonly id: string;
  readonly userId: string;
  readonly confirmedAt: Date;
  readonly availablePhotoCount: number;
  readonly openedPhotoCount: number;
};

export type LegacyInspectionSnapshot = LegacyInspectionPosition & {
  readonly confirmation: LegacyInspectionConfirmation | null;
};

export type SaveLegacyInspection = LegacyInspectionPosition & {
  readonly tenantId: string;
  readonly processId: string;
  readonly userId: string;
  readonly availablePhotoCount: number;
  readonly openedPhotoCount: number;
};

export interface LegacyInspectionRepository {
  findCurrent(tenantId: string, processId: string): Promise<LegacyInspectionSnapshot | null>;
  save(input: SaveLegacyInspection): Promise<LegacyInspectionConfirmation | null>;
}

export function sameLegacyInspectionPosition(
  confirmation: LegacyInspectionPosition,
  process: LegacyInspectionPosition,
): boolean {
  return confirmation.yardId === process.yardId && confirmation.transferSeq === process.transferSeq;
}

function processNotFound(): ImpoundError {
  return new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
}

function normalizeOpenedIds(value: unknown): Set<string> {
  if (!Array.isArray(value) || value.length === 0 || !value.every((id) => typeof id === "string" && UUID.test(id))) {
    throw new ImpoundError(422, "IMPOUND_INVALID", "legacy_inspection_opened_photos_invalid", "Informe as fotos abertas na conferência.", "opened_photo_ids");
  }
  return new Set((value as string[]).map((id) => id.toLowerCase()));
}

export class LegacyInspectionService {
  constructor(
    private readonly repository: LegacyInspectionRepository,
    private readonly photos: Pick<LegacyProcessPhotoGateway, "listServableProcessPhotos" | "openServableProcessPhoto">,
    private readonly scopes: UserAccessScopeReader,
  ) {}

  private async findAccessibleProcess(actor: Actor, normalizedId: string): Promise<LegacyInspectionSnapshot> {
    const process = UUID.test(normalizedId) ? await this.repository.findCurrent(actor.tenantId, normalizedId) : null;
    if (!process) throw processNotFound();
    const scope = await resolveActorAccessScope(this.scopes, actor);
    if (!canAccessScopedResource(scope, { yardId: process.yardId })) throw processNotFound();
    return process;
  }

  async current(actor: Actor, processId: string): Promise<LegacyInspectionConfirmation | null> {
    const process = await this.findAccessibleProcess(actor, processId.toLowerCase());
    return process.confirmation;
  }

  async confirm(actor: Actor, processId: string, openedPhotoIds: unknown): Promise<LegacyInspectionConfirmation> {
    const { tenantId, userId } = actor;
    const normalizedId = processId.toLowerCase();
    const process = await this.findAccessibleProcess(actor, normalizedId);
    if (process.confirmation) return process.confirmation;

    // A lista da FA1 filtra as fotos de entrada. A abertura confirma arquivo, integridade e tipo pelos bytes.
    const listed = await this.photos.listServableProcessPhotos(tenantId, normalizedId, "auction_package");
    const availableIds = new Set<string>();
    for (const photo of listed) {
      if (!photo.available) continue;
      try {
        await this.photos.openServableProcessPhoto(tenantId, normalizedId, photo.id, "auction_package");
        availableIds.add(photo.id);
      } catch (error) {
        if (!(error instanceof LegacyArchiveError) || error.statusCode !== 404) throw error;
      }
    }
    if (availableIds.size === 0) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "legacy_inspection_missing", "Não há foto de entrada disponível do sistema antigo.");
    }
    const openedIds = normalizeOpenedIds(openedPhotoIds);
    if ([...openedIds].some((id) => !availableIds.has(id))) {
      throw new ImpoundError(422, "IMPOUND_INVALID", "legacy_inspection_opened_photos_invalid", "Informe somente fotos de entrada disponíveis deste processo.", "opened_photo_ids");
    }

    const confirmation = await this.repository.save({
      tenantId, processId: normalizedId, userId, yardId: process.yardId, transferSeq: process.transferSeq,
      availablePhotoCount: availableIds.size, openedPhotoCount: openedIds.size,
    });
    if (!confirmation) throw processNotFound();
    return confirmation;
  }
}

export class MemoryLegacyInspectionRepository implements LegacyInspectionRepository {
  private readonly confirmations = new Map<string, LegacyInspectionConfirmation>();

  constructor(private readonly impound: Pick<ImpoundRepository, "findProcessById" | "listEvents">) {}

  private async position(tenantId: string, processId: string): Promise<LegacyInspectionPosition | null> {
    const events = await this.impound.listEvents(tenantId, processId);
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process?.yardId) return null;
    const transfer = [...events].reverse().find((event) => {
      if (event.type !== "YARD_TRANSFER") return false;
      const payload = event.payload;
      const phase = payload && typeof payload === "object" && "phase" in payload ? payload.phase : undefined;
      return phase == null || phase === "received";
    });
    return { yardId: process.yardId, transferSeq: transfer?.seq ?? 0 };
  }

  async findCurrent(tenantId: string, processId: string): Promise<LegacyInspectionSnapshot | null> {
    const position = await this.position(tenantId, processId);
    if (!position) return null;
    const existing = this.confirmations.get(`${tenantId}:${processId}`);
    return { ...position, confirmation: existing && sameLegacyInspectionPosition(existing, position) ? existing : null };
  }

  async save(input: SaveLegacyInspection): Promise<LegacyInspectionConfirmation | null> {
    const position = await this.position(input.tenantId, input.processId);
    if (!position || !sameLegacyInspectionPosition(input, position)) return null;
    const key = `${input.tenantId}:${input.processId}`;
    const existing = this.confirmations.get(key);
    if (existing && sameLegacyInspectionPosition(existing, position)) return existing;
    const confirmation = {
      ...position, id: existing?.id ?? randomUUID(), userId: input.userId, confirmedAt: new Date(),
      availablePhotoCount: input.availablePhotoCount, openedPhotoCount: input.openedPhotoCount,
    };
    this.confirmations.set(key, confirmation);
    return confirmation;
  }
}

let memoryRepository: MemoryLegacyInspectionRepository | undefined;

export function getMemoryLegacyInspectionRepository(): MemoryLegacyInspectionRepository {
  return memoryRepository ??= new MemoryLegacyInspectionRepository(getMemoryImpoundRepositoryForTests());
}

export function resetMemoryLegacyInspectionRepositoryForTests(): void {
  memoryRepository = undefined;
}

export async function createDefaultLegacyInspectionService(): Promise<LegacyInspectionService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    // A importação de fotos históricas só tem armazenamento no runtime Prisma.
    const photos = new LegacyProcessPhotoGateway({ findPhotoProcess: async () => null, listProcessAttachments: async () => [] });
    return new LegacyInspectionService(getMemoryLegacyInspectionRepository(), photos, getMemoryUserAccessScopeStoreForTests());
  }
  const [{ prisma }, { PrismaLegacyInspectionRepository, createLegacyInspectionPhotoGateway }, { RlsUserAccessScopeRepository }] =
    await Promise.all([
      import("../../database/prisma.js"),
      import("./impound.legacy-inspection-prisma.repository.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"),
    ]);
  return new LegacyInspectionService(
    new PrismaLegacyInspectionRepository(prisma), await createLegacyInspectionPhotoGateway(prisma), new RlsUserAccessScopeRepository(prisma),
  );
}
