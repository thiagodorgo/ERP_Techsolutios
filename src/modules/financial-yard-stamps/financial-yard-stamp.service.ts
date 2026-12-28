// B-SEG-FINANCEIRO-CARIMBO (F1) — o serviço do carimbo de pátio do dinheiro legado.
// Modo certo: o SERVIDOR monta a simulação; modo à mão: a PESSOA manda os registros e o pátio. Aplicar e
// desfazer rodam numa transação com orçamento (`withTenantRlsBudget`, via repositório). Só a organização
// inteira usa estas rotas. A MESMA montagem de famílias roda ao simular e ao aplicar (a prova vale na hora).

import { createHash } from "node:crypto";

import { Prisma } from "@prisma/client";

import { BUSINESS_TIMEZONE, parseBusinessDate } from "../../config/business-time.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { UUID_RE } from "../financial-entries/financial-yard-scope.js";
import { canonicalJson } from "../financial-titles/financial-title.installments.js";
import {
  chequeSettlementFamilies,
  companyDecision,
  manualFamilyMembers,
  manualSettlementFamilies,
  propagationByTitle,
  reversalFamilies,
  closedFamilies,
  stampAmountProjection,
  stampAmountsInCents,
  withRecordStates,
  workOrderTitleFamilies,
  yardsOfAccount,
  type YardStampEvidenceContext,
} from "./financial-yard-stamp.evidence.js";
import type { FinancialYardStampPrismaRepository } from "./financial-yard-stamp-prisma.repository.js";
import {
  accountNotLinkedToYard,
  batchAlreadyApplied,
  batchNotFound,
  batchNotDraft,
  batchOutdated,
  familyYardMismatch,
  groupStampItemsByType,
  organizationScopeRequired,
  STAMP_PENDING_CATEGORIES,
  stampError,
  stampRecordKey,
  summarizeStampAmounts,
  tooManyFamilies,
  undoReasonRequired,
  type ApplyBatchResult,
  type CreateBatchResult,
  type StampActor,
  type StampBatchDetail,
  type StampFamily,
  type StampItemType,
  type StampPendingCategory,
  type StampRecordRef,
  type StampReviewFamily,
  type StampUsedReason,
  type StoredStampBatch,
  type StoredStampItem,
  type UndoBatchResult,
} from "./financial-yard-stamp.types.js";

const MAX_FAMILIES = 100;

const PENDING_TABLES = {
  title: Prisma.sql`financial_titles`,
  entry: Prisma.sql`financial_entries`,
  cheque: Prisma.sql`cheques`,
};

// Datas de atividade. O vencimento permanece um dado separado do título e do cheque.
const PENDING_ACTIVITY_DATES = {
  title: Prisma.sql`record.issue_date`,
  entry: Prisma.sql`record.occurred_at`,
  cheque: Prisma.sql`record.created_at`,
};

type PendingFilters = {
  readonly from: string | undefined;
  readonly to: string | undefined;
  readonly partyId: string | undefined;
  readonly accountId: string | undefined;
};

type PendingCategoryRecord = Pick<StampRecordRef, "type" | "recordId"> & {
  readonly category: StampPendingCategory;
  readonly unlinkedAccountId: string | null;
};

type UndoOutcome =
  | { readonly kind: "kept"; readonly family: StampFamily; readonly reason: StampUsedReason }
  | { readonly kind: "undone"; readonly family: StampFamily };

export class FinancialYardStampService {
  constructor(private readonly repository: FinancialYardStampPrismaRepository) {}

  // -------------------------------------------------------------------------
  // GET /pending
  // -------------------------------------------------------------------------
  async listPending(
    actor: StampActor,
    type?: unknown,
    query: Record<string, unknown> = {},
  ): Promise<ReadonlyArray<{ readonly origin: string; readonly count: number; readonly amountCents: number }>> {
    await this.assertOrganization(actor);
    const types = pendingTypes(type);
    const filters = readPendingFilters(query);
    const aggregates = types.map((recordType) => Prisma.sql`
      SELECT ${recordType}::text AS origin, COUNT(*)::int AS count,
             COALESCE(SUM((amount::numeric * 100)::bigint), 0)::bigint AS amount_cents
      ${pendingSource(actor.tenantId, recordType, filters)}
    `);
    const rows = await this.repository.withBudget(actor.tenantId, (tx) =>
      tx.$queryRaw<Array<{ origin: string; count: string; amount_cents: string }>>(
        Prisma.join(aggregates, " UNION ALL "),
      ),
    );
    return rows.map((row) => ({ origin: row.origin, count: Number(row.count), amountCents: Number(row.amount_cents) }));
  }

