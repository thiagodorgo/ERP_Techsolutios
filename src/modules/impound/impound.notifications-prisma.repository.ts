import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { resolveEffectiveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import type { ProfileScope } from "../jurisdiction/jurisdiction.types.js";
import { buildImpoundAccessScopeSql, type ImpoundAccessScopeFilter } from "./impound-prisma.repository.js";
import { ENTRY_YARD_ID_SQL } from "./impound-yard-transfer.js";
import { appendNotificationEventTx, isUniqueViolation, lockProcessTx, type LockedProcessRow } from "./impound.notification-chain-tx.js";
import { buildDispatchEventPayload, type DeliveryCounts } from "./impound.notification-dispatch.js";
import { PrismaNotificationDispatchRepository } from "./impound.notification-dispatch-prisma.repository.js";
import { appendOutboxEventTx, buildOutboxPayloadFromCustodyEvent } from "./impound.outbox.repository.js";
import {
  emptyTrailCounts,
  normalizePlateQuery,
  type QueueVehicleSummary,
  type ToNotifySnapshot,
  type TrailCounts,
  type TrailPage,
  type TrailQuery,
} from "./impound.notification-queue.js";
import {
  buildNotificationEventPayload,
  type NotificationEventAction,
  type NotificationRepository,
} from "./impound.notifications.repository.js";
import {
  canRegisterPerformedResource,
  NotificationError,
  repairNoticeConflict,
  type IssueNotificationInput,
  type ListNotificationsInput,
  type MarkDueInput,
  type MarkDueResult,
  type NotificationChannel,
  type NotificationKind,
  type NotificationScheduleContext,
  type NotificationStatus,
  type ProcessLocation,
  type ProcessNotification,
  type RegisterPerformedNotificationInput,
  type RegisterPerformedOutcome,
  type WaiveNotificationInput,
} from "./impound.notifications.types.js";

import {
  NOTIFICATION_PROOF_ENTITY,
  requirePresentationActEvidence,
  requirePresentationAuthor,
  requireStoredPresentationProofTx,
  validateRepairIssueDate,
} from "./impound.presentation-proof.js";
import { summarizeDelivery } from "./impound.notification-dispatch.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

// B-LEG-M08-05 (E4.5) — situação de entrega da notificação `pn`, no SQL. As MESMAS regras da função pura
// `summarizeDelivery` (a paridade é provada no T-D6):
//   aguardando retorno      = existe envio não anulado e sem retorno;
//   devolvida sem entrega   = o ÚLTIMO envio não anulado (maior sent_at; no empate, maior sequence) tem resultado
//                             diferente de DELIVERED. Sem envio, ou com o último ainda em aberto, não conta.
const AWAITING_RETURN_SQL = Prisma.sql`EXISTS (
        SELECT 1 FROM process_notification_dispatches open_dispatch
        WHERE open_dispatch.tenant_id = pn.tenant_id AND open_dispatch.notification_id = pn.id
          AND open_dispatch.voided_at IS NULL AND open_dispatch.returned_at IS NULL
      )`;
const RETURNED_UNDELIVERED_SQL = Prisma.sql`COALESCE((
        SELECT last_dispatch.result FROM process_notification_dispatches last_dispatch
        WHERE last_dispatch.tenant_id = pn.tenant_id AND last_dispatch.notification_id = pn.id
          AND voided_at IS NULL
        ORDER BY sent_at DESC, sequence DESC
        LIMIT 1
      ), 'DELIVERED') <> 'DELIVERED'`;

// B-LEG-M13-05a — ordem canônica das notificações: vencimento DESC, desempate id ASC. Fragmento ÚNICO compartilhado
// por listTrail e pelo braço vivo do relatório de editais, para que a mutação M-ED-04 (remover o desempate `id`)
// afete AMBAS as leituras sem duplicar o literal (âncora medida 1× via grep).
const NOTIFICATION_STABLE_ORDER = Prisma.sql`ORDER BY pn.due_at DESC, pn.id ASC`;

// Repositório de baixo nível sobre um executor de tx. markDue/issue/waive rodam FOR UPDATE do processo + INSERT/
// UPDATE da projeção + append do CustodyEvent NOTIFICATION (RÉPLICA FIEL de charge-prisma:appendChargeEventTx
// reusando só as PURAS computeEventHash/genesisHash — D-Ω5P-NOTIF-01: NÃO edita o código probatório mergeado do
// impound) — tudo na MESMA tx (RLS wrapper).

export class PrismaNotificationRepository implements NotificationRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async listNotifications(input: ListNotificationsInput): Promise<readonly ProcessNotification[]> {
    const [rows, process] = await Promise.all([
      this.client.processNotification.findMany({
        where: { tenant_id: input.tenantId, process_id: input.processId },
        orderBy: [{ due_at: "asc" }, { created_at: "asc" }],
      }),
      this.client.impoundProcess.findFirst({
        where: { tenant_id: input.tenantId, id: input.processId },
        include: { financial_institution: { select: { name: true } } },
      }),
    ]);
    // B-LEG-M05-06 F1 (R2-1882) — guarda organizacional de EXISTÊNCIA: processo ausente no tenant das claims ⇒ 404
    // uniforme (indistinguível de ID inexistente), mesmo com lista vazia. O recorte de pátio (F07a) é do serviço, antes daqui.
    if (!process) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const financialInstitutionName = process.financial_institution?.name;
    return rows.map((row) => ({ ...mapNotification(row), financialInstitutionName }));
  }

  async listAuctionNotifications(tenantId: string, processIds: readonly string[]): Promise<readonly ProcessNotification[]> {
    const rows = await this.client.processNotification.findMany({
      where: { tenant_id: tenantId, process_id: { in: [...processIds] } },
      orderBy: [{ due_at: "asc" }, { created_at: "asc" }],
    });
    return rows.map(mapNotification);
  }

  async findNotificationById(tenantId: string, notificationId: string): Promise<ProcessNotification | undefined> {
    const row = await this.client.processNotification.findFirst({ where: { tenant_id: tenantId, id: notificationId } });
    return row ? mapNotification(row) : undefined;
  }

  async markDue(input: MarkDueInput): Promise<MarkDueResult> {
    const locked = await lockProcessTx(this.client, input.tenantId, input.processId);
    if (!locked) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // O lock serializa a escolha da obrigação, o aviso e o evento da cadeia.
    const existing = await this.client.$queryRaw<Array<{ id: string; due_at: Date }>>`
      SELECT id, due_at FROM process_notifications
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND kind = ${input.kind}
      LIMIT 1
    `;
    const notice = existing[0];
    const target = input.kind === "REPAIR_PRESENTATION_OVERDUE"
      ? await this.findRepairNoticeTarget(input, notice)
      : undefined;
    if (input.presentationId && !target) return { created: false };
    if (notice) {
      if (target && !target.notification_id) await this.linkRepairNotice(input, target.id, notice.id);
      return { created: false };
    }

    let row;
    try {
      row = await this.client.processNotification.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          kind: input.kind,
          status: "DUE",
          due_at: input.dueAt,
          created_by: input.actorId ?? null,
          updated_by: input.actorId ?? null,
        },
      });
    } catch (error) {
      // Backstop: corrida que fure o lock (não deveria) → 23505 no índice de idempotência → no-op.
      if (isUniqueViolation(error)) return { created: false };
      throw error;
    }
    const notification = mapNotification(row);
    if (target) await this.linkRepairNotice(input, target.id, notification.id);
    await appendNotificationEventTx(this.client, input.tenantId, input.processId, locked, buildNotificationEventPayload(notification, "due"), input.occurredAt, input.actorId);
    return { created: true, notification };
  }

  private async findRepairNoticeTarget(input: MarkDueInput, notice?: { id: string; due_at: Date }) {
    const candidates = await this.client.$queryRaw<Array<{ id: string; notification_id: string | null }>>`
      SELECT id, notification_id FROM impound_presentations
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
        AND (notification_id = ${notice?.id ?? null}::uuid OR (
          presented_at IS NULL AND voided_at IS NULL
          AND (${input.presentationId ?? null}::uuid IS NULL OR id = ${input.presentationId ?? null}::uuid)
          AND date_trunc('milliseconds', due_at) = ${input.dueAt}::timestamptz
        ))
      FOR UPDATE
    `;
    const owner = notice && candidates.find((row) => row.notification_id === notice.id);
    const eligible = candidates.filter((row) => row !== owner);
    if (owner) {
      if (input.presentationId && input.presentationId !== owner.id && eligible.length > 0) {
        throw repairNoticeConflict();
      }
      // A chamada sem ID não reafeta aviso já vinculado.
      return input.presentationId === owner.id ? owner : undefined;
    }
    if (eligible.length > 1) throw repairNoticeConflict();
    const target = eligible[0];
    if (target && (target.notification_id || (notice && notice.due_at.getTime() !== input.dueAt.getTime()))) {
      throw repairNoticeConflict();
    }
    return target;
  }

  private async linkRepairNotice(input: MarkDueInput, presentationId: string, notificationId: string): Promise<void> {
    await this.client.$executeRaw`
      UPDATE impound_presentations
      SET notification_id = ${notificationId}::uuid
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
        AND id = ${presentationId}::uuid AND notification_id IS NULL
    `;
  }

  async issue(input: IssueNotificationInput): Promise<ProcessNotification> {
    const locked = await lockProcessTx(this.client, input.tenantId, input.processId);
    if (!locked) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const repair = await this.validateRepairIssue(input);
    // updateMany (escopado por tenant+id+process+status=DUE) — a guarda de status vive no WHERE: 0 linhas ⇒ já
    // ISSUED/WAIVED ou inexistente (409/404). Nunca reescreve uma emissão (projeção DUE→ISSUED, como settled_*).
    const updated = await this.client.processNotification.updateManyAndReturn({
      where: { tenant_id: input.tenantId, id: input.notificationId, process_id: input.processId, status: "DUE" },
      data: {
        status: "ISSUED",
        issued_at: input.issuedAt,
        channel: input.channel,
        recipient_ref: input.recipientRef ?? null,
        issue_note: repair?.reason ?? input.issueNote ?? null,
        updated_by: input.actorId ?? null,
      },
    });
    if (updated.length === 0) {
      await this.assertIssuableConflict(input.tenantId, input.notificationId, input.processId);
      // assertIssuableConflict sempre lança; este throw é só p/ o compilador.
      throw new NotificationError(409, "NOTIFICATION_CONFLICT", "not_due", "Only a DUE notification can be issued.");
    }
    const notification = mapNotification(updated[0]);
    if (repair) {
      const count = await this.client.$executeRaw`
        UPDATE process_notifications SET issue_proof_id = ${repair.proofId}::uuid
        WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
          AND id = ${input.notificationId}::uuid AND status = 'ISSUED'
      `;
      if (count !== 1) throw repairNoticeConflict();
    }
    // Comprovante OPCIONAL (Attachment polimórfico, entity_type="process_notification"). §2.8: file_url/storage_key
    // ficam SÓ no Attachment; nunca no payload do evento nem no audit.
    if (input.comprovante && !repair) {
      await this.client.attachment.create({
        data: {
          tenant_id: input.tenantId,
          entity_type: "process_notification",
          entity_id: input.notificationId,
          file_name: input.comprovante.fileName ?? null,
          content_type: input.comprovante.contentType ?? null,
          checksum_sha256: input.comprovante.checksumSha256 ?? null,
          storage_provider: input.comprovante.storageProvider ?? null,
          storage_key: input.comprovante.storageKey ?? null,
          file_url: input.comprovante.fileUrl,
          status: "stored",
          metadata: { kind: notification.kind, channel: notification.channel ?? null },
          uploaded_by: input.actorId ?? null,
          created_by: input.actorId ?? null,
        },
      });
    }
    const appended = await appendNotificationEventTx(this.client, input.tenantId, input.processId, locked, buildNotificationEventPayload(notification, "issued"), input.occurredAt, input.actorId);
    // Ω5P PR-20 — captura de interop na MESMA tx da EMISSÃO efetiva (I6 marco de origem). SÓ ISSUED alimenta a fila
    // (DUE/WAIVED não são "emissão" no sentido do art.9º III-IV) — nunca chama Sivec real.
    await appendOutboxEventTx(this.client, {
      tenantId: input.tenantId,
      processId: input.processId,
      eventType: "NOTIFICATION_ISSUED",
      payload: buildOutboxPayloadFromCustodyEvent(appended),
      occurredAt: input.occurredAt,
    });
    // B-LEG-M08-05 (E1.5) — envio nº 1 com o MESMO executor (this.client): se o banco recusar o envio, a emissão,
    // o evento da cadeia e a linha da fila caem juntos e a notificação continua DUE.
    // E4.3 — `insertFirst` não grava evento: o `dispatched` do envio nº 1 é encadeado AQUI, logo depois do `issued`
    // (n+1 e n+2), com a cabeça que o `issued` devolveu. A fila de interoperabilidade segue com a linha da emissão só.
    if (input.firstDispatch) {
      const first = await new PrismaNotificationDispatchRepository(this.client).insertFirst({
        ...input.firstDispatch,
        tenantId: input.tenantId,
        processId: input.processId,
        notificationId: input.notificationId,
        notificationKind: notification.kind,
        channel: input.channel,
        sentAt: input.issuedAt,
      });
      await appendNotificationEventTx(
        this.client,
        input.tenantId,
        input.processId,
        { custody_seq_head: appended.seq, custody_hash_head: appended.hash },
        buildDispatchEventPayload(notification.kind, first, "dispatched"),
        input.occurredAt,
        input.actorId,
      );
      if (repair) return { ...notification, issueProofId: repair.proofId, delivery: summarizeDelivery([first]) };
    }
    return repair ? { ...notification, issueProofId: repair.proofId, delivery: summarizeDelivery([]) } : notification;
  }

  private async validateRepairIssue(input: IssueNotificationInput) {
    const [row] = await this.client.$queryRaw<Array<{
      kind: string; status: string; notice_due_at: Date; presentation_id: string | null;
      presentation_due_at: Date | null; presented_at: Date | null; voided_at: Date | null;
    }>>`
      SELECT n.kind, n.status, n.due_at AS notice_due_at, p.id AS presentation_id,
             p.due_at AS presentation_due_at, p.presented_at, p.voided_at
      FROM process_notifications n
      LEFT JOIN impound_presentations p
        ON p.tenant_id = n.tenant_id AND p.process_id = n.process_id AND p.notification_id = n.id
      WHERE n.tenant_id = ${input.tenantId}::uuid AND n.process_id = ${input.processId}::uuid
        AND n.id = ${input.notificationId}::uuid
    `;
    if (input.presentationId && (!row || row.kind !== "REPAIR_PRESENTATION_OVERDUE" || row.presentation_id !== input.presentationId)) {
      throw repairNoticeConflict();
    }
    if (row?.kind !== "REPAIR_PRESENTATION_OVERDUE") return undefined;
    validateRepairIssueDate(input.rawIssuedAt);
    if (row.status !== "DUE" || row.presented_at || row.voided_at
        || input.issuedAt <= (row.presentation_due_at ?? row.notice_due_at) || input.issuedAt > input.occurredAt) {
      throw new NotificationError(409, "NOTIFICATION_CONFLICT", "not_due", "Only an overdue open obligation can receive this notification.");
    }
    requirePresentationAuthor(input.actorId);
    const evidence = requirePresentationActEvidence(input.repairReason, input.repairProofId);
    await requireStoredPresentationProofTx(this.client, input.tenantId, evidence.proofId, {
      entityType: NOTIFICATION_PROOF_ENTITY, entityId: input.notificationId,
    }, row.presentation_id ?? undefined);
    return evidence;
  }

  async loadProcessLocation(tenantId: string, processId: string): Promise<ProcessLocation | undefined> {
    const rows = await this.client.$queryRaw<Array<{ yard_id: string | null; profile_id: string | null }>>`
      SELECT yard_id, profile_id FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
    `;
    const row = rows[0];
    if (!row) return undefined;
    return { yardId: row.yard_id ?? undefined, authorityId: row.profile_id ?? undefined };
  }

  // B-LEG-M05-06 F1 — registro antecipado, na MESMA tx do executor (this.client). A autorização de pátio/autoridade
  // é re-verificada SOB O LOCK (R1 C2), com o leitor canônico ligado ao próprio executor (M-14) e o predicado único
  // (M-13); recusa ⇒ 404 uniforme. Linha existente ⇒ already_registered (M-23).
  registerPerformed(input: RegisterPerformedNotificationInput): Promise<RegisterPerformedOutcome> {
    return createAndFinishPerformed(this.client, input);
  }

  async waive(input: WaiveNotificationInput): Promise<ProcessNotification> {
    const locked = await lockProcessTx(this.client, input.tenantId, input.processId);
    if (!locked) {
      throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const updated = await this.client.processNotification.updateManyAndReturn({
      where: { tenant_id: input.tenantId, id: input.notificationId, process_id: input.processId, status: "DUE" },
      data: { status: "WAIVED", reason: input.reason, updated_by: input.actorId ?? null },
    });
    if (updated.length === 0) {
      await this.assertIssuableConflict(input.tenantId, input.notificationId, input.processId);
      throw new NotificationError(409, "NOTIFICATION_CONFLICT", "not_due", "Only a DUE notification can be waived.");
    }
    const notification = mapNotification(updated[0]);
    await appendNotificationEventTx(this.client, input.tenantId, input.processId, locked, buildNotificationEventPayload(notification, "waived"), input.occurredAt, input.actorId);
    return notification;
  }

  async loadScheduleContext(tenantId: string, processId: string): Promise<NotificationScheduleContext | undefined> {
    const rows = await this.client.$queryRaw<
      Array<{
        entered_at: Date | null;
        frozen_at: Date | null;
        status: string;
        scope: string;
        owner_notif_days: number;
        notice_edict_day: number;
      }>
    >`
      SELECT ip.entered_at, ip.frozen_at, ip.status,
             ip.regime_scope AS scope, ip.regime_owner_notif_days AS owner_notif_days,
             ip.regime_notice_edict_day AS notice_edict_day
      FROM impound_processes ip
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ${processId}::uuid
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      tenantId,
      processId,
      enteredAt: row.entered_at ?? undefined,
      frozenAt: row.frozen_at ?? undefined,
      status: row.status,
      scope: row.scope as ProfileScope,
      ownerNotifDays: Number(row.owner_notif_days),
      noticeEdictDay: Number(row.notice_edict_day),
    };
  }

  async listNotificationCandidates(tenantId: string, limit: number, afterId?: string): Promise<readonly string[]> {
    // Processos com t0 (entered_at), AINDA correndo o rito (frozen_at NULL), NÃO suspensos (status != JUDICIAL_HOLD)
    // e de perfil PÚBLICO (scope=PUBLIC_AGREEMENT — o privado não roda o rito administrativo do art. 328).
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT ip.id
      FROM impound_processes ip
      WHERE ip.tenant_id = ${tenantId}::uuid
        AND ip.entered_at IS NOT NULL AND ip.frozen_at IS NULL
        AND ip.status <> 'JUDICIAL_HOLD'
        AND ip.regime_scope = 'PUBLIC_AGREEMENT'
        ${afterId ? Prisma.sql`AND ip.id > ${afterId}::uuid` : Prisma.empty}
      ORDER BY ip.id ASC
      LIMIT ${limit}
    `;
    return rows.map((row) => row.id);
  }

  // B-LEG-M01-08 — retrato da fila "Veículos a Notificar": os MESMOS candidatos da varredura (t0 set, não congelado,
  // não suspenso, perfil público) com o regime capturado, mais a trilha deles. Só leitura, dentro do RLS da organização.
  // B-SEG-RECORTE-PATIO F07a — o recorte de pátio entra ANTES do teto: candidatos de outro pátio não gastam vagas.
  async loadToNotifySnapshot(tenantId: string, scope: ImpoundAccessScopeFilter = {}): Promise<ToNotifySnapshot> {
    const scopeSql = buildImpoundAccessScopeSql(scope); // segrecorte:F07a:queue predicate
    const candidates = await this.client.$queryRaw<CandidateRow[]>`
      SELECT ip.id, ip.vehicle_plate, ip.vehicle_brand, ip.vehicle_model, ip.vehicle_color, ip.entered_at, ip.status,
             ip.regime_owner_notif_days, ip.regime_notice_edict_day
      FROM impound_processes ip
      WHERE ip.tenant_id = ${tenantId}::uuid
        AND ip.entered_at IS NOT NULL AND ip.frozen_at IS NULL
        AND ip.status <> 'JUDICIAL_HOLD'
        AND ip.regime_scope = 'PUBLIC_AGREEMENT'
        ${scopeSql}
      ORDER BY ip.entered_at ASC
      LIMIT ${TO_NOTIFY_CANDIDATE_CAP}
    `;
    const notifications = await this.client.$queryRaw<NotificationRecord[]>`
      SELECT pn.id, pn.tenant_id, pn.process_id, pn.kind, pn.status, pn.due_at, pn.issued_at, pn.channel, pn.recipient_ref,
             pn.reason, pn.created_by, pn.updated_by, pn.created_at, pn.updated_at
      FROM process_notifications pn
      JOIN impound_processes ip ON ip.tenant_id = pn.tenant_id AND ip.id = pn.process_id
      WHERE pn.tenant_id = ${tenantId}::uuid
        AND ip.entered_at IS NOT NULL AND ip.frozen_at IS NULL
        AND ip.status <> 'JUDICIAL_HOLD'
        AND ip.regime_scope = 'PUBLIC_AGREEMENT'
        ${scopeSql}
    `;
    return {
      candidates: candidates
        .filter((row): row is CandidateRow & { entered_at: Date } => row.entered_at !== null)
        .map((row) => ({
          ...toVehicleSummary(row),
          enteredAt: row.entered_at,
          ownerNotifDays: Number(row.regime_owner_notif_days),
          noticeEdictDay: Number(row.regime_notice_edict_day),
        })),
      notifications: notifications.map(mapNotification),
    };
  }

  // B-LEG-M01-08 — trilha da organização paginada NO SERVIDOR (total real), mais recente primeiro. A placa é comparada
  // sem hífen/espaço/caixa (o filtro só aceita [0-9A-Z] depois de normalizado — não há curinga do usuário no LIKE).
  async listTrail(tenantId: string, query: TrailQuery, scope: ImpoundAccessScopeFilter = {}): Promise<TrailPage> {
    const itemsScopeSql = buildImpoundAccessScopeSql(scope); // segrecorte:F07a:trail predicate
    const totalScopeSql = buildImpoundAccessScopeSql(scope); // segrecorte:F07a:total predicate
    const plate = normalizePlateQuery(query.plate) ?? null;
    const status = query.status ?? null;
    const kind = query.kind ?? null;
    const delivery = query.delivery ?? null;
    const offset = (query.page - 1) * query.pageSize;
    const rows = await this.client.$queryRaw<TrailRow[]>`
      SELECT pn.id, pn.tenant_id, pn.process_id, pn.kind, pn.status, pn.due_at, pn.issued_at, pn.channel, pn.recipient_ref,
             pn.issue_note,
             pn.reason, pn.created_by, pn.updated_by, pn.created_at, pn.updated_at,
             ip.vehicle_plate, ip.vehicle_brand, ip.vehicle_model, ip.vehicle_color, ip.entered_at, ip.status AS process_status
      FROM process_notifications pn
      JOIN impound_processes ip ON ip.tenant_id = pn.tenant_id AND ip.id = pn.process_id
      WHERE pn.tenant_id = ${tenantId}::uuid
        AND (${status}::text IS NULL OR pn.status = ${status}::text)
        AND (${kind}::text IS NULL OR pn.kind = ${kind}::text)
        AND (${plate}::text IS NULL OR regexp_replace(upper(coalesce(ip.vehicle_plate, '')), '[^0-9A-Z]', '', 'g') LIKE '%' || ${plate}::text || '%')
        AND (${delivery}::text IS DISTINCT FROM 'awaiting_return' OR ${AWAITING_RETURN_SQL})
        AND (${delivery}::text IS DISTINCT FROM 'returned_undelivered' OR ${RETURNED_UNDELIVERED_SQL})
        ${itemsScopeSql}
      ${NOTIFICATION_STABLE_ORDER}
      LIMIT ${query.pageSize} OFFSET ${offset}
    `;
    const totals = await this.client.$queryRaw<Array<{ total: number }>>`
      SELECT count(*)::int AS total
      FROM process_notifications pn
      JOIN impound_processes ip ON ip.tenant_id = pn.tenant_id AND ip.id = pn.process_id
      WHERE pn.tenant_id = ${tenantId}::uuid
        AND (${status}::text IS NULL OR pn.status = ${status}::text)
        AND (${kind}::text IS NULL OR pn.kind = ${kind}::text)
        AND (${plate}::text IS NULL OR regexp_replace(upper(coalesce(ip.vehicle_plate, '')), '[^0-9A-Z]', '', 'g') LIKE '%' || ${plate}::text || '%')
        AND (${delivery}::text IS DISTINCT FROM 'awaiting_return' OR ${AWAITING_RETURN_SQL})
        AND (${delivery}::text IS DISTINCT FROM 'returned_undelivered' OR ${RETURNED_UNDELIVERED_SQL})
        ${totalScopeSql}
    `;
    return {
      items: rows.map((row) => ({
        notification: mapNotification(row),
        vehicle: toVehicleSummary({ ...row, id: row.process_id, status: row.process_status }),
      })),
      total: Number(totals[0]?.total ?? 0),
    };
  }

  // B-LEG-M13-05a — braço vivo do edital mensal: notificações COMPLEMENTARY_EDICT do mês civil (intervalo semi-aberto
  // local [from, toExclusive)), escopo branch/pátio (espelho EXATO de report.repository) e/ou unidade (espelho EXATO de
  // authority-portal-queue). Conjunto COMPLETO ordenado (sem LIMIT/OFFSET): a paginação e a mesclagem com o braço
  // histórico vivem no repositório do relatório. Escopo ausente = organização inteira; escopo/vetor vazio = [] fail-closed.
  async listEdictNotifications(input: EdictNotificationQuery): Promise<EdictNotificationRow[]> {
    const unitIds = input.unitIds ? [...input.unitIds] : undefined;
    if (unitIds !== undefined && unitIds.length === 0) return [];
    const conditions: Prisma.Sql[] = [
      Prisma.sql`pn.tenant_id = ${input.tenantId}::uuid`,
      Prisma.sql`pn.kind = ${input.kind}`,
    ];
    const fallbackWindow = Prisma.sql`pn.due_at >= ${input.from} AND pn.due_at < ${input.toExclusive}`;
    let processZoneJoin = Prisma.empty;
    if (input.processMonth) {
      const start = `${input.processMonth}-01`;
      processZoneJoin = Prisma.sql`
        LEFT JOIN yards entry_y ON entry_y.tenant_id = ip.tenant_id AND entry_y.id = ${ENTRY_YARD_ID_SQL}
        LEFT JOIN pg_timezone_names entry_zone ON lower(entry_zone.name) = lower(entry_y.timezone)`;
      const localDue = Prisma.sql`(pn.due_at AT TIME ZONE entry_zone.name)`;
      conditions.push(Prisma.sql`COALESCE(
        ${localDue} >= ${start}::timestamp AND ${localDue} < (${start}::timestamp + interval '1 month'),
        ${fallbackWindow}
      )`);
    } else {
      conditions.push(fallbackWindow);
    }
    if (input.status) conditions.push(Prisma.sql`pn.status = ${input.status}`);
    if (input.allowedBranchIds || input.allowedYardIds) {
      const branchIds = [...(input.allowedBranchIds ?? [])];
      const yardIds = [...(input.allowedYardIds ?? [])];
      if (branchIds.length === 0 && yardIds.length === 0) {
        conditions.push(Prisma.sql`FALSE`); // fail-closed: filtros presentes mas vazios
      } else {
        const scopeOr: Prisma.Sql[] = [];
        if (branchIds.length > 0) scopeOr.push(Prisma.sql`COALESCE(ip.branch_id, y.branch_id) = ANY(${branchIds}::uuid[])`);
        if (yardIds.length > 0) scopeOr.push(Prisma.sql`ip.yard_id = ANY(${yardIds}::uuid[])`);
        conditions.push(Prisma.sql`(${Prisma.join(scopeOr, " OR ")})`);
      }
    }
    const unitJoin = unitIds ? Prisma.sql`JOIN work_orders wo ON wo.tenant_id = ip.tenant_id AND wo.id = ip.service_order_id` : Prisma.sql``;
    if (unitIds) conditions.push(Prisma.sql`wo.authority_unit_id = ANY(${unitIds}::uuid[])`);
    return this.client.$queryRaw<EdictNotificationRow[]>`
      SELECT pn.id, pn.process_id, pn.status, pn.channel, pn.due_at,
             ip.removal_document_number, ip.owner_name, ip.vehicle_plate, ip.vehicle_chassis,
             ip.vehicle_brand, ip.vehicle_model, ip.vehicle_color,
             fi.name AS creditor_name
      FROM process_notifications pn
      JOIN impound_processes ip ON ip.tenant_id = pn.tenant_id AND ip.id = pn.process_id
      LEFT JOIN financial_institutions fi ON fi.tenant_id = ip.tenant_id AND fi.id = ip.financial_institution_id
      LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
      ${unitJoin}
      ${processZoneJoin}
      WHERE ${Prisma.join(conditions, " AND ")}
      ${NOTIFICATION_STABLE_ORDER}
    `;
  }

  async countTrailByStatus(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter = {}): Promise<TrailCounts> {
    const scopeSql = buildImpoundAccessScopeSql(scope); // segrecorte:F07a:status predicate
    const plate = normalizePlateQuery(filter.plate) ?? null;
    const kind = filter.kind ?? null;
    const rows = await this.client.$queryRaw<Array<{ status: string; total: number }>>`
      SELECT pn.status, count(*)::int AS total
      FROM process_notifications pn
      JOIN impound_processes ip ON ip.tenant_id = pn.tenant_id AND ip.id = pn.process_id
      WHERE pn.tenant_id = ${tenantId}::uuid
        AND (${kind}::text IS NULL OR pn.kind = ${kind}::text)
        AND (${plate}::text IS NULL OR regexp_replace(upper(coalesce(ip.vehicle_plate, '')), '[^0-9A-Z]', '', 'g') LIKE '%' || ${plate}::text || '%')
        ${scopeSql}
      GROUP BY pn.status
    `;
    const counts = emptyTrailCounts();
    for (const row of rows) {
      if (row.status in counts) counts[row.status as NotificationStatus] = Number(row.total);
    }
    return counts;
  }

  async countTrailByDelivery(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter = {}): Promise<DeliveryCounts> {
    const scopeSql = buildImpoundAccessScopeSql(scope); // segrecorte:F07a:delivery predicate
    const plate = normalizePlateQuery(filter.plate) ?? null;
    const kind = filter.kind ?? null;
    const rows = await this.client.$queryRaw<Array<{ awaiting_return: number; returned_undelivered: number }>>`
      SELECT count(*) FILTER (WHERE ${AWAITING_RETURN_SQL})::int AS awaiting_return,
             count(*) FILTER (WHERE ${RETURNED_UNDELIVERED_SQL})::int AS returned_undelivered
      FROM process_notifications pn
      JOIN impound_processes ip ON ip.tenant_id = pn.tenant_id AND ip.id = pn.process_id
      WHERE pn.tenant_id = ${tenantId}::uuid
        AND (${kind}::text IS NULL OR pn.kind = ${kind}::text)
        AND (${plate}::text IS NULL OR regexp_replace(upper(coalesce(ip.vehicle_plate, '')), '[^0-9A-Z]', '', 'g') LIKE '%' || ${plate}::text || '%')
        ${scopeSql}
    `;
    return {
      awaitingReturn: Number(rows[0]?.awaiting_return ?? 0),
      returnedUndelivered: Number(rows[0]?.returned_undelivered ?? 0),
    };
  }

  async preferredChannel(tenantId: string, scope: ImpoundAccessScopeFilter = {}): Promise<NotificationChannel | undefined> {
    const scopeSql = buildImpoundAccessScopeSql(scope); // segrecorte:F07a:channel predicate
    const rows = await this.client.$queryRaw<Array<{ channel: string; total: number }>>`
      SELECT pn.channel, count(*)::int AS total
      FROM process_notifications pn
      JOIN impound_processes ip ON ip.tenant_id = pn.tenant_id AND ip.id = pn.process_id
      WHERE pn.tenant_id = ${tenantId}::uuid AND pn.status = 'ISSUED' AND pn.channel IS NOT NULL
        ${scopeSql}
      GROUP BY pn.channel
      ORDER BY total DESC, pn.channel ASC
      LIMIT 1
    `;
    return rows[0]?.channel as NotificationChannel | undefined;
  }

  // Distingue 404 (inexistente) de 409 (já ISSUED/WAIVED) quando o updateMany guardado por status=DUE afeta 0 linhas.
  private async assertIssuableConflict(tenantId: string, notificationId: string, processId: string): Promise<never> {
    const existing = await this.client.processNotification.findFirst({
      where: { tenant_id: tenantId, id: notificationId, process_id: processId },
      select: { status: true },
    });
    if (!existing) {
      throw new NotificationError(404, "NOTIFICATION_NOT_FOUND", "notification_not_found", "The notification was not found for this process.");
    }
    throw new NotificationError(409, "NOTIFICATION_CONFLICT", "not_due", "Only a DUE notification can be issued or waived.");
  }
}

