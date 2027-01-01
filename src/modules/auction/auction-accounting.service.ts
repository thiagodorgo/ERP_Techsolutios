import { createHash, randomUUID } from "node:crypto";
import { deriveBusinessDate, deriveCompetencia } from "../../config/business-time.js";
import { createChargeMoneyUnitRunner, computeReleaseChargeState, publicDueCents } from "../charging/charge.service.js";
import { summarizeCappedCharges } from "../charging/charge.due.js";
import type { ChargeActorContext, SettlementUnitContext, SettlementUnitRunner } from "../charging/charge.types.js";
import { resolveSettlementInstant } from "../charging/charge.validators.js";
import { applyTitlePaymentInUnit, assertTitlePaymentPeriodInUnit } from "../financial-entries/financial-entry.service.js";
import type { AuctionAccountingReceipt, AuctionAccountingStore } from "./auction-accounting.types.js";
import { canReadNonDebtMoney } from "../core-saas/permissions/money-visibility.js";
import { AuctionError } from "./auction.types.js";
import { parseRequiredUuid } from "./auction.validators.js";

const readPermissions = ["impound:read", "charging:read", "charging:settle"] as const;
const writePermissions = [...readPermissions, "impound:transition", "charging:settle"] as const;
function refuse(status: number, reason: string, message: string): never { throw new AuctionError(status, "AUCTION_ACCOUNTING_REFUSED", reason, message); }
function requirePermissions(actor: ChargeActorContext, write: boolean) {
  if (!(write ? writePermissions : readPermissions).every((key) => actor.permissions.includes(key)) || !canReadNonDebtMoney(actor.permissions)) refuse(403, "permission_required", "Você não tem permissão para consultar ou registrar esta prestação de contas.");
}
function storeOf(unit: SettlementUnitContext): AuctionAccountingStore {
  if (!unit.auctionAccounting) refuse(503, "accounting_unavailable", "A prestação de contas está temporariamente indisponível.");
  return unit.auctionAccounting;
}
async function requireAccountingScope(unit: SettlementUnitContext, actor: ChargeActorContext, process: import("../charging/charge.types.js").SettlementProcessRef) {
  if (!unit.assertAuctionAccountingScope) refuse(503, "accounting_unavailable", "O recorte da prestacao esta indisponivel.");
  try {
    return await unit.assertAuctionAccountingScope(actor, process);
  } catch (error) {
    // Fora do alcance responde igual ao que não existe: outro código ou outra mensagem diria que o processo existe.
    if ((error as { reason?: string }).reason === "process_not_found") refuse(404, "process_not_found", "Processo não encontrado.");
    throw error;
  }
}
export function publicAccountingReceipt(receipt: AuctionAccountingReceipt) {
  const { tenantId: _tenant, fingerprint: _fingerprint, clientActionId: _action, allocations: _allocations, ...result } = receipt;
  return result;
}

