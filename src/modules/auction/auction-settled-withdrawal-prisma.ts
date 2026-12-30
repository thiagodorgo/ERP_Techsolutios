import type { Prisma, PrismaClient } from "@prisma/client";

import { computeEventHash, genesisHash } from "../impound/impound.hashchain.js";
import { REPAIR_DAILY_SUSPENSION, type CanonicalValue, type CustodyEventType } from "../impound/impound.types.js";
import { findActiveSoldRound } from "./auction.repository.js";
import { AuctionError, type AuctionAttempt, type AuctionOutcome } from "./auction.types.js";

export type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export type LockedProcessRow = {
  readonly status: string;
  readonly entered_at: Date | null;
  readonly frozen_at: Date | null;
  readonly yard_id: string | null;
  readonly custody_seq_head: number;
  readonly custody_hash_head: string | null;
};

// B-LEI-RETIRADA-QUITADO — a retirada do lote por quitação e as leituras e escritas de custódia de que ela depende,
// sobre a transação de quem chama. Fica fora de auction-prisma.repository.ts para a unidade de quitação usar esta parte
// sem carregar o repositório inteiro do leilão, que depende do repositório de custódia. PrismaAuctionRepository herda
// daqui: a trava e a leitura do arremate são as mesmas para o registro do arremate e para a retirada.
export class PrismaAuctionSettledWithdrawal {
  constructor(protected readonly client: PrismaExecutor) {}

  // B-LEI-RETIRADA-QUITADO — porta da quitação (usada pela unidade de quitação, na MESMA transação). Nunca uma
  // segunda transação. Sem dívida quitada ou sem lote a marcar, nada muda.
  async withdrawAfterFullSettlementAtomic(input: {
    tenantId: string;
    processId: string;
    actorId?: string;
    occurredAt: Date;
  }): Promise<{ withdrawn: boolean; lotIds: readonly string[] }> {
    const result = await this.withdrawSettledLotsTx({
      tenantId: input.tenantId,
      processId: input.processId,
      actorId: input.actorId,
      occurredAt: input.occurredAt,
      strict: false,
    });
    return { withdrawn: result.withdrawn, lotIds: result.lotIds };
  }

  // Núcleo comum: relê a situação sob a trava do processo e marca o lote ativo de leilão de hoje em diante (no fuso
  // do pátio). `strict` = retirada à mão (dívida em aberto → 409, como hoje); `false` = porta da quitação (dívida em
  // aberto → nada muda). Em AUCTION_ELIGIBLE/AUCTION_PREP volta à custódia e fecha a suspensão (mesmo sem lote).
  protected async withdrawSettledLotsTx(input: {
    tenantId: string;
    processId: string;
    actorId?: string;
    occurredAt: Date;
    strict: boolean;
  }): Promise<{ withdrawn: boolean; lotIds: readonly string[]; situationChanged: boolean }> {
    const { tenantId, processId, actorId, occurredAt, strict } = input;
    const locked = await this.lockProcess(tenantId, processId);
    if (!locked) return { withdrawn: false, lotIds: [], situationChanged: false };
    if (!(await this.areDebtsSettled(tenantId, processId))) {
      if (strict) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_withdraw_not_settled", "Auction withdrawal requires all custody debts settled.");
      return { withdrawn: false, lotIds: [], situationChanged: false };
    }
    // A tentativa SOLD efetiva não altera o status PLANNED do lote. Consulte as tentativas
    // já existentes na mesma transação e sob a trava do processo, inclusive eventual inadimplência.
    if (findActiveSoldRound(await this.listAttempts(tenantId, processId)) !== undefined) {
      if (strict) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_already_sold", "An effective auction sale cannot be withdrawn.");
      return { withdrawn: false, lotIds: [], situationChanged: false };
    }
    const isAuctionSituation = locked.status === "AUCTION_ELIGIBLE" || locked.status === "AUCTION_PREP";
    const lots = await this.client.auctionLot.findMany({
      where: {
        tenant_id: tenantId,
        process_id: processId,
        status: "PLANNED",
        withdrawn_at: null,
        event: { auction_on: { gte: dateOnly(await this.yardTodayForProcess(tenantId, processId)) } },
      },
      select: { id: true },
    });
    const lotIds = lots.map((lot) => lot.id);
    if (lotIds.length > 0) {
      await this.client.auctionLot.updateMany({
        where: { tenant_id: tenantId, id: { in: lotIds } },
        data: { withdrawn_at: occurredAt, withdraw_reason: "owner_settled_before_auction", withdrawn_by: actorId ?? null, updated_by: actorId ?? "system" },
      });
    }
    if (isAuctionSituation) {
      await this.closeDailySuspensionTx(tenantId, processId, occurredAt);
      await this.client.impoundProcess.update({ where: { id: processId }, data: { status: "ACTIVE_CUSTODY" } });
      await this.appendEventTx(tenantId, processId, locked, {
        type: "STATUS_CHANGE",
        payload: { from: locked.status, to: "ACTIVE_CUSTODY", reason: "settled_before_auction" },
        occurredAt,
        actorId,
      });
      return { withdrawn: lotIds.length > 0, lotIds, situationChanged: true };
    }
    if (lotIds.length > 0) {
      await this.appendEventTx(tenantId, processId, locked, {
        type: "ADJUSTMENT",
        payload: { from: locked.status, to: locked.status, reason: "settled_before_auction" },
        occurredAt,
        actorId,
      });
    }
    return { withdrawn: lotIds.length > 0, lotIds, situationChanged: false };
  }

