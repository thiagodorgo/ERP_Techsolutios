import {
  AuctionError,
  type AuctionResultDifferenceDecision,
  type AuctionResultDifferenceProposal,
  type AuctionResultDifferenceRecord,
  type AuctionResultDifferenceRepository,
} from "./auction.types.js";
import { canReadNonDebtMoney } from "../core-saas/permissions/money-visibility.js";
import { isBelowInternalSaleMinimum, isBelowMinBid, MINIMUM_AUCTION_SALE_AMOUNT } from "./auction.validators.js";
import { canAccessScopedResource, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";

// B-LEILAO-ENVIO-E-RETORNO (V2) — a correção do resultado confirmada por outra pessoa. Quem propôs a diferença (o
// reenvio) não a confirma: 409 self_confirmation_forbidden, pelo mesmo mecanismo de segunda pessoa que já existe
// (#1085). Exceção E2.5: o gestor do grupo (alcance da organização inteira + permissão do ato), COM motivo, decide
// a própria proposta; o motivo fica gravado na linha. O conjunto é decidido num ato só, com os processos travados em
// ordem de identificador (CA-E08): falhou uma, nenhuma muda.

export type AuctionResultDifferenceActor = {
  readonly tenantId: string;
  readonly userId?: string;
  readonly permissions?: readonly string[];
};

export type ResultDifferencePorts = {
  // Pátio do veículo (alcance): uma diferença fora do alcance recusa o conjunto inteiro com 404.
  readonly processYard: (tenantId: string, processId: string) => Promise<string | undefined>;
  readonly isGroupManager?: (tenantId: string, userId: string, at: Date) => Promise<boolean>;
  // Edital da rodada: na venda interna, a reserva também vale para o valor corrigido.
  readonly saleRules?: (tenantId: string, processId: string, roundNumber: number) => Promise<ResultSaleRules | undefined>;
  readonly describeVehicle?: (tenantId: string, processId: string) => Promise<{ readonly plate?: string | null; readonly vehicle?: string | null } | undefined>;
};

export type ResultSaleRules = { readonly conduct?: string; readonly minBidAmount?: string };

export type ResultDifferenceView = {
  readonly id: string;
  readonly event_id: string;
  readonly process_id: string;
  readonly round_number: number;
  readonly saved: { readonly outcome: string; readonly sold_amount?: string | null };
  readonly proposed: { readonly outcome: string; readonly sold_amount?: string | null };
  readonly changed: readonly string[];
  readonly status: string;
  readonly proposed_at: string;
  readonly plate: string | null;
  readonly vehicle: string | null;
  readonly is_mine: boolean;
};

// §2.8/CA-E16: a listagem pública mostra resultado, valor e nomes de campo; arrematante e nota só pelo nome do campo.
// Quem não vê valores do leilão recebe o valor vazio, como na lista do retorno.
export function toResultDifferenceView(
  row: AuctionResultDifferenceRecord,
  reader: { readonly userId?: string; readonly seesMoney: boolean },
  vehicle?: { readonly plate?: string | null; readonly vehicle?: string | null },
): ResultDifferenceView {
  const amount = (value: string | undefined) => (reader.seesMoney ? value ?? null : null);
  return {
    id: row.id,
    event_id: row.eventId,
    process_id: row.processId,
    round_number: row.roundNumber,
    saved: { outcome: row.savedOutcome, sold_amount: amount(row.savedSoldAmount) },
    proposed: { outcome: row.proposedOutcome, sold_amount: amount(row.proposedSoldAmount) },
    changed: row.changedFields,
    status: row.status,
    proposed_at: row.proposedAt.toISOString(),
    plate: vehicle?.plate ?? null,
    vehicle: vehicle?.vehicle ?? null,
    is_mine: reader.userId !== undefined && row.proposedBy === reader.userId,
  };
}

function selfConfirmation(): AuctionError {
  return new AuctionError(409, "AUCTION_CONFLICT", "self_confirmation_forbidden", "Who sent the result cannot confirm the correction.");
}

export function resultReasonInvalid(): AuctionError {
  return new AuctionError(422, "AUCTION_INVALID", "reason_invalid", "A reason of 1 to 500 characters is required.");
}

function samePersonReasonRequired(): AuctionError {
  return new AuctionError(422, "AUCTION_INVALID", "same_person_reason_required", "A valid reason is required for this exception.");
}

// Quem não vê os valores não tem o que conferir (a mesma regra da conferência do retorno).
export function assertSeesSaleMoney(actor: AuctionResultDifferenceActor): void {
  if (!canReadNonDebtMoney(actor.permissions ?? [])) {
    throw new AuctionError(403, "FORBIDDEN", "return_review_requires_money", "Conferir o resultado exige ver os valores do leilão.");
  }
}

// A correção não abre atalho para o piso da venda: R$ 100,00 sempre e, na venda interna, a reserva do edital.
export function assertCorrectedSaleAmount(soldAmount: string | undefined, rules: ResultSaleRules | undefined): void {
  const below = rules && rules.conduct !== "AUCTIONEER"
    ? isBelowInternalSaleMinimum(soldAmount, rules.minBidAmount)
    : isBelowMinBid(soldAmount, MINIMUM_AUCTION_SALE_AMOUNT);
  if (below) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "sale_below_min_bid", "The corrected amount is below the minimum allowed for this sale.");
}

function differenceNotFound(): AuctionError {
  return new AuctionError(404, "AUCTION_RESULT_DIFFERENCE_NOT_FOUND", "result_difference_not_found", "Result difference was not found.");
}

export class AuctionResultDifferenceService {
  constructor(
    private readonly repository: AuctionResultDifferenceRepository,
    private readonly ports: ResultDifferencePorts,
  ) {}

