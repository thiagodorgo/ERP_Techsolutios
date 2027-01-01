import { Prisma, type PrismaClient } from "@prisma/client";

import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { closeDailiesInReleaseTransaction } from "../charging/charge.accrual.service.js";
import { PrismaChargeRepository } from "../charging/charge-prisma.repository.js";
import { assertPhysicalExitAllowedTx } from "../impound/impound-renajud.js";
import { YardTransferReader } from "../impound/impound-yard-transfer.js";
import type { ImpoundStatus } from "../impound/impound.types.js";
import { PrismaReleaseRepository } from "../release/release-prisma.repository.js";
import { assertSaleChargeContext, assertSaleDailiesAccrued, auctionDailiesAfterStop, reverseAuctionDailies } from "./auction.repository.js";
import { auctionDailyStop } from "./auction-daily-stop.js";
import { checkAuctionDateTx, refuseAuctionDate } from "./auction-date-eligibility.js";
import { PrismaAuctionSettledWithdrawal, type PrismaExecutor } from "./auction-settled-withdrawal-prisma.js";
import {
  AuctionError,
  type AuctionOutcome,
  type AuctionResultDifferenceDecision,
  type AuctionResultDifferenceProposal,
  type AuctionResultDifferenceRecord,
  type AuctionResultDifferenceRepository,
} from "./auction.types.js";

// B-LEILAO-ENVIO-E-RETORNO (V2) — persistência da diferença de resultado. A decisão do conjunto roda numa transação
// só, com os processos travados em ordem de identificador (FOR UPDATE): falhou uma, nenhuma muda (CA-E08). A
// confirmação atualiza a linha da venda (liquidação, documento, saldo e telas leem todos dela — C-105), guarda o
// valor antigo na tabela e na cadeia (AUCTION_RESULT_CORRECTED) e, no vendido→sem lance, solta o veículo e
// descongela para o motor relançar as diárias uma vez.

const OUTCOMES = new Set(["SOLD", "DESERTED", "NO_PAYMENT"]);

function decimalText(value: Prisma.Decimal | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return new Prisma.Decimal(value).toFixed(2);
}

type DifferenceRow = {
  id: string;
  tenant_id: string;
  event_id: string;
  process_id: string;
  round_number: number;
  import_id: string | null;
  import_row_number: number | null;
  saved_outcome: string;
  saved_sold_amount: Prisma.Decimal | string | null;
  saved_winner_ref: string | null;
  saved_sale_note_reference: string | null;
  proposed_outcome: string;
  proposed_sold_amount: Prisma.Decimal | string | null;
  proposed_winner_ref: string | null;
  proposed_sale_note_reference: string | null;
  changed_fields: string[];
  status: string;
  proposed_by: string | null;
  proposed_at: Date;
  decided_by: string | null;
  decided_at: Date | null;
  decision_reason: string | null;
  same_person_reason: string | null;
};

function mapDifference(row: DifferenceRow): AuctionResultDifferenceRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    eventId: row.event_id,
    processId: row.process_id,
    roundNumber: row.round_number,
    ...(row.import_id ? { importId: row.import_id } : {}),
    ...(row.import_row_number !== null ? { importRowNumber: row.import_row_number } : {}),
    savedOutcome: row.saved_outcome as AuctionOutcome,
    ...(row.saved_sold_amount !== null ? { savedSoldAmount: decimalText(row.saved_sold_amount) } : {}),
    ...(row.saved_winner_ref !== null ? { savedWinnerRef: row.saved_winner_ref } : {}),
    ...(row.saved_sale_note_reference !== null ? { savedSaleNoteReference: row.saved_sale_note_reference } : {}),
    proposedOutcome: row.proposed_outcome as AuctionOutcome,
    ...(row.proposed_sold_amount !== null ? { proposedSoldAmount: decimalText(row.proposed_sold_amount) } : {}),
    ...(row.proposed_winner_ref !== null ? { proposedWinnerRef: row.proposed_winner_ref } : {}),
    ...(row.proposed_sale_note_reference !== null ? { proposedSaleNoteReference: row.proposed_sale_note_reference } : {}),
    changedFields: row.changed_fields,
    status: row.status as AuctionResultDifferenceRecord["status"],
    ...(row.proposed_by ? { proposedBy: row.proposed_by } : {}),
    proposedAt: row.proposed_at,
    ...(row.decided_by ? { decidedBy: row.decided_by } : {}),
    ...(row.decided_at ? { decidedAt: row.decided_at } : {}),
    ...(row.decision_reason !== null ? { decisionReason: row.decision_reason } : {}),
    ...(row.same_person_reason !== null ? { samePersonReason: row.same_person_reason } : {}),
  };
}

