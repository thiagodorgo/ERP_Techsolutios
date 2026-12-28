import { randomUUID } from "node:crypto";

import { centsToMoney, moneyToCents } from "../charging/charge.validators.js";
import type { CanonicalValue } from "../impound/impound.types.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { findActiveSoldRound, type AuctionRepository } from "./auction.repository.js";
import {
  AuctionSettlementError,
  legacySaleSettlementError,
  type CascadeAllocation,
  type CascadeClaim,
  type CascadeResult,
  type DistributeSettlementInput,
  type DistributeSettlementResult,
  type Settlement,
  type SettlementAllocation,
  type SettlementCycleInput,
  type SettlementCyclePhase,
  type SettlementCycleResult,
  type SettlementStatus,
  type SettlementView,
} from "./auction.settlement.types.js";

// ── I7 — motor PURO da cascata §6º (CENTAVOS INTEIROS EXATOS, ZERO float, ZERO arredondamento) ─────────────────
// remaining=hammer; para cada claim NA ORDEM LEGAL: alloc=min(remaining, claim); remaining-=alloc. ownerBalance=
// remaining (SEMPRE, mesmo 0). Σ(allocations.amount) + ownerBalance == hammer POR CONSTRUÇÃO (subtração inteira).
// Insuficiência (hammer < Σclaims): os tiers inferiores recebem parcial/zero e ownerBalance=0; shortfall (informativo)
// = max(0, Σclaims − hammer), NÃO é uma allocation. claimCents é saneado (>=0, inteiro) — defesa em profundidade.
export function distributeCascade(hammerCents: number, claims: readonly CascadeClaim[]): CascadeResult {
  const hammer = Math.max(0, Math.trunc(hammerCents));
  let remaining = hammer;
  let totalClaims = 0;
  const allocations: CascadeAllocation[] = [];
  for (const claim of claims) {
    const claimCents = Math.max(0, Math.trunc(claim.claimCents));
    totalClaims += claimCents;
    const amountCents = Math.min(remaining, claimCents);
    remaining -= amountCents;
    allocations.push({ kind: claim.kind, amountCents, claimCents });
  }
  return {
    allocations,
    ownerBalanceCents: remaining, // resíduo — o SALDO ao ex-dono (§12)
    shortfallCents: Math.max(0, totalClaims - hammer),
  };
}

// Σ das allocations (tiers) + ownerBalance em centavos — a CHECAGEM de I7 (deve == hammer). Reusada pelo motor e pela
// asserção belt-and-suspenders sob o lock (InMemory + Prisma).
export function sumAllocationCents(allocations: readonly CascadeAllocation[], ownerBalanceCents: number): number {
  return allocations.reduce((acc, allocation) => acc + allocation.amountCents, 0) + ownerBalanceCents;
}

export function assertInternalConduct(round: { readonly roundNumber: number } | { readonly conduct: string } | undefined): void {
  if (round && "conduct" in round && round.conduct === "AUCTIONEER") {
    throw new AuctionSettlementError(409, "SETTLEMENT_GUARD_FAILED", "auction_conduct_external", "The auctioneer handles distribution for this round.");
  }
}

// Payload canônico do CustodyEvent AUCTION_SETTLEMENT (I2). §allowlist §2.8 ESTRITA: { event, soldRound, hammer
// (STRING), breakdown:[{kind, amount(STRING)}], ownerBalance(STRING) } — ZERO PII/tenant_id/reference bruta. Dinheiro
// como string (canonicalJson exige money string); soldRound inteiro. breakdown ORDENADO (ordem §6º) p/ determinismo.
export function buildSettlementEventPayload(
  soldRound: number,
  hammerCents: number,
  allocations: readonly CascadeAllocation[],
  ownerBalanceCents: number,
): CanonicalValue {
  return {
    event: "auction_settlement",
    soldRound,
    hammer: centsToMoney(hammerCents),
    breakdown: allocations.map((allocation) => ({ kind: allocation.kind, amount: centsToMoney(allocation.amountCents) })),
    ownerBalance: centsToMoney(ownerBalanceCents),
  };
}

