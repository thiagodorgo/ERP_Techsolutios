import { randomUUID } from "node:crypto";

import type { ImpoundRepository } from "./impound.repository.js";
import {
  canAccessScopedResource,
  type EffectiveUserAccessScope,
} from "../core-saas/access-scope/user-access-scope.js";
import {
  PresentationError,
  type CompletePresentationInput,
  type CorrectPresentationInput,
  type CreatePresentationInput,
  type ImpoundPresentation,
  type PresentationListItem,
  type PresentationListResult,
  type PresentationState,
  type VoidPresentationInput,
} from "./impound.presentation.types.js";

import type { ProcessNotification } from "./impound.notifications.types.js";

export type PresentationListQuery = {
  readonly tenantId: string;
  readonly state?: PresentationState;
  readonly notified?: boolean;
  readonly overdue?: boolean;
  readonly limit: number;
  readonly offset: number;
  readonly now: Date;
  readonly scope?: EffectiveUserAccessScope;
};

export type PresentationNotificationProvider = (
  tenantId: string,
  processId: string,
) => Promise<readonly ProcessNotification[]>;

export type CloseOpenForReleaseInput = {
  readonly tenantId: string;
  readonly releaseId: string;
  readonly presentedAt: Date;
  readonly actorId?: string;
};

export interface PresentationRepository {
  list(input: PresentationListQuery): Promise<PresentationListResult>;
  findById(tenantId: string, processId: string, presentationId: string): Promise<ImpoundPresentation | undefined>;
  createFromForRepairRelease(input: CreatePresentationInput): Promise<ImpoundPresentation>;
  complete(input: CompletePresentationInput): Promise<ImpoundPresentation>;
  correct(input: CorrectPresentationInput): Promise<ImpoundPresentation>;
  void(input: VoidPresentationInput): Promise<ImpoundPresentation>;
  // B-GRV-VARREDURA-DIARIA-500 — página por cursor (ordem por `id`, só `id > afterId`).
  listOverdueCandidates(tenantId: string, now: Date, limit: number, afterId?: string): Promise<readonly ImpoundPresentation[]>;
  // B-SAIDA-SEM-AUTORIZACAO (avisos) — volta do reparo fecha a obrigação aberta da liberação; 0 linhas não lança erro.
  closeOpenForRelease(input: CloseOpenForReleaseInput): Promise<void>;
  reset?(): void;
}

type ReleaseSubject = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly kind: string;
  readonly status: string;
  readonly repairDeadline?: Date;
};

export class InMemoryPresentationRepository implements PresentationRepository {
  private readonly rows: ImpoundPresentation[] = [];
  private readonly releases: ReleaseSubject[] = [];
  private readonly versions: Array<{
    readonly presentationId: string;
    readonly previousDueAt: string;
    readonly dueAt: string;
    readonly reason: string;
    readonly recordedBy: string;
  }> = [];

  constructor(private readonly impound: Pick<ImpoundRepository, "findProcessById" | "appendEvent">) {}

  private notificationProvider?: PresentationNotificationProvider;

  setNotificationProvider(provider: PresentationNotificationProvider | undefined): void {
    this.notificationProvider = provider;
  }

  async list(input: PresentationListQuery): Promise<PresentationListResult> {
    const scope = input.scope ?? organizationWideScope();
    const items: PresentationListItem[] = [];
    for (const row of this.rows) {
      if (row.tenantId !== input.tenantId) continue;
      const state = derivePresentationState(row, input.now);
      if (input.state && state !== input.state) continue;
      if (input.overdue !== undefined && isPresentationOverdue(row, input.now) !== input.overdue) continue;
      const process = await this.impound.findProcessById(input.tenantId, row.processId);
      if (!process) continue;
      if (!canAccessScopedResource(scope, { yardId: process.yardId })) continue;
      const notification = await this.matchNotification(input.tenantId, row);
      if (input.notified === true && notification?.status !== "ISSUED") continue;
      if (input.notified === false && notification?.status === "ISSUED") continue;
      items.push({
        presentation: row,
        state,
        overdue: isPresentationOverdue(row, input.now),
        plate: process.vehiclePlate,
        brand: process.vehicleBrand,
        model: process.vehicleModel,
        color: process.vehicleColor,
        notification,
      });
    }
    items.sort((left, right) => {
      const byDueAt = left.presentation.dueAt.getTime() - right.presentation.dueAt.getTime();
      return byDueAt !== 0 ? byDueAt : compareUuid(left.presentation.id, right.presentation.id);
    });
    return { items: items.slice(input.offset, input.offset + input.limit), total: items.length };
  }

