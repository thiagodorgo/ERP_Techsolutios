// B-SEG-FINANCEIRO-CARIMBO (F1) — o serviço do carimbo de pátio do dinheiro legado.
// Modo certo: o SERVIDOR monta a simulação; modo à mão: a PESSOA manda os registros e o pátio. Aplicar e
// desfazer rodam numa transação com orçamento (`withTenantRlsBudget`, via repositório). Só a organização
// inteira usa estas rotas. A MESMA montagem de famílias roda ao simular e ao aplicar (a prova vale na hora).

import { Prisma } from "@prisma/client";

import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import {
  chequeSettlementFamilies,
  manualSettlementFamilies,
  propagationByTitle,
  reversalFamilies,
  closedFamilies,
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
  stampError,
  stampRecordKey,
  tooManyFamilies,
  undoReasonRequired,
  type ApplyBatchResult,
  type CreateBatchResult,
  type StampActor,
  type StampFamily,
  type StampItemType,
  type StampRecordRef,
  type StampUsedReason,
  type StoredStampBatch,
  type StoredStampItem,
  type UndoBatchResult,
} from "./financial-yard-stamp.types.js";

const MAX_FAMILIES = 100;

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
  ): Promise<ReadonlyArray<{ readonly origin: string; readonly count: number; readonly amountCents: number }>> {
    await this.assertOrganization(actor);
    if (type !== undefined && type !== "title" && type !== "cheque" && type !== "entry") {
      throw stampError(400, "invalid_pending_type", "Informe um único tipo: title, cheque ou entry.");
    }
    const tables = {
      title: Prisma.sql`financial_titles`,
      entry: Prisma.sql`financial_entries`,
      cheque: Prisma.sql`cheques`,
    };
    const types: StampItemType[] = type === undefined ? ["title", "entry", "cheque"] : [type];
    const aggregates = types.map((recordType) => Prisma.sql`
      SELECT ${recordType}::text AS origin, COUNT(*)::int AS count,
             COALESCE(SUM((amount::numeric * 100)::bigint), 0)::bigint AS amount_cents
      FROM ${tables[recordType]}
      WHERE tenant_id = ${actor.tenantId}::uuid AND deleted_at IS NULL AND yard_id IS NULL
    `);
    const rows = await this.repository.withBudget(actor.tenantId, (tx) =>
      tx.$queryRaw<Array<{ origin: string; count: string; amount_cents: string }>>(
        Prisma.join(aggregates, " UNION ALL "),
      ),
    );
    return rows.map((row) => ({ origin: row.origin, count: Number(row.count), amountCents: Number(row.amount_cents) }));
  }

  // -------------------------------------------------------------------------
  // POST /batches
  // -------------------------------------------------------------------------
  async createBatch(actor: StampActor, raw: Record<string, unknown>): Promise<CreateBatchResult> {
    await this.assertOrganization(actor);
    const mode = raw.mode === "manual" ? "manual" : "certain";
    const families = mode === "manual"
      ? await this.buildManualFamilies(actor, raw)
      : await this.repository.withBudget(actor.tenantId, (tx) => this.assembleFamilies({ tx, tenantId: actor.tenantId }));
    if (families.length > MAX_FAMILIES) throw tooManyFamilies();
    const batchId = await this.repository.saveDraft(actor, families); // so rascunho
    return { batchId, mode, families };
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
  async getBatch(actor: StampActor, batchId: string): Promise<StoredStampBatch> {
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

      // 2. Prende títulos, cheques e lançamentos por id (a ordem da baixa).
      await this.repository.lockFamilyRecords(tx, actor.tenantId, batch.items.flatMap((item) => [{ type: item.type, recordId: item.recordId }]));

      // 3. Refaz a prova de cada família dentro da transação. Se uma só mudou desde a conferência, nada é gravado.
      const proposed = groupByFamily(batch.items.filter((item) => item.status === "proposed"));
      const families = await this.assertAsReviewed({ tx, tenantId: actor.tenantId }, batch, proposed);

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
    const used = linkedAfter ? "linked_record_after" : await this.repository.usedAfter(tx, family, batch.createdAt, batch.appliedAt);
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
  private async assertAsReviewed(ctx: YardStampEvidenceContext, batch: StoredStampBatch, proposed: readonly StampFamily[]): Promise<StampFamily[]> {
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

  private async buildManualFamilies(actor: StampActor, raw: Record<string, unknown>): Promise<StampFamily[]> {
    const records = Array.isArray(raw.records) ? raw.records : [];
    const seen = new Set<string>();
    return this.repository.withBudget(actor.tenantId, async (tx) => {
      const result: StampFamily[] = [];
      for (const record of records as Array<Record<string, unknown>>) {
        const type = record.type === "cheque" ? "cheque" : record.type === "entry" ? "entry" : "title";
        const recordId = String(record.record_id ?? record.recordId ?? "").toLowerCase();
        if (!recordId || seen.has(`${type}:${recordId}`)) continue;
        seen.add(`${type}:${recordId}`);
        const rawYard = record.yard_id ?? record.yardId;
        const yardId = rawYard === null || rawYard === undefined || rawYard === "" ? null : String(rawYard);
        const familyId = record.family_id ? String(record.family_id) : recordId;
        result.push({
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
      const mixed = mixedYardFamilies(result);
      if (mixed.length > 0) throw familyYardMismatch(mixed);
      return withRecordStates({ tx, tenantId: actor.tenantId }, result);
    });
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

type MutableFamily = StampFamily & { readonly items: StampRecordRef[] };

type FormerAccountConfirmation = { readonly accountId: string; readonly yardId: string; readonly reason: string };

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

/** Famílias pedidas com dois pátios: gravar só um deles mudaria a escolha da pessoa sem avisar. */
function mixedYardFamilies(records: ReadonlyArray<{ readonly familyId: string; readonly yardId: string | null }>): string[] {
  const yards = new Map<string, Set<string>>();
  for (const { familyId, yardId } of records) {
    if (yardId === null) continue;
    const key = familyId.toLowerCase(); // maiúsculas = mesma família
    yards.set(key, (yards.get(key) ?? new Set<string>()).add(yardId.toLowerCase()));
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