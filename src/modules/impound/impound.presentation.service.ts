import { env } from "../../config/env.js";
import { isTransientDbError } from "../../database/transient-db-error.js";
import { createLogger } from "../../infra/logging/logger.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import {
  canAccessScopedResource,
  resolveEffectiveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryImpoundRepositoryForTests } from "./impound.service.js";
import type { RepairOverdueNotice } from "./impound-exit.notifications.js";
import type { ImpoundRepository } from "./impound.repository.js";
import { NotificationError } from "./impound.notifications.types.js";
import {
  InMemoryPresentationRepository,
  type PresentationRepository,
} from "./impound.presentation.repository.js";
import {
  PresentationError,
  PRESENTATION_PERSONAL_FIELDS,
  PRESENTATION_SNAPSHOT_FIELDS,
  presentationSnapshot,
  type PresentationSnapshot,
  type ImpoundPresentation,
  type PresentationActorContext,
  type PresentationListResult,
  type PresentationState,
} from "./impound.presentation.types.js";
import { parseActDate, requirePresentationActEvidence, requirePresentationAuthor } from "./impound.presentation-proof.js";
import { parseRequiredUuid } from "./impound.validators.js";
import {
  createMemoryNotificationService,
  getMemoryNotificationRepositoryForTests,
  type NotificationService,
} from "./impound.notifications.service.js";

type RawRecord = Record<string, unknown>;

const OVERDUE_PAGE = 500;
const logger = createLogger();

export class PresentationService {
  constructor(
    private readonly repository: PresentationRepository,
    private readonly notificationService?: NotificationService,
    private readonly processReader?: Pick<ImpoundRepository, "findProcessById">,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly repairOverdueNotice?: RepairOverdueNotice,
  ) {}

