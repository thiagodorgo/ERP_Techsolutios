import { randomUUID } from "node:crypto";

import { BUSINESS_TIMEZONE, deriveBusinessDate, deriveCompetencia } from "../../config/business-time.js";
import type { FinancialAccountRef } from "../financial-entries/financial-entry.repository.js";
import { applyTitlePaymentInUnit } from "../financial-entries/financial-entry.service.js";
import { FinancialEntryError } from "../financial-entries/financial-entry.types.js";
import { periodClosedError } from "../financial-titles/financial-title.repository.js";
import { assertOpeningRequirements } from "../impound/impound.preentry.js";
import { ImpoundError } from "../impound/impound.types.js";
import {
  allocateOnlineIngress, onlineDate,
} from "../impound-payments/impound-payment.online-money.js";
import { ChargeError } from "./charge.types.js";
import { buildAccrualParams, effectiveAsOf, computeDuePeriods, summarizeAccrual, type AccrualParamsSource } from "./charge.accrual.js";
import { chargePaidCents, dailiesLeavingQueue, dailyNetCents, dailyQueue, isExigibleCharge, summarizeOpenCharges } from "./charge.repository.js";
import type {
  AccrualContext,
  EstornoInstruction,
  ManualSettlementActResult,
  ManualSettlementReceiptLineV2,
  ManualSettlementReceiptPayer,
  ManualSettlementReceiptV2,
  OnlineSettlementOrigin,
  ProcessCharge,
  ReleaseChargeState,
  SettlementProcessRef,
  SettlementOnlineAllocation,
  SettlementReceiptSources,
  SettlementUnitContext,
  StopDailiesPaidInFullInput,
} from "./charge.types.js";
import { toMoneyString, type SettlementPaymentMethod } from "./charge.validators.js";

const IMPOUND_SETTLEMENT_SOURCE_TYPE = "impound_process";
const UNIDENTIFIED_PAYER = "Responsável não identificado";

export type MoneySettlementSelection = {
  readonly kind: "settlement";
  readonly coversAll: boolean;
  readonly currency: string;
  readonly totalDueCents: number;
  readonly lines: readonly { readonly charge: ProcessCharge; readonly amountCents: number }[];
  // B-LEG-M03-04a — carimbo da quitação TOTAL: além das linhas pagáveis, as DAILYs sobre-acumuladas que o
  // estorno zera. O gate de liberação exige settledAt em TODA linha exigível (debtsSettled) — mesmo efeito
  // do ato legado. Na parcial explícita o carimbo é só a seleção.
  readonly stampChargeIds: readonly string[];
};

type SettlementMoneyInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly process: SettlementProcessRef;
  readonly accrual: AccrualContext;
  readonly selection: MoneySettlementSelection;
  readonly estornos: readonly EstornoInstruction[];
  readonly suspendedFrom: Date | undefined;
  readonly stoppedAt: Date | undefined;
  readonly registeredAt: Date;
  readonly competencia: string;
  readonly occurredAt: Date;
  readonly paymentMethod: SettlementPaymentMethod;
  readonly clientActionId: string;
  readonly requestFingerprint: string;
  readonly amount: string;
  readonly amountCents: number;
  readonly note?: string;
  readonly titleDescription: string;
} & (
  | { readonly origin: "counter"; readonly account: FinancialAccountRef; readonly entryDescription: string; readonly actorUserId: string }
  | (OnlineSettlementOrigin & {
      readonly account: Pick<FinancialAccountRef, "id" | "currency">;
      readonly allocations: readonly Pick<SettlementOnlineAllocation, "moneyEventId" | "serviceCents">[];
    } & (
      | { readonly actorUserId: string; readonly publicPrincipalId?: never }
      | { readonly actorUserId?: never; readonly publicPrincipalId: string }
    ))
);

