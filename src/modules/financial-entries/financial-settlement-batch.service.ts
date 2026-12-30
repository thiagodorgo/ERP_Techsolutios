import { createHash } from "node:crypto";

import { parseBank, parseChequeNumber, parseOptionalDueDate, validateChequeSettlement } from "../cheques/cheque.validators.js";
import { chequeNumberExistsError } from "../cheques/cheque.repository.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { assertTitleDirection } from "../financial-titles/financial-title.access.js";
import { deriveCompetencia, titleNotFoundError as titleNotFound404, type FinancialTitle } from "../financial-titles/index.js";
import { accountNotLinkedToYardError, requiresOpenCashSession } from "./financial-entry.repository.js";
import {
  applyTitlePaymentInUnit,
  assertActiveHistoryCategory,
  assertTitlePaymentPeriodInUnit,
  assertTitleSettleableInUnit,
  type FinancialEntryClassificationResolver,
} from "./financial-entry.service.js";
import { FINANCIAL_ENTRY_INPUT_PAYMENT_METHODS } from "./financial-entry.types.js";
import { parseLimit, parseOccurredAt, parseOffset, parseOptionalFilterDate } from "./financial-entry.validators.js";
import { runLedgerWrite } from "./ledger-conflict-retry.js";
import type { FinancialSettlementBatchUow, SettlementBatchTransaction, StoredSettlementBatch } from "./financial-settlement-batch.repository.js";
import {
  FinancialSettlementBatchError,
  clientActionCollisionError,
  type CreateSettlementBatchInput,
  type SettlementBatchActor,
  type SettlementBatchPart,
  type SettlementBatchAccountOption,
  type SettlementBatchListQuery,
  type SettlementBatchPreview,
  type SettlementBatchResult,
  type SettlementBatchTitle,
} from "./financial-settlement-batch.types.js";

/** EC-3 — pagamentos por lote, somando as partes de todos os títulos. */
export const MAX_BATCH_PARTS = 100;
/** E-1 — parte em cheque registra cheque, e registrar cheque tem chave própria (a mesma de POST /cheques). */
export const BATCH_CHEQUE_PERMISSION = "cheques:create" as const satisfies Permission;

// B-J4 — BAIXA AGRUPADA. Ordem única de travas (ET-2): período → títulos por id → caixas por id → contas → escritas.
// Tudo ou nada: qualquer recusa desfaz lote, lançamentos, cheques e pagamentos.
export class FinancialSettlementBatchService {
  constructor(
    private readonly uow: FinancialSettlementBatchUow,
    private readonly categories?: FinancialEntryClassificationResolver,
  ) {}

  async settleBatch(actor: SettlementBatchActor, raw: Record<string, unknown>): Promise<SettlementBatchResult> {
    return this.runBatch(actor, raw, "settle");
  }

  async previewBatch(actor: SettlementBatchActor, raw: Record<string, unknown>): Promise<SettlementBatchPreview> {
    return this.runBatch(actor, raw, "preview");
  }

  async listBatches(actor: SettlementBatchActor, raw: Record<string, unknown>) {
    const query = parseSettlementBatchList(raw);
    const result = await this.uow.run(actor.tenantId, (ctx) => ctx.listBatches(actor, query));
    if (!result) throw batchNotFoundError();
    return result;
  }

  async getBatch(actor: SettlementBatchActor, rawId: string) {
    const id = uuid(rawId, "settlement_batch_id");
    const result = await this.uow.run(actor.tenantId, (ctx) => ctx.getBatch(actor, id));
    if (!result) throw batchNotFoundError();
    return result;
  }