  createPending(proposal: AuctionResultDifferenceProposal): Promise<AuctionResultDifferenceRecord> {
    return this.repository.createPending(proposal);
  }

  // Correção pedida na tela: já nasce dentro das regras da venda, e nunca se mistura com outra ainda sem decisão.
  async propose(proposal: AuctionResultDifferenceProposal): Promise<{ readonly id: string; readonly created: boolean }> {
    const { tenantId, processId, roundNumber, proposed } = proposal;
    if (proposed.outcome === "SOLD") assertCorrectedSaleAmount(proposed.soldAmount, await this.ports.saleRules?.(tenantId, processId, roundNumber));
    const row = await this.repository.createPending(proposal);
    // Já havia uma pendente: só a repetição do mesmo pedido, pela mesma pessoa, responde como sucesso.
    const same = row.proposedBy === proposal.proposedBy && row.proposedOutcome === proposed.outcome
      && Number(row.proposedSoldAmount ?? 0) === Number(proposed.soldAmount ?? 0);
    if (!same) throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_pending", "Another correction of this result is still waiting for a decision.");
    return { id: row.id, created: row.proposedAt.getTime() === proposal.proposedAt.getTime() };
  }

  async list(actor: AuctionResultDifferenceActor, eventId: string, scope: EffectiveUserAccessScope | undefined): Promise<{ readonly differences: readonly ResultDifferenceView[] }> {
    const rows = await this.repository.listPendingByEvent(actor.tenantId, eventId);
    const visible: ResultDifferenceView[] = [];
    const reader = { userId: actor.userId, seesMoney: canReadNonDebtMoney(actor.permissions ?? []) };
    for (const row of rows) {
      if (!(await this.inScope(actor, row.processId, scope))) continue; // só as dos pátios da pessoa
      visible.push(toResultDifferenceView(row, reader, await this.ports.describeVehicle?.(actor.tenantId, row.processId)));
    }
    return { differences: visible };
  }

  async decide(
    actor: AuctionResultDifferenceActor,
    eventId: string,
    scope: EffectiveUserAccessScope | undefined,
    body: { readonly differenceIds: readonly string[]; readonly decision: "confirm" | "reject"; readonly reason: string },
  ): Promise<{ readonly decided: number; readonly status: string }> {
    if (body.differenceIds.length === 0) {
      throw new AuctionError(422, "AUCTION_INVALID", "difference_ids_required", "At least one difference id is required.");
    }
    const unique = [...new Set(body.differenceIds)];
    const found = await this.repository.listByIds(actor.tenantId, unique);
    if (found.length !== unique.length) throw differenceNotFound();
    for (const difference of found) if (difference.eventId !== eventId) throw differenceNotFound();
    for (const difference of found) {
      if (difference.status !== "PENDING") {
        throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_not_pending", "The result difference was already decided; reload and retry.");
      }
      // Uma diferença fora do alcance recusa o conjunto inteiro, 404 igual ao inexistente.
      if (!(await this.inScope(actor, difference.processId, scope))) throw differenceNotFound();
      // E2.5: só o gestor do grupo (organização inteira + permissão do ato), COM motivo, decide a própria proposta.
      const allowed = difference.proposedBy === actor.userId
        && actor.userId !== undefined && scope?.organizationWide === true
        && (await this.ports.isGroupManager?.(actor.tenantId, actor.userId, new Date())) === true;
      if (!allowed) {
        if (difference.proposedBy === actor.userId) throw selfConfirmation();
      } else if (!body.reason.trim()) throw samePersonReasonRequired();
    }
    if (!body.reason.trim()) throw resultReasonInvalid();
    if (body.decision === "confirm") {
      for (const { tenantId, processId, roundNumber, proposedOutcome, proposedSoldAmount } of found) {
        if (proposedOutcome === "SOLD") assertCorrectedSaleAmount(proposedSoldAmount, await this.ports.saleRules?.(tenantId, processId, roundNumber));
      }
    }
    // Trava em ordem de identificador: o repositório decide o conjunto numa transação só (M-E10).
    const ordered = [...found].sort((left, right) => left.processId.localeCompare(right.processId) || left.roundNumber - right.roundNumber);
    const samePerson = ordered.some((difference) => difference.proposedBy === actor.userId);
    const decision: AuctionResultDifferenceDecision = {
      decision: body.decision,
      reason: body.reason.trim(),
      ...(actor.userId ? { actorId: actor.userId } : {}),
      occurredAt: new Date(),
      ...(samePerson ? { samePersonReason: body.reason.trim() } : {}),
    };
    await this.applyDecision(ordered, decision);
    return { decided: ordered.length, status: body.decision === "confirm" ? "CONFIRMED" : "REJECTED" };
  }

  // O conjunto inteiro numa transação só (M-E10): dividir em chamadas por diferença quebra a atomicidade do CA-E08.
  private applyDecision(ordered: readonly AuctionResultDifferenceRecord[], decision: AuctionResultDifferenceDecision): Promise<void> {
    return this.repository.decideAllTx(ordered, decision);
  }

  hasPendingForProcess(tenantId: string, processId: string): Promise<boolean> {
    return this.repository.hasPendingForProcess(tenantId, processId);
  }

  private async inScope(actor: AuctionResultDifferenceActor, processId: string, scope: EffectiveUserAccessScope | undefined): Promise<boolean> {
    if (!scope || scope.organizationWide) return true;
    const yardId = await this.ports.processYard(actor.tenantId, processId);
    if (yardId === undefined) return false;
    return canAccessScopedResource(scope, { yardId });
  }
}
