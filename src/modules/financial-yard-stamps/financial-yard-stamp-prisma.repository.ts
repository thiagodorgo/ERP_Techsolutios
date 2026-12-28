// B-SEG-FINANCEIRO-CARIMBO (F1) — acesso a dados do carimbo de pátio. Na simulação, grava o rascunho,
// suas linhas e a auditoria do motivo manual. No aplicar, muda SÓ o `yard_id` das três tabelas financeiras (nunca `updated_at`, valor, situação
// nem conciliação) dentro de UMA transação com orçamento de tempo.

import { Prisma, type PrismaClient } from "@prisma/client";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { withTenantRls, withTenantRlsBudget, type TenantRlsBudget } from "../../database/rls.js";
import { stampAmountProjection } from "./financial-yard-stamp.evidence.js";
import { batchNotFound, groupStampItemsByType, stampError, stampTimeoutError, summarizeStampAmounts } from "./financial-yard-stamp.types.js";
import type { AppliedStampBatchSummary, CreateBatchResult, StampActor, StampBatchDetail, StampDraftReplay, StampFamily, StampOrigin, StampRecordRef, StampUsedReason, StoredStampBatch, StoredStampItem } from "./financial-yard-stamp.types.js";

const STAMP_BATCH_BUDGET: TenantRlsBudget = { maxWait: 5_000, timeout: 20_000, lockTimeoutMs: 10_000, statementTimeoutMs: 15_000 };

export type ApplyRecord = { readonly recordId: string; readonly yardId: string | null };

export class FinancialYardStampPrismaRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly budget: TenantRlsBudget = STAMP_BATCH_BUDGET,
  ) {}

  withBudget<T>(tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return withTenantRlsBudget(this.prisma, tenantId, this.budget, work).catch((error: unknown) => {
      if (codesOf(error).some((code) => ["P2028", "55P03", "57014"].includes(code))) throw stampTimeoutError();
      throw error;
    });
  }

  async readDraftReplay(tx: Prisma.TransactionClient, actor: StampActor, replay: StampDraftReplay): Promise<Pick<CreateBatchResult, "batchId" | "mode"> & { families: readonly StampFamily[] } | null> {
    await acquireScopedTransactionLock(tx, `financial_yard_stamp_draft:${actor.tenantId}:${actor.userId}:${replay.actionId}`, "exclusive");
    const previous = await tx.financialYardStampBatch.findFirst({
      where: { tenant_id: actor.tenantId, created_by: actor.userId, client_action_id: replay.actionId },
      select: { id: true, mode: true, draft_receipt: true },
    });
    if (!previous) return null;
    const receipt = previous.draft_receipt as { fingerprint: string; families: StampFamily[] } | null;
    if (receipt?.fingerprint !== replay.fingerprint) {
      throw stampError(409, "idempotency_conflict", "A chave de repetição já foi usada com outro pedido.");
    }
    return { batchId: previous.id, mode: previous.mode as CreateBatchResult["mode"], families: receipt.families };
  }

  /** Grava o rascunho, suas linhas e a auditoria na mesma transação. */
  async saveDraft(
    tx: Prisma.TransactionClient,
    actor: StampActor,
    mode: CreateBatchResult["mode"],
    families: readonly StampFamily[],
    manualReason: string | null,
    replay?: StampDraftReplay,
  ): Promise<string> {
    const batch = await tx.financialYardStampBatch.create({
      data: {
        tenant_id: actor.tenantId,
        mode,
        status: "draft",
        created_by: actor.userId,
        manual_reason: manualReason,
        ...(replay && {
          client_action_id: replay.actionId,
          draft_receipt: { fingerprint: replay.fingerprint, families } as Prisma.InputJsonValue,
        }),
      },
      select: { id: true },
    });
    const items = families.flatMap((family) =>
      family.items.map((item) => ({
        tenant_id: actor.tenantId,
        batch_id: batch.id,
        family_id: family.familyId,
        type: item.type,
        record_id: item.recordId,
        proposed_yard_id: family.yardId,
        origin: family.origin,
        proof: { ...family.proof, ...(item.state ? { recordState: item.state } : {}), ...(item.links ? { recordLinks: item.links } : {}) } as Prisma.InputJsonValue,
        status: "proposed" as const,
      })),
    );
    if (items.length > 0) await tx.financialYardStampItem.createMany({ data: items });
    if (manualReason !== null) {
      await tx.auditLog.create({
        data: {
          tenant_id: actor.tenantId,
          actor_user_id: actor.userId,
          action: "financial_yard_stamp.draft_created",
          entity: "financial_yard_stamp_batch",
          entity_id: batch.id,
          metadata: { has_manual_reason: true },
        },
      });
    }
    return batch.id;
  }

  /** Lote para conferir, com a lista de linhas. */
  async getBatch(tenantId: string, batchId: string): Promise<StampBatchDetail | null> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const batch = await tx.financialYardStampBatch.findFirst({
        where: { tenant_id: tenantId, id: batchId },
        select: { id: true, mode: true, status: true, created_at: true, applied_at: true, former_account_confirmations: true, manual_reason: true },
      });
      if (!batch) return null;
      const rows = await tx.financialYardStampItem.findMany({
        where: { tenant_id: tenantId, batch_id: batchId },
        orderBy: [{ family_id: "asc" }, { type: "asc" }, { record_id: "asc" }],
      });
      const items: StoredStampItem[] = rows.map((row) => ({
        id: row.id,
        batchId: row.batch_id,
        familyId: row.family_id,
        type: row.type as StoredStampItem["type"],
        recordId: row.record_id,
        proposedYardId: row.proposed_yard_id,
        origin: row.origin as StampOrigin,
        proof: (row.proof ?? {}) as Record<string, string>,
        status: row.status as StoredStampItem["status"],
      }));
      const project = await stampAmountProjection({ tx, tenantId }, items);
      const reviewedItems = items.map(project);
      return {
        id: batch.id,
        mode: batch.mode as "certain" | "manual",
        status: batch.status as StoredStampBatch["status"],
        createdAt: batch.created_at,
        appliedAt: batch.applied_at,
        manualReason: batch.manual_reason,
        items: reviewedItems,
        amountsByType: summarizeStampAmounts(reviewedItems),
      };
    });
  }

  /** Histórico dos lotes aplicados. Página, contagens e total veem o mesmo estado do banco. */
  async listAppliedBatches(
    tenantId: string,
    { offset, limit }: { offset: number; limit: number },
  ): Promise<{ items: AppliedStampBatchSummary[]; total: number }> {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError("Offset must be a non-negative integer and limit a positive integer.");
    }

    const where = { tenant_id: tenantId, status: { in: ["applied", "undone"] } } satisfies Prisma.FinancialYardStampBatchWhereInput;
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const batches = await tx.financialYardStampBatch.findMany({
        where,
        select: { id: true, mode: true, status: true, applied_by: true, applied_at: true, manual_reason: true },
        orderBy: [{ applied_at: { sort: "desc", nulls: "last" } }, { id: "asc" }],
        skip: offset,
        take: Math.min(limit, 100),
      });
      const total = await tx.financialYardStampBatch.count({ where });
      if (batches.length === 0) return { items: [], total };

      const counts = await tx.financialYardStampItem.groupBy({
        by: ["batch_id", "proposed_yard_id"],
        where: {
          tenant_id: tenantId,
          batch_id: { in: batches.map((batch) => batch.id) },
          status: { in: ["applied", "undone", "kept"] },
        },
        orderBy: { proposed_yard_id: "asc" },
        _count: { _all: true },
      });
      const countsByBatch = new Map<string, Array<{ yardId: string | null; count: number }>>();
      for (const group of counts) {
        const yards = countsByBatch.get(group.batch_id) ?? [];
        yards.push({ yardId: group.proposed_yard_id, count: group._count._all });
        countsByBatch.set(group.batch_id, yards);
      }

      return {
        items: batches.map((batch) => ({
          id: batch.id,
          mode: batch.mode as AppliedStampBatchSummary["mode"],
          status: batch.status as AppliedStampBatchSummary["status"],
          appliedAt: batch.applied_at,
          manualReason: batch.manual_reason,
          appliedBy: batch.applied_by,
          countsByYard: countsByBatch.get(batch.id) ?? [],
        })),
        total,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /** Prende o lote e relê a situação: só `draft` segue. */
  async lockBatch(tx: Prisma.TransactionClient, tenantId: string, batchId: string): Promise<StoredStampBatch | null> {
    const batch = await tx.financialYardStampBatch.findFirst({
      where: { tenant_id: tenantId, id: batchId },
      select: { id: true, mode: true, status: true },
    });
    if (!batch) return null;
    const locked = await tx.$queryRaw<Array<{ id: string; status: string; mode: string; created_at: Date; applied_at: Date | null; manual_reason: string | null }>>`
      SELECT id, status, mode, created_at, applied_at, manual_reason FROM financial_yard_stamp_batches
      WHERE tenant_id = ${tenantId}::uuid AND id = ${batchId}::uuid
      FOR UPDATE
    `;
    const row = locked[0];
    if (!row) return null;
    const items = await tx.financialYardStampItem.findMany({
      where: { tenant_id: tenantId, batch_id: batchId },
      select: { id: true, batch_id: true, family_id: true, type: true, record_id: true, proposed_yard_id: true, origin: true, proof: true, status: true },
      orderBy: [{ family_id: "asc" }, { type: "asc" }, { record_id: "asc" }],
    });
    return {
      id: row.id,
      mode: row.mode as "certain" | "manual",
      status: row.status as StoredStampBatch["status"],
      createdAt: row.created_at,
      appliedAt: row.applied_at,
      manualReason: row.manual_reason,
      items: items.map((item) => ({
        id: item.id,
        batchId: item.batch_id,
        familyId: item.family_id,
        type: item.type as StoredStampItem["type"],
        recordId: item.record_id,
        proposedYardId: item.proposed_yard_id,
        origin: item.origin as StampOrigin,
        proof: (item.proof ?? {}) as Record<string, string>,
        status: item.status as StoredStampItem["status"],
      })),
    };
  }

  /** Trava os títulos, depois os cheques, depois os lançamentos, cada grupo por id (a ordem da baixa e do estorno).
   *  Já na força da escrita: com trava compartilhada, dois lotes do mesmo título entrariam juntos e um derrubaria o outro. */
  async lockFamilyRecords(tx: Prisma.TransactionClient, tenantId: string, items: readonly StampRecordRef[]): Promise<void> {
    const byType = groupStampItemsByType(items);
    const idsOf = (type: string) => [...new Set((byType.get(type) ?? []).map((item) => item.recordId))].sort();
    for (const type of ["title", "cheque", "entry"] as const) {
      const ids = idsOf(type);
      if (ids.length === 0) continue;
      if (type === "title") {
        await tx.$executeRaw`
          SELECT 1 FROM financial_titles
          WHERE tenant_id = ${tenantId}::uuid AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
          ORDER BY id FOR NO KEY UPDATE
        `;
      } else if (type === "cheque") {
        await tx.$executeRaw`
          SELECT 1 FROM cheques
          WHERE tenant_id = ${tenantId}::uuid AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
          ORDER BY id FOR NO KEY UPDATE
        `;
      } else {
        await tx.$executeRaw`
          SELECT 1 FROM financial_entries
          WHERE tenant_id = ${tenantId}::uuid AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
          ORDER BY id FOR NO KEY UPDATE
        `;
      }
    }
  }

  /** Aplica o pátio SÓ onde ainda está vazio; nunca troca um pátio existente e nunca toca `updated_at`. */
  async applyRecords(tx: Prisma.TransactionClient, tenantId: string, type: "title" | "cheque" | "entry", rows: readonly ApplyRecord[]): Promise<number> {
    const toWrite = rows.filter((row) => row.yardId !== null);
    if (toWrite.length === 0) return 0;
    const values = Prisma.join(toWrite.map((row) => Prisma.sql`(${row.recordId}::uuid, ${row.yardId}::uuid)`));
    let affected = 0;
    if (type === "title") {
      affected = await tx.$executeRaw`
        UPDATE financial_titles
        SET yard_id = v.yard_id /* so o patio */
        FROM (VALUES ${values}) AS v(record_id, yard_id)
        WHERE financial_titles.tenant_id = ${tenantId}::uuid
          AND financial_titles.id = v.record_id
          AND financial_titles.yard_id IS NULL
      `;
    } else if (type === "cheque") {
      affected = await tx.$executeRaw`
        UPDATE cheques
        SET yard_id = v.yard_id
        FROM (VALUES ${values}) AS v(record_id, yard_id)
        WHERE cheques.tenant_id = ${tenantId}::uuid
          AND cheques.id = v.record_id
          AND cheques.yard_id IS NULL
      `;
    } else {
      affected = await tx.$executeRaw`
        UPDATE financial_entries
        SET yard_id = v.yard_id
        FROM (VALUES ${values}) AS v(record_id, yard_id)
        WHERE financial_entries.tenant_id = ${tenantId}::uuid
          AND financial_entries.id = v.record_id
          AND financial_entries.yard_id IS NULL
      `;
    }
    return affected;
  }

  /** Desfaz: volta ao vazio SÓ o que continua como o lote deixou (mesmo pátio, ainda sem uso posterior). */
  async undoRecords(tx: Prisma.TransactionClient, tenantId: string, type: "title" | "cheque" | "entry", rows: readonly ApplyRecord[]): Promise<number> {
    const toUndo = rows.filter((row) => row.yardId !== null);
    if (toUndo.length === 0) return 0;
    if (type === "title") {
      return tx.$executeRaw`
        UPDATE financial_titles SET yard_id = NULL
        WHERE tenant_id = ${tenantId}::uuid
          AND id IN (${Prisma.join(toUndo.map((row) => Prisma.sql`${row.recordId}::uuid`))})
          AND yard_id IN (${Prisma.join(toUndo.map((row) => Prisma.sql`${row.yardId}::uuid`))})
      `;
    }
    if (type === "cheque") {
      return tx.$executeRaw`
        UPDATE cheques SET yard_id = NULL
        WHERE tenant_id = ${tenantId}::uuid
          AND id IN (${Prisma.join(toUndo.map((row) => Prisma.sql`${row.recordId}::uuid`))})
          AND yard_id IN (${Prisma.join(toUndo.map((row) => Prisma.sql`${row.yardId}::uuid`))})
      `;
    }
    return tx.$executeRaw`
      UPDATE financial_entries SET yard_id = NULL
      WHERE tenant_id = ${tenantId}::uuid
        AND id IN (${Prisma.join(toUndo.map((row) => Prisma.sql`${row.recordId}::uuid`))})
        AND yard_id IN (${Prisma.join(toUndo.map((row) => Prisma.sql`${row.yardId}::uuid`))})
    `;
  }

  /** A família foi usada depois? Devolve o motivo, ou `null`.
   *  `linkedSince` corta o registro NOVO ligado à família: baixa, cheque, estorno, compensação ou devolução. É a criação
   *  do rascunho, não a hora da aplicação: as duas pontas saem do relógio do banco, e o que já existia ao aplicar está
   *  no lote (senão o aplicar teria recusado). A devolução não tem título nem estorno; só o cheque aponta para ela.
   *  `changedSince` corta alterações do título e conciliações. No undo, o histórico do próprio lote tem a
   *  mesma hora de aplicação e fica fora da comparação estrita. Ao desfazer Geral da empresa, a existência
   *  do próprio estorno não impede rever a decisão que ele herdou do lançamento.
   *  Sem `tenant_id` de propósito: as três tabelas têm FORCE RLS, e o GUC já fixa a organização da transação. */
  async usedAfter(
    tx: Prisma.TransactionClient, family: StampFamily, linkedSince: Date, changedSince: Date | null,
    { ignoreOwnReversals = false }: { readonly ignoreOwnReversals?: boolean } = {},
  ): Promise<StampUsedReason | null> {
    const byType = groupStampItemsByType(family.items);
    const idsOf = (type: string) => (byType.get(type) ?? []).map((item) => item.recordId);
    const titleIds = idsOf("title");
    const entryIds = idsOf("entry");
    const chequeIds = idsOf("cheque");
    const linked = await tx.$queryRaw<Array<{ id: string }>>`
      WITH family_cheque AS (
        SELECT c.id, c.created_at, c.updated_at, c.cleared_entry_id, c.bounce_entry_id FROM cheques c
        WHERE c.deleted_at IS NULL
          AND (c.id = ANY(${chequeIds}::uuid[]) OR c.title_id = ANY(${titleIds}::uuid[])
            OR c.cleared_entry_id = ANY(${entryIds}::uuid[]) OR c.bounce_entry_id = ANY(${entryIds}::uuid[]))
      )
      SELECT fc.id FROM family_cheque fc WHERE fc.created_at > ${linkedSince}
        OR (fc.id = ANY(${chequeIds}::uuid[]) AND fc.updated_at > ${changedSince}) -- inclui desvínculo e revínculo
      UNION ALL
      SELECT e.id FROM financial_entries e
      WHERE e.deleted_at IS NULL
        AND (e.title_id = ANY(${titleIds}::uuid[])
          OR e.reversal_of = ANY(${entryIds}::uuid[])
          OR e.id IN (SELECT fc.cleared_entry_id FROM family_cheque fc UNION SELECT fc.bounce_entry_id FROM family_cheque fc))
        AND (${!ignoreOwnReversals} OR e.reversal_of IS NULL OR e.reversal_of <> ALL(${entryIds}::uuid[]))
        AND e.created_at > ${linkedSince} -- gravado depois
      LIMIT 1
    `;
    if (linked.length > 0) return "linked_record_after";
    if (titleIds.length > 0) {
      const history = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM financial_title_changes
        WHERE title_id = ANY(${titleIds}::uuid[])
          AND occurred_at > ${changedSince}
        LIMIT 1
      `;
      if (history.length > 0) return "title_changed_after";
    }
    if (entryIds.length > 0) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM financial_entries
        WHERE deleted_at IS NULL
          AND id = ANY(${entryIds}::uuid[])
          AND reconciled_at > ${changedSince}
        LIMIT 1
      `;
      if (rows.length > 0) return "reconciled_after";
    }
    return null;
  }

  /** Marca a SITUAÇÃO das linhas do lote. */
  async updateItemsStatus(tx: Prisma.TransactionClient, tenantId: string, batchId: string, status: string, familyIds: readonly string[]): Promise<void> {
    for (const familyId of familyIds) {
      await tx.financialYardStampItem.updateMany({
        where: { tenant_id: tenantId, batch_id: batchId, family_id: familyId },
        data: { status },
      });
    }
  }

  // O lote já está travado. A hora real inclui o tempo gasto esperando as travas e refazendo a prova.
  async readApplyTime(tx: Prisma.TransactionClient, tenantId: string, batchId: string): Promise<Date> {
    const [row] = await tx.$queryRaw<Array<{ applied_at: Date }>>`
      SELECT clock_timestamp() AS applied_at
      FROM financial_yard_stamp_batches
      WHERE tenant_id = ${tenantId}::uuid AND id = ${batchId}::uuid
    `;
    if (!row) throw batchNotFound();
    return row.applied_at;
  }

  async setBatchApplied(tx: Prisma.TransactionClient, tenantId: string, batchId: string, actorUserId: string, confirmations: unknown, sumCents: number, count: number, appliedAt: Date): Promise<void> {
    await tx.financialYardStampBatch.updateMany({
      where: { tenant_id: tenantId, id: batchId },
      data: {
        status: "applied",
        applied_by: actorUserId,
        applied_at: appliedAt,
        former_account_confirmations: confirmations as Prisma.InputJsonValue,
      },
    });
    await tx.auditLog.create({
      data: {
        tenant_id: tenantId,
        actor_user_id: actorUserId,
        action: "financial_yard_stamp.applied",
        entity: "financial_yard_stamp_batch",
        entity_id: batchId,
        metadata: { count, sum_cents: sumCents },
      },
    });
  }

  async setBatchUndone(tx: Prisma.TransactionClient, tenantId: string, batchId: string, actorUserId: string, undoReason: string): Promise<void> {
    await tx.financialYardStampBatch.updateMany({
      where: { tenant_id: tenantId, id: batchId, status: "applied" },
      data: { status: "undone", undone_by: actorUserId, undone_at: new Date(), undo_reason: undoReason },
    });
    await tx.auditLog.create({
      data: {
        tenant_id: tenantId,
        actor_user_id: actorUserId,
        action: "financial_yard_stamp.undone",
        entity: "financial_yard_stamp_batch",
        entity_id: batchId,
        metadata: { undo_reason: undoReason },
      },
    });
  }
}

export async function createPrismaFinancialYardStampRepository(): Promise<FinancialYardStampPrismaRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new FinancialYardStampPrismaRepository(prisma);
}

function codesOf(error: unknown): readonly string[] {
  type Cause = { originalCode?: unknown; code?: unknown };
  const known = error as { code?: unknown; cause?: Cause; meta?: { code?: unknown; driverAdapterError?: { cause?: Cause } } } | null;
  const causes = [known?.cause, known?.meta?.driverAdapterError?.cause];
  return [known?.code, known?.meta?.code, ...causes.flatMap((cause) => [cause?.originalCode, cause?.code])].filter(
    (code): code is string => typeof code === "string",
  );
}