  private runBatch(actor: SettlementBatchActor, raw: Record<string, unknown>, mode: "settle"): Promise<SettlementBatchResult>;
  private runBatch(actor: SettlementBatchActor, raw: Record<string, unknown>, mode: "preview"): Promise<SettlementBatchPreview>;
  private async runBatch(actor: SettlementBatchActor, raw: Record<string, unknown>, mode: "settle" | "preview") {
    const input = parseSettlementBatchInput(raw);
    assertChequeRules(input);
    const parts = input.titles.flatMap((title) => title.parts);
    if (parts.some((part) => part.paymentMethod === "check")) assertCanRegisterCheque(actor); // cheque no lote
    const requestFingerprint = fingerprint(input);
    const sameOr409 = (stored: StoredSettlementBatch): SettlementBatchResult => {
      const { requestFingerprint: storedFingerprint, ...result } = stored;
      if (storedFingerprint !== requestFingerprint) throw clientActionCollisionError();
      return result;
    };
    const resolveReplay = async (ctx: SettlementBatchTransaction, stored: StoredSettlementBatch) => {
      const result = sameOr409(stored);
      if (mode === "settle") return result;
      // A impressão igual garante que estas foram as partes aceitas no ato original.
      const planned = input.titles.map((request) => calculateInstallment(request));
      return makePreview(input, planned, await ctx.listAccounts(actor.tenantId, input.yardId, input.currency));
    };
    const competencia = deriveCompetencia(input.occurredAt);
    const titleIds = input.titles.map((title) => title.financialTitleId);
    const allAccountIds = [...new Set(parts.map((part) => part.accountId))].sort();
    const cashAccountIds = [...new Set(parts.filter((part) => part.paymentMethod === "cash").map((part) => part.accountId))].sort();
    const categoryIds = new Set(parts.flatMap((part) => (part.financialCategoryId === undefined ? [] : [part.financialCategoryId])));
    for (const id of categoryIds) await assertActiveHistoryCategory(this.categories, actor.tenantId, id); // categoria do lote
    const uow = this.uow;

    return runLedgerWrite(() => uow.run(actor.tenantId, async (ctx) => {
      // O 404 do pátio vem antes do 403 do lado: o 403 confirmaria que o título existe.
      if (!(await ctx.canAccessYard(actor.tenantId, actor.userId, input.yardId))) throw titleNotFound404();
      assertTitleDirection(actor, "read", input.direction === "in" ? "receivable" : "payable"); // lado do pedido no lote
      const replay = await ctx.findReplay(actor.tenantId, actor.userId, input.clientActionId);
      if (replay) return resolveReplay(ctx, replay);

      await assertTitlePaymentPeriodInUnit(ctx.fin, competencia);
      const locked = new Map<string, FinancialTitle>();
      for (const id of [...titleIds].sort()) {
        const title = await ctx.fin.titles.findByIdForUpdate(actor.tenantId, id);
        if (!title || title.deletedAt != null || title.yardId !== input.yardId) throw titleNotFound404();
        locked.set(id, title);
      }
      // Dois envios iguais ao mesmo tempo: o segundo esperou nos títulos e agora encontra o lote do primeiro.
      const lateReplay = await ctx.findReplay(actor.tenantId, actor.userId, input.clientActionId);
      if (lateReplay) return resolveReplay(ctx, lateReplay);

      for (const title of locked.values()) assertTitleDirection(actor, "read", title.direction); // lado do titulo no lote
      const planned: ReturnType<typeof calculateInstallment>[] = [];
      const expectedDirection = input.direction === "in" ? "receivable" : "payable";
      for (const request of input.titles) {
        const title = locked.get(request.financialTitleId)!;
        if (title.direction !== expectedDirection) {
          throw batchError(422, "direction_mismatch", "All titles must have the requested direction.");
        }
        await assertTitleSettleableInUnit(ctx.fin, actor.tenantId, title);
        if (title.currency !== input.currency) throw batchError(422, "currency_mismatch", "All titles must use the batch currency.");
        planned.push(calculateInstallment(request, title));
      }
      for (const accountId of allAccountIds) {
        if (!(await ctx.linkedYardIds(actor.tenantId, accountId)).includes(input.yardId)) throw accountNotLinkedToYardError();
      }

      const cashSessions = await ctx.lockCashSessions(actor.tenantId, input.yardId, cashAccountIds, requiresOpenCashSession(input.direction));
      await ctx.reserveAccounts(actor.tenantId, input.currency, allAccountIds);

      if (mode === "preview") {
        const withdrawnBySession = new Map<string, number>();
        for (const part of parts) {
          // O ato confere o número no repositório do cheque no momento da gravação.
          if (part.cheque && await ctx.chequeNumberInUse(actor.tenantId, part.accountId, part.cheque.chequeNumber)) {
            throw chequeNumberExistsError();
          }
          const sessionId = input.direction === "out" && part.paymentMethod === "cash" ? cashSessions.get(part.accountId) : undefined;
          if (sessionId !== undefined) {
            // O ato soma as saídas já lançadas na mesma transação. A prévia carrega o acumulado em centavos.
            const withdrawn = (withdrawnBySession.get(sessionId) ?? 0) + part.amountCents;
            await ctx.fin.assertCashDrawerBalance(sessionId, withdrawn / 100);
            withdrawnBySession.set(sessionId, withdrawn);
          }
        }
        return makePreview(input, planned, await ctx.listAccounts(actor.tenantId, input.yardId, input.currency));
      }

      const status = parts.some((part) => part.paymentMethod === "check") ? "pending_cheque" : "settled";
      const batch = await ctx.createBatch({
        tenantId: actor.tenantId,
        yardId: input.yardId,
        actorUserId: actor.userId,
        clientActionId: input.clientActionId,
        requestFingerprint,
        direction: input.direction,
        currency: input.currency,
        status,
        occurredAt: input.occurredAt,
      });

      const entryIds: string[] = [];
      const chequeIds: string[] = [];
      for (const installment of planned) {
        const title = locked.get(installment.financialTitleId)!;
        for (const part of installment.parts) {
          if (part.cheque !== undefined) {
            // O cheque fica pendente: nem lançamento nem pagamento antes da compensação.
            const cheque = await ctx.fin.cheques.create({
              tenantId: actor.tenantId,
              accountId: part.accountId,
              titleId: title.id,
              yardId: input.yardId,
              settlementBatchId: batch.id,
              direction: input.direction === "in" ? "received" : "issued",
              chequeNumber: part.cheque.chequeNumber,
              bank: part.cheque.bank,
              amount: part.amountCents / 100,
              currency: input.currency,
              dueDate: part.cheque.dueDate,
              isSight: part.cheque.isSight,
              createdBy: actor.userId,
              updatedBy: actor.userId,
            });
            chequeIds.push(cheque.id);
            continue;
          }
          const entry = await applyTitlePaymentInUnit(ctx.fin, {
            tenantId: actor.tenantId,
            userId: actor.userId,
            title,
            account: { id: part.accountId, currency: input.currency },
            yardId: input.yardId,
            settlementBatchId: batch.id,
            reserved: {
              accountsReserved: true,
              cashSessionId: part.paymentMethod === "cash" ? cashSessions?.get(part.accountId) : undefined,
            },
            amount: part.amountCents / 100,
            direction: input.direction,
            paymentMethod: part.paymentMethod,
            occurredAt: input.occurredAt,
            competencia,
            financialCategoryId: part.financialCategoryId,
          });
          entryIds.push(entry.id);
        }
      }

      return {
        id: batch.id,
        yardId: input.yardId,
        status,
        clientActionId: input.clientActionId,
        occurredAt: input.occurredAt,
        titleIds: [...titleIds].sort(),
        entryIds: entryIds.sort(),
        chequeIds: chequeIds.sort(),
        replayed: false,
      };
    }));
  }
}