  async listPendingRecords(actor: StampActor, query: Record<string, unknown>) {
    await this.assertOrganization(actor);
    const offset = pendingPageNumber(query.offset, 0, 0, 1_000_000);
    const limit = pendingPageNumber(query.limit, 50, 1, 100);
    const category = pendingCategory(query.category);
    if (category !== undefined) {
      return this.repository.withBudget(actor.tenantId, async (tx) => {
        const ctx = { tx, tenantId: actor.tenantId };
        const matching = await this.readCategorizedPending(ctx, query, category);
        const page = matching.slice(offset, offset + limit);
        const project = await stampAmountProjection(ctx, page);
        return { records: page.map(project), nextOffset: matching.length > offset + limit ? offset + limit : null };
      });
    }
    const types = pendingTypes(query.type);
    const filters = readPendingFilters(query);
    const sources = types.map((type) => Prisma.sql`
      SELECT ${type}::text AS type, record.id AS "recordId"
      ${pendingSource(actor.tenantId, type, filters)}
    `);
    const rows = await this.repository.withBudget(actor.tenantId, (tx) =>
      tx.$queryRaw<Array<Pick<StampRecordRef, "type" | "recordId">>>(Prisma.sql`
        SELECT * FROM (${Prisma.join(sources, " UNION ALL ")}) pending
        ORDER BY pending.type, pending."recordId"
        OFFSET ${offset} LIMIT ${limit + 1}
      `),
    );
    return { records: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
  }

  async listPendingCategories(actor: StampActor, query: Record<string, unknown>) {
    await this.assertOrganization(actor);
    const category = pendingCategory(query.category);
    return this.repository.withBudget(actor.tenantId, async (tx) => {
      const ctx = { tx, tenantId: actor.tenantId };
      const records = await this.readCategorizedPending(ctx, query, category);
      const amounts = await stampAmountsInCents(ctx, records);
      const totals = {
        certain: { count: 0, cents: 0n },
        to_decide: { count: 0, cents: 0n },
        company: { count: 0, cents: 0n },
      };
      for (const record of records) {
        const total = totals[record.category];
        total.count += 1;
        total.cents += amounts.get(stampRecordKey(record)) ?? 0n;
      }
      return { categories: (category ? [category] : STAMP_PENDING_CATEGORIES).map((key) => ({
        category: key, count: totals[key].count, amountCents: Number(totals[key].cents),
      })) };
    });
  }

  private async readCategorizedPending(
    ctx: YardStampEvidenceContext, query: Record<string, unknown>, category: StampPendingCategory | undefined,
  ): Promise<PendingCategoryRecord[]> {
    const { tx, tenantId } = ctx;
    const types = pendingTypes(query.type);
    const filters = readPendingFilters(query);
    const sources = types.map((type) => Prisma.sql`
      SELECT ${type}::text AS type, record.id AS "recordId",
             ${pendingCompanyDecision(tenantId, type)} AS "companyDecided"
      ${pendingSource(tenantId, type, filters, true)}
    `);
    const rows = await tx.$queryRaw<Array<Pick<StampRecordRef, "type" | "recordId"> & { companyDecided: boolean }>>(
      Prisma.sql`SELECT * FROM (${Prisma.join(sources, " UNION ALL ")}) pending ORDER BY pending.type, pending."recordId"`,
    );
    // Classifica a família inteira pela mesma prova do lote, mesmo se o filtro só mostra um de seus membros.
    const familiesByRecord = new Map<string, StampFamily>();
    if (category !== "company" && rows.some((row) => !row.companyDecided)) {
      for (const family of await this.assembleFamilies(ctx)) {
        for (const item of family.items) familiesByRecord.set(stampRecordKey(item), family);
      }
    }
    return rows.flatMap(({ companyDecided, ...record }) => {
      const family = companyDecided ? undefined : familiesByRecord.get(stampRecordKey(record));
      const actual: StampPendingCategory = companyDecided ? "company" : family?.certain ? "certain" : "to_decide";
      if (category !== undefined && actual !== category) return [];
      return [{ ...record, category: actual, unlinkedAccountId: family?.unlinkedAccountId ?? null }];
    });
  }

  // -------------------------------------------------------------------------
  // POST /batches
  // -------------------------------------------------------------------------
  async createBatch(actor: StampActor, raw: Record<string, unknown>): Promise<CreateBatchResult> {
    const actionId = raw.client_action_id;
    if (actionId !== undefined && (typeof actor.userId !== "string" || !UUID_RE.test(actor.userId))) {
      throw stampError(401, "draft_actor_required", "Identifique o autor do rascunho para usar uma chave de repetição.");
    }
    await this.assertOrganization(actor);
    const mode = raw.mode === "manual" ? "manual" : "certain";
    const manualReason = mode === "manual" ? readManualReason(raw.manual_reason) : null;
    if (actionId !== undefined && (typeof actionId !== "string" || !/^[\w-]{1,128}$/.test(actionId))) {
      throw stampError(400, "invalid_client_action_id", "Informe uma chave de repetição válida.");
    }
    const replay = actionId === undefined ? undefined : {
      actionId,
      fingerprint: createHash("sha256").update(canonicalJson({ ...raw, manual_reason: manualReason })).digest("hex"),
    };

    return this.repository.withBudget(actor.tenantId, async (tx) => {
      const ctx = { tx, tenantId: actor.tenantId };
      if (replay) {
        const previous = await this.repository.readDraftReplay(tx, actor, replay);
        if (previous) return { ...previous, ...await draftAmounts(ctx, previous.families) };
      }
      const families = mode === "manual"
        ? await this.buildManualFamilies(ctx, raw)
        : selectCertainDraftFamilies(await this.assembleFamilies(ctx));
      if (mode === "manual" && families.length > MAX_FAMILIES) throw tooManyFamilies();
      const batchId = await this.repository.saveDraft(tx, actor, mode, families, manualReason, replay);
      return { batchId, mode, ...await draftAmounts(ctx, families) };
    });
  }

  // -------------------------------------------------------------------------
  // GET /batches
  // -------------------------------------------------------------------------
  async listAppliedBatches(actor: StampActor, query: Record<string, unknown>) {
    await this.assertOrganization(actor);
    const offset = readBatchPageNumber(query.offset, 0, 0, 1_000_000);
    const limit = readBatchPageNumber(query.limit, 50, 1, 100);
    return this.repository.listAppliedBatches(actor.tenantId, { offset, limit });
  }

  // -------------------------------------------------------------------------
  // GET /batches/:batchId
  // -------------------------------------------------------------------------
  async getBatch(actor: StampActor, batchId: string): Promise<StampBatchDetail> {
    await this.assertOrganization(actor);
    const batch = await this.repository.getBatch(actor.tenantId, batchId);
    if (!batch) throw batchNotFound();
    return batch;
  }

  // -------------------------------------------------------------------------
  // POST /batches/:batchId/exclude
  // -------------------------------------------------------------------------
  async exclude(actor: StampActor, batchId: string, raw: Record<string, unknown>): Promise<{ readonly excluded: readonly string[] }> {
    await this.assertOrganization(actor);
    const familyIds = readFamilyIds(raw);
    const excluded = await this.repository.withBudget(actor.tenantId, async (tx) => {
      const batch = await this.repository.lockBatch(tx, actor.tenantId, batchId);
      if (!batch) throw batchNotFound();
      if (batch.status !== "draft") throw batchNotDraft();
      for (const familyId of familyIds) {
        await tx.financialYardStampItem.updateMany({
          where: { tenant_id: actor.tenantId, batch_id: batchId, family_id: familyId, status: "proposed" },
          data: { status: "excluded" },
        });
      }
      return familyIds;
    });
    return { excluded };
  }

  // -------------------------------------------------------------------------
  // POST /batches/:batchId/apply
  // -------------------------------------------------------------------------
  async apply(actor: StampActor, batchId: string, raw: Record<string, unknown>): Promise<ApplyBatchResult> {
    await this.assertOrganization(actor);
    return this.repository.withBudget(actor.tenantId, async (tx) => {
      // 1. Prende a pessoa (relê o alcance) e o lote; só `draft` segue.
      const scope = await readEffectiveReachInTx(tx, { tenantId: actor.tenantId, userId: actor.userId });
      if (!scope.organizationWide) throw organizationScopeRequired();
      const batch = await this.repository.lockBatch(tx, actor.tenantId, batchId);
      if (!batch) throw batchNotFound();
      if (batch.status === "applied") return this.resultOf(batch); // repeticao
      if (batch.status !== "draft") throw batchAlreadyApplied();

      const mixed = mixedYardFamilies(batch.items.filter((item) => item.status === "proposed").map((item) => ({ familyId: item.familyId, yardId: item.proposedYardId })));
      if (mixed.length > 0) throw familyYardMismatch(mixed);

      const proposed = groupByFamily(batch.items.filter((item) => item.status === "proposed"));
      const ctx = { tx, tenantId: actor.tenantId };
      const reviewedItems = proposed.flatMap((family) => family.items);
      const linked = batch.mode === "manual" ? (await manualFamilyMembers(ctx, reviewedItems)).flat() : [];
      const lockItems = [...batch.items, ...linked];
      await this.repository.lockFamilyRecords(tx, actor.tenantId, lockItems);

      const families = await this.assertAsReviewed(ctx, batch, proposed, new Set(lockItems.map(stampRecordKey)));

      const formerAccounts: FormerAccountConfirmation[] = [];
      for (const family of families) await this.assertAccounts(tx, actor, batch.mode, family, raw, formerAccounts);

      // 4. Grava só onde o pátio ainda está vazio.
      const applied: string[] = [];
      let count = 0;
      let sumCents = 0;
      for (const family of families) {
        for (const type of ["title", "cheque", "entry"] as const) {
          const rows = recordsOf(family, type);
          const expected = rows.filter((row) => row.yardId !== null).length;
          const got = await this.repository.applyRecords(tx, actor.tenantId, type, rows);
          if (got !== expected) throw stampError(409, "stamp_conflict", "Um registro mudou durante a marcação; tente de novo.");
          count += expected;
        }
        sumCents += family.amountCents;
        applied.push(family.familyId);
        await this.repository.updateItemsStatus(tx, actor.tenantId, batchId, "applied", [family.familyId]);
      }

      // 5. Histórico do título e trilha (quantidade e soma) — o repositório grava o registro de trilha.
      const appliedAt = await this.repository.readApplyTime(tx, actor.tenantId, batchId);
      await this.repository.setBatchApplied(tx, actor.tenantId, batchId, actor.userId, formerAccounts, sumCents, count, appliedAt);
      await this.recordTitleHistory(tx, actor, families, appliedAt);

      return { batchId, applied, changed: [], kept: [], replayed: false };
    });
  }

  // -------------------------------------------------------------------------
  // POST /batches/:batchId/undo
  // -------------------------------------------------------------------------
  async undo(actor: StampActor, batchId: string, raw: Record<string, unknown>): Promise<UndoBatchResult> {
    await this.assertOrganization(actor);
    const reason = readUndoReason(raw);
    return this.repository.withBudget(actor.tenantId, async (tx) => {
      const batch = await this.repository.lockBatch(tx, actor.tenantId, batchId);
      if (!batch) throw batchNotFound();
      if (batch.status !== "applied") throw batchNotDraft();
      const applied = groupByFamily(batch.items.filter((item) => item.status === "applied"));
      // Prende a família antes de conferir o uso: a devolução em curso termina primeiro e aparece na conferência.
      await this.repository.lockFamilyRecords(tx, actor.tenantId, applied.flatMap((family) => family.items));
      const now = new Map((await withRecordStates({ tx, tenantId: actor.tenantId }, applied)).map((family) => [family.familyId, family]));
      const stamped = new Map(applied.flatMap((family) => family.items.map((item) => [item.recordId, family.yardId] as const)));
      const undone: string[] = [];
      const kept: string[] = [];
      const keptReasons: Array<{ readonly familyId: string; readonly reason: StampUsedReason }> = [];
      for (const family of applied) {
        const linkedAfter = gainedCheque(family, now.get(family.familyId), stamped);
        const outcome = await this.undoFamily(tx, actor.tenantId, batch, family, linkedAfter);
        if (outcome.kind === "kept") {
          kept.push(family.familyId);
          keptReasons.push({ familyId: family.familyId, reason: outcome.reason });
          await this.repository.updateItemsStatus(tx, actor.tenantId, batchId, "kept", [family.familyId]);
        } else {
          undone.push(family.familyId);
          await this.repository.updateItemsStatus(tx, actor.tenantId, batchId, "undone", [family.familyId]);
        }
      }
      await this.repository.setBatchUndone(tx, actor.tenantId, batchId, actor.userId, reason);
      return { batchId, undone, kept, keptReasons };
    });
  }

  private async undoFamily(
    tx: Prisma.TransactionClient,
    tenantId: string,
    batch: StoredStampBatch,
    family: StampFamily,
    linkedAfter: boolean,
  ): Promise<UndoOutcome> {
    const used = linkedAfter ? "linked_record_after" : await this.repository.usedAfter(
      tx, family, batch.createdAt, batch.appliedAt, { ignoreOwnReversals: family.yardId === null },
    );
    if (used) return { kind: "kept", family, reason: used }; // usado depois
    for (const type of ["title", "cheque", "entry"] as const) {
      await this.repository.undoRecords(tx, tenantId, type, recordsOf(family, type));
    }
    return { kind: "undone", family };
  }

  // -------------------------------------------------------------------------
  // A MESMA montagem do simular e do aplicar: prova por origem + fechamento da família.
  // -------------------------------------------------------------------------
  private async assembleFamilies(ctx: YardStampEvidenceContext): Promise<StampFamily[]> {
    const { families: settlements, refused: refusedBySettlement, movedWorkOrderTitles } = await manualSettlementFamilies(ctx);
    const refused = new Set(refusedBySettlement);
    const byFamily = new Map<string, MutableFamily>();
    for (const root of settlements) {
      const family = byFamily.get(root.familyId);
      if (!family) {
        byFamily.set(root.familyId, mutable(root));
      } else if (family.yardId !== root.yardId) {
        refused.add(stampRecordKey({ type: "title", recordId: root.familyId })); // dois recebimentos, dois pátios
      } else {
        // Vários recebimentos do mesmo título: uma família só; a que tem conta antiga manda conferir.
        byFamily.set(root.familyId, mutable({ ...(family.certain ? root : family), items: [...family.items, ...root.items] }));
      }
    }
    // O balcão é a origem mais específica: onde ele decidiu, o título de OS não entra.
    for (const root of await workOrderTitleFamilies(ctx, movedWorkOrderTitles)) {
      if (!byFamily.has(root.familyId)) byFamily.set(root.familyId, mutable(root));
    }
    if (byFamily.size === 0) return [];

    const titleIds = [...byFamily.keys()];
    const resolvedEntries = new Map<string, { readonly yardId: string; readonly familyId: string }>();
    const resolvedCheques = new Map<string, { readonly yardId: string; readonly familyId: string }>();
    for (const row of await propagationByTitle(ctx, titleIds)) {
      const family = row.title_id ? byFamily.get(row.title_id) : undefined;
      if (!family) continue;
      family.items.push({ type: row.type, recordId: row.record_id });
      const yardId = family.yardId;
      if (yardId) (row.type === "entry" ? resolvedEntries : resolvedCheques).set(row.record_id, { yardId, familyId: family.familyId });
    }
    for (const extra of await reversalFamilies(ctx, resolvedEntries)) {
      if (!extra.certain) continue;
      const family = byFamily.get(extra.familyId);
      if (family) for (const item of extra.items) family.items.push(item);
    }
    for (const extra of await chequeSettlementFamilies(ctx, resolvedCheques)) {
      if (!extra.certain) continue;
      const family = byFamily.get(extra.familyId);
      if (family) for (const item of extra.items) family.items.push(item);
    }
    const certain = [...byFamily.values()]
      .map((family) => frozen(family))
      .filter((family) => !family.items.some((item) => refused.has(stampRecordKey(item)))); // recusa final
    return closedFamilies(ctx, certain);
  }

  /** O lote só grava o que a pessoa conferiu: os mesmos registros, com o mesmo valor e o mesmo pátio. */
  private async assertAsReviewed(
    ctx: YardStampEvidenceContext, batch: StoredStampBatch, proposed: readonly StampFamily[], locked: ReadonlySet<string>,
  ): Promise<StampFamily[]> {
    if (batch.mode === "manual") await this.assertManualFamilyClosure(ctx, proposed, locked);
    const fresh = batch.mode === "manual" ? await withRecordStates(ctx, proposed) : await this.assembleFamilies(ctx);
    const freshById = new Map(fresh.map((family) => [family.familyId, family]));
    const outdated: string[] = [];
    for (const family of proposed) {
      const current = freshById.get(family.familyId);
      if (!sameEvidence(family, current) || gainedCheque(family, current)) outdated.push(family.familyId); // prova na hora
      else if (batch.mode === "manual") {
        // À mão não há prova a refazer: o registro novo ligado à família aparece pela criação do rascunho.
        const used = await this.repository.usedAfter(ctx.tx, family, batch.createdAt, batch.createdAt);
        if (used && used !== "reconciled_after") outdated.push(family.familyId);
      }
    }
    if (outdated.length > 0) throw batchOutdated(outdated);
    return proposed.map((family) => freshById.get(family.familyId)!);
  }

  private async assertManualFamilyClosure(
    ctx: YardStampEvidenceContext, proposed: readonly StampFamily[], locked: ReadonlySet<string>,
  ): Promise<void> {
    const seeds = proposed.flatMap((family) => family.items.map((item) => ({ family, item })));
    const linked = await manualFamilyMembers(ctx, seeds.map(({ item }) => item));
    const missing = new Map<string, Map<string, Pick<StampRecordRef, "type" | "recordId">>>();
    const outdated = new Set<string>();
    const reviewed = new Map(proposed.map((family) => [family.familyId, new Set(family.items.map(stampRecordKey))]));
    for (const [index, { family }] of seeds.entries()) {
      const members = linked[index]!;
      const selected = reviewed.get(family.familyId)!;
      if (members.length === 0) outdated.add(family.familyId);
      for (const { type, recordId, yardId, decided } of members) {
        const member = { type, recordId };
        const key = stampRecordKey(member);
        if (yardId === null && !selected.has(key) && !decided) {
          const familyMissing = missing.get(family.familyId) ?? new Map();
          familyMissing.set(key, member);
          missing.set(family.familyId, familyMissing);
        } else if (!locked.has(key) || decided || (yardId !== null && (selected.has(key) || yardId !== family.yardId))) {
          outdated.add(family.familyId);
        }
      }
    }
    if (missing.size > 0) {
      throw stampError(409, "manual_family_incomplete", "Há registros vinculados fora da família conferida. Simule novamente.", {
        families: [...missing].map(([familyId, members]) => ({ familyId, missing: [...members.values()] })),
      });
    }
    if (outdated.size > 0) throw batchOutdated([...outdated]);
  }

  private async assertAccounts(
    tx: Prisma.TransactionClient,
    actor: StampActor,
    mode: "certain" | "manual",
    family: StampFamily,
    body: Record<string, unknown>,
    formerAccounts: FormerAccountConfirmation[],
  ): Promise<void> {
    const unlinked = await this.unlinkedAccounts(tx, actor.tenantId, family, family.yardId);
    if (mode === "manual") {
      if (unlinked.length > 0) throw accountNotLinkedToYard(unlinked); // conta a mao
    } else if (unlinked.length > 0) {
      if (!confirmedFormerAccount(body)) throw accountNotLinkedToYard(unlinked); // conta antiga
      for (const item of unlinked) {
        formerAccounts.push({ accountId: item.accountId, yardId: item.yardId, reason: String(body.justification).trim() });
      }
    }
  }

  private async unlinkedAccounts(
    tx: Prisma.TransactionClient,
    tenantId: string,
    family: StampFamily,
    targetYardId: string | null,
  ): Promise<Array<{ readonly familyId: string; readonly accountId: string; readonly yardId: string }>> {
    if (!targetYardId) return [];
    const result: Array<{ readonly familyId: string; readonly accountId: string; readonly yardId: string }> = [];
    const byType = groupStampItemsByType(family.items);
    const chequeIds = (byType.get("cheque") ?? []).map((item) => item.recordId);
    const entryIds = (byType.get("entry") ?? []).map((item) => item.recordId);
    if (chequeIds.length > 0) {
      const rows = await tx.$queryRaw<Array<{ account_id: string }>>`
        SELECT account_id FROM cheques WHERE tenant_id = ${tenantId}::uuid AND id IN (${Prisma.join(chequeIds.map((id) => Prisma.sql`${id}::uuid`))})
      `;
      for (const row of rows) await pushUnlinked(result, family, await yardsOfAccount(tx, tenantId, row.account_id), targetYardId, row.account_id);
    }
    if (entryIds.length > 0) {
      const rows = await tx.$queryRaw<Array<{ account_id: string }>>`
        SELECT account_id FROM financial_entries WHERE tenant_id = ${tenantId}::uuid AND id IN (${Prisma.join(entryIds.map((id) => Prisma.sql`${id}::uuid`))})
      `;
      for (const row of rows) await pushUnlinked(result, family, await yardsOfAccount(tx, tenantId, row.account_id), targetYardId, row.account_id);
    }
    return result;
  }

  private async buildManualFamilies(ctx: YardStampEvidenceContext, raw: Record<string, unknown>): Promise<StampFamily[]> {
    const records = Array.isArray(raw.records) ? raw.records : [];
    const seen = new Set<string>();
    const selected: StampFamily[] = [];
    for (const record of records as Array<Record<string, unknown>>) {
      const type = record.type === "cheque" ? "cheque" : record.type === "entry" ? "entry" : "title";
      const recordId = String(record.record_id ?? record.recordId ?? "").toLowerCase();
      const rawYard = record.yard_id ?? record.yardId;
      const yardId = rawYard === null || rawYard === undefined || rawYard === "" ? null : String(rawYard).toLowerCase();
      const choice = `${type}:${recordId}:${yardId ?? ""}`;
      if (!recordId || seen.has(choice)) continue;
      seen.add(choice);
      const familyId = record.family_id ? String(record.family_id).toLowerCase() : recordId;
      selected.push({
        familyId,
        yardId,
        unlinkedAccountId: null,
        origin: "title_propagation",
        proof: {},
        items: [{ type, recordId }],
        certain: false,
        reason: "manual",
        amountCents: 0,
        personId: null,
        accountId: null,
        occurredAt: null,
      });
    }
    const mixed = mixedYardFamilies(selected);
    if (mixed.length > 0) throw familyYardMismatch(mixed);
    const choices = await manualFamilyMembers(ctx, selected.map((family) => family.items[0]!));
    const families = new Map<string, StampFamily>();
    for (const [index, selection] of selected.entries()) {
      const members = choices[index]!;
      const root = members[0];
      if (!root) throw batchOutdated([selection.familyId]);
      const key = stampRecordKey(root);
      const family = families.get(key);
      if (family && family.yardId !== selection.yardId) throw familyYardMismatch([root.recordId]);
      if (members.some((item) => item.decided)) throw batchOutdated([root.recordId]);
      if (members.some((item) => item.yardId !== null && item.yardId !== selection.yardId)) {
        throw familyYardMismatch([root.recordId]);
      }
      if (family) continue;
      const items = members.filter((item) => item.yardId === null).map(({ type, recordId }) => ({ type, recordId }));
      if (items.length === 0) throw batchOutdated([root.recordId]);
      families.set(key, { ...selection, familyId: root.recordId, items });
    }
    return withRecordStates(ctx, [...families.values()]);
  }

  private async recordTitleHistory(tx: Prisma.TransactionClient, actor: StampActor, families: readonly StampFamily[], appliedAt: Date): Promise<void> {
    for (const family of families) {
      if (!family.yardId) continue;
      for (const item of family.items) {
        if (item.type !== "title") continue;
        await tx.financialTitleChange.create({
          data: {
            tenant_id: actor.tenantId,
            title_id: item.recordId,
            kind: "updated",
            changes: { yard_id: [null, family.yardId] } as Prisma.InputJsonValue,
            actor_user_id: actor.userId,
            occurred_at: appliedAt,
          },
        });
      }
    }
  }

  private resultOf(batch: StoredStampBatch): ApplyBatchResult {
    return {
      batchId: batch.id,
      applied: [...new Set(batch.items.filter((item) => item.status === "applied").map((item) => item.familyId))],
      changed: [...new Set(batch.items.filter((item) => item.status === "changed").map((item) => item.familyId))],
      kept: [],
      replayed: true,
    };
  }

  private async assertOrganization(actor: StampActor): Promise<void> {
    const scope = await this.repository.withBudget(actor.tenantId, async (tx) =>
      readEffectiveReachInTx(tx, { tenantId: actor.tenantId, userId: actor.userId }),
    );
    if (!scope.organizationWide) throw organizationScopeRequired(); // so a organizacao
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function selectCertainDraftFamilies(families: readonly StampFamily[]): StampFamily[] {
  return families
    .filter((family) => family.items.length > 0 && (family.certain || family.unlinkedAccountId !== null))
    .sort((left, right) => {
      // Contas antigas continuam disponíveis para decisão explícita nas vagas restantes.
      if (left.certain !== right.certain) return left.certain ? -1 : 1;
      return left.familyId.localeCompare(right.familyId, "en");
    })
    .slice(0, MAX_FAMILIES);
}

type MutableFamily = StampFamily & { readonly items: StampRecordRef[] };

type FormerAccountConfirmation = { readonly accountId: string; readonly yardId: string; readonly reason: string };

function pendingTypes(type: unknown): readonly StampItemType[] {
  if (type === undefined) return ["title", "entry", "cheque"];
  if (type === "title" || type === "entry" || type === "cheque") return [type];
  throw stampError(400, "invalid_pending_type", "Informe um único tipo: title, cheque ou entry.");
}

function readPendingCivilDate(value: unknown, field: "from" | "to"): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parseBusinessDate(value).getTime())) {
    throw stampError(400, `invalid_pending_${field}`, `Informe uma única data civil AAAA-MM-DD para ${field}.`);
  }
  return value;
}