  private async matchNotification(tenantId: string, row: ImpoundPresentation): Promise<PresentationListItem["notification"]> {
    if (!this.notificationProvider) return undefined;
    const match = (await this.notificationProvider(tenantId, row.processId)).find(
      (candidate) => candidate.kind === "REPAIR_PRESENTATION_OVERDUE" && candidate.dueAt.getTime() === row.dueAt.getTime(),
    );
    if (!match) return undefined;
    return { id: match.id, status: match.status, issuedAt: match.issuedAt, channel: match.channel, note: match.issueNote };
  }

  async findById(tenantId: string, processId: string, presentationId: string): Promise<ImpoundPresentation | undefined> {
    return this.rows.find((row) => row.tenantId === tenantId && row.processId === processId && row.id === presentationId);
  }

  async createFromForRepairRelease(input: CreatePresentationInput): Promise<ImpoundPresentation> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) throw notFound();
    if (process.status !== "RELEASED_FOR_REPAIR") {
      throw new PresentationError(409, "PRESENTATION_CONFLICT", "process_not_released_for_repair", "Only a process released for repair can receive a presentation obligation.");
    }
    const release = this.releases.find(
      (candidate) => candidate.tenantId === input.tenantId && candidate.processId === input.processId && candidate.kind === "FOR_REPAIR" && candidate.status === "AUTHORIZED",
    );
    if (!release?.repairDeadline) {
      throw new PresentationError(409, "PRESENTATION_CONFLICT", "for_repair_release_not_found", "No active for-repair release with a deadline was found for this process.");
    }
    const existing = this.rows.find((row) => row.tenantId === input.tenantId && row.releaseId === release.id);
    if (existing) return existing;
    const now = new Date();
    const created: ImpoundPresentation = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      releaseId: release.id,
      dueAt: release.repairDeadline,
      version: 1,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.push(created);
    return created;
  }

  async complete(input: CompletePresentationInput): Promise<ImpoundPresentation> {
    const index = this.requireOpenIndex(input.tenantId, input.processId, input.presentationId);
    const current = this.rows[index];
    const updated: ImpoundPresentation = {
      ...current,
      presentedAt: input.presentedAt,
      presentedBy: input.actorId,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
    this.rows[index] = updated;
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: "PRESENTATION",
        payload: { event: "presented", dueAt: current.dueAt.toISOString(), presentedAt: input.presentedAt.toISOString() },
        occurredAt: input.presentedAt,
        actorId: input.actorId,
      },
    });
    return updated;
  }

  async correct(input: CorrectPresentationInput): Promise<ImpoundPresentation> {
    const index = this.requireOpenIndex(input.tenantId, input.processId, input.presentationId);
    const current = this.rows[index];
    if (current.version !== input.expectedVersion) throw versionConflict();
    this.versions.push({
      presentationId: current.id,
      previousDueAt: current.dueAt.toISOString(),
      dueAt: input.dueAt.toISOString(),
      reason: input.reason,
      recordedBy: input.actorId,
    });
    const updated: ImpoundPresentation = {
      ...current,
      dueAt: input.dueAt,
      version: current.version + 1,
      updatedBy: input.actorId,
      updatedAt: input.occurredAt,
    };
    this.rows[index] = updated;
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: "PRESENTATION",
        payload: { event: "due_at_corrected", previousVersion: current.version, version: updated.version },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return updated;
  }

  async void(input: VoidPresentationInput): Promise<ImpoundPresentation> {
    const index = this.requireOpenIndex(input.tenantId, input.processId, input.presentationId);
    const current = this.rows[index];
    const updated: ImpoundPresentation = {
      ...current,
      voidedAt: input.occurredAt,
      voidedBy: input.actorId,
      voidReason: input.reason,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
    this.rows[index] = updated;
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "PRESENTATION", payload: { event: "voided", dueAt: current.dueAt.toISOString(), reason: input.reason }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return updated;
  }

  async listOverdueCandidates(tenantId: string, now: Date, limit: number, afterId?: string): Promise<readonly ImpoundPresentation[]> {
    return this.rows
      .filter((row) => row.tenantId === tenantId && !row.presentedAt && !row.voidedAt && row.dueAt.getTime() < startOfSaoPauloDay(now).getTime())
      .filter((row) => afterId === undefined || row.id > afterId)
      .sort((left, right) => (left.id < right.id ? -1 : 1))
      .slice(0, limit);
  }

  async closeOpenForRelease(input: CloseOpenForReleaseInput): Promise<void> {
    const index = this.rows.findIndex(
      (row) => row.tenantId === input.tenantId && row.releaseId === input.releaseId && !row.presentedAt && !row.voidedAt,
    );
    if (index < 0) return;
    const current = this.rows[index];
    this.rows[index] = {
      ...current,
      presentedAt: input.presentedAt,
      presentedBy: input.actorId,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
  }

  registerForRepairReleaseForTests(release: ReleaseSubject): void {
    this.releases.push(release);
  }

  listVersionsForTests(presentationId: string) {
    return this.versions
      .filter((row) => row.presentationId === presentationId)
      .map(({ previousDueAt, dueAt, reason, recordedBy }) => ({ previousDueAt, dueAt, reason, recordedBy }));
  }

  private requireOpenIndex(tenantId: string, processId: string, presentationId: string): number {
    const index = this.rows.findIndex((row) => row.tenantId === tenantId && row.processId === processId && row.id === presentationId);
    if (index < 0) throw notFound();
    if (this.rows[index].presentedAt || this.rows[index].voidedAt) {
      throw new PresentationError(409, "PRESENTATION_CONFLICT", "presentation_closed", "The presentation obligation is already closed.");
    }
    return index;
  }

  reset(): void {
    this.rows.length = 0;
    this.releases.length = 0;
    this.versions.length = 0;
  }
}

export function startOfSaoPauloDay(now: Date): Date {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });
  const today = format.format(now);
  let low = now.getTime() - 172800000;
  let high = now.getTime();
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (format.format(new Date(middle)) === today) high = middle;
    else low = middle;
  }
  return new Date(high);
}

export function isPresentationOverdue(row: ImpoundPresentation, now: Date): boolean {
  return !row.presentedAt && !row.voidedAt && row.dueAt.getTime() < startOfSaoPauloDay(now).getTime();
}

export function derivePresentationState(row: ImpoundPresentation, now: Date): PresentationState {
  if (row.voidedAt) return "VOIDED";
  if (row.presentedAt) return "PRESENTED";
  return row.dueAt.getTime() < startOfSaoPauloDay(now).getTime() ? "OVERDUE" : "OPEN";
}

function compareUuid(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function notFound(): PresentationError {
  return new PresentationError(404, "PRESENTATION_NOT_FOUND", "presentation_not_found", "Presentation obligation was not found for this process.");
}

function versionConflict(): PresentationError {
  return new PresentationError(409, "PRESENTATION_CONFLICT", "presentation_version_conflict", "Presentation obligation changed; reload it before correcting the deadline.");
}

function organizationWideScope(): EffectiveUserAccessScope {
  return {
    organizationWide: true,
    branchIds: new Set(),
    yardIds: new Set(),
    teamIds: new Set(),
    authorityIds: new Set(),
  };
}
