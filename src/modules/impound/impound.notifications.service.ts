import { randomUUID } from "node:crypto";

import { createLogger } from "../../infra/logging/logger.js";

import { env } from "../../config/env.js";
import {
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryImpoundRepositoryForTests } from "./impound.service.js";
import { computeNotificationSchedule } from "./impound.notifications.js";
import {
  readNotificationSweep,
  resetNotificationSweepStatus,
} from "./impound.notifications.runtime.js";
import {
  parseToNotifyQuery,
  parseTrailQuery,
  queryToNotify,
  type ToNotifyResult,
  type TrailResult,
} from "./impound.notification-queue.js";
import {
  InMemoryNotificationRepository,
  type NotificationRepository,
} from "./impound.notifications.repository.js";
import { InMemoryNotificationDispatchRepository } from "./impound.notification-dispatch.repository.js";
import { NotificationDispatchService } from "./impound.notification-dispatch.service.js";
import {
  NotificationDispatchError,
  type LetterIssuerPort,
} from "./impound.notification-dispatch.types.js";
import type { ImpoundRepository } from "./impound.repository.js";
import type { BranchRepository } from "../branches/branch.repository.js";
import { getMemoryBranchRepositoryForTests } from "../branches/branch.service.js";
import { NotificationRecipientAdapter } from "../parties/notification-recipient.adapter.js";
import { getMemoryPartyRepositoryForTests } from "../parties/party.service.js";
import { getMemoryProcessPartyRoleRepositoryForTests } from "../parties/process-party.service.js";
import {
  canRegisterPerformedResource,
  NotificationError,
  type IssueNotificationInput,
  type MarkDueProcessResult,
  type NotificationActorContext,
  type ProcessNotification,
  type RegisterPerformedNotificationInput,
  type TenantNotifyScanResult,
  type WaiveNotificationInput,
} from "./impound.notifications.types.js";
import {
  parseNotificationChannel,
  parseOptionalAttachment,
  parseOptionalDateTime,
  parseOptionalRecipientRef,
  parseRegisterPerformedBody,
  parseRequiredReason,
  parseRequiredUuid,
  optionalString,
} from "./impound.notifications.validators.js";

// B-LEG-M05-06 F1 — 409 do registro repetido (o fluxo DUE→ISSUED é o caminho normal sobre o ID já existente).
function performedAlreadyRegistered(): NotificationError {
  return new NotificationError(409, "NOTIFICATION_CONFLICT", "already_registered", "An OWNER_INITIAL notification already exists for this process.");
}

const EMPTY_PERFORMED_SCOPE: EffectiveUserAccessScope = {
  organizationWide: false,
  branchIds: new Set(),
  yardIds: new Set(),
  teamIds: new Set(),
  authorityIds: new Set(),
};

type RawRecord = Record<string, unknown>;

const CANDIDATE_PAGE = 500;
// Observabilidade do fail-closed SEM PII (só tenantId/processId/kind/reason). Prazo ausente/<=0 ⇒ marco NÃO
// agendado (o motor puro o omite); o warn torna o marco bloqueado RASTREÁVEL.
const logger = createLogger();

export class NotificationService {
  constructor(
    private readonly repository: NotificationRepository,
    readonly dispatchService?: NotificationDispatchService,
    // B-LEG-M05-06 F1 (R-1874 NG-05) — leitor de escopo do ATO novo. Default fail-closed (sem grant ⇒ 404); NUNCA
    // escopo universal. O GET da trilha NÃO usa este leitor (permanece organizacional — R2-1882).
    private readonly scopeReader?: UserAccessScopeReader,
  ) {}