// Ω5P PR-14b — payload canônico do CustodyEvent AUCTION_SETTLEMENT do CICLO do saldo (I2). §allowlist §2.8 ESTRITA:
// { event, phase, settlementId } — ZERO PII do ex-dono/recebedor (o claim_recipient_ref JAMAIS entra aqui; vive só na
// tabela RLS'd). settlementId (UUID interno do sistema, NÃO PII) correlaciona o evento à liquidação. Distingue-se do
// evento de DISTRIBUIÇÃO do 14a pela presença do campo `phase` (o 14a não tem phase).
export function buildSettlementCycleEventPayload(phase: SettlementCyclePhase, settlementId: string): CanonicalValue {
  return { event: "auction_settlement", phase, settlementId };
}

// Ω5P PR-14b — GATE PURO do ciclo do saldo (reusado por InMemory e Prisma — fonte ÚNICA, sem divergência). Devolve o
// status-alvo ou LANÇA o 409 com o reason DISTINTO. Precedência: estado errado → saldo zero → prazo. As duas transições
// são MUTUAMENTE EXCLUSIVAS a partir de DISTRIBUTED (um settlement já BALANCE_CLAIMED/BALANCE_REVERTED_FUNSET falha o
// 1º check → wrong_state), o que também garante a IDEMPOTÊNCIA (2º claim → 409, não duplica evento). expiresAt nulo é
// tratado como "sem prazo atingido": claim permitido (dentro da janela), funset bloqueado (nunca reverte sem prazo).
export function resolveBalanceCycleTransition(
  phase: SettlementCyclePhase,
  settlement: Pick<Settlement, "status" | "ownerBalanceAmount" | "ownerClaimExpiresAt">,
  now: Date,
): SettlementStatus {
  const ownerBalanceCents = settlement.ownerBalanceAmount ? moneyToCents(settlement.ownerBalanceAmount) : 0;
  const expiresAt = settlement.ownerClaimExpiresAt;
  const isExpired = expiresAt !== undefined && now.getTime() >= expiresAt.getTime();
  if (phase === "CLAIM") {
    if (settlement.status !== "DISTRIBUTED") {
      throw new AuctionSettlementError(409, "SETTLEMENT_CONFLICT", "balance_claim_wrong_state", "The balance can only be claimed from a distributed settlement.");
    }
    if (ownerBalanceCents <= 0) {
      throw new AuctionSettlementError(409, "SETTLEMENT_CONFLICT", "balance_zero", "There is no owner balance to claim.");
    }
    if (isExpired) {
      throw new AuctionSettlementError(409, "SETTLEMENT_CONFLICT", "balance_claim_expired", "The claim window has expired; the balance reverts to the fund.");
    }
    return "BALANCE_CLAIMED";
  }
  // FUNSET_REVERSION
  if (settlement.status !== "DISTRIBUTED") {
    throw new AuctionSettlementError(409, "SETTLEMENT_CONFLICT", "funset_wrong_state", "Only a distributed settlement's balance can revert to the fund.");
  }
  if (ownerBalanceCents <= 0) {
    throw new AuctionSettlementError(409, "SETTLEMENT_CONFLICT", "balance_zero", "There is no owner balance to revert.");
  }
  if (!isExpired) {
    throw new AuctionSettlementError(409, "SETTLEMENT_CONFLICT", "funset_not_yet_due", "The claim window is still open; the balance cannot revert yet.");
  }
  return "BALANCE_REVERTED_FUNSET";
}

// B-LEG-M06-05b — evidência mínima da saída pela RETIRADA DO ARREMATANTE (estrutural: casa com AuctionPickupState da
// memória/serviço e com as linhas cruas auction_pickups/auction_pickup_authorizations do Prisma, sem mapeamento).
export type WinnerPickupExitEvidence = {
  readonly authorization?: { readonly id: string; readonly soldRound: number };
  readonly pickup?: { readonly authorizationId: string };
};