function readPendingFilters(query: Record<string, unknown>): PendingFilters {
  const from = readPendingCivilDate(query.from, "from");
  const to = readPendingCivilDate(query.to, "to");
  if (from !== undefined && to !== undefined && from > to) {
    throw stampError(400, "invalid_pending_period", "A data inicial deve ser anterior ou igual à data final.");
  }
  const partyId = query.party_id;
  if (partyId !== undefined && (typeof partyId !== "string" || !UUID_RE.test(partyId))) {
    throw stampError(400, "invalid_pending_party_id", "Informe um único UUID para party_id.");
  }
  const accountId = query.account_id;
  if (accountId !== undefined && (typeof accountId !== "string" || !UUID_RE.test(accountId))) {
    throw stampError(400, "invalid_pending_account_id", "Informe um único UUID para account_id.");
  }
  return { from, to, partyId, accountId };
}

function pendingPartyPredicate(type: StampItemType, partyId: string): Prisma.Sql {
  if (type === "title") return Prisma.sql`record.party_id = ${partyId}::uuid`;
  return Prisma.sql`EXISTS (
    SELECT 1 FROM financial_titles title
    WHERE title.tenant_id = record.tenant_id AND title.id = record.title_id
      AND title.party_id = ${partyId}::uuid
  )`;
}