// Cada porta resolve as travas, o replay, o autor e o valor antes de chamar o miolo.
export async function postSettlementMoneyInUnit(
  unit: SettlementUnitContext,
  input: SettlementMoneyInput,
): Promise<{ result: ManualSettlementActResult & { receipt: ManualSettlementReceiptV2 }; lotIds: readonly string[] }> {
  const { tenantId, processId, process, accrual, selection, account, competencia, actorUserId, estornos, suspendedFrom, stoppedAt } = input;
  const online = input.origin === "online" ? await prepareOnlinePayment(unit, input) : undefined;
  // (5) UM título POR ATO de quitação (Emenda P5b) — source_id = id do ato (gerado aqui e gravado em
  // impound_manual_settlements no passo (8)); valor = o recebido NESTE ato. O título nasce e é pago na
  // MESMA transação, pelo recebimento do passo (6). O vínculo processo ↔ título continua em
  // impound_manual_settlements.title_id — o serviço NÃO procura título por processId. Paridade mínima
  // com o legado (gravaConta.php): um processo pago em duas idas ao balcão tem duas contas. O índice de
  // origem segue valendo sem predicado alterado: um source_id (ato) por título.
  // (4d) F2b — FOTOGRAFIA do recibo v2, lida NESTA transação (depois das travas, antes de qualquer escrita do
  // ato): processo/veículo, entrada efetiva, pátio/fuso, filial/timbre, pagador e limites do catálogo. Falha de
  // leitura aborta a unidade inteira (nem título, nem recebimento, nem carimbo). Sem pátio ou sem filial a
  // quitação SEGUE com o timbre nulo (EM-F2B-SEM-FILIAL — decisão do dono D-DONO-1812-QUITACAO-SEM-FILIAL-SEGUE).
  const sources = await unit.loadReceiptSources(
    tenantId,
    processId,
    [...new Set(selection.lines.map((line) => line.charge.serviceCatalogId).filter((id): id is string => Boolean(id)))],
  );
  const ownerName = sources.ownerName?.trim() || process.ownerName?.trim();
  // Os critérios de nascimento do recibo valem no balcão e no pagamento online.
  try {
    assertOpeningRequirements({ ...sources.process, ownerName });
  } catch (error) {
    if (!(error instanceof ImpoundError) || error.reason !== "creation_requirement_missing") throw error;
    throw new ChargeError(409, "CHARGE_RECEIPT_IDENTITY_INCOMPLETE", "receipt_identity_incomplete",
      "Complete o nome do proprietário, a placa, o modelo e a cor antes de emitir o recibo.");
  }
  const payer = resolveReceiptPayer(sources, process);
  const partyName = payer.name;
  const settlementId = randomUUID();
  const titleDate = online?.titleDate ?? input.occurredAt;
  const title = await unit.fin.titles.create({
    tenantId,
    direction: "receivable",
    partyType: "other",
    partyName,
    amount: input.amountCents / 100,
    currency: selection.currency,
    issueDate: titleDate,
    dueDate: titleDate,
    status: "open",
    competencia,
    yardId: process.yardId ?? undefined,
    sourceType: IMPOUND_SETTLEMENT_SOURCE_TYPE,
    sourceId: settlementId,
    description: input.titleDescription,
    createdBy: actorUserId,
    updatedBy: actorUserId,
  });
  // (6) UM recebimento pelo miolo existente da unidade financeira (o MESMO do payTitle): lançamento com o
  // client_action_id do ato (reusa a guarda financial_entries_title_client_action_active_key) + CAS do título.
  // Na internet, o título consome ingressos existentes sem um novo lançamento de caixa.
  const entryId = input.origin === "online"
    ? await applyOnlineTitlePayment(unit, input, title.id, online!.firstEntryId)
    : (await applyTitlePaymentInUnit(unit.fin, {
      tenantId,
      userId: input.actorUserId,
      title,
      account: input.account,
      yardId: process.yardId ?? undefined,
      amount: input.amountCents / 100,
      direction: "in",
      paymentMethod: input.paymentMethod,
      occurredAt: input.occurredAt,
      competencia,
      description: input.origin === "counter" ? input.entryDescription : undefined,
      clientActionId: input.clientActionId,
    })).id;
  // (7) Carimbo SOMENTE nas linhas realmente pagas (alocação parcial explícita) + estorno das DAILYs
  // sobre-acumuladas + 1 evento SETTLEMENT na cadeia (settleProcess, sob o MESMO lock reentrante).
  const settleResult = await unit.charges.settleProcess({
    tenantId,
    processId,
    estornos,
    note: input.note,
    actorId: actorUserId,
    occurredAt: input.occurredAt,
    onlyChargeIds: selection.stampChargeIds,
    ...(input.origin === "online" ? { origin: "online" as const } : {}),
  });
  // B-LEI-RETIRADA-QUITADO — quitou tudo: o veículo sai do lote (NA MESMA transação). O recibo é a última escrita.
  // AUCTION_WITHDRAW_PAID_IN_FULL (ato de dinheiro): só a quitação TOTAL retira; a parcial não.
  const lotIds = selection.coversAll
    ? await withdrawFromAuctionIfNothingDue(unit, { tenantId, processId, actorId: actorUserId }, accrual, suspendedFrom, stoppedAt, input.registeredAt)
    : [];
  // (8) Ato append-only com o snapshot IMUTÁVEL do recibo — ÚLTIMA escrita da unidade: o P2002 de qualquer
  // unicidade aborta TUDO no Postgres (o serviço decide replay × 409 fora da tx).
  const receiptLines: ManualSettlementReceiptLineV2[] = [];
  const settlementLines: { chargeId: string; amount: string }[] = [];
  for (const { charge, amountCents } of selection.lines) {
    const amount = toMoneyString(Math.max(0, amountCents) / 100);
    settlementLines.push({ chargeId: charge.id, amount });
    receiptLines.push({
      chargeId: charge.id,
      kind: charge.kind,
      refDate: charge.refDate,
      description: charge.description,
      amount,
      quantity: charge.quantity,
      quantityCap: receiptQuantityCap(charge, accrual, sources),
      unitAmount: charge.unitAmount,
      billingMode: charge.billingMode ?? null,
      periodSeq: charge.periodSeq ?? null,
    });
    if (amountCents < 0) {
      // O crédito pertence ao retrato. O vínculo relacional com a cobrança continua único e não negativo.
      receiptLines.push({
        chargeId: charge.id,
        kind: "ADJUSTMENT",
        description: "Ajuste a favor do cliente",
        amount: toMoneyString(amountCents / 100),
        quantity: null,
        quantityCap: null,
        unitAmount: null,
        billingMode: null,
        periodSeq: null,
      });
    }
  }
  // (8a) F2b — logo congelado: a marca de retenção entra NESTA transação (rollback junto com o ato).
  const letterhead = await freezeReceiptLetterhead(unit, tenantId, sources);
  const issuedAt = new Date();
  const receipt: ManualSettlementReceiptV2 = {
    version: 2,
    dailyGroupingVersion: 1,
    ...(input.origin === "online" && online ? { origin: "online", postingDate: input.postingDate, allocations: online.allocations } : {}),
    settlementId,
    processId,
    titleId: title.id,
    entryId,
    accountId: account.id,
    paymentMethod: input.paymentMethod,
    amount: input.amount,
    currency: selection.currency,
    partyName,
    paidAt: input.occurredAt.toISOString(),
    lines: receiptLines,
    settledTotal: settleResult.settledTotal,
    settledCount: settleResult.settledCount,
    estornoCount: settleResult.estornoCount,
    chargeIds: settleResult.chargeIds,
    note: input.note,
    issuedAt: issuedAt.toISOString(),
    letterhead,
    payer,
    ...(ownerName ? { ownerName } : {}),
    entry: formatEntryInTimezone(sources.process.enteredAt, sources.yardTimezone ?? accrual.timezone ?? BUSINESS_TIMEZONE),
    call: {
      origin: sources.process.originAuthority,
      removalDocumentNumber: sources.process.removalDocumentNumber,
    },
    vehicle: {
      type: sources.process.vehicleTypeName ?? sources.process.vehicleCategory,
      plate: sources.process.vehiclePlate,
      brand: sources.process.vehicleBrand,
      model: sources.process.vehicleModel,
      color: sources.process.vehicleColor,
      chassis: sources.process.vehicleChassis,
      renavam: sources.process.vehicleRenavam,
    },
    billingPeriod: buildReceiptBillingPeriod(receiptLines),
  };
  const attribution = input.origin === "online" && input.publicPrincipalId
    ? { publicPrincipalId: input.publicPrincipalId }
    : { actorUserId: actorUserId!, createdBy: actorUserId! };
  const record = {
    id: receipt.settlementId,
    tenantId,
    processId,
    clientActionId: input.clientActionId,
    requestFingerprint: input.requestFingerprint,
    titleId: title.id,
    entryId,
    accountId: account.id,
    paymentMethod: input.paymentMethod,
    amount: input.amount,
    paidAt: input.occurredAt,
    receipt,
    lines: settlementLines,
    createdAt: issuedAt,
  };
  if (input.origin === "online") {
    await unit.settlements.insert({
      ...record, ...attribution, origin: "online", paymentIntentId: input.paymentIntentId,
      receiptId: input.receiptId, actNumber: input.actNumber, postingDate: input.postingDate,
      ...(online ? { allocations: online.allocations } : {}),
    });
  } else {
    await unit.settlements.insert({ ...record, origin: "counter", actorUserId: input.actorUserId, createdBy: input.actorUserId });
  }
  if (stoppedAt) await stopDailiesIfPostable(unit, { tenantId, processId, stoppedAt, recordedAt: issuedAt, actorId: actorUserId });
  return { result: { kind: "settlement", replayed: false, receipt }, lotIds };
}