// B-LEG-M06-05b — PREDICADO PURO da saída pela retirada do arrematante DO MESMO leilão e arremate (fonte ÚNICA da
// regra, reusada pelo gate cedo do serviço, pela re-verificação de escrita da memória e pela re-verificação sob FOR
// UPDATE do Prisma — sem divergência). `soldRound` é a rodada SOLD EFETIVA (findActiveSoldRound) relida no ato.
// Aceita SÓ: retirada gravada (pickup); autorização gravada; autorização É a referenciada pela retirada (substituição
// pós-saída é bloqueada, mas o vínculo é conferido, não presumido); autorização da MESMA rodada da venda efetiva.
// `expectedSoldRound` (re-verificação na escrita): exige que a base NÃO mudou entre o gate e a gravação — a prova é
// relida, nunca herdada da pré-checagem. Falha em qualquer ponto ⇒ false ⇒ o MESMO 409 settlement_wrong_state.
export function provesWinnerPickupExitForSale(
  soldRound: number | undefined,
  evidence: WinnerPickupExitEvidence | undefined,
  expectedSoldRound?: number,
): boolean {
  if (soldRound === undefined || !evidence?.pickup || !evidence.authorization) return false;
  if (evidence.authorization.id !== evidence.pickup.authorizationId) return false;
  if (evidence.authorization.soldRound !== soldRound) return false;
  return expectedSoldRound === undefined || soldRound === expectedSoldRound;
}

// B-LEG-M06-05b — leitor da prova de saída pela retirada (getState re-deriva a venda efetiva; getPickupState traz a
// autorização vigente e a retirada). OPCIONAL: instância sem ele mantém o veto estrito (só AUCTION_CLOSED liquida).
export type AuctionSettlementAuctionDep = Pick<AuctionRepository, "getState" | "getPickupState">;

export type AuctionSettlementImpoundDep = Pick<ImpoundRepository, "appendEvent" | "findProcessById">;

export interface AuctionSettlementRepository {
  // Estado consultável (GET .../settlement): a liquidação + allocations ordenadas. undefined = sem liquidação.
  getByProcess(tenantId: string, processId: string): Promise<SettlementView | undefined>;
  // Distribuição ATÔMICA (POST .../settlement): sob FOR UPDATE — re-checa AUCTION_CLOSED + ausência de settlement +
  // re-deriva base I7 sob o lock + ASSERT Σ==hammer + INSERT settlement + N allocations + AUCTION_SETTLEMENT — 1 tx.
  distributeSettlementAtomic(input: DistributeSettlementInput): Promise<DistributeSettlementResult>;
  // Ω5P PR-14b — CICLO do saldo (POST .../settlement/claim-balance | revert-funset): sob FOR UPDATE do processo+settlement
  // — re-checa o gate (resolveBalanceCycleTransition) + UPDATE do status/timestamps + AUCTION_SETTLEMENT{phase} — 1 tx.
  // NÃO toca as allocations (Σ==hammer do 14a intacto). MUTUAMENTE EXCLUSIVAS + idempotentes por construção do gate.
  transitionBalanceAtomic(phase: SettlementCyclePhase, input: SettlementCycleInput): Promise<SettlementCycleResult>;
  reset?(): void;
}

// Constrói as N linhas de allocation (tiers §6º na ordem + OWNER_BALANCE ao fim) em cents→string. order_seq 1-based.
// Fonte ÚNICA compartilhada por InMemory e Prisma (mesma disciplina dos build*Payload do auction).
export function buildAllocationRows(
  input: DistributeSettlementInput,
  settlementId: string,
  now: Date,
): SettlementAllocation[] {
  const rows: SettlementAllocation[] = input.allocations.map((allocation, index) => ({
    id: randomUUID(),
    tenantId: input.tenantId,
    settlementId,
    processId: input.processId,
    orderSeq: index + 1,
    beneficiaryKind: allocation.kind,
    amount: centsToMoney(allocation.amountCents),
    claimAmount: centsToMoney(allocation.claimCents),
    createdAt: now,
  }));
  // OWNER_BALANCE SEMPRE gravado (mesmo 0), ao fim da cascata. É resíduo → NÃO tem claim_amount.
  rows.push({
    id: randomUUID(),
    tenantId: input.tenantId,
    settlementId,
    processId: input.processId,
    orderSeq: input.allocations.length + 1,
    beneficiaryKind: "OWNER_BALANCE",
    amount: centsToMoney(input.ownerBalanceCents),
    claimAmount: undefined,
    createdAt: now,
  });
  return rows;
}