function pendingCategory(value: unknown): StampPendingCategory | undefined {
  if (value === undefined || value === "certain" || value === "to_decide" || value === "company") return value;
  throw stampError(400, "invalid_pending_category", "Informe uma única categoria: certain, to_decide ou company.");
}

function pendingCompanyDecision(tenantId: string, type: StampItemType): Prisma.Sql {
  const reversalOf = type === "entry" ? Prisma.sql`record.reversal_of` : undefined;
  return companyDecision(tenantId, Prisma.sql`${type}::text`, Prisma.sql`record.id`, reversalOf);
}

function pendingSource(
  tenantId: string, type: StampItemType, { from, to, partyId, accountId }: PendingFilters, includeCompany = false,
): Prisma.Sql {
  const date = PENDING_ACTIVITY_DATES[type];
  const fromFilter = from === undefined ? Prisma.empty
    : Prisma.sql`AND ${date} >= (${from}::date::timestamp AT TIME ZONE ${BUSINESS_TIMEZONE})`;
  const toFilter = to === undefined ? Prisma.empty
    : Prisma.sql`AND ${date} < ((${to}::date + 1)::timestamp AT TIME ZONE ${BUSINESS_TIMEZONE})`;
  const partyFilter = partyId === undefined ? Prisma.empty : Prisma.sql`AND ${pendingPartyPredicate(type, partyId)}`;

  const accountFilter = accountId === undefined ? Prisma.empty : Prisma.sql`AND record.account_id = ${accountId}::uuid`;
  const companyFilter = includeCompany ? Prisma.empty : Prisma.sql`AND NOT ${pendingCompanyDecision(tenantId, type)}`;
  return Prisma.sql`
    FROM ${PENDING_TABLES[type]} record
    WHERE record.tenant_id = ${tenantId}::uuid AND record.deleted_at IS NULL AND record.yard_id IS NULL
      ${companyFilter} ${fromFilter} ${toFilter} ${partyFilter} ${accountFilter}
  `;
}

function pendingPageNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw stampError(400, "invalid_pending_page", "Informe limite e deslocamento válidos para a fila.");
  }
  return number;
}

function mutable(family: StampFamily): MutableFamily {
  return { ...family, items: [...family.items] };
}

function frozen(family: MutableFamily): StampFamily {
  // Um registro alcançado por dois caminhos (título e cheque, por exemplo) entra uma vez só.
  return { ...family, items: [...new Map(family.items.map((item) => [stampRecordKey(item), item])).values()] };
}

function recordsOf(family: StampFamily, type: "title" | "cheque" | "entry"): Array<{ readonly recordId: string; readonly yardId: string | null }> {
  return (groupStampItemsByType(family.items).get(type) ?? []).map((item) => ({ recordId: item.recordId, yardId: family.yardId }));
}

async function pushUnlinked(
  result: Array<{ readonly familyId: string; readonly accountId: string; readonly yardId: string }>,
  family: StampFamily,
  yards: readonly string[],
  targetYardId: string,
  accountId: string,
): Promise<void> {
  if (!yards.includes(targetYardId)) result.push({ familyId: family.familyId, accountId, yardId: targetYardId });
}

function readFamilyIds(raw: Record<string, unknown>): string[] {
  const value = Array.isArray(raw.family_ids) ? raw.family_ids : Array.isArray(raw.familyIds) ? raw.familyIds : [];
  return [...new Set(value.filter((item): item is string => typeof item === "string"))];
}