  // GET /impound-processes/:id/notifications — a trilha (impound:read).
  async list(
    actor: NotificationActorContext,
    processId: string,
  ): Promise<readonly ProcessNotification[]> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const rows = await this.repository.listNotifications({
      tenantId: actor.tenantId,
      processId: normalizedId,
    });
    if (!this.dispatchService) return rows;
    const delivery = await this.dispatchService.summaries(
      actor.tenantId,
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({ ...row, delivery: delivery.get(row.id) }));
  }

  // B-LEG-M01-08 — GET /impound-notifications/to-notify — fila "Veículos a Notificar" da organização (impound:read).
  // A organização vem SEMPRE do ator autenticado; a querystring só filtra dentro dela.
  async listToNotify(
    actor: NotificationActorContext,
    rawQuery: RawRecord,
    now: Date = new Date(),
  ): Promise<
    ToNotifyResult & {
      readonly lastAutomaticRefreshAt?: Date;
      readonly nextAutomaticRefreshAt?: Date;
      readonly preferredChannel?: ProcessNotification["channel"];
    }
  > {
    const query = parseToNotifyQuery(rawQuery);
    const [snapshot, preferredChannel] = await Promise.all([
      this.repository.loadToNotifySnapshot(actor.tenantId),
      this.repository.preferredChannel(actor.tenantId),
    ]);
    const sweep = readNotificationSweep(actor.tenantId);
    return {
      ...queryToNotify(snapshot, query, now),
      ...sweep,
      preferredChannel,
    };
  }

  // B-LEG-M01-08 — GET /impound-notifications — trilha da organização paginada no servidor + contagem por situação
  // (os blocos clicáveis da tela). As contagens respeitam o tipo e a placa, não a situação (o bloco mostra o total dele).
  async listTrail(
    actor: NotificationActorContext,
    rawQuery: RawRecord,
  ): Promise<TrailResult> {
    const query = parseTrailQuery(rawQuery);
    const scope = { kind: query.kind, plate: query.plate };
    const [page, counts, deliveryCounts] = await Promise.all([
      this.repository.listTrail(actor.tenantId, query),
      this.repository.countTrailByStatus(actor.tenantId, scope),
      this.repository.countTrailByDelivery(actor.tenantId, scope),
    ]);
    // O resumo de entrega da página inteira sai de UMA leitura (E4.5), não de uma por item.
    const delivery = await this.dispatchService?.summaries(
      actor.tenantId,
      page.items.map((item) => item.notification.id),
    );
    const items = delivery
      ? page.items.map((item) => ({
          ...item,
          notification: {
            ...item.notification,
            delivery: delivery.get(item.notification.id),
          },
        }))
      : page.items;
    return {
      ...page,
      items,
      page: query.page,
      pageSize: query.pageSize,
      counts,
      deliveryCounts,
    };
  }

  // POST .../notifications/:id/issue — DUE→ISSUED (impound:notify). Carimba channel/recipient_ref minimizado/
  // issued_at + comprovante Attachment OPCIONAL. A DUE-marking é do SISTEMA (sem ponta HTTP de criação manual).
  async issue(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
    body: RawRecord,
  ): Promise<ProcessNotification> {
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    const normalizedId = parseRequiredUuid(notificationId, "notificationId");
    const input: IssueNotificationInput = {
      tenantId: actor.tenantId,
      processId: normalizedProcessId,
      notificationId: normalizedId,
      channel: parseNotificationChannel(body.channel),
      recipientRef: parseOptionalRecipientRef(
        body.recipient_ref ?? body.recipientRef,
      ),
      issueNote: optionalString(body.note, 500),
      issuedAt:
        parseOptionalDateTime(body.issued_at ?? body.issuedAt, "issuedAt") ??
        new Date(),
      comprovante: parseOptionalAttachment(body),
      actorId: actor.userId,
      occurredAt: new Date(),
    };
    // B-LEG-M08-05 (E1.5, estudo §4.1) — o envio nº 1 é validado e resolvido ANTES de qualquer gravação e vai no
    // MESMO input da emissão: o repositório grava emissão + envio numa transação só. Recusa aqui = nada gravado.
    const roleId = body.recipient_role_id ?? body.recipientRoleId;
    if (!this.dispatchService) {
      // Falha fechada (§3.3): sem a porta do destinatário, um pedido COM destinatário nunca é ignorado em silêncio.
      if (roleId !== undefined && roleId !== null && roleId !== "")
        throw new NotificationDispatchError(
          503,
          "NOTIFICATION_UNAVAILABLE",
          "recipient_resolution_unavailable",
          "Recipient resolution is unavailable.",
        );
      return this.repository.issue(input);
    }
    const firstDispatch = await this.dispatchService.prepareFirstDispatch(
      actor,
      normalizedProcessId,
      normalizedId,
      {
        recipient_role_id: roleId,
        recipient_contact_id:
          body.recipient_contact_id ?? body.recipientContactId,
        recipient_label: body.recipient_label ?? body.recipientLabel,
        recipient_ref_override: input.recipientRef,
        ar_number: body.ar_number ?? body.arNumber,
        client_action_id: body.client_action_id ?? body.clientActionId,
      },
      input.channel,
      input.issuedAt,
    );
    return this.repository.issue({ ...input, firstDispatch });
  }

  // POST .../notifications/register-performed — B-LEG-M05-06 F1 (E-M05-06, decisão do dono). Registra uma
  // OWNER_INITIAL EFETIVAMENTE REALIZADA antes/no/depois do marco (enquanto não houver linha), sem fabricar marco
  // manual nem mexer no relógio do leilão. PÁTIO-escopado: fora do alcance/outra organização/inexistente ⇒ 404
  // uniforme ANTES de qualquer leitura de negócio. impound:notify é o gate de rota.
  async registerPerformed(
    actor: NotificationActorContext,
    processId: string,
    body: RawRecord,
  ): Promise<ProcessNotification> {
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    const req = parseRegisterPerformedBody(body);
    // Autorização pré-lock (R1 C2): pátio/autoridade do processo. Recusa ⇒ 404 uniforme, sem revelar o negócio.
    const performedScope = await this.resolvePerformedScope(actor);
    const location = await this.repository.loadProcessLocation(actor.tenantId, normalizedProcessId);
    if (!location || !canRegisterPerformedResource(performedScope, location)) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Autorizado: lê o contexto de agendamento (enteredAt/regime/prazos) para validar o fato.
    const context = await this.repository.loadScheduleContext(actor.tenantId, normalizedProcessId);
    if (!context) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (!context.enteredAt) {
      throw new NotificationError(422, "NOTIFICATION_INVALID", "entered_at_required", "The custody process has no entry date yet.");
    }
    const isPublicPerformedProcess = context.scope === "PUBLIC_AGREEMENT";
    if (!isPublicPerformedProcess) {
      throw new NotificationError(422, "NOTIFICATION_INVALID", "private_scope_not_eligible", "Private-scope processes do not run the owner-notification rite.");
    }
    // Prazo do perfil fail-closed: OWNER_INITIAL ausente/<=0 ⇒ 422, JAMAIS fabrica data. dueAt = marco do perfil.
    const performedOwnerDays = context.ownerNotifDays;
    const schedule = computeNotificationSchedule(context.enteredAt, { ownerNotifDays: performedOwnerDays, noticeEdictDay: context.noticeEdictDay });
    const ownerMark = schedule.find((mark) => mark.kind === "OWNER_INITIAL");
    if (!ownerMark) {
      throw new NotificationError(422, "NOTIFICATION_INVALID", "missing_owner_deadline", "The jurisdiction profile has no valid OWNER_INITIAL deadline.");
    }
    const dueAt = ownerMark.dueAt;
    // Coerência temporal: recolhimento <= FATO <= agora(servidor). Violação ⇒ 422 e NADA gravado.
    const now = new Date();
    const issuedAt = req.issuedAt;
    const enteredAt = context.enteredAt;
    const factAfterEntry = issuedAt.getTime() >= enteredAt.getTime();
    const factByRegistration = issuedAt.getTime() <= now.getTime();
    if (!factAfterEntry || !factByRegistration) {
      throw new NotificationError(422, "NOTIFICATION_INVALID", "invalid_fact_date", "The performed date must be between the entry date and the server clock.");
    }
    // Linha OWNER_INITIAL já existente (qualquer status) ⇒ 409; o caminho normal segue sendo DUE→ISSUED sobre o ID.
    const existingRows = await this.repository.listNotifications({ tenantId: actor.tenantId, processId: normalizedProcessId });
    const existingOwner = existingRows.find((row) => row.kind === "OWNER_INITIAL");
    const canRecordWithoutDue = existingOwner === undefined;
    if (!canRecordWithoutDue) throw performedAlreadyRegistered();
    // ID do servidor gerado UMA vez, antes do envio (R1 C3). Destinatário resolvido ANTES de gravar: recusa = nada gravado.
    const notificationId = randomUUID();
    let firstDispatch;
    if ((req.channel === "POSTAL" || req.channel === "SNE") && this.dispatchService) {
      firstDispatch = await this.dispatchService.prepareFirstDispatch(
        actor,
        normalizedProcessId,
        notificationId,
        {
          recipient_role_id: req.recipientRoleId,
          recipient_contact_id: req.recipientContactId,
          recipient_label: req.recipientLabel,
          recipient_ref_override: req.recipientRef,
          ar_number: req.arNumber,
          client_action_id: req.clientActionId,
        },
        req.channel,
        issuedAt,
      );
    }
    const performedTenantId = actor.tenantId;
    const input: RegisterPerformedNotificationInput = {
      tenantId: performedTenantId,
      processId: normalizedProcessId,
      notificationId,
      kind: "OWNER_INITIAL",
      dueAt,
      issuedAt,
      channel: req.channel,
      recipientRef: req.recipientRef,
      issueNote: req.issueNote,
      comprovante: req.comprovante,
      proofType: req.channel,
      actorId: actor.userId,
      occurredAt: now,
      firstDispatch,
    };
    const result = await this.repository.registerPerformed(input);
    const performedAlreadyExists = result.outcome === "already_registered";
    if (performedAlreadyExists) throw performedAlreadyRegistered();
    return result.notification;
  }

  private async resolvePerformedScope(actor: NotificationActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.scopeReader) return EMPTY_PERFORMED_SCOPE;
    return resolveActorAccessScope(this.scopeReader, { userId: actor.userId, tenantId: actor.tenantId });
  }

  // POST .../notifications/:id/waive — DUE→WAIVED com fundamento (impound:notify).
  async waive(
    actor: NotificationActorContext,
    processId: string,
    notificationId: string,
    body: RawRecord,
  ): Promise<ProcessNotification> {
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    const normalizedId = parseRequiredUuid(notificationId, "notificationId");
    const input: WaiveNotificationInput = {
      tenantId: actor.tenantId,
      processId: normalizedProcessId,
      notificationId: normalizedId,
      reason: parseRequiredReason(body.reason),
      actorId: actor.userId,
      occurredAt: new Date(),
    };
    return this.repository.waive(input);
  }

  // ── Motor de prazos (I6) — marcação DEVIDA de UM processo. Usado pelo SWEEP. Idempotente/DST-safe/fail-closed.
  // FAIL-CLOSED: scope != público ⇒ não roda o rito; prazo ausente/<=0 ⇒ pula o marco + warn (jamais fabrica data).
  // Congelamento/suspensão: frozen_at set ⇒ sem novo DUE; JUDICIAL_HOLD ⇒ suspenso. Marcos já materializados
  // PERSISTEM (append-only) mesmo se depois liberado — é a trilha probatória.
  async markDueProcess(
    tenantId: string,
    processId: string,
    now: Date,
    actorId?: string,
  ): Promise<MarkDueProcessResult> {
    const ctx = await this.repository.loadScheduleContext(tenantId, processId);
    if (!ctx || !ctx.enteredAt)
      return { examined: false, marked: 0, errors: 0 };
    // Privado NÃO roda o rito administrativo do art. 328 (resolveDefaults: scope público × privado).
    if (ctx.scope !== "PUBLIC_AGREEMENT")
      return { examined: false, marked: 0, errors: 0 };
    // Congelamento (RELEASED/AUCTIONED/…→CLOSED) e suspensão judicial (§§14-15) NÃO geram novo DUE.
    if (ctx.frozenAt || ctx.status === "JUDICIAL_HOLD")
      return { examined: true, marked: 0, errors: 0 };

    const profile = {
      ownerNotifDays: ctx.ownerNotifDays,
      noticeEdictDay: ctx.noticeEdictDay,
    };
    const schedule = computeNotificationSchedule(ctx.enteredAt, profile);
    const scheduledKinds = new Set(schedule.map((mark) => mark.kind));

    let errors = 0;
    // FAIL-CLOSED observável: um prazo ausente/<=0 ⇒ o motor NÃO agendou o marco → sinaliza sem PII (jamais fabrica).
    for (const [kind, days] of [
      ["OWNER_INITIAL", ctx.ownerNotifDays],
      ["COMPLEMENTARY_EDICT", ctx.noticeEdictDay],
    ] as const) {
      if (!scheduledKinds.has(kind)) {
        errors += 1;
        logger.warn(
          {
            tenantId,
            processId,
            kind,
            days,
            reason: "missing_or_nonpositive_deadline",
          },
          "impound.notify-due: fail-closed (prazo ausente/<=0); marco NÃO agendado",
        );
      }
    }

    let marked = 0;
    for (const mark of schedule) {
      if (mark.dueAt.getTime() > now.getTime()) continue; // ainda não devida
      const result = await this.repository.markDue({
        tenantId,
        processId,
        kind: mark.kind,
        dueAt: mark.dueAt,
        actorId,
        occurredAt: now,
      });
      if (result.created) marked += 1;
    }
    return { examined: true, marked, errors };
  }

  // B-LEG-M01-09 — o vencimento da reapresentação nasce da liberação FOR_REPAIR, não do perfil jurisdicional.
  // A chave única (tenant, process, kind) torna o sweep idempotente e preserva a trilha existente.
  async markRepairPresentationOverdue(
    tenantId: string,
    processId: string,
    dueAt: Date,
    now: Date,
    actorId?: string,
  ): Promise<boolean> {
    if (dueAt.getTime() >= now.getTime()) return false;
    const result = await this.repository.markDue({
      tenantId,
      processId,
      kind: "REPAIR_PRESENTATION_OVERDUE",
      dueAt,
      actorId,
      occurredAt: now,
    });
    return result.created;
  }

  // Varredura de UM tenant (o sweep chama por tenant). try/catch POR candidato isola o raio de dano — um processo
  // que lance NÃO derruba a varredura dos demais.
  // B-GRV-VARREDURA-DIARIA-500 — percorre TODAS as páginas (cursor por id). O já marcado continua candidato, então uma
  // página só deixava o prazo legal do 501º veículo em diante sem marcação. O cursor avança mesmo quando o processo falha.
  async markDueTenantScan(
    tenantId: string,
    now: Date = new Date(),
  ): Promise<TenantNotifyScanResult> {
    let processed = 0;
    let marked = 0;
    let errors = 0;
    let failed = 0;
    let firstFailure: { processId: string; reason: string } | undefined;
    let afterId: string | undefined;
    for (;;) {
      const page = await this.repository.listNotificationCandidates(
        tenantId,
        CANDIDATE_PAGE,
        afterId,
      );
      for (const processId of page) {
        try {
          const result = await this.markDueProcess(tenantId, processId, now);
          if (result.examined) processed += 1;
          marked += result.marked;
          errors += result.errors;
        } catch (error) {
          errors += 1; // isola o candidato que lança; o scan segue
          failed += 1;
          firstFailure ??= { processId, reason: scanErrorReason(error) };
        }
      }
      if (page.length < CANDIDATE_PAGE) break;
      afterId = page[page.length - 1];
    }
    if (failed > 0) {
      logger.warn(
        { tenantId, failed, processId: firstFailure?.processId, err: firstFailure?.reason },
        "impound.notify-due: processos sem marcação nesta varredura; serão tentados na próxima",
      );
    }
    return { processed, marked, errors };
  }
}