// Wrapper RLS: cada método abre uma tx com app.current_tenant_id. markDue/issue/waive rodam TODO o fluxo (FOR
// UPDATE + insert/update + head + cross-anchor) numa só tx.
export class RlsPrismaNotificationRepository implements NotificationRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  listNotifications(input: ListNotificationsInput): Promise<readonly ProcessNotification[]> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaNotificationRepository(tx).listNotifications(input));
  }

  findNotificationById(tenantId: string, notificationId: string): Promise<ProcessNotification | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).findNotificationById(tenantId, notificationId));
  }

  markDue(input: MarkDueInput): Promise<MarkDueResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaNotificationRepository(tx).markDue(input));
  }

  issue(input: IssueNotificationInput): Promise<ProcessNotification> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaNotificationRepository(tx).issue(input));
  }

  loadProcessLocation(tenantId: string, processId: string): Promise<ProcessLocation | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).loadProcessLocation(tenantId, processId));
  }

  // B-LEG-M05-06 F1 — TODO o ato (lock + autorização + projeção + attachment + eventos + outbox + 1º envio) numa só
  // transação RLS. Qualquer falha ⇒ rollback total (T-08). M-09 (duas transações) deixa a projeção persistida.
  registerPerformed(input: RegisterPerformedNotificationInput): Promise<RegisterPerformedOutcome> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => createAndFinishPerformed(tx, input));
  }

  waive(input: WaiveNotificationInput): Promise<ProcessNotification> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaNotificationRepository(tx).waive(input));
  }

  loadScheduleContext(tenantId: string, processId: string): Promise<NotificationScheduleContext | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).loadScheduleContext(tenantId, processId));
  }

  listNotificationCandidates(tenantId: string, limit: number, afterId?: string): Promise<readonly string[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).listNotificationCandidates(tenantId, limit, afterId));
  }

  loadToNotifySnapshot(tenantId: string, scope: ImpoundAccessScopeFilter = {}): Promise<ToNotifySnapshot> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).loadToNotifySnapshot(tenantId, scope));
  }

  listTrail(tenantId: string, query: TrailQuery, scope: ImpoundAccessScopeFilter = {}): Promise<TrailPage> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).listTrail(tenantId, query, scope));
  }

  listEdictNotifications(input: EdictNotificationQuery): Promise<EdictNotificationRow[]> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaNotificationRepository(tx).listEdictNotifications(input));
  }

  countTrailByStatus(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter = {}): Promise<TrailCounts> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).countTrailByStatus(tenantId, filter, scope));
  }

  countTrailByDelivery(tenantId: string, filter: Pick<TrailQuery, "kind" | "plate">, scope: ImpoundAccessScopeFilter = {}): Promise<DeliveryCounts> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).countTrailByDelivery(tenantId, filter, scope));
  }

  preferredChannel(tenantId: string, scope: ImpoundAccessScopeFilter = {}): Promise<NotificationChannel | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaNotificationRepository(tx).preferredChannel(tenantId, scope));
  }
}

