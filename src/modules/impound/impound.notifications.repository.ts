import { randomUUID } from "node:crypto";
import {
  NOTIFICATION_PROOF_ENTITY,
  requirePresentationActEvidence,
  requirePresentationAuthor,
  requireStoredPresentationProofInMemory,
  validateRepairIssueDate,
} from "./impound.presentation-proof.js";
import type { InMemoryPresentationRepository } from "./impound.presentation.repository.js";

import { FEDERAL_DEFAULTS } from "../jurisdiction/jurisdiction.defaults.js";
import type { ProfileScope } from "../jurisdiction/jurisdiction.types.js";
import {
  emptyTrailCounts,
  normalizePlateQuery,
  plateMatches,
  type QueueVehicleSummary,
  type ToNotifyCandidate,
  type ToNotifySnapshot,
  type TrailCounts,
  type TrailPage,
  type TrailQuery,
} from "./impound.notification-queue.js";
import {
  buildDispatchEventPayload,
  countDelivery,
  matchesDeliveryFilter,
  summarizeDeliveryByNotification,
  summarizeDelivery,
  type DeliveryCounts,
} from "./impound.notification-dispatch.js";
import type { NotificationDispatchRepository } from "./impound.notification-dispatch.repository.js";
import type { NotificationDispatch } from "./impound.notification-dispatch.types.js";
import type { ImpoundAccessScopeFilter } from "./impound-prisma.repository.js";
import type { ImpoundRepository } from "./impound.repository.js";
import type { CanonicalValue, ImpoundProcess } from "./impound.types.js";
import {
  NotificationError,
  repairNoticeConflict,
  type IssueNotificationInput,
  type ListNotificationsInput,
  type MarkDueInput,
  type MarkDueResult,
  type NotificationScheduleContext,
  type ProcessLocation,
  type ProcessNotification,
  type RegisterPerformedNotificationInput,
  type RegisterPerformedOutcome,
  type WaiveNotificationInput,
} from "./impound.notifications.types.js";

// Ação do CustodyEvent NOTIFICATION (discrimina a sub-transição no payload, já que uma MESMA notificação encadeia
// eventos ao ser marcada DEVIDA e ao ser emitida/dispensada).
export type NotificationEventAction = "due" | "issued" | "waived";

// Payload canônico do CustodyEvent NOTIFICATION (I2). §allowlist §2.8 ESTRITA: { event, kind, notificationId,
// dueAt, status, channel? } — ZERO recipient_ref/PII/endereço/tenant_id/process UUID. recipient_ref (já
// minimizado) NÃO entra aqui nem no audit. dueAt = string ISO (canonicalJson exige money/data como string).
export function buildNotificationEventPayload(
  notification: ProcessNotification,
  action: NotificationEventAction,
): CanonicalValue {
  const payload: { [key: string]: CanonicalValue } = {
    event: action,
    kind: notification.kind,
    notificationId: notification.id,
    dueAt: notification.dueAt.toISOString(),
    status: notification.status,
  };
  if (notification.channel) {
    payload.channel = notification.channel;
  }
  return payload;
}