function calculateInstallment(request: SettlementBatchTitle, title?: FinancialTitle) {
  const totalCents = request.parts.reduce((sum, part) => sum + part.amountCents, 0);
  const openCents = title ? toCents(title.amount) - toCents(title.paidAmount) - toCents(title.abatementAmount) : totalCents;
  if (totalCents !== openCents) {
    throw batchError(422, "settlement_amount_mismatch", "The parts must exactly cover the open balance.");
  }
  const postedCents = request.parts.reduce((sum, part) => sum + (part.cheque ? 0 : part.amountCents), 0);
  return { ...request, totalCents, remainingCents: openCents - postedCents };
}

function makePreview(
  input: CreateSettlementBatchInput,
  planned: readonly ReturnType<typeof calculateInstallment>[],
  accounts: readonly SettlementBatchAccountOption[],
): SettlementBatchPreview {
  const totalsByPaymentMethod: SettlementBatchPreview["totalsByPaymentMethod"] = {};
  for (const { parts } of planned) {
    for (const part of parts) {
      totalsByPaymentMethod[part.paymentMethod] = (totalsByPaymentMethod[part.paymentMethod] ?? 0) + part.amountCents;
    }
  }
  for (const method of FINANCIAL_ENTRY_INPUT_PAYMENT_METHODS) {
    const cents = totalsByPaymentMethod[method];
    if (cents !== undefined) totalsByPaymentMethod[method] = cents / 100;
  }
  return {
    yardId: input.yardId,
    currency: input.currency,
    total: planned.reduce((sum, installment) => sum + installment.totalCents, 0) / 100,
    totalsByPaymentMethod,
    installmentCount: planned.length,
    installments: planned.map(({ financialTitleId, remainingCents }) => ({ financialTitleId, remainingBalance: remainingCents / 100 })),
    accounts,
  };
}