export async function stopDailiesIfPostable(
  unit: SettlementUnitContext,
  { tenantId, processId, stoppedAt, recordedAt, actorId }: StopDailiesPaidInFullInput & { readonly actorId?: string },
): Promise<void> {
  const posted = await unit.postDueDailies(tenantId, processId, stoppedAt, actorId); // POST_UNTIL_STOP
  if (posted.errors > 0) return; // STOP_NEEDS_PRICED_DAYS
  await unit.charges.stopDailiesPaidInFull({ tenantId, processId, stoppedAt, recordedAt });
}

function invalidOnlineAllocation(reason = "online_ingress_mismatch"): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", reason, "The posted online ingress does not cover the requested settlement.");
}

async function prepareOnlinePayment(
  unit: SettlementUnitContext,
  input: Extract<SettlementMoneyInput, { origin: "online" }>,
) {
  const receipt = await unit.onlineMoney.lockReceipt(input);
  if (!receipt?.accountId || receipt.accountId !== input.account.id || input.account.currency !== input.selection.currency) {
    throw invalidOnlineAllocation();
  }
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 ||
    input.amount !== toMoneyString(input.amountCents / 100) ||
    input.selection.lines.reduce((total, line) => total + line.amountCents, 0) !== input.amountCents ||
    !Number.isSafeInteger(input.actNumber) || input.actNumber <= 0) {
    throw invalidOnlineAllocation();
  }
  const sources = await unit.onlineMoney.listAvailable(input);
  const allocations = allocateOnlineIngress(sources, input.amountCents);
  const first = allocations[0];
  const last = allocations.at(-1);
  if (!first || !last || allocations.reduce((total, item) => total + item.serviceCents, 0) !== input.amountCents) {
    throw invalidOnlineAllocation("online_ingress_pending");
  }
  if (allocations.length !== input.allocations.length || allocations.some((item, index) =>
    item.moneyEventId !== input.allocations[index]?.moneyEventId || item.serviceCents !== input.allocations[index]?.serviceCents)) {
    throw invalidOnlineAllocation();
  }
  if (new Date(last.occurredAt) > input.occurredAt ||
    input.postingDate < deriveBusinessDate(input.occurredAt) || allocations.some((item) => item.postingDate > input.postingDate)) {
    throw invalidOnlineAllocation();
  }
  const titleDate = onlineDate(input.postingDate);
  if (deriveCompetencia(titleDate) !== input.competencia) throw invalidOnlineAllocation();
  await unit.fin.assertPeriodOpenShared(input.competencia, periodClosedError);
  const sourceIds = new Set(allocations.map((item) => item.moneyEventId));
  for (const { event } of sources) {
    if (!sourceIds.has(event.id)) continue;
    const entry = await unit.fin.entries.findById(input.tenantId, event.entryId);
    if (!entry || event.accountId !== receipt.accountId || entry.accountId !== receipt.accountId ||
      entry.direction !== "in" || entry.titleId !== undefined || entry.reversalOf !== undefined || entry.deletedAt !== undefined ||
      entry.currency !== input.selection.currency || Math.round(entry.amount * 100) !== event.serviceCents ||
      entry.occurredAt.getTime() !== onlineDate(event.postingDate).getTime() || entry.competencia !== event.postingDate.slice(0, 7)) {
      throw invalidOnlineAllocation();
    }
  }
  unit.captureOnlineSettlement(input.tenantId, input.processId);
  return { allocations, firstEntryId: first.entryId, titleDate };
}