class TxRepository extends PrismaAuctionSettledWithdrawal {
  async createPendingTx(proposal: AuctionResultDifferenceProposal): Promise<AuctionResultDifferenceRecord> {
    const pending = await this.client.$queryRaw<DifferenceRow[]>`
      SELECT * FROM auction_result_differences
      WHERE tenant_id = ${proposal.tenantId}::uuid AND process_id = ${proposal.processId}::uuid
        AND round_number = ${proposal.roundNumber} AND status = 'PENDING'
      LIMIT 1`;
    if (pending[0]) return mapDifference(pending[0]);
    const id = (await this.client.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auction_result_differences (
        tenant_id, event_id, process_id, round_number, import_id, import_row_number,
        saved_outcome, saved_sold_amount, saved_winner_ref, saved_sale_note_reference,
        proposed_outcome, proposed_sold_amount, proposed_winner_ref, proposed_sale_note_reference,
        changed_fields, status, proposed_by, proposed_at
      ) VALUES (
        ${proposal.tenantId}::uuid, ${proposal.eventId}::uuid, ${proposal.processId}::uuid, ${proposal.roundNumber},
        ${proposal.importId ?? null}::uuid, ${proposal.importRowNumber ?? null},
        ${proposal.saved.outcome}, ${proposal.saved.soldAmount ?? null}, ${proposal.saved.winnerRef ?? null}, ${proposal.saved.saleNoteReference ?? null},
        ${proposal.proposed.outcome}, ${proposal.proposed.soldAmount ?? null}, ${proposal.proposed.winnerRef ?? null}, ${proposal.proposed.saleNoteReference ?? null},
        ${[...proposal.changedFields]}::text[], 'PENDING', ${proposal.proposedBy ?? null}::uuid, ${proposal.proposedAt}
      )
      ON CONFLICT DO NOTHING
      RETURNING id`) as Array<{ id: string }>;
    if (id.length === 0) {
      const raced = await this.client.$queryRaw<DifferenceRow[]>`
        SELECT * FROM auction_result_differences
        WHERE tenant_id = ${proposal.tenantId}::uuid AND process_id = ${proposal.processId}::uuid
          AND round_number = ${proposal.roundNumber} AND status = 'PENDING' LIMIT 1`;
      if (raced[0]) return mapDifference(raced[0]);
      throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_race", "A concurrent result difference raced this one; retry.");
    }
    const [created] = await this.client.$queryRaw<DifferenceRow[]>`
      SELECT * FROM auction_result_differences WHERE tenant_id = ${proposal.tenantId}::uuid AND id = ${id[0]!.id}::uuid`;
    return mapDifference(created!);
  }

  async decideAllTx(ordered: readonly AuctionResultDifferenceRecord[], decision: AuctionResultDifferenceDecision): Promise<void> {
    if (ordered.length === 0) return;
    const tenantId = ordered[0]!.tenantId;
    // Trava os processos em ordem de identificador: dois conjuntos concorrentes não deadlockam e a ordem é uma só.
    const processIds = [...new Set(ordered.map((difference) => difference.processId))].sort();
    const locked = new Map<string, { status: string; frozen_at: Date | null; yard_id: string | null; custody_seq_head: number; custody_hash_head: string | null }>();
    for (const processId of processIds) {
      const row = await this.lockProcess(tenantId, processId);
      if (!row) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
      locked.set(processId, row);
    }
    for (const difference of [...ordered].sort((left, right) => left.processId.localeCompare(right.processId) || left.roundNumber - right.roundNumber)) {
      const [row] = await this.client.$queryRaw<DifferenceRow[]>`
        SELECT * FROM auction_result_differences
        WHERE tenant_id = ${tenantId}::uuid AND id = ${difference.id}::uuid FOR UPDATE`;
      if (!row) throw new AuctionError(404, "AUCTION_RESULT_DIFFERENCE_NOT_FOUND", "result_difference_not_found", "Result difference was not found.");
      if (row.status !== "PENDING") {
        throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_not_pending", "The result difference was already decided; reload and retry.");
      }
      const process = locked.get(difference.processId)!;
      // Dinheiro já acertado (liquidação do leiloeiro): a diferença fica pendente e visível; resolve-se no acerto (L17).
      const settled = await this.client.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM custody_events
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${difference.processId}::uuid
          AND type IN ('AUCTION_SETTLEMENT', 'SETTLEMENT')`;
      if (Number(settled[0]?.n ?? 0) > 0) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_settled", "The auction money was already settled; the correction stays pending for the settlement review.");
      }
      if (decision.decision === "reject") {
        await this.markDecided(row.id, tenantId, decision, "REJECTED");
        continue;
      }
      await this.applyConfirmed(row, process, decision);
    }
  }

  private async markDecided(id: string, tenantId: string, decision: AuctionResultDifferenceDecision, status: "CONFIRMED" | "REJECTED"): Promise<void> {
    await this.client.$executeRaw`
      UPDATE auction_result_differences
      SET status = ${status}, decided_by = ${decision.actorId ?? null}::uuid, decided_at = ${decision.occurredAt},
          decision_reason = ${decision.reason}, same_person_reason = ${decision.samePersonReason ?? null}, updated_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND status = 'PENDING'`;
  }

  private async applyConfirmed(row: DifferenceRow, process: { status: string; frozen_at: Date | null; yard_id: string | null; custody_seq_head: number; custody_hash_head: string | null }, decision: AuctionResultDifferenceDecision): Promise<void> {
    const tenantId = row.tenant_id;
    const [attempt] = await this.client.$queryRaw<Array<{ id: string; outcome: string; sold_amount: Prisma.Decimal | string | null; winner_ref: string | null; sale_note_reference: string | null; auctioned_on: Date | null }>>`
      SELECT id, outcome, sold_amount, winner_ref, sale_note_reference, auctioned_on FROM auction_attempts
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${row.process_id}::uuid AND round_number = ${row.round_number}
      FOR UPDATE`;
    if (!attempt) throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_stale", "The recorded round was not found; the difference is stale.");
    // A venda mudou desde a proposta (outra correção, falta de pagamento): o conjunto inteiro recusa, nada muda.
    if (attempt.outcome !== row.saved_outcome
      || decimalText(attempt.sold_amount) !== decimalText(row.saved_sold_amount)
      || (attempt.winner_ref ?? null) !== (row.saved_winner_ref ?? null)
      || (attempt.sale_note_reference ?? null) !== (row.saved_sale_note_reference ?? null)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_stale", "The recorded result changed since the proposal; resend the sheet.");
    }
    const from = row.saved_outcome;
    const to = row.proposed_outcome;
    const chargeInput = {
      tenantId,
      processId: row.process_id,
      expectedFrom: "LOTTED" as const,
      roundNumber: row.round_number,
      occurredAt: decision.occurredAt,
      actorId: decision.actorId,
    };
    if (from === "SOLD" && to === "DESERTED") {
      // Veículo já entregue ou fora da venda: apagar a venda deixaria a entrega sem origem.
      if (process.status !== "AUCTIONED" && process.status !== "AUCTION_CLOSED") {
        throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "The vehicle moved on; the correction cannot be confirmed.");
      }
      const [lockedEntry] = await this.client.$queryRaw<Array<{ locked_at: Date | null; entered_at: Date | null }>>`
        SELECT billing_entry_locked_at AS locked_at, billing_entered_at AS entered_at FROM impound_processes
        WHERE tenant_id = ${tenantId}::uuid AND id = ${row.process_id}::uuid`;
      // Vendido → sem lance: desfaz a venda, solta o veículo e descongela; as diárias são relançadas uma vez pelo motor.
      await this.client.$executeRaw`
        UPDATE auction_attempts
        SET outcome = 'DESERTED', sold_amount = NULL, winner_ref = NULL, sale_note_reference = NULL, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${attempt.id}::uuid`;
      await assertPhysicalExitAllowedTx(this.client, { tenantId, processId: row.process_id, from: { status: process.status as ImpoundStatus }, to: { status: "LOTTED" } }, new YardTransferReader(this.client)); // renajud result correction lotted prisma
      await this.client.$executeRaw`
        UPDATE impound_processes
        SET status = 'LOTTED', frozen_at = NULL, billing_entry_locked_at = NULL, billing_entered_at = NULL, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${row.process_id}::uuid`;
      // Venda encerrada que reabre solta a data presa da cobrança; as diárias se acertam da data presa para a corrigida.
      const reopenedEntry = lockedEntry?.locked_at ? { previousEnteredAt: lockedEntry.entered_at ?? undefined } : undefined;
      assertSaleDailiesAccrued(await closeDailiesInReleaseTransaction({ ...chargeInput, reopenedEntry }, this.client));
    } else if (from !== "SOLD" && to === "SOLD") {
      // Sem lance → vendido: só se o veículo ainda está no pátio, sem quitação, sem liberação aberta e fora de outro lote.
      const correctableStatus = process.status === "LOTTED" || (from === "DESERTED" && process.status === "ACTIVE_CUSTODY");
      if (!correctableStatus || process.frozen_at !== null ||
        await new PrismaReleaseRepository(this.client).hasActiveRelease(tenantId, row.process_id)) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "The vehicle moved on; the correction cannot be confirmed.");
      }
      const [elsewhere] = await this.client.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM auction_lots
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${row.process_id}::uuid
          AND status = 'PLANNED' AND withdrawn_at IS NULL AND event_id <> ${row.event_id}::uuid`;
      if (Number(elsewhere?.n ?? 0) > 0) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "The vehicle is in another lot; the correction cannot be confirmed.");
      }
      const [newer] = await this.client.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM auction_attempts
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${row.process_id}::uuid AND round_number > ${row.round_number}`;
      if (Number(newer?.n ?? 0) > 0) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "A newer round was recorded; the correction cannot be confirmed.");
      }
      const auctionedOn = attempt.auctioned_on ?? await this.eventAuctionOn(tenantId, row.event_id);
      if (!auctionedOn) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "The auction day is unknown; the correction cannot be confirmed.");
      }
      // Corrigir para vendido também registra uma venda: vale a mesma conferência do prazo legal.
      const dateCheck = await checkAuctionDateTx(this.client, tenantId, row.process_id, auctionedOn.toISOString().slice(0, 10));
      refuseAuctionDate(dateCheck.reasons.length ? [dateCheck] : []);
      const timezone = await this.yardTimezone(tenantId, process.yard_id);
      const saleStopAt = auctionDailyStop({ auctionOn: auctionedOn.toISOString().slice(0, 10), timezone });
      const charges = new PrismaChargeRepository(this.client);
      const context = await charges.loadAccrualContext(tenantId, row.process_id);
      assertSaleChargeContext(context);
      const excess = await auctionDailiesAfterStop(charges, chargeInput, saleStopAt, context);
      await reverseAuctionDailies(charges, chargeInput, excess);
      assertSaleDailiesAccrued(await closeDailiesInReleaseTransaction({ ...chargeInput, occurredAt: saleStopAt }, this.client));
      await this.client.$executeRaw`
        UPDATE auction_attempts
        SET outcome = 'SOLD', sold_amount = ${row.proposed_sold_amount ?? null}, winner_ref = ${row.proposed_winner_ref ?? null},
            sale_note_reference = ${row.proposed_sale_note_reference ?? null}, auctioned_on = ${auctionedOn}, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${attempt.id}::uuid`;
      await assertPhysicalExitAllowedTx(this.client, { tenantId, processId: row.process_id, from: { status: process.status as ImpoundStatus }, to: { status: "AUCTIONED" } }, new YardTransferReader(this.client)); // renajud result correction auctioned prisma
      await this.client.$executeRaw`
        UPDATE impound_processes SET status = 'AUCTIONED', frozen_at = ${saleStopAt}, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${row.process_id}::uuid`;
    } else if (from === "SOLD" && to === "SOLD") {
      // Correção de valor/arrematante/nota: a linha da venda é atualizada porque tudo lê dela (C-105).
      await this.client.$executeRaw`
        UPDATE auction_attempts
        SET sold_amount = ${row.proposed_sold_amount ?? null}, winner_ref = ${row.proposed_winner_ref ?? null},
            sale_note_reference = ${row.proposed_sale_note_reference ?? null}, updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${attempt.id}::uuid`;
    } else {
      throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_unsupported", "This correction is not supported; resend the sheet.");
    }
    await this.markDecided(row.id, tenantId, decision, "CONFIRMED");
    // Cadeia de custódia: o valor antigo fica na tabela e no evento. §2.8: arrematante e nota só pelo nome do campo.
    const currentHead = (await this.lockProcess(tenantId, row.process_id))!;
    await this.appendEventTx(tenantId, row.process_id, currentHead, {
      type: "AUCTION_RESULT_CORRECTED",
      payload: {
        round: row.round_number,
        difference_id: row.id,
        changed: row.changed_fields,
        from: { outcome: from, sold_amount: decimalText(row.saved_sold_amount) ?? null },
        to: { outcome: to, sold_amount: decimalText(row.proposed_sold_amount) ?? null },
        reason: decision.reason,
      },
      occurredAt: decision.occurredAt,
      actorId: decision.actorId,
    });
  }

  private async eventAuctionOn(tenantId: string, eventId: string): Promise<Date | null> {
    const [event] = await this.client.$queryRaw<Array<{ auction_on: Date }>>`
      SELECT auction_on FROM auction_events WHERE tenant_id = ${tenantId}::uuid AND id = ${eventId}::uuid`;
    return event?.auction_on ?? null;
  }

  private async yardTimezone(tenantId: string, yardId: string | null): Promise<string> {
    if (!yardId) return "America/Sao_Paulo";
    const [yard] = await this.client.$queryRaw<Array<{ timezone: string | null }>>`
      SELECT timezone FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid`;
    return yard?.timezone ?? "America/Sao_Paulo";
  }
}

