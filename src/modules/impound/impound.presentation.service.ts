import { env } from "../../config/env.js";
import { getMemoryImpoundRepositoryForTests } from "./impound.service.js";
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
    const raw = await this.repository.list({
      tenantId: actor.tenantId,
      state,
      limit: notified === undefined ? pageSize : 10_000,
      offset: notified === undefined ? (page - 1) * pageSize : 0,
      now,
    });
    if (!this.notificationService) return raw;
    const enriched = await Promise.all(
      raw.items.map(async (item) => {
        const match = (
          await this.notificationService!.list(
            actor,
            item.presentation.processId,
          )
        ).find(
          (row) =>
            row.kind === "REPAIR_PRESENTATION_OVERDUE" &&
            row.dueAt.getTime() === item.presentation.dueAt.getTime(),
        );
        return {
          ...item,
          notification: match
            ? {
                id: match.id,
                status: match.status,
                issuedAt: match.issuedAt,
                channel: match.channel,
                note: match.issueNote,
              }
            : undefined,
        };
      }),
    );
    const filtered =
      notified === undefined
        ? enriched
        : enriched.filter(
            (item) => (item.notification?.status === "ISSUED") === notified,
          );
    return notified === undefined
      ? { items: filtered, total: raw.total }
      : {
          items: filtered.slice((page - 1) * pageSize, page * pageSize),
          total: filtered.length,
        };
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
    return this.repository.complete({
      tenantId: actor.tenantId,
      processId: parseRequiredUuid(processId, "processId"),
      presentationId: parseRequiredUuid(presentationId, "presentationId"),
      presentedAt: now,
      actorId: actor.userId,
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
}

const memoryRepository = new InMemoryPresentationRepository(
  getMemoryImpoundRepositoryForTests(),
);
let defaultServicePromise: Promise<PresentationService> | undefined;
export function createMemoryPresentationService(
  notificationService?: NotificationService,
) {
  return new PresentationService(memoryRepository, notificationService);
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
  ] = await Promise.all([
    import("./impound.presentation-prisma.repository.js"),
    import("./impound.notifications.service.js"),
  ]);
  return new PresentationService(
    await createPrismaPresentationRepository(),
    await createDefaultNotificationService(),
  );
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
