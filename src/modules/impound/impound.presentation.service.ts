import { env } from "../../config/env.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryImpoundRepositoryForTests } from "./impound.service.js";
import type { ImpoundRepository } from "./impound.repository.js";
import {
  InMemoryPresentationRepository,
  type PresentationRepository,
} from "./impound.presentation.repository.js";
import {
  PresentationError,
  type ImpoundPresentation,
  type PresentationActorContext,
  type PresentationListResult,
  type PresentationState,
} from "./impound.presentation.types.js";
import { parseRequiredUuid } from "./impound.validators.js";
import {
  createMemoryNotificationService,
  type NotificationService,
} from "./impound.notifications.service.js";

type RawRecord = Record<string, unknown>;

export class PresentationService {
  constructor(
    private readonly repository: PresentationRepository,
    private readonly notificationService?: NotificationService,
    private readonly processReader?: Pick<ImpoundRepository, "findProcessById">,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  async list(
    actor: PresentationActorContext,
    query: RawRecord,
    now = new Date(),
  ): Promise<PresentationListResult> {
    const state = parseState(query.state);
    const notified = parseNotified(query.notified);
    const page = parsePositiveInteger(query.page, 1, 10_000);
    const pageSize = parsePositiveInteger(
      query.page_size ?? query.pageSize,
      25,
      100,
    );
    return this.repository.list({
      tenantId: actor.tenantId,
      state,
      notified,
      limit: pageSize,
      offset: (page - 1) * pageSize,
      now,
      scope: await this.resolveScope(actor),
    });
  }

  async findById(
    tenantId: string,
    processId: string,
    presentationId: string,
  ): Promise<ImpoundPresentation | undefined> {
    return this.repository.findById(tenantId, processId, presentationId);
  }

  async create(
    actor: PresentationActorContext,
    processId: string,
  ): Promise<ImpoundPresentation> {
    return this.repository.createFromForRepairRelease({
      tenantId: actor.tenantId,
      processId: parseRequiredUuid(processId, "processId"),
      actorId: actor.userId,
    });
  }

  async complete(
    actor: PresentationActorContext,
    processId: string,
    presentationId: string,
    now = new Date(),
  ): Promise<ImpoundPresentation> {
    await this.assertProcessAccess(actor, processId);
    return this.repository.complete({
      tenantId: actor.tenantId,
      processId: parseRequiredUuid(processId, "processId"),
      presentationId: parseRequiredUuid(presentationId, "presentationId"),
      presentedAt: now,
      actorId: actor.userId,
    });
  }

  async correct(
    actor: PresentationActorContext,
    processId: string,
    presentationId: string,
    body: RawRecord,
    now = new Date(),
  ): Promise<ImpoundPresentation> {
    const parsedProcessId = parseRequiredUuid(processId, "processId");
    const parsedPresentationId = parseRequiredUuid(presentationId, "presentationId");
    const dueAt = parseDueAt(body.due_at);
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 5 || reason.length > 500) {
      throw new PresentationError(400, "PRESENTATION_INVALID", "invalid_correction_reason", "reason must contain between 5 and 500 characters.");
    }
    const expectedVersion = body.expected_version;
    if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw new PresentationError(400, "PRESENTATION_INVALID", "invalid_expected_version", "expected_version must be a positive integer.");
    }
    await this.assertProcessAccess(actor, parsedProcessId);
    return this.repository.correct({
      tenantId: actor.tenantId,
      processId: parsedProcessId,
      presentationId: parsedPresentationId,
      dueAt,
      reason,
      expectedVersion,
      actorId: actor.userId,
      occurredAt: now,
    });
  }

  async void(
    actor: PresentationActorContext,
    processId: string,
    presentationId: string,
    body: RawRecord,
    now = new Date(),
  ): Promise<ImpoundPresentation> {
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 1 || reason.length > 500)
      throw new PresentationError(
        400,
        "PRESENTATION_INVALID",
        "invalid_void_reason",
        "reason must contain between 1 and 500 characters.",
      );
    return this.repository.void({
      tenantId: actor.tenantId,
      processId: parseRequiredUuid(processId, "processId"),
      presentationId: parseRequiredUuid(presentationId, "presentationId"),
      reason,
      occurredAt: now,
      actorId: actor.userId,
    });
  }

  async markOverdueTenant(tenantId: string, now = new Date()): Promise<number> {
    if (!this.notificationService) return 0;
    const candidates = await this.repository.listOverdueCandidates(
      tenantId,
      now,
      500,
    );
    let marked = 0;
    for (const candidate of candidates) {
      const result =
        await this.notificationService.markRepairPresentationOverdue(
          tenantId,
          candidate.processId,
          candidate.dueAt,
          now,
        );
      if (result) marked += 1;
    }
    return marked;
  }

  private async assertProcessAccess(actor: PresentationActorContext, processId: string): Promise<void> {
    if (!this.processReader) return;
    const process = await this.processReader.findProcessById(actor.tenantId, parseRequiredUuid(processId, "processId"));
    if (!process || !canAccessScopedResource(await this.resolveScope(actor), { yardId: process.yardId })) {
      throw new PresentationError(404, "PRESENTATION_NOT_FOUND", "presentation_not_found", "Presentation obligation was not found for this process.");
    }
  }

  private async resolveScope(actor: PresentationActorContext): Promise<EffectiveUserAccessScope> {
    if (this.accessScopes) return resolveActorAccessScope(this.accessScopes, actor);
    return {
      organizationWide: true,
      branchIds: new Set(),
      yardIds: new Set(),
      teamIds: new Set(),
      authorityIds: new Set(),
    };
  }
}