function parseSettlementBatchList(raw: Record<string, unknown>): SettlementBatchListQuery {
  const direction = raw.direction ?? raw.type;
  if (direction !== undefined && direction !== "in" && direction !== "out") {
    throw batchError(400, "invalid_direction", "direction must be in or out.");
  }
  return {
    yardId: raw.yard_id === undefined ? undefined : uuid(raw.yard_id, "yard_id"),
    direction,
    from: parseOptionalFilterDate(raw.from),
    to: parseOptionalFilterDate(raw.to),
    limit: parseLimit(raw.limit),
    offset: parseOffset(raw.offset),
  };
}

function batchNotFoundError(): FinancialSettlementBatchError {
  return batchError(404, "settlement_batch_not_found", "Settlement batch not found.");
}
function assertCanRegisterCheque(actor: SettlementBatchActor): void {
  if (!actor.permissions.includes(BATCH_CHEQUE_PERMISSION) || (actor.deniedPermissions ?? []).includes(BATCH_CHEQUE_PERMISSION)) {
    throw batchError(403, "cheque_create_forbidden", "Registering a cheque in the batch requires the cheque create permission.");
  }
}

export function parseSettlementBatchInput(raw: Record<string, unknown>): CreateSettlementBatchInput {
  const yardId = uuid(raw.yard_id ?? raw.yardId, "yard_id");
  const clientActionId = text(raw.client_action_id ?? raw.clientActionId, "client_action_id", 120);
  // Obrigatória: sem ela, "agora" mudaria a cada envio e a repetição do mesmo comando viraria outro pedido.
  const occurredAt = parseOccurredAt(text(raw.occurred_at ?? raw.occurredAt, "occurred_at", 40));
  const direction = raw.direction;
  if (direction !== "in" && direction !== "out") throw batchError(400, "invalid_direction", "direction must be in or out.");
  if (!Array.isArray(raw.titles) || raw.titles.length < 1) {
    throw batchError(400, "invalid_titles", "titles must contain at least one item.");
  }
  const seen = new Set<string>();
  const titles = raw.titles.map((value): SettlementBatchTitle => {
    const item = record(value, "invalid_title", "Each title must be an object.");
    const financialTitleId = uuid(item.financial_title_id ?? item.financialTitleId, "financial_title_id");
    if (seen.has(financialTitleId)) throw batchError(422, "duplicate_title", "A title cannot appear twice.");
    seen.add(financialTitleId);
    if (!Array.isArray(item.parts) || item.parts.length < 1 || item.parts.length > 10) {
      throw batchError(400, "invalid_parts", "parts must contain between 1 and 10 items.");
    }
    return { financialTitleId, parts: item.parts.map(parsePart) };
  });
  if (titles.reduce((sum, title) => sum + title.parts.length, 0) > MAX_BATCH_PARTS) throw batchTooLargeError(); // teto do lote
  return { yardId, clientActionId, occurredAt, direction, currency: "BRL", titles };
}

function parsePart(value: unknown): SettlementBatchPart {
  const raw = record(value, "invalid_part", "Each part must be an object.");
  const paymentMethod = FINANCIAL_ENTRY_INPUT_PAYMENT_METHODS.find((method) => method === (raw.payment_method ?? raw.paymentMethod));
  if (paymentMethod === undefined) throw batchError(400, "invalid_payment_method", "payment_method is invalid.");
  const rawCategory = raw.financial_category_id ?? raw.financialCategoryId;
  const noCategory = rawCategory === undefined || rawCategory === null || rawCategory === "";
  const base = {
    amountCents: parseMoneyCents(raw.amount, "amount"),
    paymentMethod,
    accountId: uuid(raw.account_id ?? raw.accountId, "account_id"),
    financialCategoryId: noCategory ? undefined : uuid(rawCategory, "financial_category_id"),
  };
  if (base.amountCents <= 0) throw batchError(400, "invalid_amount", "amount must be greater than zero.");
  if (paymentMethod !== "check") return base;
  const cheque = record(raw.cheque, "invalid_cheque", "Cheque data is required.");
  return {
    ...base,
    cheque: {
      bank: parseBank(cheque.bank),
      chequeNumber: parseChequeNumber(cheque.cheque_number ?? cheque.chequeNumber),
      ...validateChequeSettlement(parseOptionalDueDate(cheque.due_date ?? cheque.dueDate), cheque.is_sight ?? cheque.isSight),
    },
  };
}