  // B-LEI-RETIRADA-QUITADO — hoje (AAAA-MM-DD) no fuso do pátio do processo; fallback fuso de negócio.
  private async yardTodayForProcess(tenantId: string, processId: string): Promise<string> {
    const rows = await this.client.$queryRaw<Array<{ timezone: string }>>`
      SELECT COALESCE(y.timezone, 'America/Sao_Paulo') AS timezone
      FROM impound_processes ip
      LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ${processId}::uuid
    `;
    const timezone = rows[0]?.timezone ?? "America/Sao_Paulo";
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }

  async areDebtsSettled(tenantId: string, processId: string): Promise<boolean> {
    const rows = await this.client.$queryRaw<Array<{ exigible_total: number; unsettled_total: number }>>`
      SELECT
        COUNT(*)::int AS exigible_total,
        COUNT(*) FILTER (WHERE settled_at IS NULL)::int AS unsettled_total
      FROM process_charges
      WHERE tenant_id = ${tenantId}::uuid
        AND process_id = ${processId}::uuid
        AND kind <> 'ADJUSTMENT'
    `;
    const row = rows[0];
    if (!row) return false;
    return row.exigible_total > 0 && row.unsettled_total === 0;
  }

  // Fecha o período aberto (se houver) e devolve true. O CHECK (ended_at >= started_at) é do banco.
  protected async closeDailySuspensionTx(
    tenantId: string, processId: string, endedAt: Date, options?: { cancelFutureLegacyFreeze: true },
  ): Promise<boolean> {
    const [open] = await this.client.$queryRaw<Array<{ id: string; started_at: Date; reason: string }>>`
      SELECT id, started_at, reason FROM impound_daily_suspensions
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND ended_at IS NULL
        AND reason <> ${REPAIR_DAILY_SUSPENSION}
      LIMIT 1
    `;
    if (!open) return false;
    const cancelled = options?.cancelFutureLegacyFreeze && open.reason === "LEGACY_FREEZE" && endedAt < open.started_at;
    if (cancelled) {
      // Desfaz a extensão futura da pausa de preparo que terminaria no corte da venda.
      await this.client.impoundDailySuspension.updateMany({
        where: { tenant_id: tenantId, process_id: processId, reason: "AUCTION", started_at: { lte: endedAt }, ended_at: open.started_at },
        data: { ended_at: endedAt },
      });
    }
    await this.client.impoundDailySuspension.update({
      where: { tenant_id: tenantId, id: open.id },
      // Preserva o registro da pausa cancelada como intervalo vazio no instante do resgate.
      data: cancelled ? { started_at: endedAt, ended_at: endedAt } : { ended_at: endedAt },
    });
    return true;
  }