const memoryRepository = new InMemoryPresentationRepository(
  getMemoryImpoundRepositoryForTests(),
);
let defaultServicePromise: Promise<PresentationService> | undefined;
export function createMemoryPresentationService(
  notificationService?: NotificationService,
) {
  memoryRepository.setNotificationProvider(
    notificationService
      ? (tenantId, processId) =>
          notificationService.list(
            {
              tenantId,
              userId: "memory-presentation",
              roles: [],
              permissions: [],
            },
            processId,
          )
      : undefined,
  );
  return new PresentationService(memoryRepository, notificationService, getMemoryImpoundRepositoryForTests());
}
export function getMemoryPresentationRepositoryForTests() {
  return memoryRepository;
}
export async function createDefaultPresentationService(): Promise<PresentationService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma")
    return createMemoryPresentationService(createMemoryNotificationService());
  defaultServicePromise ??= createPrismaPresentationService();
  return defaultServicePromise;
}
export function resetPresentationRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}
async function createPrismaPresentationService(): Promise<PresentationService> {
  const [
    { createPrismaPresentationRepository },
    { createDefaultNotificationService },
    { createPrismaImpoundRepository },
    { prisma },
    { RlsUserAccessScopeRepository },
  ] = await Promise.all([
    import("./impound.presentation-prisma.repository.js"),
    import("./impound.notifications.service.js"),
    import("./impound-prisma.repository.js"),
    import("../../database/prisma.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  return new PresentationService(
    await createPrismaPresentationRepository(),
    await createDefaultNotificationService(),
    await createPrismaImpoundRepository(),
    new RlsUserAccessScopeRepository(prisma),
  );
}

function parseDueAt(value: unknown): Date {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PresentationError(400, "PRESENTATION_INVALID", "invalid_due_at", "due_at must be a valid instant.");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new PresentationError(400, "PRESENTATION_INVALID", "invalid_due_at", "due_at must be a valid instant.");
  }
  return parsed;
}
function parseState(value: unknown): PresentationState | undefined {
  if (value === undefined || value === "") return undefined;
  if (
    value === "OPEN" ||
    value === "OVERDUE" ||
    value === "PRESENTED" ||
    value === "VOIDED"
  )
    return value;
  throw new PresentationError(
    400,
    "PRESENTATION_INVALID",
    "invalid_state",
    "state is not allowed.",
  );
}
function parsePositiveInteger(
  value: unknown,
  fallback: number,
  maximum: number,
): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum)
    throw new PresentationError(
      400,
      "PRESENTATION_INVALID",
      "invalid_pagination",
      "pagination value is invalid.",
    );
  return parsed;
}
function parseNotified(value: unknown): boolean | undefined {
  if (value === undefined || value === "") return undefined;
  if (value === "true" || value === true) return true;
  if (value === "false" || value === false) return false;
  throw new PresentationError(
    400,
    "PRESENTATION_INVALID",
    "invalid_notified",
    "notified must be true or false.",
  );
}