// Motivo SEM PII para o log: o `reason` do erro de domínio ou o nome da classe, nunca a mensagem.
function scanErrorReason(error: unknown): string {
  if (error instanceof NotificationError) return error.reason;
  return error instanceof Error ? error.name : "error";
}

// ── runtime (env-gate memory×prisma), espelha charge.service.ts ─────────────────────────────────────────────
// E4.3 — o repositório de envios encadeia `dispatched`/`returned`/`dispatch_voided` na MESMA cadeia do processo.
const memoryDispatchRepository = new InMemoryNotificationDispatchRepository(getMemoryImpoundRepositoryForTests());
const memoryRepository = new InMemoryNotificationRepository(
  getMemoryImpoundRepositoryForTests(),
  memoryDispatchRepository,
);
let defaultNotificationServicePromise: Promise<NotificationService> | undefined;

// B-LEG-M08-05 (E4.22 A5, R1.3) — a filial emissora da carta é a do PÁTIO do processo (yard → branch), lida pelas
// portas oficiais com o tenant do ATOR; nunca do cliente. Processo sem pátio ou pátio sem filial → sem emissor.
export function createLetterIssuerPort(
  processes: Pick<ImpoundRepository, "findProcessById">,
  branches: Pick<BranchRepository, "findYardBranchId" | "findById">,
): LetterIssuerPort {
  return {
    async loadForProcess(tenantId, processId) {
      const process = await processes.findProcessById(tenantId, processId);
      if (!process?.yardId) return undefined;
      const branchId = await branches.findYardBranchId(tenantId, process.yardId);
      if (!branchId) return undefined;
      return branches.findById(tenantId, branchId);
    },
  };
}