async function applyOnlineTitlePayment(
  unit: SettlementUnitContext, input: SettlementMoneyInput, financialTitleId: string, firstEntryId: string,
): Promise<string> {
  const { tenantId, actorUserId, amountCents } = input;
  const title = await unit.fin.titles.findByIdForUpdate(tenantId, financialTitleId);
  if (!title || title.direction !== "receivable" || title.status !== "open" || title.paidAmount !== 0 ||
    Math.round(title.amount * 100) !== amountCents) throw invalidOnlineAllocation();
  const pendingCheques = await unit.fin.cheques.findPendingByTitle(tenantId, financialTitleId);
  if (pendingCheques.length > 0) {
    throw new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "title_has_pending_cheque",
      "The financial title has a linked cheque awaiting clearance; unlink the cheque to settle it by another payment method.", {
        chequeIds: pendingCheques.map(({ id }) => id),
        pendingAmount: Math.round(pendingCheques.reduce((total, { amount }) => total + amount, 0) * 100) / 100,
        nextStep: "unlink_cheque", requiredPermission: "cheques:unlink_title",
      });
  }
  const paid = await unit.fin.titles.applyPaymentGuarded({
    tenantId, financialTitleId, amount: amountCents / 100, updatedBy: actorUserId,
  });
  if (!paid || paid.status !== "paid" || Math.round(paid.paidAmount * 100) !== amountCents) throw invalidOnlineAllocation();
  return firstEntryId;
}

