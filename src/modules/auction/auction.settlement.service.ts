import { env } from "../../config/env.js";
import { resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { createDefaultUserAccessScopeStore, getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import type { AccrueProcessResult, ReleaseChargeState } from "../charging/charge.types.js";
import { createMemoryChargeService } from "../charging/charge.service.js";
import { moneyToCents } from "../charging/charge.validators.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { FEDERAL_DEFAULTS } from "../jurisdiction/jurisdiction.defaults.js";
import { assertAuctionPickupScope, auctionLotProcessNotFound, findActiveSoldRound, type AuctionRepository } from "./auction.repository.js";
import { getMemoryAuctionRepositoryForTests } from "./auction.service.js";
import { AuctionError } from "./auction.types.js";
import { assertInternalConduct, distributeCascade, InMemoryAuctionSettlementRepository, provesWinnerPickupExitForSale, type AuctionSettlementRepository } from "./auction.settlement.repository.js";
import {
  AuctionSettlementError,
  legacySaleSettlementError,
  type CascadeClaim,
  type DistributeSettlementResult,
  type SettlementCycleResult,
  type SettlementView,
} from "./auction.settlement.types.js";
import { parseClaimCents, parseRecipientRef } from "./auction.settlement.validators.js";
import { parseRequiredUuid } from "./auction.validators.js";

type RawRecord = Record<string, unknown>;

// Ports injetados (testáveis por DI). O serviço ORQUESTRA: gate AUCTION_CLOSED + base I7 (findActiveSoldRound) +
// claim item I (charging READ-ONLY) + distributeCascade PURO; o repositório re-verifica sob o lock e persiste 1 tx.
export type SettlementProcessPort = Pick<ImpoundRepository, "findProcessById">;
// B-LEG-M06-05b — getPickupState (OPCIONAL na interface) entra na porta: o gate cedo da distribuição prova a saída
// pela retirada do arrematante. Porta sem o leitor ⇒ sem prova ⇒ TRANSFERRED_OUT segue recusado (veto estrito).
export type SettlementAuctionStatePort = Pick<AuctionRepository, "getState" | "getPickupState">;
export type SettlementCascadeClaimPort = (tenantId: string, processId: string) => Promise<{ claimCents: number; currency: string } | undefined>;
export type SettlementCloseDailiesPort = (tenantId: string, processId: string, now: Date, actorId?: string) => Promise<AccrueProcessResult>;
export type SettlementChargeStatePort = (tenantId: string, processId: string, now: Date) => Promise<ReleaseChargeState | undefined>;

export class AuctionSettlementService {
  constructor(
    private readonly repository: AuctionSettlementRepository,
    private readonly impound: SettlementProcessPort,
    private readonly auction: SettlementAuctionStatePort,
    private readonly cascadeClaim: SettlementCascadeClaimPort,
    private readonly closeDailies: SettlementCloseDailiesPort,
    private readonly chargeState: SettlementChargeStatePort,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  // PORTÃO de alcance das QUATRO portas da liquidação (B-SEG-RECORTE-PATIO F04a · P-F04A-LIQUIDACAO-SEM-RECORTE).
  // Quem atende um pátio só consulta e registra o destino do saldo dos veículos sob seu alcance. Sem leitor de
  // alcance: 503 do molde (auction.service.ts:272), ANTES de qualquer consulta/leitura/gravação/auditoria (falha
  // fechada). Processo inexistente OU fora do alcance (pátio/autoridade, assertAuctionPickupScope): o MESMO 404
  // process_not_found — indistinguível, não vaza existência. Precede validação de destinatário, cálculo do saldo,
  // leitura da liquidação e QUALQUER transição de estado (a decisão de acesso vem antes de tocar o repositório).
  private async assertSettlementProcessScope(actor: { tenantId: string; userId?: string }, processId: string) {
    if (!this.accessScopes) {
      throw new AuctionError(503, "AUCTION_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
    }
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw auctionLotProcessNotFound();
    }
    const scope = await resolveActorAccessScope(this.accessScopes, { tenantId: actor.tenantId, userId: actor.userId ?? "" });
    assertAuctionPickupScope(scope, process); // segrecorte:F04a:settlement predicate
    return { process, normalizedId };
  }

  // B-LEG-M06-05b — prova CEDO da saída pela retirada do arrematante do MESMO arremate (barra cedo, antes de fechar
  // diárias; o repositório RELÊ o registro na tx de escrita sob FOR UPDATE — a autoridade é a relida, não esta). Só
  // TRANSFERRED_OUT com retirada gravada cuja autorização (a referenciada pela retirada) é da rodada SOLD efetiva
  // (findActiveSoldRound). Porta sem getPickupState, saída por outro motivo ou rodada diversa ⇒ false ⇒ o MESMO 409
  // settlement_wrong_state. O processo NÃO transita: a liquidação apenas distribui o dinheiro do arremate.
  private async provesWinnerPickupExit(tenantId: string, processId: string, status: string): Promise<boolean> {
    if (status !== "TRANSFERRED_OUT" || !this.auction.getPickupState) return false;
    const [state, pickupState] = await Promise.all([
      this.auction.getState(tenantId, processId),
      this.auction.getPickupState(tenantId, processId),
    ]);
    return provesWinnerPickupExitForSale(findActiveSoldRound(state?.attempts ?? []), pickupState);
  }

  // GET /impound-processes/:id/auction/settlement (impound:read) — a liquidação + allocations ordenadas. 404 se sem
  // liquidação registrada (o processo pode existir sem ter sido liquidado ainda). Portão de alcance ANTES da leitura.
  async get(actor: { tenantId: string; userId?: string }, processId: string): Promise<SettlementView> {
    const { normalizedId } = await this.assertSettlementProcessScope(actor, processId);
    const view = await this.repository.getByProcess(actor.tenantId, normalizedId);
    if (!view) {
      throw new AuctionSettlementError(404, "SETTLEMENT_NOT_FOUND", "settlement_not_found", "No settlement has been distributed for this process.");
    }
    return view;
  }

  // POST /impound-processes/:id/auction/settlement (impound:transition) — DISTRIBUIÇÃO em cascata §6º (I7). GATE
  // AUCTION_CLOSED (o repo re-verifica sob FOR UPDATE). hammer = soldAmount da SOLD EFETIVA (findActiveSoldRound —
  // NUNCA Σ sold_amount; não dupla-conta revenda). item I (REMOVAL_STORAGE) COMPUTADO/capado pelo charging; os demais
  // tiers são DECLARADOS no corpo (≥0). distributeCascade PURO → INSERT settlement + N allocations + AUCTION_SETTLEMENT
  // — 1 tx atômica. Idempotente (2ª chamada devolve a existente). SEM transição de FSM (settlement é registro sobre
  // AUCTION_CLOSED). SEM PSP (pagamento manual/externo — PD-SIGN).
  async distribute(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<DistributeSettlementResult> {
    // Portão de alcance ANTES do estado/gate AUCTION_CLOSED e de todo o cálculo do saldo (I7). Sem leitor: 503; fora
    // do alcance/inexistente: o MESMO 404 process_not_found. O repositório RE-VERIFICA o estado sob FOR UPDATE.
    const { process, normalizedId } = await this.assertSettlementProcessScope(actor, processId);
    // Barra cedo (reason claro p/ a UI; o repo RE-VERIFICA sob FOR UPDATE via expectedFrom): a liquidação só ocorre em
    // AUCTION_CLOSED (ACTIVE_CUSTODY/AUCTIONED/DIRECT_RECYCLING → 409 settlement_wrong_state; a sucata não tem produto)
    // — ou no processo que JÁ SAIU pela RETIRADA DO ARREMATANTE do mesmo leilão e arremate (B-LEG-M06-05b), provada
    // pelo registro da retirada. Saída por qualquer outro motivo → o MESMO 409, ANTES de fechar diárias. O estado do
    // processo não volta nem muda: só o dinheiro é distribuído (o repo RELÊ a prova na tx de escrita, sob a trava).
    if (process.status !== "AUCTION_CLOSED" && !(await this.provesWinnerPickupExit(actor.tenantId, normalizedId, process.status))) {
      throw new AuctionSettlementError(409, "SETTLEMENT_CONFLICT", "settlement_wrong_state", "The settlement can only be distributed for an auction-closed process.");
    }
    // BASE de I7 (findActiveSoldRound — a SOLD não superada por inadimplência; NUNCA Σ sold_amount). Sem SOLD efetiva
    // com soldAmount ⇒ 409 settlement_sale_missing (uma consumação sem venda registrada não distribui produto).
    const state = await this.auction.getState(actor.tenantId, normalizedId);
    const soldRound = findActiveSoldRound(state?.attempts ?? []);
    const soldAttempt = state?.attempts.find((attempt) => attempt.outcome === "SOLD" && attempt.roundNumber === soldRound);
    if (soldAttempt?.origin === "LEGACY_IMPORT") throw legacySaleSettlementError();
    if (soldRound === undefined || soldAttempt?.soldAmount === undefined) {
      throw new AuctionSettlementError(409, "SETTLEMENT_GUARD_FAILED", "settlement_sale_missing", "The settlement requires an effective recorded sale (SOLD) with a hammer amount.");
    }
    const round = state?.edicts?.find((edict) => edict.roundNumber === soldRound);
    assertInternalConduct(round);
    const hammerCents = moneyToCents(soldAttempt.soldAmount);
    const now = new Date();
    const settlementClosing = await this.closeDailies(actor.tenantId, normalizedId, now, actor.userId);
    if (settlementClosing.errors > 0) {
      throw new AuctionSettlementError(
        409,
        "SETTLEMENT_GUARD_FAILED",
        "settlement_daily_charges_unpostable",
        "Daily charges could not be posted for this process; settlement cannot proceed.",
      );
    }
    const settlementChargeState = await this.chargeState(actor.tenantId, normalizedId, now);
    if (!settlementChargeState) {
      throw new AuctionSettlementError(
        409,
        "SETTLEMENT_GUARD_FAILED",
        "settlement_gate_unresolved",
        "Charge state could not be resolved for this process; retry.",
      );
    }
    if (settlementChargeState.dailyShortfall > 0) {
      throw new AuctionSettlementError(
        409,
        "SETTLEMENT_GUARD_FAILED",
        "settlement_daily_charges_missing",
        "Daily charges are still missing for this process; settlement cannot proceed.",
      );
    }

    // Tiers EXTERNOS declarados (Decimal strings ≥0 → centavos inteiros). Ausente ⇒ 0 (sem reclamação).
    const auctionCostCents = parseClaimCents(body.auction_cost ?? body.auctionCost, "auction_cost");
    const vehicleTaxesCents = parseClaimCents(body.vehicle_taxes ?? body.vehicleTaxes, "vehicle_taxes");
    const priorityCreditorsCents = parseClaimCents(body.priority_creditors ?? body.priorityCreditors, "priority_creditors");
    const realizingAgencyFinesCents = parseClaimCents(body.realizing_agency_fines ?? body.realizingAgencyFines, "realizing_agency_fines");
    const otherSntFinesCents = parseClaimCents(body.other_snt_fines ?? body.otherSntFines, "other_snt_fines");
    const otherDebitsCents = parseClaimCents(body.other_debits ?? body.otherDebits, "other_debits");

    // Item I (REMOVAL_STORAGE) COMPUTADO/capado pelo charging (READ-ONLY; NÃO escreve no ledger). Sem ledger ⇒ 0/BRL.
    const itemI = await this.cascadeClaim(actor.tenantId, normalizedId);
    const removalStorageCents = itemI?.claimCents ?? 0;
    const currency = itemI?.currency ?? "BRL";

    // A cascata NA ORDEM LEGAL do §6º (custeio → I → II → III → IV → V → VI).
    const claims: readonly CascadeClaim[] = [
      { kind: "AUCTION_COST", claimCents: auctionCostCents },
      { kind: "REMOVAL_STORAGE", claimCents: removalStorageCents },
      { kind: "VEHICLE_TAXES", claimCents: vehicleTaxesCents },
      { kind: "PRIORITY_CREDITORS", claimCents: priorityCreditorsCents },
      { kind: "REALIZING_AGENCY_FINES", claimCents: realizingAgencyFinesCents },
      { kind: "OTHER_SNT_FINES", claimCents: otherSntFinesCents },
      { kind: "OTHER_DEBITS", claimCents: otherDebitsCents },
    ];
    const { allocations, ownerBalanceCents, shortfallCents } = distributeCascade(hammerCents, claims);

    return this.repository.distributeSettlementAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: "AUCTION_CLOSED",
      soldRound,
      saleOrigin: soldAttempt.origin,
      hammerCents,
      allocations,
      ownerBalanceCents,
      shortfallCents,
      chargeBasis: {
        expectedDailyCount: settlementChargeState.nAccrueAtFreeze,
        enteredAt: settlementChargeState.enteredAt ?? null,
        frozenAt: process.frozenAt ?? now,
      },
      auctionCostCents,
      removalStorageCents,
      currency,
      // Janela do saldo ao ex-dono (§12): +30d p/ notificar; +5a p/ reclamar (depois Funset — 14b). Só GRAVADOS em 14a.
      ownerNotifyDueAt: addDays(now, FEDERAL_DEFAULTS.ownerBalanceNotifyDays),
      ownerClaimExpiresAt: addYears(now, FEDERAL_DEFAULTS.ownerBalanceClaimYears),
      actorId: actor.userId,
      occurredAt: now,
    });
  }

  // POST /impound-processes/:id/auction/settlement/claim-balance (impound:transition) — Ω5P PR-14b. REGISTRO manual da
  // RETIRADA do saldo pelo ex-proprietário (pagamento presencial, SEM PSP — D-Ω5P-07). Gate REAL sob FOR UPDATE no
  // repositório: status==DISTRIBUTED + owner_balance>0 + now<owner_claim_expires_at → BALANCE_CLAIMED + AUCTION_SETTLEMENT
  // {phase:CLAIM}. NÃO redistribui (allocations do 14a intocadas — o saldo já foi alocado como OWNER_BALANCE). O corpo só
  // traz o recebedor MASCARADO (§2.8) — o gate não consome mais nada (o saldo é o resíduo já apurado).
  async claimBalance(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<SettlementCycleResult> {
    // Portão de alcance ANTES de validar o destinatário e de tocar a transição (a decisão de acesso precede o corpo).
    const { normalizedId } = await this.assertSettlementProcessScope(actor, processId);
    const recipientRef = parseRecipientRef(body.claim_recipient_ref ?? body.claimRecipientRef ?? body.recipient_ref);
    const now = new Date();
    return this.repository.transitionBalanceAtomic("CLAIM", {
      tenantId: actor.tenantId,
      processId: normalizedId,
      recipientRef,
      actorId: actor.userId,
      now,
      occurredAt: now,
    });
  }

  // POST /impound-processes/:id/auction/settlement/revert-funset (impound:transition) — Ω5P PR-14b. REVERSÃO do saldo
  // NÃO reclamado ao Funset (art. 320/§12) após o prazo. Gate REAL sob FOR UPDATE: status==DISTRIBUTED + owner_balance>0
  // + now>=owner_claim_expires_at → BALANCE_REVERTED_FUNSET + AUCTION_SETTLEMENT{phase:FUNSET_REVERSION}. É o ATO gated
  // (o disparo AUTOMÁTICO em D+5a — sweep — é Ω6). NÃO redistribui. MUTUAMENTE EXCLUSIVO com o claim (o gate garante).
  async revertToFunset(actor: { tenantId: string; userId?: string }, processId: string): Promise<SettlementCycleResult> {
    // Portão de alcance ANTES de tocar a transição de reversão (mesma verificação das demais portas).
    const { normalizedId } = await this.assertSettlementProcessScope(actor, processId);
    const now = new Date();
    return this.repository.transitionBalanceAtomic("FUNSET_REVERSION", {
      tenantId: actor.tenantId,
      processId: normalizedId,
      actorId: actor.userId,
      now,
      occurredAt: now,
    });
  }
}

// +N dias (UTC-safe: ms puros). O saldo notifica em <=30d — precisão de dia basta.
function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 86_400_000);
}

// +N anos leap-safe (setFullYear preserva mês/dia; 29/02 → 28/02 no ano não bissexto — determinístico).
function addYears(base: Date, years: number): Date {
  const result = new Date(base.getTime());
  result.setFullYear(result.getFullYear() + years);
  return result;
}

// ── runtime (env-gate memory×prisma), espelha auction.service.ts ────────────────────────────────────────────────
// B-LEG-M06-05b — a memória recebe o leitor da prova da saída pela retirada (o repositório RELÊ o registro na
// escrita, com o mesmo predicado puro do Prisma; sem ele o veto estrito voltaria).
const memorySettlementRepository = new InMemoryAuctionSettlementRepository(getMemoryImpoundRepositoryForTests(), getMemoryAuctionRepositoryForTests());
let defaultSettlementServicePromise: Promise<AuctionSettlementService> | undefined;

export function createMemoryAuctionSettlementService(): AuctionSettlementService {
  const charge = createMemoryChargeService();
  return new AuctionSettlementService(
    memorySettlementRepository,
    getMemoryImpoundRepositoryForTests(),
    getMemoryAuctionRepositoryForTests(),
    (tenantId, processId) => memoryCascadeClaim(tenantId, processId),
    (tenantId, processId, now, actorId) => charge.accrueProcess(tenantId, processId, now, actorId),
    (tenantId, processId, now) => charge.getReleaseChargeState(tenantId, processId, now),
    // B-SEG-RECORTE-PATIO F04a: leitor de alcance EXPLÍCITO, como a versão Prisma — as quatro portas aplicam o
    // recorte também em memória (quem atende o pátio só vê o saldo do seu alcance).
    getMemoryUserAccessScopeStoreForTests(),
  );
}

export function getMemoryAuctionSettlementRepositoryForTests(): InMemoryAuctionSettlementRepository {
  return memorySettlementRepository;
}

const memoryChargeService = createMemoryChargeService();

async function memoryCascadeClaim(tenantId: string, processId: string): Promise<{ claimCents: number; currency: string } | undefined> {
  return memoryChargeService.getCascadeExpenseClaim(tenantId, processId);
}

export async function createDefaultAuctionSettlementService(): Promise<AuctionSettlementService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryAuctionSettlementService();
  }
  defaultSettlementServicePromise ??= createPrismaAuctionSettlementService();
  return defaultSettlementServicePromise;
}

export function resetAuctionSettlementRuntimeForTests(): void {
  memorySettlementRepository.reset();
  defaultSettlementServicePromise = undefined;
}

async function createPrismaAuctionSettlementService(): Promise<AuctionSettlementService> {
  const { createPrismaAuctionSettlementRepository, createPrismaSettlementPorts } = await import("./auction-settlement-prisma.repository.js");
  const [repository, ports] = await Promise.all([createPrismaAuctionSettlementRepository(), createPrismaSettlementPorts()]);
  return new AuctionSettlementService(
    repository,
    ports.impound,
    ports.auction,
    ports.cascadeClaim,
    ports.closeDailies,
    ports.chargeState,
    await createDefaultUserAccessScopeStore(),
  );
}