export function createMemoryNotificationService(scopeReader?: UserAccessScopeReader): NotificationService {
  const recipients = new NotificationRecipientAdapter(
    getMemoryProcessPartyRoleRepositoryForTests(),
    getMemoryPartyRepositoryForTests(),
  );
  return new NotificationService(
    memoryRepository,
    new NotificationDispatchService(
      memoryDispatchRepository,
      memoryRepository,
      recipients,
      createLetterIssuerPort(getMemoryImpoundRepositoryForTests(), getMemoryBranchRepositoryForTests()),
      getMemoryPartyRepositoryForTests(),
    ),
    // R-1874 NG-05 — o leitor de escopo do ATO é OPCIONAL e, por padrão, RECUSA (fail-closed). Os testes do ato novo
    // fornecem os próprios grants; o GET da trilha segue válido sem leitor (R2-1882 AC-R2-03).
    scopeReader,
  );
}

export function getMemoryNotificationRepositoryForTests(): InMemoryNotificationRepository {
  return memoryRepository;
}

export async function createDefaultNotificationService(): Promise<NotificationService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryNotificationService();
  }
  defaultNotificationServicePromise ??= createPrismaNotificationService();
  return defaultNotificationServicePromise;
}

export function resetNotificationRuntimeForTests(): void {
  memoryRepository.reset();
  memoryDispatchRepository.reset();
  resetNotificationSweepStatus();
  defaultNotificationServicePromise = undefined;
}