export interface NotificationRepository {
  listNotifications(input: ListNotificationsInput): Promise<readonly ProcessNotification[]>;
  findNotificationById(tenantId: string, notificationId: string): Promise<ProcessNotification | undefined>;
  // Materializa UM marco DEVIDO (idempotente por (tenant,process,kind), sob lock do processo + append NOTIFICATION).
  markDue(input: MarkDueInput): Promise<MarkDueResult>;
  // DUE→ISSUED (carimba issued_at/channel/recipient_ref) + append NOTIFICATION na MESMA tx.
  issue(input: IssueNotificationInput): Promise<ProcessNotification>;
  // B-LEG-M05-06 F1 — registra uma OWNER_INITIAL EFETIVAMENTE REALIZADA antes do marco: cria ISSUED direto +
  // Attachment + evento issued + outbox + 1º envio (POSTAL/SNE), tudo na MESMA tx. Linha existente ⇒ already_registered.
  registerPerformed(input: RegisterPerformedNotificationInput): Promise<RegisterPerformedOutcome>;
  // Localização mínima do processo (pátio/autoridade) para autorizar o ato ANTES de ler regime/datas (R1 C2).
  loadProcessLocation(tenantId: string, processId: string): Promise<ProcessLocation | undefined>;
  // DUE→WAIVED (fundamento) + append NOTIFICATION na MESMA tx.
  waive(input: WaiveNotificationInput): Promise<ProcessNotification>;
  // Contexto de agendamento (impound_processes + jurisdiction_profiles). undefined = processo inexistente.
  loadScheduleContext(tenantId: string, processId: string): Promise<NotificationScheduleContext | undefined>;
  // Candidatos do SWEEP: entered_at set, frozen_at NULL, status != JUDICIAL_HOLD, scope PUBLIC_AGREEMENT. Prisma-only
  // (o sweep é gated por persistence=prisma); o InMemory devolve [] (os testes InMemory chamam markDueProcess direto).
  // B-GRV-VARREDURA-DIARIA-500 — página por cursor: ordem por `id` (imutável) e só `id > afterId`, para a varredura
  // alcançar todos os processos e não só os primeiros `limit`.
  listNotificationCandidates(tenantId: string, limit: number, afterId?: string): Promise<readonly string[]>;
  // B-SEG-RECORTE-PATIO F07a — `scope` é OBRIGATÓRIO nas cinco leituras abaixo: quem chama decide o alcance.
  // `{}` = organização inteira; dimensões presentes e vazias = nenhuma linha.
  // B-LEG-M01-08 — filas da organização, só leitura. O retrato dos processos que correm o rito + a trilha
  // deles alimenta "Veículos a Notificar"; a trilha paginada no servidor alimenta "Notificações".
  loadToNotifySnapshot(tenantId: string, scope: ImpoundAccessScopeFilter): Promise<ToNotifySnapshot>;
  listTrail(tenantId: string, query: TrailQuery, scope: ImpoundAccessScopeFilter): Promise<TrailPage>;
  countTrailByStatus(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter): Promise<TrailCounts>;
  // B-LEG-M08-05 (E4.5) — quantas notificações aguardam retorno e quantas voltaram sem entrega (tipo e placa).
  countTrailByDelivery(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter): Promise<DeliveryCounts>;
  preferredChannel(tenantId: string, scope: ImpoundAccessScopeFilter): Promise<ProcessNotification["channel"]>;
  reset?(): void;
}

// B-SEG-RECORTE-PATIO F07a — espelho em memória de `buildImpoundAccessScopeSql`: sem dimensão = organização inteira;
// dimensões presentes e vazias = nenhum processo.
function isProcessInScope(process: Pick<ImpoundProcess, "yardId" | "branchId" | "profileId">, scope: ImpoundAccessScopeFilter): boolean {
  if (scope.allowedYardIds === undefined && scope.allowedBranchIds === undefined && scope.allowedProfileIds === undefined) return true;
  return (process.yardId !== undefined && (scope.allowedYardIds ?? []).includes(process.yardId))
    || (process.branchId !== undefined && (scope.allowedBranchIds ?? []).includes(process.branchId))
    || (scope.allowedProfileIds ?? []).includes(process.profileId);
}

type StoredProfile = {
  readonly scope: ProfileScope;
  readonly ownerNotifDays: number;
  readonly noticeEdictDay: number;
};

// InMemory (espelha a lógica do Prisma repo 1:1; a corrida/idempotência REAL roda no teste DB-gated). Compõe o
// impound repo de MEMÓRIA para (a) ler o processo (t0/frozen/status/profile) e (b) ENCADEAR o CustodyEvent na
// cadeia existente (reusa impound.appendEvent — NÃO duplica a lógica probatória). Perfis são injetados por teste.
export class InMemoryNotificationRepository implements NotificationRepository {
  private readonly notifications: ProcessNotification[] = [];
  private readonly profiles = new Map<string, StoredProfile>();
  private readonly regimeByProcess = new Map<string, StoredProfile>();