// ASSERT belt-and-suspenders (I7): Σ(tiers) + ownerBalance == hammer. Falha ⇒ throw (a tx faz rollback — nenhuma
// distribuição parcial). É redundante com a construção do motor, mas protege contra input FORJADO (teste de atomicidade).
export function assertSettlementSum(input: DistributeSettlementInput): void {
  if (sumAllocationCents(input.allocations, input.ownerBalanceCents) !== input.hammerCents) {
    throw new AuctionSettlementError(
      500,
      "SETTLEMENT_INVARIANT",
      "settlement_allocation_mismatch",
      "Invariant I7 violated: the sum of settlement allocations must equal the hammer amount.",
    );
  }
}

// InMemory (espelha o Prisma 1:1; a corrida/atomicidade REAL = teste DB-gated). Compõe o impound repo de MEMÓRIA
// (ler o processo + ENCADEAR o CustodyEvent na cadeia existente via appendEvent — NÃO duplica a lógica probatória).
export class InMemoryAuctionSettlementRepository implements AuctionSettlementRepository {
  private readonly settlements: Settlement[] = [];
  private readonly allocations: SettlementAllocation[] = [];

  constructor(
    private readonly impound: AuctionSettlementImpoundDep,
    // B-LEG-M06-05b — leitor da prova da saída pela retirada (relido NA ESCRITA; ausente ⇒ veto estrito).
    private readonly auction?: AuctionSettlementAuctionDep,
  ) {}

  async getByProcess(tenantId: string, processId: string): Promise<SettlementView | undefined> {
    const settlement = this.settlements.find((s) => s.tenantId === tenantId && s.processId === processId);
    if (!settlement) return undefined;
    return { settlement, allocations: this.allocationsFor(settlement.id) };
  }

  async distributeSettlementAtomic(input: DistributeSettlementInput): Promise<DistributeSettlementResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionSettlementError(404, "SETTLEMENT_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.saleOrigin === "LEGACY_IMPORT") throw legacySaleSettlementError();
    // IDEMPOTÊNCIA (espelha o partial-unique settlements_process_idem_key): 2ª distribuição do MESMO processo devolve a
    // existente (created:false), NUNCA redistribui/sobrescreve — a distribuição de dinheiro jamais dobra.
    const existing = this.settlements.find((s) => s.tenantId === input.tenantId && s.processId === input.processId);
    if (existing) {
      return { settlement: existing, allocations: this.allocationsFor(existing.id), created: false };
    }
    // GATE de estado re-verificado NA ESCRITA (o Prisma re-verifica sob FOR UPDATE): a liquidação só ocorre em
    // AUCTION_CLOSED — ou no processo que JÁ SAIU pela retirada do arrematante do MESMO arremate (B-LEG-M06-05b),
    // RE-PROVADO aqui pela leitura da retirada + venda efetiva (a pré-checagem do serviço NÃO é autoridade: a base
    // pode ter mudado entre o gate e a gravação). Saída por qualquer outro motivo ⇒ o MESMO 409. O estado do
    // processo NÃO volta nem muda: só o dinheiro é distribuído.
    if (process.status !== input.expectedFrom && !(process.status === "TRANSFERRED_OUT" && (await this.provesWinnerPickupExit(input)))) {
      throw new AuctionSettlementError(409, "SETTLEMENT_CONFLICT", "settlement_wrong_state", "The settlement can only be distributed for an auction-closed process.");
    }
    // G3 (j1liqaposretirada-2712-voto-c1) — a relida da prova acima é o ÚNICO await entre a leitura de idempotência e
    // a inserção: dois pedidos sobrepostos sobre o processo já saído liam "sem liquidação" e os DOIS distribuíam (o
    // dinheiro dobrava). RELÊ a chave de idempotência DEPOIS da espera; daqui até o push é tudo SÍNCRONO (nenhum
    // await) — o pedido sobreposto devolve a liquidação de quem inseriu primeiro (created:false), espelho em memória
    // da serialização que o FOR UPDATE dá no Prisma. Prova: T6 (vermelho sem esta relida, verde com ela).
    const raced = this.settlements.find((s) => s.tenantId === input.tenantId && s.processId === input.processId);
    if (raced) {
      return { settlement: raced, allocations: this.allocationsFor(raced.id), created: false };
    }
    // ASSERT Σ==hammer (I7 belt-and-suspenders — throw→rollback se forjado).
    assertSettlementSum(input);
    const now = new Date();
    const settlement: Settlement = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      soldRound: input.soldRound,
      hammerAmount: centsToMoney(input.hammerCents),
      auctionCostAmount: centsToMoney(input.auctionCostCents),
      removalStorageClaim: centsToMoney(input.removalStorageCents),
      ownerBalanceAmount: centsToMoney(input.ownerBalanceCents),
      shortfallAmount: centsToMoney(input.shortfallCents),
      currency: input.currency,
      status: "DISTRIBUTED",
      ownerNotifyDueAt: input.ownerNotifyDueAt,
      ownerClaimExpiresAt: input.ownerClaimExpiresAt,
      distributedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.settlements.push(settlement);
    const rows = buildAllocationRows(input, settlement.id, now);
    this.allocations.push(...rows);
    // AUCTION_SETTLEMENT encadeado (prova I2) — §2.8 { event, soldRound, hammer, breakdown, ownerBalance }, sem PII.
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: "AUCTION_SETTLEMENT",
        payload: buildSettlementEventPayload(input.soldRound, input.hammerCents, input.allocations, input.ownerBalanceCents),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return { settlement, allocations: this.allocationsFor(settlement.id), created: true };
  }