// ── B-LEG-M03-04b (F2b) — funções PURAS da fotografia do recibo v2 ─────────────────────────────────────────────

function resolveReceiptPayer(sources: SettlementReceiptSources, process: SettlementProcessRef): ManualSettlementReceiptPayer {
  if (sources.payer) {
    const snapshot = sources.payer.snapshot;
    const hasDocument = snapshot.documentType !== "NONE" && Boolean(snapshot.documentKey);
    return {
      role: sources.payer.role,
      name: snapshot.displayName,
      documentType: hasDocument ? snapshot.documentType : null,
      document: hasDocument ? snapshot.documentKey ?? null : null,
    };
  }
  return {
    role: null,
    name: process.ownerName ?? process.driverName ?? process.vehiclePlate ?? UNIDENTIFIED_PAYER,
    documentType: null,
    document: null,
  };
}

// Entrada EFETIVA (entered_at, nunca declared_entered_at) no fuso do pátio: data AAAA-MM-DD e hora HH:MM.
function formatEntryInTimezone(enteredAt: Date | null, timezone: string): ManualSettlementReceiptV2["entry"] {
  if (!enteredAt) {
    return { date: null, time: null, timezone };
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(enteredAt);
  // Mapa parte → valor (sem despacho por `type`: o censo do 07c trata `x.type ===` como ponto de despacho).
  const byPart = new Map<string, string>(parts.map((item) => [item.type, item.value]));
  const part = (name: Intl.DateTimeFormatPartTypes) => byPart.get(name) ?? "";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}`, timezone };
}

// Período de cobrança: do menor ao maior ref_date das linhas QUITADAS neste ato (sem relógio, sem catálogo).
function buildReceiptBillingPeriod(lines: readonly ManualSettlementReceiptLineV2[]): ManualSettlementReceiptV2["billingPeriod"] {
  const dates = lines.map((line) => line.refDate).filter((date): date is string => Boolean(date)).sort();
  return { start: dates[0] ?? null, end: dates[dates.length - 1] ?? null };
}

// Limite congelado: DAILY usa o limite do regime do processo (regime_daily_quantity_cap); item de catálogo usa
// o quantity_cap do catálogo; nulo quando não se aplica.
function receiptQuantityCap(charge: ProcessCharge, accrual: AccrualContext, sources: SettlementReceiptSources): string | null {
  if (charge.kind === "DAILY") {
    return accrual.dailyItemCap === undefined || accrual.dailyItemCap === null ? null : String(accrual.dailyItemCap);
  }
  if (charge.serviceCatalogId) {
    return sources.catalogQuantityCaps[charge.serviceCatalogId] ?? null;
  }
  return null;
}

// Timbre de UMA filial (a do pátio do processo). Sem filial ⇒ tudo nulo e o ato segue. O logo só é congelado se
// o anexo for marcado como retido NESTA transação; senão o recibo sai sem logo.
async function freezeReceiptLetterhead(
  unit: SettlementUnitContext,
  tenantId: string,
  sources: SettlementReceiptSources,
): Promise<ManualSettlementReceiptV2["letterhead"]> {
  const branch = sources.branch;
  if (!branch) {
    return {
      branchId: null,
      logoAttachmentId: null,
      legalName: null,
      street: null,
      number: null,
      district: null,
      city: null,
      state: null,
      phone: null,
      email: null,
      cnpj: null,
    };
  }
  const retained = branch.logoAttachmentId ? await unit.retainReceiptLogo(tenantId, branch.logoAttachmentId) : false;
  return { ...branch, logoAttachmentId: retained ? branch.logoAttachmentId : null };
}

// As datas das diárias devidas em `asOf`: é o que diz se a diária dispensada por pessoa ocupa vaga na fila. Sem data de
// entrada não há diária devida.
export function dueRefDates(ctx: AccrualContext, asOf: Date): ReadonlySet<string> {
  if (!ctx.enteredAt) return new Set();
  return new Set(computeDuePeriods(buildAccrualParams(ctx, asOf)).map((period) => period.refDate));
}

// Σ money (centavos, evita float). ADJUSTMENT pode ser negativo ⇒ soma assinada.
export function sumMoney(values: readonly string[]): string {
  const cents = values.reduce((acc, value) => acc + Math.round(Number(value) * 100), 0);
  return toMoneyString(cents / 100);
}

// ── B-LEG-M03-04a — estado de liberação (extração PURA, sem mudança de comportamento) ────────────────────────
// O ato de quitação recalcula o M03-03 SOB o lock do processo usando o ledger ligado ao tx: o MESMO contrato
// do gate de liberação, agora como função pura (o getReleaseChargeState apenas carrega ctx/linhas e delega).
export function computeReleaseChargeState(ctx: AccrualContext, lines: readonly ProcessCharge[], now: Date): ReleaseChargeState {
  const { dueCents, exigibleCount, openCount } = summarizeOpenCharges(lines);
  const debtsSettled = openCount === 0;
  // Reconcilia as diárias além do teto no instante do congelamento.
  const freezeAsOf = effectiveAsOf(ctx.frozenAt, now);
  const dueDates = dueRefDates(ctx, freezeAsOf);
  // Diária que o sistema estornou não conta, em veículo nenhum: contada, empurraria diária boa para "a mais".
  // A fila é pelo DIA, não pela ordem de lançamento: o que passa do teto é o fim dela.
  const dailies = dailyQueue(lines, dueDates); // QUEUE_BY_DAY
  const persistedDailyCount = dailies.length;
  let overAccruedDailyIds: string[] = [];
  let nDueNow = 0;
  let nAccrueAtFreezeValue = 0;
  if (ctx.enteredAt) {
    // freeze-retroactive (salto A): nDue (uncapped, time-based) AT now. Se < persistedDailyCount, congelar em now
    // estranharia DAILYs já acumuladas (period termina depois de now) — MODEL-CORRECT p/ ROLLING e CALENDAR.
    // Os dias que o sistema antigo já cobrou saem da conta: o livro do ERP só tem os dele.
    // B-PAGOU-PARA-DIARIA — sem a parada do pagamento: esta conta só recusa abrir a liberação com data para trás.
    const summaryNow = summarizeAccrual(buildAccrualParams({ ...ctx, dailyPaidStopAt: undefined, legacyPaidStopAt: undefined }, now)); // FREEZE_GUARD_IGNORES_PAID_STOP
    nDueNow = summaryNow.nDue - summaryNow.legacyCoveredCount;
    const freezeSummary = summarizeAccrual(buildAccrualParams(ctx, freezeAsOf));
    const nAccrueAtFreeze = freezeSummary.nAccrue;
    const overAccruedUnpaid = dailiesLeavingQueue(dailies, nAccrueAtFreeze, lines); // SAME_CHOICE_AS_THE_BOOK
    overAccruedDailyIds = overAccruedUnpaid.map((daily) => daily.id);
    nAccrueAtFreezeValue = nAccrueAtFreeze;
  }
  const nAccrueAtFreeze = nAccrueAtFreezeValue;
  const dailyShortfall = Math.max(0, nAccrueAtFreeze - persistedDailyCount);
  // M1 (invariante financeiro) — consistente ⟺ o LÍQUIDO de TODA DAILY sobre-acumulada é 0 (centavo EXATO):
  // total_da_DAILY + Σ(ADJUSTMENTs que a apontam) == 0. Um ADJUSTMENT PARCIAL pré-existente (ex. −0,01 postado por
  // um insider com charging:create) deixa líquido≠0 → NÃO consistente → 409 na consumação. Fecha o furo do gate
  // por-existência (que liberaria o cidadão cobrado acima do teto CTB §10, imutável na cadeia).
  const reconciliationConsistent = overAccruedDailyIds.every((id) => dailyNetCents(id, lines) === 0);
  const paidCents = lines.filter(isExigibleCharge).reduce((sum, line) => sum + chargePaidCents(line, lines), 0);
  const settledTotal = toMoneyString((paidCents + dueCents) / 100);
  return {
    debtsSettled,
    reconciliationConsistent,
    settledTotal,
    overAccruedDailyIds,
    persistedDailyCount,
    nDueNow,
    nAccrueAtFreeze,
    dailyShortfall,
    exigibleCount,
    enteredAt: ctx.enteredAt,
    frozenAt: ctx.frozenAt,
  };
}

// ── B-LEG-M03-04a — ATO de quitação manual no balcão (dinheiro; plano B-LEG-M03-04 §3) ──────────────────────
// B-LEI-RETIRADA-QUITADO — quitou tudo: o veículo sai do lote, na MESMA transação. Chamada depois do carimbo e dos estornos.
// A conta é refeita com o livro que o ato deixou e com o período sem diária já encerrado: se algo for devido até o REGISTRO
// (data informada para trás, diária estornada que volta, diária por lançar), o veículo fica no leilão.
// A retirada vale no registro, não na data informada do pagamento, e nunca antes do início do período que ela encerra.
export async function withdrawFromAuctionIfNothingDue(
  unit: SettlementUnitContext,
  input: { readonly tenantId: string; readonly processId: string; readonly actorId?: string },
  accrual: AccrualContext,
  suspendedFrom: Date | undefined,
  stoppedAt: Date | undefined,
  registeredAt: Date,
): Promise<readonly string[]> {
  // 1 ms depois: o banco guarda microssegundos, que se perdem na leitura.
  const withdrawnAt = suspendedFrom && suspendedFrom >= registeredAt ? new Date(suspendedFrom.getTime() + 1) : registeredAt; // AUCTION_WITHDRAW_NOT_BEFORE_SUSPENSION
  const after: AccrualContext = {
    ...accrual,
    dailyPaidStopAt: accrual.dailyPaidStopAt ?? stoppedAt,
    suspensions: accrual.suspensions.map((suspension) =>
      suspendedFrom && suspension.to === undefined ? { ...suspension, to: withdrawnAt } : suspension),
  };
  const ledger = await unit.charges.listCharges({ tenantId: input.tenantId, processId: input.processId });
  const state = computeReleaseChargeState(after, ledger, registeredAt);
  if (!state.debtsSettled || state.dailyShortfall > 0) return []; // AUCTION_WITHDRAW_NOTHING_DUE_AFTER_ACT
  const { lotIds } = await unit.withdrawFromAuctionAfterFullSettlement({ ...input, occurredAt: withdrawnAt });
  return lotIds;
}

export type ChargeDueContext = AccrualParamsSource & { readonly frozenAt?: Date | null; readonly legacyHold?: boolean };

// Leitura do teto, sem gravar estorno. A guia mantém o livro; os leitores da dívida não cobram a sobra.
// A escolha das linhas é a mesma da correção e da quitação, incluindo o recebido parcialmente pelo leiloeiro.
export function overCapDailyIds(ctx: ChargeDueContext | undefined, lines: readonly ProcessCharge[], now: Date, limit?: number): ReadonlySet<string> {
  if (!ctx?.enteredAt || ctx.legacyHold) return new Set();
  const params = buildAccrualParams(ctx, effectiveAsOf(ctx.frozenAt, now));
  const summary = summarizeAccrual(params);
  const itemCap = params.dailyItemCap && params.dailyItemCap > 0 ? params.dailyItemCap : Infinity;
  const cap = Math.min(summary.capCount ?? Infinity, itemCap, limit ?? Infinity);
  if (!Number.isFinite(cap)) return new Set();
  const vacancies = Math.max(0, cap - summary.legacyCoveredCount);
  // Livro que cabe nas vagas não tem sobra: a lista do estoque não refaz o calendário de cada processo.
  if (lines.filter((line) => line.kind === "DAILY").length <= vacancies) return new Set();
  const dueDates = new Set(computeDuePeriods(params).map((period) => period.refDate));
  const queue = dailyQueue(lines, dueDates);
  return new Set(dailiesLeavingQueue(queue, vacancies, lines).map((line) => line.id));
}