function confirmedFormerAccount(body: Record<string, unknown>): boolean {
  return body.confirm_former_account === true
    && typeof body.justification === "string"
    && body.justification.trim().length >= 10
    && body.justification.trim().length <= 1000;
}

function readBatchPageNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw stampError(400, "invalid_batch_pagination", "Informe offset entre 0 e 1000000 e limit entre 1 e 100.");
  }
  return number;
}

function readUndoReason(raw: Record<string, unknown>): string {
  const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
  if (reason.length < 10 || reason.length > 1000) throw undoReasonRequired();
  return reason;
}

function sameEvidence(proposed: StampFamily, fresh: StampFamily | undefined): boolean {
  if (!fresh || fresh.yardId !== proposed.yardId) return false;
  const picture = (family: StampFamily) => family.items.map((item) => `${stampRecordKey(item)}:${item.state ?? ""}`).sort().join();
  return picture(fresh) === picture(proposed); // mesmos registros e valores
}

/** A família tem hoje um cheque ligado que o retrato do lote não tinha, ou que trocou de pátio? O pátio que o próprio lote
 *  gravou (`stamped`) não conta como troca. */
function gainedCheque(reviewed: StampFamily, now: StampFamily | undefined, stamped: ReadonlyMap<string, string | null> = new Map()): boolean {
  const linksOf = (family: StampFamily | undefined) => (family?.items ?? []).flatMap((item) => (item.links ? item.links.split(",") : []));
  const known = new Set(linksOf(reviewed));
  return linksOf(now).some((link) => {
    const [chequeId = "", titleId, yardId] = link.split(":");
    return !known.has([chequeId, titleId, stamped.get(chequeId) === yardId ? "" : yardId].join(":"));
  });
}