export class PrismaAuctionResultDifferenceRepository implements AuctionResultDifferenceRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  createPending(proposal: AuctionResultDifferenceProposal): Promise<AuctionResultDifferenceRecord> {
    return withTenantRls(this.prismaClient, proposal.tenantId, (tx) => new TxRepository(tx).createPendingTx(proposal));
  }

  async listPendingByEvent(tenantId: string, eventId: string): Promise<readonly AuctionResultDifferenceRecord[]> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      const rows = await tx.$queryRaw<DifferenceRow[]>`
        SELECT * FROM auction_result_differences
        WHERE tenant_id = ${tenantId}::uuid AND event_id = ${eventId}::uuid AND status = 'PENDING'
        ORDER BY process_id, round_number`;
      return rows.map(mapDifference);
    });
  }

  async listByIds(tenantId: string, ids: readonly string[]): Promise<readonly AuctionResultDifferenceRecord[]> {
    if (ids.length === 0) return [];
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<DifferenceRow[]>`
        SELECT * FROM auction_result_differences
        WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${[...ids]}::uuid[])
        ORDER BY process_id, round_number`;
      return rows.map(mapDifference);
    });
  }

  async hasPendingForProcess(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM auction_result_differences
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND status = 'PENDING'`;
      return Number(row?.n ?? 0) > 0;
    });
  }

  decideAllTx(ordered: readonly AuctionResultDifferenceRecord[], decision: AuctionResultDifferenceDecision): Promise<void> {
    const tenantId = ordered[0]?.tenantId;
    if (!tenantId) return Promise.resolve();
    return this.prismaClient.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      return new TxRepository(tx).decideAllTx(ordered, decision);
    }, { maxWait: 5_000, timeout: 60_000 });
  }
}

export function assertNoPendingDifferenceQuery(tenantId: string, processId: string): Prisma.Sql {
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM auction_result_differences d
    WHERE d.tenant_id = ${tenantId}::uuid AND d.process_id = ${processId}::uuid AND d.status = 'PENDING')`;
}

export function outcomeGuard(value: string): void {
  if (!OUTCOMES.has(value)) throw new AuctionError(422, "AUCTION_INVALID", "outcome_invalid", `Invalid outcome: ${value}`);
}