  async list(
    actor: PresentationActorContext,
    query: RawRecord,
    now = new Date(),
  ): Promise<PresentationListResult> {
    const state = parseState(query.state);
    const notified = parseNotified(query.notified);
    const overdue = parseOverdue(query.overdue);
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
      overdue,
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

  async findProofSubject(actor: PresentationActorContext, presentationId: string) {
    const id = parseRequiredUuid(presentationId, "presentationId");
    if (!this.processReader || !this.accessScopes) throw scopeReaderUnavailable();
    const subject = await this.repository.findProofSubject(actor.tenantId, id);
    if (!subject) return undefined;
    await this.assertProcessAccess(actor, subject.processId);
    return { id: subject.id, closed: Boolean(subject.presentedAt || subject.voidedAt) };
  }

  async history(actor: PresentationActorContext, processId: string, presentationId: string) {
    const parsedProcessId = parseRequiredUuid(processId, "processId");
    const parsedPresentationId = parseRequiredUuid(presentationId, "presentationId");
    await this.assertProcessAccess(actor, parsedProcessId);
    const evidence = await this.repository.history(actor.tenantId, parsedProcessId, parsedPresentationId);
    if (!evidence) {
      throw new PresentationError(404, "PRESENTATION_NOT_FOUND", "presentation_not_found", "Presentation obligation was not found for this process.");
    }
    const allowPersonal = actor.permissions.includes("parties:read_personal");
    return {
      ...evidence,
      versions: evidence.versions.map(version => ({
        ...version,
        snapshot: presentationSnapshot(version.snapshot, allowPersonal),
      })),
    };
  }

  async create(
    actor: PresentationActorContext,
    processId: string,
  ): Promise<ImpoundPresentation> {
    requirePresentationAuthor(actor.userId);
    const parsedProcessId = parseRequiredUuid(processId, "processId");
    await this.assertProcessAccess(actor, parsedProcessId);
    return this.repository.createFromForRepairRelease({
      tenantId: actor.tenantId,
      processId: parsedProcessId,
      actorId: actor.userId,
    });
  }

  async complete(
    actor: PresentationActorContext,
    processId: string,
    presentationId: string,
    body: RawRecord = {},
  ): Promise<ImpoundPresentation> {
    const actorId = requirePresentationAuthor(actor.userId);
    await this.assertProcessAccess(actor, processId);
    const parsedProcessId = parseRequiredUuid(processId, "processId");
    const parsedPresentationId = parseRequiredUuid(presentationId, "presentationId");
    if (!await this.repository.findById(actor.tenantId, parsedProcessId, parsedPresentationId)) {
      throw new PresentationError(404, "PRESENTATION_NOT_FOUND", "presentation_not_found", "Presentation obligation was not found for this process.");
    }
    const evidence = requirePresentationActEvidence(body.reason ?? body.note, body.proofId);
    return this.repository.complete({
      tenantId: actor.tenantId,
      processId: parsedProcessId,
      presentationId: parsedPresentationId,
      presentedAt: parseActDate(body.occurredAt),
      actorId,
      expectedVersion: parseExpectedVersion(body.expected_version),
      ...evidence,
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
    requirePresentationAuthor(actor.userId);
    const patch = parseCorrectionPatch(body);
    if (!actor.permissions.includes("parties:read_personal")
        && [...PRESENTATION_PERSONAL_FIELDS].some(field => Object.hasOwn(patch, field))) {
      throw new PresentationError(403, "PRESENTATION_FORBIDDEN", "personal_data_permission_required", "Personal data permission is required.");
    }
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 5 || reason.length > 500) {
      throw new PresentationError(400, "PRESENTATION_INVALID", "invalid_correction_reason", "reason must contain between 5 and 500 characters.");
    }
    const expectedVersion = parseExpectedVersion(Object.hasOwn(body, "patch") ? body.expectedVersion : body.expected_version);
    await this.assertProcessAccess(actor, parsedProcessId);
    return this.repository.correct({
      tenantId: actor.tenantId,
      processId: parsedProcessId,
      presentationId: parsedPresentationId,
      patch,
      reason,
      expectedVersion,
      actorId: actor.userId,
      occurredAt: now,
    });
  }

  async notify(actor: PresentationActorContext, processId: string, presentationId: string, body: RawRecord) {
    requirePresentationAuthor(actor.userId);
    await this.assertProcessAccess(actor, processId);
    if (!this.notificationService) throw new PresentationError(503, "PRESENTATION_UNAVAILABLE", "notification_unavailable", "Notification service is unavailable.");
    const id = parseRequiredUuid(presentationId, "presentationId");
    const notificationId = parseRequiredUuid(body.notificationId, "notificationId");
    const issuedAt = parseActDate(body.occurredAt);
    return this.notificationService.issueForPresentation(actor, processId, id, notificationId, {
      ...body, issued_at: issuedAt.toISOString(),
    });
  }

  async void(
    actor: PresentationActorContext,
    processId: string,
    presentationId: string,
    body: RawRecord,
  ): Promise<ImpoundPresentation> {
    const actorId = requirePresentationAuthor(actor.userId);
    await this.assertProcessAccess(actor, processId);
    const evidence = requirePresentationActEvidence(body.reason, body.proofId, "invalid_void_reason");
    return this.repository.void({
      tenantId: actor.tenantId,
      processId: parseRequiredUuid(processId, "processId"),
      presentationId: parseRequiredUuid(presentationId, "presentationId"),
      ...evidence,
      occurredAt: parseActDate(body.occurredAt),
      actorId,
      expectedVersion: parseExpectedVersion(body.expected_version),
    });
  }

  // B-GRV-VARREDURA-DIARIA-500 — percorre TODAS as páginas (cursor por id): a vencida já marcada continua candidata até
  // a reapresentação, então uma página só deixava as demais sem marcação. A marcação segue a ordem do vencimento: a
  // notificação é uma por processo, e quem tem duas obrigações vencidas recebe a do prazo mais antigo.
  async markOverdueTenant(tenantId: string, now = new Date()): Promise<number> {
    if (!this.notificationService) return 0;
    const overdue: Array<Pick<ImpoundPresentation, "id" | "processId" | "dueAt">> = [];
    let afterId: string | undefined;
    for (;;) {
      const page = await this.repository.listOverdueCandidates(
        tenantId,
        now,
        OVERDUE_PAGE,
        afterId,
      );
      for (const { id, processId, dueAt } of page) overdue.push({ id, processId, dueAt });
      if (page.length < OVERDUE_PAGE) break;
      afterId = page[page.length - 1].id;
    }
    overdue.sort((left, right) => left.dueAt.getTime() - right.dueAt.getTime());

    let marked = 0;
    let failed = 0;
    let firstFailure: { processId: string; error: unknown } | undefined;
    let infrastructureFailure: unknown;
    let notificationFailure: NotificationError | undefined;
    for (const candidate of overdue) {
      try {
        // B-SAIDA-SEM-AUTORIZACAO (avisos) — aviso por OBRIGAÇÃO (a marca é única por processo): o segundo reparo
        // atrasado do mesmo veículo avisa de novo. Sai ANTES da marca, que recusa o segundo com conflito (o aviso legal
        // do primeiro fica preservado). A fábrica engole a própria falha e a chave por obrigação não duplica.
        if (this.repairOverdueNotice) {
          await this.repairOverdueNotice({ tenantId, processId: candidate.processId, presentationId: candidate.id, dueAt: candidate.dueAt, now });
        }
        const result =
          await this.notificationService.markRepairPresentationOverdue(
            tenantId,
            candidate.processId,
            candidate.dueAt,
            now,
            undefined,
            candidate.id,
          ).catch((error: unknown) => {
            if (
              error instanceof NotificationError &&
              error.code === "NOTIFICATION_CONFLICT" &&
              error.reason === "repair_presentation_notice_conflict"
            ) return false;
            throw error;
          });
        if (result) marked += 1;
      } catch (error) {
        failed += 1; // isola a obrigação que lança; as demais seguem
        firstFailure ??= { processId: candidate.processId, error };
        if (isTransientDbError(error)) infrastructureFailure ??= error;
        if (error instanceof NotificationError) notificationFailure ??= error;
      }
    }
    if (infrastructureFailure) throw infrastructureFailure;
    // Se toda marcação falhou, um erro inesperado da notificação impede o registro de saúde da organização.
    if (notificationFailure && failed === overdue.length) throw notificationFailure;
    if (firstFailure) {
      logger.warn(
        {
          tenantId,
          failed,
          processId: firstFailure.processId,
          err: firstFailure.error instanceof Error ? firstFailure.error.name : "error",
        },
        "impound.notify-due: reapresentações vencidas sem marcação nesta varredura; serão tentadas na próxima",
      );
    }
    return marked;
  }

  private async assertProcessAccess(actor: PresentationActorContext, processId: string): Promise<void> {
    if (!this.processReader || !this.accessScopes) throw scopeReaderUnavailable();
    const scope = await this.resolveScope(actor);
    const process = await this.processReader.findProcessById(actor.tenantId, parseRequiredUuid(processId, "processId"))
      .catch(handleScopeReaderError);
    // segrecorte:f07b:processo predicate
    if (!process || !canAccessScopedResource(scope, { yardId: process.yardId, authorityId: process.profileId })) {
      throw new PresentationError(404, "PRESENTATION_NOT_FOUND", "presentation_not_found", "Presentation obligation was not found for this process.");
    }
  }

  private async resolveScope(actor: PresentationActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) throw scopeReaderUnavailable();
    return resolveEffectiveActorAccessScope(this.accessScopes, actor).catch(handleScopeReaderError);
  }
}

function handleScopeReaderError(error: unknown): never {
  if (isTransientDbError(error)) throw scopeReaderUnavailable();
  throw error;
}

function scopeReaderUnavailable(): PresentationError {
  return new PresentationError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
}

const memoryRepository = new InMemoryPresentationRepository(
  getMemoryImpoundRepositoryForTests(),
  (tenantId, processId, notificationId, dueAt) =>
    getMemoryNotificationRepositoryForTests().rescheduleRepairNotice(tenantId, processId, notificationId, dueAt),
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
  return new PresentationService(memoryRepository, notificationService, getMemoryImpoundRepositoryForTests(), getMemoryUserAccessScopeStoreForTests());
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
    { createRepairOverdueNotice, readYardApprovers },
    { createDefaultNotificationService: createDefaultGenericNotificationService },
  ] = await Promise.all([
    import("./impound.presentation-prisma.repository.js"),
    import("./impound.notifications.service.js"),
    import("./impound-prisma.repository.js"),
    import("../../database/prisma.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
    import("./impound-exit.notifications.js"),
    import("../notifications/notification.service.js"),
  ]);
  return new PresentationService(
    await createPrismaPresentationRepository(),
    await createDefaultNotificationService(),
    await createPrismaImpoundRepository(),
    new RlsUserAccessScopeRepository(prisma),
    createRepairOverdueNotice({ readAudience: readYardApprovers(prisma), notifications: createDefaultGenericNotificationService }),
  );
}

function parseCorrectionPatch(body: RawRecord): PresentationSnapshot {
  if (!Object.hasOwn(body, "patch")) return { dueAt: parseDueAt(body.due_at).toISOString() };
  const raw = body.patch;
  const invalid = () => new PresentationError(400, "PRESENTATION_INVALID", "invalid_correction_patch", "patch must contain valid presentation fields.");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
  const entries = Object.entries(raw);
  if (entries.length === 0) throw invalid();
  const patch: PresentationSnapshot = {};
  for (const [key, value] of entries) {
    const field = PRESENTATION_SNAPSHOT_FIELDS.find(candidate => candidate === key);
    if (!field) throw invalid();
    if (field === "dueAt" || (field === "releasedAt" && value !== null)) {
      patch[field] = parseDueAt(value).toISOString();
    } else {
      if (value !== null && (typeof value !== "string" || value.length > 500)) throw invalid();
      patch[field] = value;
    }
  }
  return patch;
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
    value === "NOTIFIED" ||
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

function parseOverdue(value: unknown): boolean | undefined {
  if (value === undefined || value === "") return undefined;
  if (value === "true" || value === true) return true;
  if (value === "false" || value === false) return false;
  throw new PresentationError(
    400,
    "PRESENTATION_INVALID",
    "invalid_overdue",
    "overdue must be true or false.",
  );
}

function parseExpectedVersion(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
    throw new PresentationError(400, "PRESENTATION_INVALID", "invalid_expected_version", "expected_version must be a positive integer.");
  }
  return raw;
}
