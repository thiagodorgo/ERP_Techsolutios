// B-LEG-M14-03P — repositório da promoção. A execução é INDIVISÍVEL (contrato da ação §5): criação do
// processo, vínculo histórico e auditoria acontecem na MESMA transação tenant-scoped, sob lock nomeado
// pelo registro histórico — aprovações diferentes do mesmo fato disputam a mesma exclusão.
import { Prisma, type HistoricalRecord, type PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { prisma } from "../../database/prisma.js";
import { withTenantRls } from "../../database/rls.js";
import { auctionReferenceInstant } from "../../utils/local-calendar.js";
import { canAccessScopedResource, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { PrismaImpoundRepository } from "../impound/impound-prisma.repository.js";
import { insertCustodyEventTx } from "../impound/impound.custody-chain-tx.js";
import { OPEN_PROCESS_STATUSES, type CreateImpoundProcessInput } from "../impound/impound.types.js";
import type { M01DecisionContext, M01VehicleDecision } from "../legacy-import/contracts/m01-load-contract.js";
import { createM01ProcessTx } from "../legacy-import/importers/m01-projection.import.js";
import { planM01Restrictions } from "../legacy-import/importers/m01-restrictions.js";
import { legacyIssueKeyRef } from "../legacy-import/legacy-import-issues.service.js";
import type { ProjectLegacyM01ProcessesInput } from "../legacy-import/legacy-import.types.js";
import { normalizeChassisKey, normalizePlateKey } from "../portal-shared/portal-crypto.js";
import { isIncludableDecision } from "./legacy-archive-inclusion-eligibility.js";
import { resolveLegacyArchiveInclusionPeriod } from "./legacy-archive-inclusion-period.js";
import {
  IncludeInYardIdentityConflictError,
  LegacyArchiveInclusionExecutionError,
  LegacyArchivePromotionConflictError,
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
  type LegacyIncludeInYardRequest,
} from "./legacy-archive-promotion.types.js";
import { legacyArchiveInclusionHash, legacyArchivePromotionMetadata } from "./legacy-archive.audit.js";

export type PromotionExecutionInput = {
  readonly approvalId: string;
  readonly actorUserId: string;
  readonly historicalRecordId: string;
  readonly importBatchId: string | null;
  // Data efetiva APROVADA (= decided_at da aprovação). Grava-se na auditoria; nenhum efeito retroativo.
  readonly effectiveFrom: Date;
  readonly processInput: CreateImpoundProcessInput;
  readonly metadata: Prisma.InputJsonObject;
};

export type PromotionExecutionResult = { readonly processId: string; readonly reused: boolean };

export type InclusionExecutionInput = {
  readonly historicalRecordId: string;
  readonly request: LegacyIncludeInYardRequest;
  readonly decision: M01VehicleDecision;
  readonly approval: {
    readonly id: string;
    readonly requesterUserId: string;
    readonly approverUserId: string;
    readonly decidedAt: Date;
  };
  readonly actorScope: EffectiveUserAccessScope;
  readonly projectionContext: Omit<ProjectLegacyM01ProcessesInput, "sourceSystem" | "importBatchId" | "actorUserId">;
  /** Quando o pedido veio de uma pendência específica, a baixa dessa linha faz parte do ato. */
  readonly pendingIssueId?: string;
};

// Porta separada: o chamador valida alçada, escopo, validade e vínculo da aprovação ao pedido
// canônico, e recalcula a elegibilidade da ficha histórica antes de executar ou reexecutar o ato.
export interface LegacyArchiveInclusionRepository {
  executeInclusion(tenantId: string, input: InclusionExecutionInput): Promise<PromotionExecutionResult>;
}

/**
 * Contexto M01 recomposto para recalcular a decisão da carga sobre uma ficha do arquivo (plano :457:
 * "a elegibilidade não confia na pendência"). O leitor é injetado no serviço: a composição completa
 * (mapa de estados, de-para de pátio/filial, pátios de teste, teto da virada) nasce da mesma fonte da
 * carga; sem ele, a inclusão responde 503 e a promoção comum segue o caminho de hoje.
 */
export type LegacyArchiveInclusionContext = {
  readonly decisionContext: Omit<M01DecisionContext, "actorTenantId">;
  readonly projectionContext: Omit<ProjectLegacyM01ProcessesInput, "sourceSystem" | "importBatchId" | "actorUserId">;
};

export interface LegacyArchiveInclusionContextReader {
  load(tenantId: string, record: HistoricalRecord): Promise<LegacyArchiveInclusionContext>;
}

/** Fatos do servidor que alimentam a autorização canônica (legacy-archive-inclusion-approval.ts:22). */
export interface LegacyArchiveInclusionFactsReader {
  /** Administradores (`tenant_admin`) ATIVOS de TODA a organização, antes do filtro de pátio. */
  listActiveOrganizationAdminIds(tenantId: string): Promise<readonly string[]>;
  findTargetYardTimezone(tenantId: string, yardId: string, profileId: string): Promise<string | null>;
  /** Hash do ato concluído desta aprovação, ou null: distingue replay legítimo de aprovação já usada. */
  findCompletedInclusionHash(tenantId: string, approvalId: string): Promise<string | null>;
}

export interface LegacyArchivePromotionRepository {
  yardExists(tenantId: string, yardId: string): Promise<boolean>;
  executePromotion(tenantId: string, input: PromotionExecutionInput): Promise<PromotionExecutionResult>;
  recordPromotionOutcome(tenantId: string, input: { approvalId?: string; actorUserId: string; outcome: "denied" | "expired" | "failed"; metadata: Prisma.InputJsonObject }): Promise<void>;
}

export function legacyArchivePromotionLockKey(tenantId: string, historicalRecordId: string): string {
  return `legacy_archive_promotion:${tenantId}:${historicalRecordId}`;
}

type OpenImpoundIdentityReference = {
  readonly processId: string;
  readonly yardId: string | null;
  readonly profileId: string;
  readonly status: string;
  readonly enteredAt: Date | null;
};

/** Referência interna para validar o alcance do ator antes de exibir o conflito da inclusão. */
export async function findOpenImpoundByIdentityTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  identity: { readonly plateKey?: string | null; readonly chassisKey?: string | null },
): Promise<OpenImpoundIdentityReference | null> {
  const identityKey = identity.plateKey || identity.chassisKey;
  if (!identityKey) return null;

  const identityColumn = identity.plateKey ? Prisma.sql`vehicle_plate` : Prisma.sql`vehicle_chassis`;
  const rows = await tx.$queryRaw<OpenImpoundIdentityReference[]>`
    SELECT id AS "processId", yard_id AS "yardId", profile_id AS "profileId", status, entered_at AS "enteredAt"
    FROM impound_processes
    WHERE tenant_id = ${tenantId}::uuid
      AND voided_at IS NULL
      AND status = ANY(${[...OPEN_PROCESS_STATUSES]}::text[])
      AND regexp_replace(upper(${identityColumn}), '[^A-Z0-9]', '', 'g') = ${identityKey}
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `;
  return rows[0] ?? null;
}

function readInclusionProfile(tx: Prisma.TransactionClient, tenantId: string, profileId: string) {
  return tx.jurisdictionProfile.findFirst({
    where: { tenant_id: tenantId, id: profileId },
    include: { daily_service_catalog: { select: { free_allowance: true, quantity_cap: true } } },
  });
}

export class PrismaLegacyArchivePromotionRepository implements LegacyArchivePromotionRepository, LegacyArchiveInclusionRepository, LegacyArchiveInclusionFactsReader {
  constructor(private readonly client: PrismaClient = prisma) {}

  yardExists(tenantId: string, yardId: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => Boolean(await tx.yard.findFirst({
      where: { tenant_id: tenantId, id: yardId }, select: { id: true },
    })));
  }

  // F6 (plano :322/:455, decisoes-dono.md:2683) — administradores ATIVOS da organização INTEIRA, antes
  // de qualquer filtro de pátio: a exceção do administrador único só vale enquanto ele for o único.
  listActiveOrganizationAdminIds(tenantId: string): Promise<readonly string[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const assignments = await tx.userRoleAssignment.findMany({
        where: { tenant_id: tenantId, role: { key: "tenant_admin" }, user: { status: "active" } },
        select: { user_id: true },
        distinct: ["user_id"],
      });
      return assignments.map((assignment) => assignment.user_id);
    });
  }

  findTargetYardTimezone(tenantId: string, yardId: string, profileId: string): Promise<string | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const yard = await tx.yard.findFirst({
        where: { tenant_id: tenantId, id: yardId, branch_id: { not: null } },
        select: { timezone: true },
      });
      if (!yard) return null;
      const profile = await readInclusionProfile(tx, tenantId, profileId);
      return profile ? yard.timezone : null;
    });
  }

  findCompletedInclusionHash(tenantId: string, approvalId: string): Promise<string | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const audit = await tx.auditLog.findFirst({
        where: {
          tenant_id: tenantId, action: "legacy_archive.inclusion.completed",
          entity: "legacy_archive_promotion", entity_id: approvalId,
        },
        select: { metadata: true },
        orderBy: { created_at: "desc" },
      });
      const metadata = audit?.metadata;
      const hash = typeof metadata === "object" && metadata !== null && !Array.isArray(metadata)
        ? (metadata as Record<string, unknown>).target_hash
        : undefined;
      return typeof hash === "string" ? hash : null;
    });
  }

  executePromotion(tenantId: string, input: PromotionExecutionInput): Promise<PromotionExecutionResult> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await acquireNamedLockExclusive(
        tx,
        legacyArchivePromotionLockKey(tenantId, input.historicalRecordId),
      );
      const existingLink = await tx.historicalLink.findFirst({
        where: {
          tenant_id: tenantId,
          historical_record_id: input.historicalRecordId,
          target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
          relation: PROMOTION_LINK_RELATION,
        },
        select: { target_entity_id: true },
      });
      if (existingLink) {
        const prior = await tx.auditLog.findFirst({
          where: {
            tenant_id: tenantId,
            action: "legacy_archive.promotion.completed",
            entity: "legacy_archive_promotion",
            metadata: { path: ["historical_record_id"], equals: input.historicalRecordId },
          },
          select: { entity_id: true },
        });
        // Repetição do MESMO pedido devolve o MESMO processo (idempotência por organização, registro
        // histórico e aprovação). Outro pedido sobre o mesmo registro é CONFLITO explícito — nunca
        // uma cópia silenciosa.
        if (prior?.entity_id === input.approvalId) {
          return { processId: existingLink.target_entity_id, reused: true };
        }
        throw new LegacyArchivePromotionConflictError();
      }
      // O processo nasce pelo MESMO criador do domínio vivo (regime do perfil, evento de abertura e
      // cadeia de custódia na mesma tx) — a promoção não reimplementa o lançamento de processo.
      // B-CADASTROS-COMPLETOS F2 — a filial é a do PÁTIO (yards.branch_id), lida aqui dentro da MESMA tx;
      // o processo da promoção nasce com pátio E filial, como a criação manual.
      const yard = input.processInput.yardId
        ? await tx.yard.findFirst({ where: { tenant_id: tenantId, id: input.processInput.yardId }, select: { branch_id: true } })
        : undefined;
      const process = await new PrismaImpoundRepository(tx).createProcess({
        ...input.processInput,
        branchId: yard?.branch_id ?? undefined,
      });
      await tx.historicalLink.create({
        data: {
          tenant_id: tenantId,
          historical_record_id: input.historicalRecordId,
          target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
          target_entity_id: process.id,
          relation: PROMOTION_LINK_RELATION,
          match_confidence: "exact",
          import_batch_id: input.importBatchId,
          created_by: input.actorUserId,
          updated_by: input.actorUserId,
        },
      });
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId,
          actor_user_id: input.actorUserId,
          action: "legacy_archive.promotion.completed",
          entity: "legacy_archive_promotion",
          entity_id: input.approvalId,
          metadata: { ...input.metadata, target_entity_id: process.id, result: "completed" },
        },
      });
      return { processId: process.id, reused: false };
    });
  }

  executeInclusion(tenantId: string, input: InclusionExecutionInput): Promise<PromotionExecutionResult> {
    const { historicalRecordId, request, decision, approval, actorScope, pendingIssueId } = input;
    const { target } = request;
    const actorUserId = approval.requesterUserId;
    const plateKey = target.vehiclePlate ? normalizePlateKey(target.vehiclePlate) : null;
    const chassisKey = target.vehicleChassis ? normalizeChassisKey(target.vehicleChassis) : null;
    const identityLockKeys = [...new Set([plateKey, chassisKey])]
      .filter((key): key is string => Boolean(key))
      .map((key) => `impound_open_identity:${tenantId}:${key}`)
      .sort();
    // Hash canônico da inclusão: distingue o modo e TODOS os campos aprovados (plano :456), inclusive a
    // data de entrada declarada — o replay só devolve o mesmo processo para o pedido idêntico ao aprovado.
    const targetHash = legacyArchiveInclusionHash(historicalRecordId, request);

    return withTenantRls(this.client, tenantId, async (tx) => {
      await acquireNamedLockExclusive(tx, legacyArchivePromotionLockKey(tenantId, historicalRecordId));
      for (const key of identityLockKeys) await acquireNamedLockExclusive(tx, key);

      const record = await tx.historicalRecord.findFirst({
        where: { tenant_id: tenantId, id: historicalRecordId, source_table: "veiculos", payload_schema_version: "veiculos@2" },
        select: { source_system: true, source_key: true, import_batch_id: true, record_class: true },
      });
      if (!record || !canAccessScopedResource(actorScope, { yardId: target.yardId, authorityId: target.profileId })) {
        throw new LegacyArchiveInclusionExecutionError(404, "not_found");
      }
      if (
        !record.import_batch_id || record.record_class === "test" ||
        decision.tenantId !== tenantId || decision.sourceKey !== record.source_key || !isIncludableDecision(decision)
      ) {
        throw new LegacyArchiveInclusionExecutionError(422, "not_includable");
      }

      const link = await tx.historicalLink.findFirst({
        where: {
          tenant_id: tenantId, historical_record_id: historicalRecordId,
          target_entity_type: PROMOTION_TARGET_ENTITY_TYPE, relation: PROMOTION_LINK_RELATION,
        },
        select: { target_entity_id: true },
      });
      const map = await tx.legacyRecordMap.findFirst({
        where: {
          tenant_id: tenantId, source_system: record.source_system, source_table: "veiculos",
          source_key: record.source_key, target_model: "ImpoundProcess",
        },
        select: { target_id: true },
      });
      if (link || map) {
        if (link && map?.target_id === link.target_entity_id) {
          const completed = await tx.auditLog.findFirst({
            where: {
              tenant_id: tenantId, actor_user_id: actorUserId, action: "legacy_archive.inclusion.completed",
              entity: "legacy_archive_promotion", entity_id: approval.id,
              AND: [
                { metadata: { path: ["historical_record_id"], equals: historicalRecordId } },
                { metadata: { path: ["target_entity_id"], equals: link.target_entity_id } },
                { metadata: { path: ["target_hash"], equals: targetHash } },
                { metadata: { path: ["entry_date"], equals: request.entryDate } },
              ],
            },
            select: { id: true },
          });
          if (completed) return { processId: link.target_entity_id, reused: true };
        }
        throw new LegacyArchivePromotionConflictError();
      }

      const yard = await tx.yard.findFirst({
        where: { tenant_id: tenantId, id: target.yardId },
        select: { id: true, branch_id: true, timezone: true },
      });
      const profile = await readInclusionProfile(tx, tenantId, target.profileId);
      if (!yard?.branch_id || !profile) throw new LegacyArchiveInclusionExecutionError(404, "not_found");

      const openSameIdentity = await findOpenImpoundByIdentityTx(tx, tenantId, { plateKey, chassisKey });
      if (openSameIdentity !== null) {
        const inScope = canAccessScopedResource(actorScope, {
          yardId: openSameIdentity.yardId, authorityId: openSameIdentity.profileId,
        });
        if (!inScope) throw new IncludeInYardIdentityConflictError();
        const conflictingYard = openSameIdentity.yardId ? await tx.yard.findFirst({
          where: { tenant_id: tenantId, id: openSameIdentity.yardId },
          select: { name: true },
        }) : null;
        throw new IncludeInYardIdentityConflictError(openSameIdentity.processId, {
          yardName: conflictingYard?.name ?? null,
          status: openSameIdentity.status,
          enteredAt: openSameIdentity.enteredAt,
        });
      }

      if (!Array.isArray(profile.release_requirements)) {
        throw new LegacyArchiveInclusionExecutionError(422, "invalid_profile_regime");
      }

      const approvedAt = approval.decidedAt;
      const origin = decision.kind === "excluded" ? "excluded" : "waiting";
      const { declaredEntryAt } = resolveLegacyArchiveInclusionPeriod({
        origin,
        declaredEntryAt: auctionReferenceInstant(request.entryDate, { hour: 0, minute: 0, second: 0 }, yard.timezone),
        approvedAt,
        confirmedAt: null,
      });
      // entered_at guarda o marco efetivo. O mapa e o vínculo acionam o bloqueio de cobrança
      // e saída até a conferência, que é um ato próprio.
      const enteredAt = origin === "excluded" ? approvedAt : declaredEntryAt;
      const occurredAt = new Date();
      const processId = await createM01ProcessTx(tx, tenantId, {
        ...input.projectionContext, sourceSystem: record.source_system, importBatchId: record.import_batch_id, actorUserId,
      }, {
        kind: "process", status: "RECEPTION", sourceKey: record.source_key, yardId: yard.id,
        branchId: yard.branch_id, profileId: profile.id, originAuthority: target.originAuthority,
        enteredAt: enteredAt.toISOString(), declaredEnteredAt: declaredEntryAt.toISOString(), notices: [],
        identity: {
          plate: target.vehiclePlate ?? null, chassis: target.vehicleChassis ?? null, renavam: target.vehicleRenavam ?? null,
          brand: target.vehicleBrand ?? null, model: target.vehicleModel ?? null, color: target.vehicleColor ?? null,
          year: target.vehicleYear ?? null, plateOutOfFormat: false, engineNumber: null, sealNumber: null,
          unidentifiedReason: target.vehicleUnidentified ? target.unidentifiedReason ?? null : null,
        },
      }, { ...profile, release_requirements: profile.release_requirements });

      await tx.impoundProcess.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: processId } },
        data: {
          vehicle_category: target.vehicleCategory ?? null, vehicle_type_id: target.vehicleTypeId ?? null,
          removal_document_number: target.removalDocumentNumber ?? null, driver_name: target.driverName ?? null,
          owner_name: target.ownerName ?? null, origin_agent_name: target.originAgentName ?? null,
          authority_case_number: target.authorityCaseNumber ?? null, incident_report_number: target.incidentReportNumber ?? null,
          legal_basis: target.legalBasis ?? null,
        },
      });
      await tx.historicalLink.create({
        data: {
          tenant_id: tenantId, historical_record_id: historicalRecordId, target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
          target_entity_id: processId, relation: PROMOTION_LINK_RELATION, match_confidence: "exact",
          import_batch_id: record.import_batch_id, created_by: actorUserId, updated_by: actorUserId,
        },
      });
      const additional = await tx.$queryRaw<Readonly<Record<string, unknown>>[]>`
        SELECT payload->>'vea_id_veic' AS vea_id_veic, payload->>'vea_tem_renajud' AS vea_tem_renajud,
               payload->>'vea_financiado' AS vea_financiado, payload->>'vea_roubo' AS vea_roubo,
               payload->>'vea_bloqueio' AS vea_bloqueio
          FROM historical_records
         WHERE tenant_id = ${tenantId}::uuid AND import_batch_id = ${record.import_batch_id}::uuid
           AND source_system = ${record.source_system} AND source_table = 'veiculos_adicional'
           AND btrim(payload->>'vea_id_veic') = ${record.source_key}
      `;
      const restrictionPlan = planM01Restrictions(additional, [
        { sourceKey: record.source_key, ve_status: decision.statusCode },
      ]).get(record.source_key);
      if (restrictionPlan?.restrictions.length) {
        await tx.processLegalRestriction.createMany({
          data: restrictionPlan.restrictions.map((restriction) => ({
            tenant_id: tenantId, process_id: processId, type: restriction.type, origin: "MANUAL",
            reason: "Registrado no sistema antigo", valid_from: approvedAt,
            legacy_block_code: restriction.legacyBlockCode ?? null, created_by: actorUserId, updated_by: actorUserId,
          })),
        });
      }
      await insertCustodyEventTx(tx, tenantId, processId, 0, null, {
        type: "STATUS_CHANGE", payload: { from: null, to: "RECEPTION", reason: "legacy_inclusion" },
        occurredAt, actorId: actorUserId,
      });
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId, actor_user_id: actorUserId, action: "legacy_archive.inclusion.completed",
          entity: "legacy_archive_promotion", entity_id: approval.id,
          metadata: {
            ...legacyArchivePromotionMetadata({
              sourceTable: "veiculos", historicalRecordId, approvalId: approval.id,
              targetEntityType: PROMOTION_TARGET_ENTITY_TYPE, targetEntityId: processId, effectiveFrom: approvedAt,
              result: "completed",
            }),
            mode: request.mode, origin, approver_user_id: approval.approverUserId, target_hash: targetHash,
            entry_date: request.entryDate, declared_entry_at: declaredEntryAt.toISOString(), entered_at: enteredAt.toISOString(),
            restriction_notice_count: restrictionPlan?.notices.length ?? 0,
          },
        },
      });
      const promotedIssues = await tx.legacyImportIssue.updateManyAndReturn({
        where: {
          tenant_id: tenantId, import_batch_id: record.import_batch_id, source_table: "veiculos",
          source_key_ref: legacyIssueKeyRef(record.source_system, "veiculos", record.source_key), state: "open",
          severity: { in: ["review", "blocking"] },
          ...(decision.kind === "hold"
            ? { issue_code: decision.issueCode }
            : { issue_code: "AMBIGUOUS_OPEN_STATE", reason: { startsWith: "excluido_no_antigo" } }),
        },
        data: {
          state: "promoted", resolution_note: "Incluído no pátio", resolved_by: actorUserId,
          resolved_at: occurredAt, updated_by: actorUserId,
        },
        select: { id: true },
      });
      if (
        (decision.kind === "hold" && promotedIssues.length === 0) ||
        (pendingIssueId && !promotedIssues.some(({ id }) => id === pendingIssueId))
      ) {
        throw new LegacyArchiveInclusionExecutionError(409, "inclusion_pending_issue_changed");
      }
      return { processId, reused: false };
    });
  }

  recordPromotionOutcome(tenantId: string, input: { approvalId?: string; actorUserId: string; outcome: "denied" | "expired" | "failed"; metadata: Prisma.InputJsonObject }): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId,
          actor_user_id: input.actorUserId,
          action: `legacy_archive.promotion.${input.outcome}`,
          entity: "legacy_archive_promotion",
          entity_id: input.approvalId ?? null,
          metadata: input.metadata,
        },
      });
    });
  }
}
