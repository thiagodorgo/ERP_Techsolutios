import { randomUUID } from "node:crypto";

import { PRESENTATION_PROOF_ENTITY, requireStoredPresentationProofInMemory } from "./impound.presentation-proof.js";
import type { ImpoundRepository } from "./impound.repository.js";
import type { CustodyEventDraft } from "./impound.types.js";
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
  type ImpoundPresentationVersion,
  type PresentationHistory,
  presentationSnapshot,
  type PresentationListItem,
  type PresentationListResult,
  type PresentationState,
  type VoidPresentationInput,
} from "./impound.presentation.types.js";

import {
  repairNoticeConflict,
  type MarkDueInput,
  type ProcessNotification,
} from "./impound.notifications.types.js";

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
  findProofSubject(tenantId: string, presentationId: string): Promise<ImpoundPresentation | undefined>;
  history(tenantId: string, processId: string, presentationId: string): Promise<PresentationHistory | undefined>;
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
  private readonly versions: ImpoundPresentationVersion[] = [];

  constructor(
    private readonly impound: Pick<ImpoundRepository, "findProcessById" | "appendEvent" | "listEvents">,
    private readonly rescheduleNotification?: (tenantId: string, processId: string, notificationId: string, dueAt: Date) => void,
  ) {}

  private notificationProvider?: PresentationNotificationProvider;

  setNotificationProvider(provider: PresentationNotificationProvider | undefined): void {
    this.notificationProvider = provider;
  }

  async list(input: PresentationListQuery): Promise<PresentationListResult> {
    const scope = input.scope ?? organizationWideScope();
    const items: PresentationListItem[] = [];
    let overdueWithoutNotice = 0;
    const monthly = new Map<string, { month: string; onTime: number; late: number }>();
    for (const row of this.rows) {
      if (row.tenantId !== input.tenantId) continue;
      const overdue = isPresentationOverdue(row, input.now);
      const process = await this.impound.findProcessById(input.tenantId, row.processId);
      if (!process) continue;
      // segrecorte:f07b:lista-memoria predicate
      if (!canAccessScopedResource(scope, { yardId: process.yardId, authorityId: process.profileId })) continue;
      const notification = await this.matchNotification(input.tenantId, row);
      const notified = notification?.status === "ISSUED";
      if (overdue && !notified) overdueWithoutNotice++;
      if (row.presentedAt && !row.voidedAt) {
        const month = row.presentedAt.toISOString().slice(0, 7);
        const point = monthly.get(month) ?? { month, onTime: 0, late: 0 };
        if (row.presentedAt <= row.dueAt) point.onTime++;
        else point.late++;
        monthly.set(month, point);
      }
      if (input.overdue !== undefined && overdue !== input.overdue) continue;
      if (input.notified !== undefined && notified !== input.notified) continue;
      const state = derivePresentationState(row, input.now, notified);
      // OPEN e OVERDUE mantêm os recortes de prazo usados junto ao filtro notified.
      const deadlineState = derivePresentationState(row, input.now, false);
      const filterState = input.state === "NOTIFIED" ? state : deadlineState;
      if (input.state && input.state !== filterState) continue;
      const snapshot = this.currentVersion(row)?.snapshot;
      items.push({
        presentation: row,
        state,
        overdue,
        plate: snapshot ? snapshot.vehiclePlate ?? undefined : process.vehiclePlate,
        brand: snapshot ? snapshot.vehicleBrand ?? undefined : process.vehicleBrand,
        model: snapshot ? snapshot.vehicleModel ?? undefined : process.vehicleModel,
        color: snapshot ? snapshot.vehicleColor ?? undefined : process.vehicleColor,
        notification,
      });
    }
    items.sort((left, right) => {
      const byDueAt = left.presentation.dueAt.getTime() - right.presentation.dueAt.getTime();
      return byDueAt !== 0 ? byDueAt : compareUuid(left.presentation.id, right.presentation.id);
    });
    return {
      items: items.slice(input.offset, input.offset + input.limit),
      total: items.length,
      summary: { overdueWithoutNotice, monthly: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)) },
    };
  }

  private async matchNotification(tenantId: string, row: ImpoundPresentation): Promise<PresentationListItem["notification"]> {
    if (!this.notificationProvider || !row.notificationId) return undefined;
    const match = (await this.notificationProvider(tenantId, row.processId)).find(
      (candidate) => candidate.kind === "REPAIR_PRESENTATION_OVERDUE" && candidate.id === row.notificationId,
    );
    if (!match) return undefined;
    return { id: match.id, status: match.status, issuedAt: match.issuedAt, channel: match.channel, note: match.issueNote, proofId: match.issueProofId };
  }

  findByLinkedNotice(tenantId: string, processId: string, notificationId: string): ImpoundPresentation | undefined {
    return this.rows.find(row => row.tenantId === tenantId && row.processId === processId && row.notificationId === notificationId);
  }

  findRepairNoticeTarget(input: MarkDueInput, existingId?: string): ImpoundPresentation | undefined {
    const inProcess = this.rows.filter((row) => row.tenantId === input.tenantId && row.processId === input.processId);
    const owner = existingId ? inProcess.find((row) => row.notificationId === existingId) : undefined;
    const candidates = inProcess.filter((row) =>
      row !== owner && !row.presentedAt && !row.voidedAt &&
      (!input.presentationId || row.id === input.presentationId) &&
      row.dueAt.getTime() === input.dueAt.getTime(),
    );
    if (owner) {
      if (input.presentationId && input.presentationId !== owner.id && candidates.length > 0) {
        throw repairNoticeConflict();
      }
      return input.presentationId === owner.id ? owner : undefined;
    }
    if (candidates.length > 1 || candidates[0]?.notificationId) throw repairNoticeConflict();
    return candidates[0];
  }

  linkRepairNotice(presentation: ImpoundPresentation, notificationId: string): void {
    const index = this.rows.findIndex((row) => row.id === presentation.id && row.tenantId === presentation.tenantId);
    const current = this.rows[index];
    if (current && !current.notificationId) this.rows[index] = { ...current, notificationId };
  }

  async findProofSubject(tenantId: string, presentationId: string): Promise<ImpoundPresentation | undefined> {
    return this.rows.find(row => row.tenantId === tenantId && row.id === presentationId);
  }

  async history(tenantId: string, processId: string, presentationId: string): Promise<PresentationHistory | undefined> {
    const presentation = await this.findById(tenantId, processId, presentationId);
    if (!presentation) return undefined;
    const versions = this.versions.filter(row =>
      row.tenantId === tenantId && row.processId === processId && row.presentationId === presentationId,
    );
    const notification = await this.matchNotification(tenantId, presentation);
    if (notification?.status !== "ISSUED") return { presentation, versions, notification };
    const event = (await this.impound.listEvents(tenantId, processId)).find(candidate => {
      if (candidate.type !== "NOTIFICATION" || !candidate.payload || typeof candidate.payload !== "object") return false;
      const payload = candidate.payload as Record<string, unknown>;
      return payload.event === "issued" && payload.notificationId === notification.id;
    });
    return { presentation, versions, notification: { ...notification, issuedBy: event?.actorId } };
  }

  private currentVersion(row: ImpoundPresentation) {
    return this.versions.find(version => version.tenantId === row.tenantId
      && version.presentationId === row.id && version.version === row.version);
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
    const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../parties/process-party.service.js");
    const owners = await getMemoryProcessPartyRoleRepositoryForTests().findActiveByRole(input.tenantId, input.processId, "OWNER");
    const owner = [...owners].sort((left, right) =>
      right.effectiveAt.getTime() - left.effectiveAt.getTime() || compareUuid(right.id, left.id),
    )[0]?.snapshot;
    const address = owner?.contacts.find(contact => contact.kind === "ADDRESS");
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
    this.versions.push({
      id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
      presentationId: created.id, version: 1, kind: "ORIGINAL", recordedAt: now, recordedBy: input.actorId,
      snapshot: presentationSnapshot({
        vehiclePlate: process.vehiclePlate, vehicleBrand: process.vehicleBrand,
        vehicleModel: process.vehicleModel, vehicleColor: process.vehicleColor,
        vehicleChassis: process.vehicleChassis, vehicleRenavam: process.vehicleRenavam,
        ownerName: owner?.displayName ?? process.ownerName, ownerDocument: owner?.documentKey,
        ownerCnh: owner?.documents.find(document => document.type === "CNH")?.value,
        ownerPhone: owner?.contacts.find(contact => contact.kind === "PHONE")?.phone,
        ownerPostalCode: address?.postalCode ?? process.ownerPostalCode,
        ownerStreet: address?.street ?? process.ownerStreet,
        ownerNumber: address?.number ?? process.ownerNumber,
        ownerComplement: address?.complement ?? process.ownerComplement,
        ownerNeighborhood: address?.neighborhood ?? process.ownerNeighborhood,
        ownerCity: address?.city ?? process.ownerCity,
        ownerState: address?.state ?? process.ownerState,
        dueAt: release.repairDeadline.toISOString(),
      }),
    });
    this.rows.push(created);
    return created;
  }

  async complete(input: CompletePresentationInput): Promise<ImpoundPresentation> {
    const index = await this.requireProofForOpenPresentation(input);
    const current = this.rows[index];
    if (current.version !== input.expectedVersion) throw versionConflict();
    const updated: ImpoundPresentation = {
      ...current,
      presentedAt: input.presentedAt,
      presentedBy: input.actorId,
      presentedReason: input.reason,
      closureProofId: input.proofId,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
    return this.recordClosure(index, updated, {
      type: "PRESENTATION",
      payload: { event: "presented", dueAt: current.dueAt.toISOString(), presentedAt: input.presentedAt.toISOString() },
      occurredAt: input.presentedAt,
      actorId: input.actorId,
    });
  }

  async correct(input: CorrectPresentationInput): Promise<ImpoundPresentation> {
    const index = this.requireOpenIndex(input.tenantId, input.processId, input.presentationId);
    const current = this.rows[index];
    if (current.version !== input.expectedVersion) throw versionConflict();
    const previous = this.currentVersion(current)!;
    const dueAt = input.patch.dueAt ? new Date(input.patch.dueAt) : current.dueAt;
    const version: ImpoundPresentationVersion = {
      id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
      presentationId: current.id, version: current.version + 1, kind: "CORRECTION",
      snapshot: presentationSnapshot({ ...previous.snapshot, ...input.patch }),
      previousVersionId: previous.id, reason: input.reason, recordedBy: input.actorId, recordedAt: input.occurredAt,
    };
    const updated: ImpoundPresentation = {
      ...current,
      dueAt,
      version: current.version + 1,
      updatedBy: input.actorId,
      updatedAt: input.occurredAt,
    };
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
    this.versions.push(version);
    this.rows[index] = updated;
    if (current.notificationId && input.patch.dueAt) {
      this.rescheduleNotification?.(input.tenantId, input.processId, current.notificationId, dueAt);
    }
    return updated;
  }

  async void(input: VoidPresentationInput): Promise<ImpoundPresentation> {
    const index = await this.requireProofForOpenPresentation(input);
    const current = this.rows[index];
    if (current.version !== input.expectedVersion) throw versionConflict();
    const updated: ImpoundPresentation = {
      ...current,
      closureProofId: input.proofId,
      voidedAt: input.occurredAt,
      voidedBy: input.actorId,
      voidReason: input.reason,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
    return this.recordClosure(index, updated, {
      type: "PRESENTATION",
      payload: { event: "voided", dueAt: current.dueAt.toISOString(), hasNote: true },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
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
    const versions = this.versions.filter(row => row.presentationId === presentationId);
    return versions.slice(1).map(({ snapshot, reason, recordedBy }, index) => ({
      previousDueAt: versions[index].snapshot.dueAt, dueAt: snapshot.dueAt, reason, recordedBy,
    }));
  }

  private async recordClosure(index: number, updated: ImpoundPresentation, event: CustodyEventDraft) {
    const previous = this.rows[index];
    this.rows[index] = updated;
    try {
      await this.impound.appendEvent({ tenantId: updated.tenantId, processId: updated.processId, event });
      return updated;
    } catch (error) {
      this.rows[index] = previous;
      throw error;
    }
  }

  private async requireProofForOpenPresentation(input: CompletePresentationInput | VoidPresentationInput): Promise<number> {
    this.requireOpenIndex(input.tenantId, input.processId, input.presentationId);
    await requireStoredPresentationProofInMemory(input.tenantId, input.proofId, {
      entityType: PRESENTATION_PROOF_ENTITY, entityId: input.presentationId,
    });
    return this.requireOpenIndex(input.tenantId, input.processId, input.presentationId);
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

export function derivePresentationState(row: ImpoundPresentation, now: Date, notified: boolean): PresentationState {
  if (row.voidedAt) return "VOIDED";
  if (row.presentedAt) return "PRESENTED";
  if (notified) return "NOTIFIED";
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
