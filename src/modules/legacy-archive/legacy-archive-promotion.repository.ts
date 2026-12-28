// B-LEG-M14-03P — repositório da promoção. A execução é INDIVISÍVEL (contrato da ação §5): criação do
// processo, vínculo histórico e auditoria acontecem na MESMA transação tenant-scoped, sob lock nomeado
// pelo registro histórico — aprovações diferentes do mesmo fato disputam a mesma exclusão.
import { Prisma, type PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { prisma } from "../../database/prisma.js";
import { withTenantRls } from "../../database/rls.js";
import { PrismaImpoundRepository } from "../impound/impound-prisma.repository.js";
import { OPEN_PROCESS_STATUSES, type CreateImpoundProcessInput } from "../impound/impound.types.js";
import { LegacyArchivePromotionConflictError, PROMOTION_LINK_RELATION, PROMOTION_TARGET_ENTITY_TYPE } from "./legacy-archive-promotion.types.js";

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
    SELECT id AS "processId", yard_id AS "yardId", profile_id AS "profileId"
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

export class PrismaLegacyArchivePromotionRepository implements LegacyArchivePromotionRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  yardExists(tenantId: string, yardId: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => Boolean(await tx.yard.findFirst({
      where: { tenant_id: tenantId, id: yardId }, select: { id: true },
    })));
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