function assertChequeRules(input: CreateSettlementBatchInput): void {
  const seenCheques = new Set<string>();
  const seenInstruments = new Set<string>();
  for (const title of input.titles) {
    if (title.parts.some((part) => part.paymentMethod === "check") && title.parts.length !== 1) throw checkMustCoverTitleAloneError();
    const part = title.parts[0]!;
    if (part.cheque === undefined) continue;
    const chequeKey = JSON.stringify([part.accountId, part.cheque.chequeNumber]);
    if (seenCheques.has(chequeKey)) throw chequeNumberExistsError();
    seenCheques.add(chequeKey);
    const instrumentKey = JSON.stringify([part.accountId, part.cheque.bank.toLowerCase(), part.cheque.chequeNumber.toLowerCase()]);
    if (seenInstruments.has(instrumentKey)) throw checkSharedAcrossTitlesError();
    seenInstruments.add(instrumentKey);
  }
}

export function checkSharedAcrossTitlesError(): FinancialSettlementBatchError {
  return batchError(422, "check_shared_across_titles", "A cheque can cover only one title.");
}

export function checkMustCoverTitleAloneError(): FinancialSettlementBatchError {
  return batchError(422, "check_must_cover_title_alone", "A title paid by cheque cannot contain another payment method.");
}

export function batchTooLargeError(): FinancialSettlementBatchError {
  return batchError(422, "settlement_batch_too_large", "Este lote tem mais de 100 pagamentos. Divida em lotes menores.");
}

// Nem a ordem dos títulos nem a das partes muda o que foi pedido.
function fingerprint(input: CreateSettlementBatchInput): string {
  const titles = [...input.titles]
    .sort((left, right) => (left.financialTitleId < right.financialTitleId ? -1 : 1))
    .map((title) => ({
      id: title.financialTitleId,
      parts: title.parts.map((part) => {
        if (!part.cheque) return JSON.stringify(part);
        // O pedido antigo de cheque bom para gravava a impressão sem isSight.
        const { isSight, ...cheque } = part.cheque;
        return JSON.stringify({ ...part, cheque: isSight ? { ...cheque, isSight } : cheque });
      }).sort(),
    }));
  return createHash("sha256")
    .update(JSON.stringify({ ...input, occurredAt: input.occurredAt.toISOString(), titles }))
    .digest("hex");
}

const MAX_MONEY_CENTS = 999_999_999_999; // Decimal(12,2)

/** Reais → centavos inteiros, a regra única do lote e do caixa: 1.10 e 19.99 passam; 1.105 e texto vazio, não. */
export function parseMoneyCents(value: unknown, field: string): number {
  const normalized = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  const cents = Math.round(normalized * 100);
  // A folga cresce com o valor porque o erro do ponto flutuante também cresce.
  if (!Number.isFinite(normalized) || normalized < 0 || Math.abs(normalized * 100 - cents) > 1e-6 + cents * 4e-16) {
    throw batchError(400, `invalid_${field}`, `${field} must be a non-negative number with at most two decimals.`);
  }
  if (cents > MAX_MONEY_CENTS) throw batchError(422, "amount_overflow", `${field} exceeds the supported range.`);
  return cents;
}

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

function record(value: unknown, reason: string, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw batchError(400, reason, message);
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, max: number): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (normalized.length < 1 || normalized.length > max) throw batchError(400, `invalid_${field}`, `${field} is invalid.`);
  return normalized;
}

// Minúsculas: a ordem das travas e a comparação com o que vem do banco dependem disso.
function uuid(value: unknown, field: string): string {
  const parsed = text(value, field, 36);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed)) {
    throw batchError(400, `invalid_${field}`, `${field} must be a UUID.`);
  }
  return parsed.toLowerCase();
}

function batchError(statusCode: number, reason: string, message: string): FinancialSettlementBatchError {
  return new FinancialSettlementBatchError(statusCode, reason, message);
}

let defaultService: Promise<FinancialSettlementBatchService> | undefined;

export function createDefaultFinancialSettlementBatchService(): Promise<FinancialSettlementBatchService> {
  defaultService ??= (async () => {
    const [{ createPrismaFinancialSettlementBatchUow }, { createPrismaFinancialCategoryRepository }] = await Promise.all([
      import("./financial-settlement-batch-prisma.repository.js"),
      import("../registry/financial-classifications/financial-classifications-prisma.repository.js"),
    ]);
    const categories = await createPrismaFinancialCategoryRepository();
    return new FinancialSettlementBatchService(await createPrismaFinancialSettlementBatchUow(), {
      financialCategory: (tenantId, financialCategoryId) => categories.findVisibleById(tenantId, financialCategoryId),
    });
  })();
  return defaultService;
}