export async function createPrismaNotificationRepository(): Promise<RlsPrismaNotificationRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaNotificationRepository(prisma);
}

// ── B-LEG-M05-06 F1: registro antecipado (projeção + fecho, numa transação) ──────────────────────────────────
type PerformedPrepared =
  | { readonly outcome: "already_registered" }
  | { readonly outcome: "created"; readonly notification: ProcessNotification; readonly head: LockedProcessRow };

// Etapa 1 (sob o lock): autoriza pátio/autoridade, re-checa existência e cria a projeção ISSUED. NÃO encadeia
// eventos/outbox/envio (fica no fecho). Devolve a cabeça da cadeia lida sob o lock, para o fecho encadear a partir dela.
async function createPerformedProjection(tx: PrismaExecutor, input: RegisterPerformedNotificationInput): Promise<PerformedPrepared> {
  if (input.kind !== "OWNER_INITIAL") {
    throw new NotificationError(400, "NOTIFICATION_INVALID", "kind_not_allowed", "Only OWNER_INITIAL can be registered as performed.");
  }
  const lockedRows = await tx.$queryRaw<Array<{ custody_seq_head: number; custody_hash_head: string | null; yard_id: string | null; profile_id: string | null }>>`
    SELECT custody_seq_head, custody_hash_head, yard_id, profile_id
    FROM impound_processes
    WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.processId}::uuid
    FOR UPDATE
  `;
  const located = lockedRows[0];
  if (!located) {
    throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
  }
  const performedReader = { listByUserForTenant: (u: string, t: string) => resolveCanonicalUserAccessScopes(tx as Prisma.TransactionClient, u, t) };
  const performedScope = await resolveEffectiveActorAccessScope(performedReader, { userId: input.actorId, tenantId: input.tenantId });
  const performedResource = { yardId: located.yard_id ?? undefined, authorityId: located.profile_id ?? undefined };
  if (!canRegisterPerformedResource(performedScope, performedResource)) {
    throw new NotificationError(404, "NOTIFICATION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
  }
  const existingRows = await tx.$queryRaw<Array<{ one: number }>>`
    SELECT 1 AS one FROM process_notifications
    WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND kind = ${input.kind}
    LIMIT 1
  `;
  const existingPerformedRow = existingRows.length > 0;
  if (existingPerformedRow) return { outcome: "already_registered" } as const;
  const performedStatus = "ISSUED" as const;
  let row;
  try {
    row = await tx.processNotification.create({
      data: {
        id: input.notificationId, // performed projection
        tenant_id: input.tenantId,
        process_id: input.processId,
        kind: input.kind,
        status: performedStatus,
        due_at: input.dueAt,
        issued_at: input.issuedAt,
        channel: input.channel,
        recipient_ref: input.recipientRef ?? null,
        issue_note: input.issueNote ?? null,
        created_by: input.actorId,
        updated_by: input.actorId,
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { outcome: "already_registered" } as const;
    throw error;
  }
  return {
    outcome: "created",
    notification: mapNotification(row),
    head: { custody_seq_head: located.custody_seq_head, custody_hash_head: located.custody_hash_head },
  };
}

// Etapa 2 (MESMA tx, após a projeção): comprovante + evento issued + outbox NOTIFICATION_ISSUED + 1º envio
// POSTAL/SNE + evento dispatched. Qualquer erro aqui desfaz tudo (rollback) na transação única — T-08.
async function finishPerformed(tx: PrismaExecutor, input: RegisterPerformedNotificationInput, prepared: PerformedPrepared): Promise<RegisterPerformedOutcome> {
  if (prepared.outcome === "already_registered") return prepared;
  const { notification, head } = prepared;
  if (input.comprovante) {
    const proof = { type: input.proofType };
    await tx.attachment.create({
      data: {
        tenant_id: input.tenantId,
        entity_type: "process_notification",
        entity_id: input.notificationId,
        file_name: input.comprovante.fileName ?? null,
        content_type: input.comprovante.contentType ?? null,
        checksum_sha256: input.comprovante.checksumSha256 ?? null,
        storage_provider: input.comprovante.storageProvider ?? null,
        storage_key: input.comprovante.storageKey ?? null,
        file_url: input.comprovante.fileUrl,
        status: "stored",
        metadata: { kind: input.kind, channel: input.channel, proofType: proof.type },
        uploaded_by: input.actorId,
        created_by: input.actorId,
      },
    });
  }
  const appended = await appendNotificationEventTx(tx, input.tenantId, input.processId, head, buildNotificationEventPayload(notification, "issued"), input.occurredAt, input.actorId);
  await appendOutboxEventTx(tx, {
    tenantId: input.tenantId,
    processId: input.processId,
    eventType: "NOTIFICATION_ISSUED",
    payload: buildOutboxPayloadFromCustodyEvent(appended),
    occurredAt: input.occurredAt,
  });
  if (input.firstDispatch) {
    const first = await new PrismaNotificationDispatchRepository(tx).insertFirst({
      ...input.firstDispatch,
      tenantId: input.tenantId,
      processId: input.processId,
      notificationId: input.notificationId,
      notificationKind: input.kind,
      channel: input.channel,
      sentAt: input.issuedAt,
    });
    await appendNotificationEventTx(
      tx,
      input.tenantId,
      input.processId,
      { custody_seq_head: appended.seq, custody_hash_head: appended.hash },
      buildDispatchEventPayload(input.kind, first, "dispatched"),
      input.occurredAt,
      input.actorId,
    );
  }
  return { outcome: "created", notification };
}

async function createAndFinishPerformed(tx: PrismaExecutor, input: RegisterPerformedNotificationInput): Promise<RegisterPerformedOutcome> {
  const prepared = await createPerformedProjection(tx, input);
  return finishPerformed(tx, input, prepared);
}

// ── mapper ──────────────────────────────────────────────────────────────────────────────────────────────────
type NotificationRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly kind: string;
  readonly status: string;
  readonly due_at: Date;
  readonly issued_at: Date | null;
  readonly channel: string | null;
  readonly recipient_ref: string | null;
  readonly reason: string | null;
  readonly issue_note: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapNotification(record: NotificationRecord): ProcessNotification {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    kind: record.kind as NotificationKind,
    status: record.status as NotificationStatus,
    dueAt: record.due_at,
    issuedAt: record.issued_at ?? undefined,
    channel: (record.channel ?? undefined) as NotificationChannel | undefined,
    recipientRef: record.recipient_ref ?? undefined,
    reason: record.reason ?? undefined,
    issueNote: record.issue_note ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// B-LEG-M01-08 — teto do retrato da fila (a carga da virada traz ~13,5 mil processos em pátio; o teto fica acima com folga).
const TO_NOTIFY_CANDIDATE_CAP = 50_000;

type CandidateRow = {
  readonly id: string;
  readonly vehicle_plate: string | null;
  readonly vehicle_brand: string | null;
  readonly vehicle_model: string | null;
  readonly vehicle_color: string | null;
  readonly entered_at: Date | null;
  readonly status: string;
  readonly regime_owner_notif_days: number;
  readonly regime_notice_edict_day: number;
};

type TrailRow = NotificationRecord & {
  readonly vehicle_plate: string | null;
  readonly vehicle_brand: string | null;
  readonly vehicle_model: string | null;
  readonly vehicle_color: string | null;
  readonly entered_at: Date | null;
  readonly process_status: string;
};

// B-LEG-M13-05a — braço vivo do relatório de editais: consulta LEAN (só as colunas do documento+lista) com escopo
// espelhado de report.repository (branch/pátio) e authority-portal-queue (unidade via work_orders). NÃO pagina aqui:
// o conjunto é pequeno por contrato e o repositório do relatório mescla com o braço histórico ANTES do serviço fatiar.
export type EdictNotificationQuery = {
  readonly tenantId: string;
  readonly kind: string; // sempre 'COMPLEMENTARY_EDICT' (fixo no contrato 05a)
  readonly from: Date;
  readonly toExclusive: Date;
  readonly processMonth?: string;
  readonly status?: string;
  readonly allowedBranchIds?: readonly string[];
  readonly allowedYardIds?: readonly string[];
  readonly unitIds?: readonly string[];
};

export type EdictNotificationRow = {
  readonly id: string;
  readonly process_id: string;
  readonly status: string;
  readonly channel: string | null;
  readonly due_at: Date;
  readonly removal_document_number: string | null;
  readonly owner_name: string | null;
  readonly creditor_name: string | null;
  readonly vehicle_plate: string | null;
  readonly vehicle_chassis: string | null;
  readonly vehicle_brand: string | null;
  readonly vehicle_model: string | null;
  readonly vehicle_color: string | null;
};

function toVehicleSummary(row: {
  readonly id: string;
  readonly vehicle_plate: string | null;
  readonly vehicle_brand: string | null;
  readonly vehicle_model: string | null;
  readonly vehicle_color: string | null;
  readonly entered_at: Date | null;
  readonly status: string;
}): QueueVehicleSummary {
  return {
    processId: row.id,
    plate: row.vehicle_plate ?? undefined,
    brand: row.vehicle_brand ?? undefined,
    model: row.vehicle_model ?? undefined,
    color: row.vehicle_color ?? undefined,
    enteredAt: row.entered_at ?? undefined,
    processStatus: row.status,
  };
}