  // B-LEG-M08-05 (E1.5) — o repositório de envios em memória, para a emissão criar o envio nº 1 ANTES de marcar
  // ISSUED: se o envio falhar, a notificação continua DUE (espelho da transação única do Prisma). E4.3: a linha
  // nasce por `insertFirst` (sem evento) e o `dispatched` é encadeado aqui, logo depois do `issued`.
  constructor(
    private readonly impound: Pick<ImpoundRepository, "appendEvent" | "findProcessById" | "listProcesses">,
    private readonly dispatches?: Pick<NotificationDispatchRepository, "insertFirst"> & Partial<Pick<NotificationDispatchRepository, "listByNotifications">>,
    private readonly presentations?: () => Pick<InMemoryPresentationRepository, "findByLinkedNotice" | "findRepairNoticeTarget" | "linkRepairNotice">,
  ) {}

  async listNotifications(input: ListNotificationsInput): Promise<readonly ProcessNotification[]> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    // B-LEG-M05-06 F1 (R2-1882) — guarda organizacional de EXISTÊNCIA: processo ausente no tenant das claims (ID
    // inexistente ou de outra organização) ⇒ 404 uniforme, mesmo com lista vazia. O recorte de pátio (F07a) é do serviço, antes daqui.
    if (!process) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const financialInstitutionName = process.financialInstitutionName;
    return this.notifications
      .filter((notification) => notification.tenantId === input.tenantId && notification.processId === input.processId)
      .sort((left, right) => left.dueAt.getTime() - right.dueAt.getTime())
      .map((notification) => ({ ...notification, financialInstitutionName }));
  }

  async loadProcessLocation(tenantId: string, processId: string): Promise<ProcessLocation | undefined> {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process) return undefined;
    return { yardId: process.yardId, authorityId: process.profileId };
  }

  async registerPerformed(input: RegisterPerformedNotificationInput): Promise<RegisterPerformedOutcome> {
    // Defesa em profundidade: o ato só registra OWNER_INITIAL (o serviço fixa o kind; o corpo nunca o fornece).
    if (input.kind !== "OWNER_INITIAL") {
      throw new NotificationError(400, "NOTIFICATION_INVALID", "kind_not_allowed", "Only OWNER_INITIAL can be registered as performed.");
    }
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const existingPerformedRow = this.notifications.find(
      (notification) => notification.tenantId === input.tenantId && notification.processId === input.processId && notification.kind === input.kind,
    );
    if (existingPerformedRow) return { outcome: "already_registered" } as const;
    const now = new Date();
    const performedStatus = "ISSUED" as const;
    const notification: ProcessNotification = {
      id: input.notificationId,
      tenantId: input.tenantId,
      processId: input.processId,
      kind: input.kind,
      status: performedStatus,
      dueAt: input.dueAt,
      issuedAt: input.issuedAt,
      channel: input.channel,
      recipientRef: input.recipientRef,
      issueNote: input.issueNote,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    let firstDispatch: NotificationDispatch | undefined;
    if (input.firstDispatch) {
      if (!this.dispatches) {
        throw new NotificationError(503, "NOTIFICATION_UNAVAILABLE", "dispatch_repository_unavailable", "Dispatch repository is unavailable.");
      }
      firstDispatch = await this.dispatches.insertFirst({
        ...input.firstDispatch,
        tenantId: input.tenantId,
        processId: input.processId,
        notificationId: input.notificationId,
        notificationKind: input.kind,
        channel: input.channel,
        sentAt: input.issuedAt,
      });
    }
    this.notifications.push(notification);
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "NOTIFICATION", payload: buildNotificationEventPayload(notification, "issued"), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    if (firstDispatch) {
      await this.impound.appendEvent({
        tenantId: input.tenantId,
        processId: input.processId,
        event: { type: "NOTIFICATION", payload: buildDispatchEventPayload(input.kind, firstDispatch, "dispatched"), occurredAt: input.occurredAt, actorId: input.actorId },
      });
    }
    return { outcome: "created", notification };
  }

  async findNotificationById(tenantId: string, notificationId: string): Promise<ProcessNotification | undefined> {
    return this.notifications.find((notification) => notification.tenantId === tenantId && notification.id === notificationId);
  }

  async markDue(input: MarkDueInput): Promise<MarkDueResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Idempotência por (tenant, process, kind) — espelha o índice único raw-only. 2ª marcação do MESMO kind = no-op.
    const existing = this.notifications.find(
      (notification) => notification.tenantId === input.tenantId && notification.processId === input.processId && notification.kind === input.kind,
    );
    const presentations = input.kind === "REPAIR_PRESENTATION_OVERDUE" ? this.presentations?.() : undefined;
    const target = presentations?.findRepairNoticeTarget(input, existing?.id);
    if (target && existing && !target.notificationId && existing.dueAt.getTime() !== input.dueAt.getTime()) {
      throw repairNoticeConflict();
    }
    if (input.presentationId && !target) return { created: false };
    if (existing) {
      if (target && !target.notificationId) presentations?.linkRepairNotice(target, existing.id);
      return { created: false };
    }
    const now = new Date();
    const notification: ProcessNotification = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      kind: input.kind,
      status: "DUE",
      dueAt: input.dueAt,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.notifications.push(notification);
    try {
      await this.impound.appendEvent({
        tenantId: input.tenantId,
        processId: input.processId,
        event: { type: "NOTIFICATION", payload: buildNotificationEventPayload(notification, "due"), occurredAt: input.occurredAt, actorId: input.actorId },
      });
    } catch (error) {
      this.notifications.splice(this.notifications.indexOf(notification), 1);
      throw error;
    }
    if (target && !target.notificationId) presentations?.linkRepairNotice(target, notification.id);
    return { created: true, notification };
  }

  rescheduleRepairNotice(tenantId: string, processId: string, notificationId: string, dueAt: Date): void {
    const index = this.notifications.findIndex((notification) =>
      notification.tenantId === tenantId && notification.processId === processId &&
      notification.id === notificationId && notification.kind === "REPAIR_PRESENTATION_OVERDUE" &&
      notification.status === "DUE",
    );
    if (index >= 0) this.notifications[index] = { ...this.notifications[index], dueAt, updatedAt: new Date() };
  }

  async issue(input: IssueNotificationInput): Promise<ProcessNotification> {
    const index = this.notifications.findIndex(
      (notification) => notification.tenantId === input.tenantId && notification.id === input.notificationId && notification.processId === input.processId,
    );
    if (index < 0) {
      throw new NotificationError(404, "NOTIFICATION_NOT_FOUND", "notification_not_found", "The notification was not found for this process.");
    }
    if (this.notifications[index].status !== "DUE") {
      throw new NotificationError(409, "NOTIFICATION_CONFLICT", "not_due", "Only a DUE notification can be issued.");
    }
    const current = this.notifications[index];
    const presentation = this.presentations?.()?.findByLinkedNotice(input.tenantId, input.processId, input.notificationId);
    if (input.presentationId && (current.kind !== "REPAIR_PRESENTATION_OVERDUE" || presentation?.id !== input.presentationId)) {
      throw repairNoticeConflict();
    }
    const isRepair = current.kind === "REPAIR_PRESENTATION_OVERDUE";
    const validateOverdue = () => {
      const target = this.presentations?.()?.findByLinkedNotice(input.tenantId, input.processId, input.notificationId);
      if (this.notifications[index].status !== "DUE" || target?.presentedAt || target?.voidedAt
          || input.issuedAt <= (target?.dueAt ?? current.dueAt) || input.issuedAt > input.occurredAt) {
        throw new NotificationError(409, "NOTIFICATION_CONFLICT", "not_due", "Only an overdue open obligation can receive this notification.");
      }
    };
    let evidence: ReturnType<typeof requirePresentationActEvidence> | undefined;
    if (isRepair) {
      validateRepairIssueDate(input.rawIssuedAt);
      validateOverdue();
      requirePresentationAuthor(input.actorId);
      evidence = requirePresentationActEvidence(input.repairReason, input.repairProofId);
      await requireStoredPresentationProofInMemory(input.tenantId, evidence.proofId, {
        entityType: NOTIFICATION_PROOF_ENTITY, entityId: input.notificationId,
      }, presentation?.id);
      validateOverdue();
    }
    let firstDispatch: NotificationDispatch | undefined;
    if (input.firstDispatch) {
      if (!this.dispatches) {
        throw new NotificationError(503, "NOTIFICATION_UNAVAILABLE", "dispatch_repository_unavailable", "Dispatch repository is unavailable.");
      }
      firstDispatch = await this.dispatches.insertFirst({
        ...input.firstDispatch,
        tenantId: input.tenantId,
        processId: input.processId,
        notificationId: input.notificationId,
        notificationKind: this.notifications[index].kind,
        channel: input.channel,
        sentAt: input.issuedAt,
      });
    }
    const updated: ProcessNotification = {
      ...this.notifications[index],
      status: "ISSUED",
      issuedAt: input.issuedAt,
      channel: input.channel,
      recipientRef: input.recipientRef,
      issueNote: evidence?.reason ?? input.issueNote,
      issueProofId: evidence?.proofId,
      delivery: isRepair ? summarizeDelivery(firstDispatch ? [firstDispatch] : []) : undefined,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
    this.notifications[index] = updated;
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "NOTIFICATION", payload: buildNotificationEventPayload(updated, "issued"), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    if (firstDispatch) {
      await this.impound.appendEvent({
        tenantId: input.tenantId,
        processId: input.processId,
        event: { type: "NOTIFICATION", payload: buildDispatchEventPayload(updated.kind, firstDispatch, "dispatched"), occurredAt: input.occurredAt, actorId: input.actorId },
      });
    }
    return updated;
  }

  async waive(input: WaiveNotificationInput): Promise<ProcessNotification> {
    const index = this.notifications.findIndex(
      (notification) => notification.tenantId === input.tenantId && notification.id === input.notificationId && notification.processId === input.processId,
    );
    if (index < 0) {
      throw new NotificationError(404, "NOTIFICATION_NOT_FOUND", "notification_not_found", "The notification was not found for this process.");
    }
    if (this.notifications[index].status !== "DUE") {
      throw new NotificationError(409, "NOTIFICATION_CONFLICT", "not_due", "Only a DUE notification can be waived.");
    }
    const updated: ProcessNotification = {
      ...this.notifications[index],
      status: "WAIVED",
      reason: input.reason,
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
    this.notifications[index] = updated;
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "NOTIFICATION", payload: buildNotificationEventPayload(updated, "waived"), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return updated;
  }

  async loadScheduleContext(tenantId: string, processId: string): Promise<NotificationScheduleContext | undefined> {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process) return undefined;
    const profile = this.profiles.get(`${tenantId}:${process.profileId}`) ?? {
      scope: "PUBLIC_AGREEMENT" as ProfileScope,
      ownerNotifDays: FEDERAL_DEFAULTS.ownerNotifDays,
      noticeEdictDay: FEDERAL_DEFAULTS.noticeEdictDay,
    };
    const regime = this.captureRegime(`${tenantId}:${processId}`, profile);
    return {
      tenantId,
      processId,
      enteredAt: process.enteredAt,
      frozenAt: process.frozenAt,
      status: process.status,
      scope: regime.scope,
      ownerNotifDays: regime.ownerNotifDays,
      noticeEdictDay: regime.noticeEdictDay,
    };
  }

  // B-O6R-12 — a memória guarda o regime na PRIMEIRA leitura, como o gatilho do banco faz na abertura.
  private captureRegime(key: string, profile: StoredProfile): StoredProfile {
    const captured = this.regimeByProcess.get(key);
    if (captured) return captured;
    this.regimeByProcess.set(key, profile);
    return profile;
  }

  async listNotificationCandidates(): Promise<readonly string[]> {
    // O sweep é PRISMA-only (gated por persistence=prisma); os testes InMemory exercitam markDueProcess direto.
    return [];
  }

  async loadToNotifySnapshot(tenantId: string, scope: ImpoundAccessScopeFilter = {}): Promise<ToNotifySnapshot> {
    const { items } = await this.impound.listProcesses({ tenantId, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
    const candidates: ToNotifyCandidate[] = [];
    for (const process of items) {
      if (!isProcessInScope(process, scope)) continue;
      if (!process.enteredAt || process.frozenAt || process.status === "JUDICIAL_HOLD") continue;
      const context = await this.loadScheduleContext(tenantId, process.id);
      if (!context || context.scope !== "PUBLIC_AGREEMENT") continue;
      candidates.push({
        processId: process.id,
        plate: process.vehiclePlate,
        brand: process.vehicleBrand,
        model: process.vehicleModel,
        color: process.vehicleColor,
        enteredAt: process.enteredAt,
        processStatus: process.status,
        ownerNotifDays: context.ownerNotifDays,
        noticeEdictDay: context.noticeEdictDay,
      });
    }
    const ids = new Set(candidates.map((candidate) => candidate.processId));
    return {
      candidates,
      notifications: this.notifications.filter((notification) => notification.tenantId === tenantId && ids.has(notification.processId)),
    };
  }

  async listTrail(tenantId: string, query: TrailQuery, scope: ImpoundAccessScopeFilter = {}): Promise<TrailPage> {
    const matching = await this.matchTrail(tenantId, query, scope);
    const byStatus = matching.filter((item) => (query.status ? item.notification.status === query.status : true));
    const delivery = query.delivery ? await this.deliveryOf(tenantId, byStatus) : undefined;
    const filtered = byStatus.filter((item) => {
      const summary = delivery?.get(item.notification.id);
      return query.delivery && summary ? matchesDeliveryFilter(summary, query.delivery) : true;
    });
    filtered.sort((left, right) => right.notification.dueAt.getTime() - left.notification.dueAt.getTime() || left.notification.id.localeCompare(right.notification.id));
    const start = (query.page - 1) * query.pageSize;
    return { items: filtered.slice(start, start + query.pageSize), total: filtered.length };
  }

  async countTrailByStatus(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter = {}): Promise<TrailCounts> {
    const counts = emptyTrailCounts();
    for (const item of await this.matchTrail(tenantId, filter, scope)) counts[item.notification.status] += 1;
    return counts;
  }

  async countTrailByDelivery(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter = {}): Promise<DeliveryCounts> {
    return countDelivery((await this.deliveryOf(tenantId, await this.matchTrail(tenantId, filter, scope))).values());
  }

  // Resumo de entrega de cada notificação da lista, pela MESMA função pura do serviço (paridade com o SQL do Prisma).
  private async deliveryOf(tenantId: string, items: readonly { readonly notification: ProcessNotification }[]) {
    const ids = items.map((item) => item.notification.id);
    const rows = (await this.dispatches?.listByNotifications?.(tenantId, ids)) ?? [];
    return summarizeDeliveryByNotification(ids, rows);
  }

  async preferredChannel(tenantId: string, scope: ImpoundAccessScopeFilter = {}): Promise<ProcessNotification["channel"]> {
    const counts = new Map<NonNullable<ProcessNotification["channel"]>, number>();
    for (const notification of this.notifications) {
      if (notification.tenantId !== tenantId || notification.status !== "ISSUED" || !notification.channel) continue;
      const process = await this.impound.findProcessById(tenantId, notification.processId);
      if (!process || !isProcessInScope(process, scope)) continue;
      counts.set(notification.channel, (counts.get(notification.channel) ?? 0) + 1);
    }
    return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0]?.[0];
  }

  private async matchTrail(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter) {
    const plate = normalizePlateQuery(filter.plate);
    const result: { notification: ProcessNotification; vehicle: QueueVehicleSummary }[] = [];
    for (const notification of this.notifications) {
      if (notification.tenantId !== tenantId) continue;
      if (filter.kind && notification.kind !== filter.kind) continue;
      const process = await this.impound.findProcessById(tenantId, notification.processId);
      if (!process || !isProcessInScope(process, scope) || !plateMatches(process.vehiclePlate, plate)) continue;
      result.push({
        notification,
        vehicle: {
          processId: process.id,
          plate: process.vehiclePlate,
          brand: process.vehicleBrand,
          model: process.vehicleModel,
          color: process.vehicleColor,
          enteredAt: process.enteredAt,
          processStatus: process.status,
        },
      });
    }
    return result;
  }

  // ── setters de teste ──────────────────────────────────────────────────────────────────────────────────────
  setProfileForTests(tenantId: string, profileId: string, profile: StoredProfile): void {
    this.profiles.set(`${tenantId}:${profileId}`, profile);
  }

  reset(): void {
    this.notifications.length = 0;
    this.profiles.clear();
    this.regimeByProcess.clear();
  }
}