/** Uma família só pode ter um destino, incluindo Geral da empresa. */
function mixedYardFamilies(records: ReadonlyArray<{ readonly familyId: string; readonly yardId: string | null }>): string[] {
  const yards = new Map<string, Set<string | null>>();
  for (const { familyId, yardId } of records) {
    const key = familyId.toLowerCase(); // maiúsculas = mesma família
    yards.set(key, (yards.get(key) ?? new Set<string | null>()).add(yardId?.toLowerCase() ?? null));
  }
  return [...yards].filter(([, chosen]) => chosen.size > 1).map(([familyId]) => familyId);
}

let defaultService: Promise<FinancialYardStampService> | undefined;

export function createDefaultFinancialYardStampService(): Promise<FinancialYardStampService> {
  defaultService ??= (async () => {
    const { createPrismaFinancialYardStampRepository } = await import("./financial-yard-stamp-prisma.repository.js");
    return new FinancialYardStampService(await createPrismaFinancialYardStampRepository());
  })();
  return defaultService;
}

function groupByFamily(items: readonly StoredStampItem[]): StampFamily[] {
  const byFamily = new Map<string, StoredStampItem[]>();
  for (const item of items) {
    const list = byFamily.get(item.familyId) ?? [];
    list.push(item);
    byFamily.set(item.familyId, list);
  }
  return [...byFamily.values()].map((group) => ({
    familyId: group[0]!.familyId,
    yardId: group[0]!.proposedYardId,
    unlinkedAccountId: null,
    origin: group[0]!.origin,
    proof: group[0]!.proof,
    items: group.map((item) => ({ type: item.type, recordId: item.recordId, state: item.proof.recordState, links: item.proof.recordLinks })),
    certain: group[0]!.status === "applied",
    reason: null,
    amountCents: 0,
    personId: null,
    accountId: null,
    occurredAt: null,
  }));
}

async function draftAmounts(ctx: YardStampEvidenceContext, families: readonly StampFamily[]) {
  const project = await stampAmountProjection(ctx, families.flatMap((family) => family.items));
  const reviewedFamilies: StampReviewFamily[] = families.map((family) => {
    const items = family.items.map(project);
    return { ...family, items, amountCents: items.find((item) => item.recordId === family.familyId)?.amountCents ?? null };
  });
  return {
    families: reviewedFamilies,
    amountsByType: summarizeStampAmounts(reviewedFamilies.flatMap((family) => family.items)),
  };
}

function readManualReason(value: unknown): string {
  const reason = typeof value === "string" ? value.trim() : "";
  if (typeof value !== "string" || /\p{Cc}/u.test(value) || reason.length < 10 || reason.length > 1000) {
    throw stampError(422, "manual_reason_required", "Informe um motivo com 10 a 1000 caracteres, sem caracteres de controle.");
  }
  return reason;
}