  protected async listAttempts(tenantId: string, processId: string): Promise<readonly AuctionAttempt[]> {
    const rows = await this.client.auctionAttempt.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ round_number: "asc" }],
    });
    return rows.map(mapAttempt);
  }

  protected async lockProcess(tenantId: string, processId: string): Promise<LockedProcessRow | undefined> {
    const rows = await this.client.$queryRaw<LockedProcessRow[]>`
      SELECT status, entered_at, frozen_at, yard_id, custody_seq_head, custody_hash_head
      FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
      FOR UPDATE
    `;
    return rows[0];
  }

  // RÉPLICA FIEL de release-prisma.repository.ts:appendEventTx (reusando as PURAS): computa seq/prev/hash, INSERE o
  // custody_event (P2002 no seq → 409), atualiza a âncora custody_seq_head/custody_hash_head e grava o cross-anchor em
  // audit_logs (MESMA action/entity/metadata do impound → o verifyChain reconcilia e continua `valid`). Devolve o novo
  // {seq, hash} p/ encadear um 2º append na MESMA tx (reclassificação).
  protected async appendEventTx(
    tenantId: string,
    processId: string,
    head: { readonly custody_seq_head: number; readonly custody_hash_head: string | null },
    draft: { readonly type: CustodyEventType; readonly payload: CanonicalValue; readonly occurredAt: Date; readonly actorId?: string },
  ): Promise<{ readonly id: string; readonly seq: number; readonly hash: string; readonly payload: CanonicalValue }> {
    const seq = head.custody_seq_head + 1;
    const prevHash = head.custody_hash_head ?? genesisHash(tenantId, processId);
    const hash = computeEventHash({
      prevHash,
      seq,
      type: draft.type,
      payload: draft.payload,
      occurredAt: draft.occurredAt,
      actorId: draft.actorId ?? null,
    });
    let eventRow;
    try {
      eventRow = await this.client.custodyEvent.create({
        data: {
          tenant_id: tenantId,
          process_id: processId,
          seq,
          type: draft.type,
          payload: draft.payload as Prisma.InputJsonValue,
          occurred_at: draft.occurredAt,
          actor_id: draft.actorId ?? null,
          prev_hash: prevHash,
          hash,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "A concurrent custody append raced this one; retry.");
      }
      throw error;
    }
    await this.client.impoundProcess.update({ where: { id: processId }, data: { custody_seq_head: seq, custody_hash_head: hash } });
    await this.client.auditLog.create({
      data: {
        tenant_id: tenantId,
        actor_user_id: draft.actorId ?? null,
        action: "impound.custody_event.appended",
        entity: "custody_event",
        entity_id: eventRow.id,
        metadata: { processId, seq, hash },
      },
    });
    return { id: eventRow.id, seq, hash, payload: draft.payload };
  }
}

export type AttemptRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly round_number: number;
  readonly outcome: string;
  readonly notes: string | null;
  readonly winner_ref?: string | null;
  readonly sold_amount?: Prisma.Decimal | string | null;
  readonly sale_note_reference?: string | null;
  readonly defaulted_sale_round?: number | null;
  // B-LEG-M06-04
  readonly lot_number?: string | null;
  readonly origin?: string | null;
  readonly external_ref?: string | null;
  readonly debt_snapshot_amount?: Prisma.Decimal | string | null;
  readonly debt_snapshot_at?: Date | null;
  readonly auctioned_on?: Date | null;
  readonly recorded_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

export function mapAttempt(record: AttemptRecord): AuctionAttempt {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    roundNumber: Number(record.round_number),
    outcome: record.outcome as AuctionOutcome,
    notes: record.notes ?? undefined,
    winnerRef: record.winner_ref ?? undefined,
    // Dinheiro canônico "0.00" (Decimal(12,2)) — Prisma.Decimal.toString() dropa zeros à direita; toFixed(2) normaliza.
    soldAmount: record.sold_amount === null || record.sold_amount === undefined ? undefined : Number(record.sold_amount).toFixed(2),
    saleNoteReference: record.sale_note_reference ?? undefined,
    defaultedSaleRound: record.defaulted_sale_round === null || record.defaulted_sale_round === undefined ? undefined : Number(record.defaulted_sale_round),
    // B-LEG-M06-04
    lotNumber: record.lot_number ?? undefined,
    origin: record.origin ?? undefined,
    externalRef: record.external_ref ?? undefined,
    debtSnapshotAmount: record.debt_snapshot_amount === null || record.debt_snapshot_amount === undefined ? undefined : Number(record.debt_snapshot_amount).toFixed(2),
    debtSnapshotAt: record.debt_snapshot_at ?? undefined,
    auctionedOn: record.auctioned_on?.toISOString().slice(0, 10),
    recordedBy: record.recorded_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as { readonly code?: unknown; readonly meta?: Record<string, unknown>; readonly message?: unknown };
  if (record.code === "P2002") return true;
  const haystack = `${String(record.code ?? "")} ${String(record.meta?.code ?? "")} ${String(record.meta?.message ?? "")} ${String(record.message ?? "")}`.toLowerCase();
  return (
    haystack.includes("23505") ||
    haystack.includes("auction_attempts_round_idem_key") ||
    haystack.includes("auction_edicts_round_idem_key") ||
    haystack.includes("custody_events_tenant_id_process_id_seq_key")
  );
}

export function dateOnly(value: string): Date {
  return new Date(value + "T00:00:00.000Z");
}