export class AuctionAccountingService {
  constructor(private readonly runner: SettlementUnitRunner, private readonly clock: () => Date = () => new Date()) {}
  async get(actor: ChargeActorContext, processId: string) {
    requirePermissions(actor, false);
    const id = parseRequiredUuid(processId, "process_id").toLowerCase();
    return this.runner.run(actor.tenantId, async (unit) => {
      const process = await unit.findProcessForUpdate(actor.tenantId, id);
      if (!process) refuse(404, "process_not_found", "Processo não encontrado.");
      const yard = await requireAccountingScope(unit, actor, process);
      const book = await unit.charges.listCharges({ tenantId: actor.tenantId, processId: id });
      const receipts = await storeOf(unit).list(actor.tenantId, id);
      const store = storeOf(unit), sale = await store.findSale(actor.tenantId, id);
      const accrual = await unit.charges.loadAccrualContext(actor.tenantId, id);
      const account = yard.yardFinancialAccountId ? await store.findAccount(actor.tenantId, yard.yardFinancialAccountId) : undefined;
      const dueCents = publicDueCents(book, accrual, this.clock());
      const eligible = sale?.conduct === "AUCTIONEER" && (process.status === "AUCTION_CLOSED" || (process.status === "TRANSFERRED_OUT" && sale.pickupProven));
      return { dueCents, currency: book[0]?.currency ?? "BRL", defaultReceivedOn: deriveBusinessDate(this.clock()), accountConfigured: account?.isActive === true, canReceive: Boolean(eligible && accrual?.frozenAt && !accrual.legacyHold && account?.isActive && dueCents > 0), receipts: receipts.map(publicAccountingReceipt) };
    });
  }
  async receive(actor: ChargeActorContext, processId: string, body: Record<string, unknown>) {
    requirePermissions(actor, true);
    const id = parseRequiredUuid(processId, "process_id").toLowerCase(), actionId = parseRequiredUuid(body.client_action_id, "client_action_id").toLowerCase();
    if (Object.keys(body).some((key) => !["client_action_id", "statement_reference", "received_cents", "received_at", "note"].includes(key))) refuse(422, "accounting_input_invalid", "Confira os campos da prestação de contas.");
    const reference = typeof body.statement_reference === "string" ? body.statement_reference.normalize("NFKC").trim().toUpperCase() : "";
    const receivedCents = body.received_cents;
    if (!reference || reference.length > 120 || typeof receivedCents !== "number" || !Number.isSafeInteger(receivedCents) || receivedCents <= 0 || receivedCents > 999_999_999_999) refuse(422, "accounting_input_invalid", "Informe a referência da prestação e o valor recebido em centavos inteiros.");
    const note = typeof body.note === "string" ? body.note.trim() : null;
    if (note && note.length > 1000) refuse(422, "accounting_input_invalid", "A observação deve ter até 1.000 caracteres.");
    const now = this.clock(), receivedAt = resolveSettlementInstant(body.received_at, now);
    if (receivedAt > now) refuse(422, "accounting_input_invalid", "A data do recebimento não pode estar no futuro.");
    const fingerprint = createHash("sha256").update(JSON.stringify({ processId: id, reference, receivedCents, receivedAt: body.received_at ?? null, note })).digest("hex");
    return this.runner.run(actor.tenantId, async (unit) => {
      const competencia = deriveCompetencia(receivedAt);
      const store = storeOf(unit), observed = await store.findByAction(actor.tenantId, actionId);
      // Repeticao imutavel nao recebe dinheiro. A escrita nova mantem periodo antes de qualquer row lock.
      if (!observed) {
        if (await unit.observeManualCutover()) refuse(409, "cutover_in_progress", "Aguarde o encerramento da virada.");
        await assertTitlePaymentPeriodInUnit(unit.fin, competencia);
      }

      const process = await unit.findProcessForUpdate(actor.tenantId, id);
      if (!process) refuse(404, "process_not_found", "Processo não encontrado.");
      const yard = await requireAccountingScope(unit, actor, process);
      const prior = observed ?? await store.findByAction(actor.tenantId, actionId);
      if (prior) {
        if (prior.processId !== id || prior.fingerprint !== fingerprint) refuse(409, "accounting_action_conflict", "Este envio já foi usado para outra prestação.");
        return { receipt: publicAccountingReceipt(prior), created: false };
      }
      if (!["AUCTION_CLOSED", "TRANSFERRED_OUT"].includes(process.status)) refuse(409, "accounting_sale_required", "Registre uma venda efetiva antes da prestação de contas.");
      const sale = await store.findSale(actor.tenantId, id);
      if (!sale || sale.conduct !== "AUCTIONEER" || (process.status === "TRANSFERRED_OUT" && !sale.pickupProven)) refuse(409, "accounting_sale_required", "Esta prestação exige uma venda efetiva conduzida pelo leiloeiro.");
      if (await store.findByReference(actor.tenantId, id, sale.id, reference)) refuse(409, "accounting_reference_conflict", "Esta referência de prestação já foi registrada para a venda.");
      const accrual = await unit.charges.loadAccrualContext(actor.tenantId, id);
      if (!accrual?.frozenAt || accrual.legacyHold || deriveBusinessDate(receivedAt) < deriveBusinessDate(accrual.frozenAt)) refuse(409, "accounting_payment_unconfirmed", "Confirme o pagamento da venda e confira a data do recebimento.");
      if (!yard.yardFinancialAccountId) refuse(409, "accounting_account_required", "Cadastre a conta financeira do pátio antes de registrar o repasse.");
      const account = await store.findAccount(actor.tenantId, yard.yardFinancialAccountId);
      if (!account?.isActive) refuse(409, "accounting_account_required", "Confira a conta financeira cadastrada no pátio.");
      unit.captureOnlineSettlement(actor.tenantId, id); // mesma fotografia de rollback do processo, sem chamar provedor
      await unit.postDueDailies(actor.tenantId, id, now, actor.userId);
      const book = await unit.charges.listCharges({ tenantId: actor.tenantId, processId: id });
      const state = computeReleaseChargeState(accrual, book, now);
      if (state.dailyShortfall > 0 || !state.reconciliationConsistent) refuse(409, "accounting_charges_pending", "Conclua a conferência das diárias da venda antes de receber.");
      const { dueCents: debtBeforeCents, openCharges } = summarizeCappedCharges(accrual, book, now);
      if (!Number.isSafeInteger(debtBeforeCents) || receivedCents > debtBeforeCents) refuse(409, "accounting_amount_exceeds_debt", "O repasse informado supera a dívida pendente do pátio.");
      if (openCharges.some(({ charge }) => charge.currency !== account.currency)) refuse(409, "currency_mismatch", "A moeda da conta deve ser a mesma das cobranças.");
      let toAllocate = receivedCents;
      const allocations: { chargeId: string; amountCents: number }[] = [], fullyPaid: string[] = [];
      for (const { charge, amountCents } of [...openCharges].sort((a, b) => a.charge.createdAt.getTime() - b.charge.createdAt.getTime() || a.charge.id.localeCompare(b.charge.id))) {
        const credit = Math.min(amountCents, toAllocate);
        if (credit > 0) allocations.push({ chargeId: charge.id, amountCents: credit });
        if (credit === amountCents && credit > 0) fullyPaid.push(charge.id);
        toAllocate -= credit;
      }
      if (toAllocate !== 0) refuse(409, "accounting_charges_pending", "A dívida mudou; confira os valores novamente.");
      const receiptId = randomUUID(), remainingDebtCents = debtBeforeCents - receivedCents;
      const title = await unit.fin.titles.create({ tenantId: actor.tenantId, direction: "receivable", partyType: "other", partyName: "Leiloeiro responsável", amount: receivedCents / 100, currency: account.currency, issueDate: receivedAt, dueDate: receivedAt, status: "open", competencia, yardId: process.yardId ?? undefined, sourceType: "auction_accounting", sourceId: receiptId, description: `Prestação de contas de leilão — ${reference}`, createdBy: actor.userId, updatedBy: actor.userId });
      const entry = await applyTitlePaymentInUnit(unit.fin, { tenantId: actor.tenantId, userId: actor.userId, title, account, yardId: process.yardId ?? undefined, amount: receivedCents / 100, direction: "in", paymentMethod: "transfer", occurredAt: receivedAt, competencia, description: "Repasse recebido do leiloeiro", clientActionId: actionId });
      await unit.charges.settleProcess({ tenantId: actor.tenantId, processId: id, origin: "auctioneer", paymentCredits: allocations, accountingReceiptId: receiptId, estornos: [], onlyChargeIds: fullyPaid, note: note ?? undefined, actorId: actor.userId, occurredAt: receivedAt });
      const receipt: AuctionAccountingReceipt = { id: receiptId, tenantId: actor.tenantId, processId: id, saleId: sale.id, clientActionId: actionId, fingerprint, statementReference: reference, actorId: actor.userId, receivedAt: receivedAt.toISOString(), recordedAt: now.toISOString(), receivedCents, debtBeforeCents, remainingDebtCents, currency: account.currency, accountId: account.id, titleId: title.id, entryId: entry.id, allocations, note };
      await store.insert(receipt);
      return { receipt: publicAccountingReceipt(receipt), created: true };
    }).catch((error: unknown) => {
      const failure = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } } | null;
      if (failure?.code === "P2002" || (failure?.code === "P2010" && (failure.meta?.code === "23505" || failure.meta?.driverAdapterError?.cause?.originalCode === "23505"))) refuse(409, "accounting_action_conflict", "Esta prestação já foi registrada. Atualize a lista antes de tentar novamente.");
      throw error;
    });
  }
}
export async function createDefaultAuctionAccountingService() { return new AuctionAccountingService(await createChargeMoneyUnitRunner()); }