  // Ω5P PR-14b — CICLO do saldo (claim | funset). Espelha o Prisma 1:1; a corrida/atomicidade REAL = teste DB-gated.
  // NÃO toca as allocations (o ciclo é state-change, não redistribuição — Σ==hammer do 14a permanece intacto).
  async transitionBalanceAtomic(phase: SettlementCyclePhase, input: SettlementCycleInput): Promise<SettlementCycleResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionSettlementError(404, "SETTLEMENT_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const index = this.settlements.findIndex((s) => s.tenantId === input.tenantId && s.processId === input.processId);
    if (index === -1) {
      throw new AuctionSettlementError(404, "SETTLEMENT_NOT_FOUND", "settlement_not_found", "No settlement has been distributed for this process.");
    }
    const current = this.settlements[index];
    // GATE PURO (fonte única; lança o 409 distinto). Um settlement já BALANCE_CLAIMED/REVERTED falha aqui ⇒ mutuamente
    // exclusivo + idempotente (2º claim → 409, sem duplicar evento).
    const nextStatus = resolveBalanceCycleTransition(phase, current, input.now);
    const now = new Date();
    const updated: Settlement =
      phase === "CLAIM"
        ? { ...current, status: nextStatus, claimedBy: input.actorId, claimedAt: now, claimRecipientRef: input.recipientRef, updatedAt: now }
        : { ...current, status: nextStatus, revertedAt: now, updatedAt: now };
    this.settlements[index] = updated;
    // AUCTION_SETTLEMENT{phase} encadeado (prova I2) — §2.8 { event, phase, settlementId }, sem PII.
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: "AUCTION_SETTLEMENT",
        payload: buildSettlementCycleEventPayload(phase, current.id),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return { settlement: updated, allocations: this.allocationsFor(updated.id), phase };
  }

  private allocationsFor(settlementId: string): readonly SettlementAllocation[] {
    return this.allocations
      .filter((allocation) => allocation.settlementId === settlementId)
      .sort((left, right) => left.orderSeq - right.orderSeq);
  }

  // B-LEG-M06-05b — RELÊ a prova na gravação (espelho em memória da relida prisma NA MESMA TX sob FOR UPDATE): a
  // rodada SOLD efetiva vem dos attempts relidos (findActiveSoldRound) e a retirada/autorização do leitor de pickup —
  // mesmo predicado PURO do serviço e do Prisma (provesWinnerPickupExitForSale), com a base esperada do input. Sem
  // leitor ⇒ sem prova ⇒ false (veto estrito).
  private async provesWinnerPickupExit(input: DistributeSettlementInput): Promise<boolean> {
    if (!this.auction?.getPickupState) return false;
    const [state, pickupState] = await Promise.all([
      this.auction.getState(input.tenantId, input.processId),
      this.auction.getPickupState(input.tenantId, input.processId),
    ]);
    return provesWinnerPickupExitForSale(findActiveSoldRound(state?.attempts ?? []), pickupState, input.soldRound);
  }

  reset(): void {
    this.settlements.length = 0;
    this.allocations.length = 0;
  }
}