async function createPrismaNotificationService(): Promise<NotificationService> {
  const [
    { createPrismaNotificationRepository },
    { createPrismaNotificationDispatchRepository },
    { createPrismaPartyRepository },
    { createPrismaProcessPartyRoleRepository },
    { createPrismaImpoundRepository },
    { createPrismaBranchRepository },
    { RlsUserAccessScopeRepository },
    { prisma },
  ] = await Promise.all([
    import("./impound.notifications-prisma.repository.js"),
    import("./impound.notification-dispatch-prisma.repository.js"),
    import("../parties/party-prisma.repository.js"),
    import("../parties/process-party-prisma.repository.js"),
    import("./impound-prisma.repository.js"),
    import("../branches/branch-prisma.repository.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
    import("../../database/prisma.js"),
  ]);
  const [notifications, dispatches, parties, roles, processes, branches] = await Promise.all([
    createPrismaNotificationRepository(),
    createPrismaNotificationDispatchRepository(),
    createPrismaPartyRepository(),
    createPrismaProcessPartyRoleRepository(),
    createPrismaImpoundRepository(),
    createPrismaBranchRepository(),
  ]);
  return new NotificationService(
    notifications,
    new NotificationDispatchService(
      dispatches,
      notifications,
      new NotificationRecipientAdapter(roles, parties),
      createLetterIssuerPort(processes, branches),
      parties,
      // G1 — as rotas de envio recortam por pátio com o mesmo leitor do dossiê.
      new RlsUserAccessScopeRepository(prisma),
    ),
    // B-LEG-M05-06 F1 — leitor canônico de escopo (RLS) do ato novo. O recorte de pátio/autoridade re-verifica sob o
    // lock no repositório (M-14); este leitor é a autorização pré-lock do serviço.
    new RlsUserAccessScopeRepository(prisma),
  );
}
