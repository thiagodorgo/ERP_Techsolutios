// B-J4 (etapa A) — baixa agrupada e pátio, em memória. A unidade é a de memória do produto (journal com volta atrás) com
// os repositórios de memória de verdade; só o que é próprio do banco (pátio, vínculo, caixa, lote) é dublê. Corrida, trava
// e RLS não se provam aqui: são da suíte -db.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { InMemoryChequeRepository } from "../src/modules/cheques/cheque.repository.js";
import { ChequeService } from "../src/modules/cheques/cheque.service.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import {
  InMemoryFinancialEntryRepository,
  LEGACY_WITHOUT_YARD,
  accountInactiveError,
  cashSessionRequiredError,
  requiresOpenCashSession,
  yardNotFoundError,
  type FinancialYardAccess,
} from "../src/modules/financial-entries/financial-entry.repository.js";
import { FinancialEntryService } from "../src/modules/financial-entries/financial-entry.service.js";
import { accountReachFromYards } from "../src/modules/financial-entries/financial-yard-scope.js";
import type {
  CreateSettlementBatchRecord,
  SettlementBatchTransaction,
  StoredSettlementBatch,
} from "../src/modules/financial-entries/financial-settlement-batch.repository.js";
import type { SettlementBatchDetails } from "../src/modules/financial-entries/financial-settlement-batch.types.js";
import { FinancialSettlementBatchService } from "../src/modules/financial-entries/financial-settlement-batch.service.js";
import {
  InMemoryFinancialPeriodCloseRepository,
  InMemoryFinancialTitleRepository,
} from "../src/modules/financial-titles/financial-title.repository.js";
import { toFinancialTitleDto, toFinancialTitleListDto } from "../src/modules/financial-titles/financial-title.dto.js";
import { FinancialTitleService } from "../src/modules/financial-titles/financial-title.service.js";
import { createMemoryFinancialUnitOfWork, type FinancialUnitOfWork } from "../src/modules/financial-uow/index.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const YARD_1 = "33333333-3333-4333-8333-333333333333";
const YARD_2 = "33333333-3333-4333-8333-444444444444";
const ACCOUNT = "44444444-4444-4444-8444-444444444444";
const INACTIVE = "44444444-4444-4444-8444-555555555555";
const SESSION = "88888888-8888-4888-8888-888888888888";
const WHEN = "2026-12-21T12:00:00.000Z";
const COMPETENCIA = "2026-12";

type Actor = { tenantId: string; userId: string; roles: readonly never[]; permissions: readonly never[]; deniedPermissions?: readonly never[] };
function actor(permissions: readonly string[], deniedPermissions: readonly string[] = []): Actor {
  return {
    tenantId: TENANT,
    userId: USER,
    roles: ["finance"] as unknown as readonly never[],
    permissions: permissions as unknown as readonly never[],
    deniedPermissions: deniedPermissions as unknown as readonly never[],
  };
}
const FULL = actor(["financial_entries:create", "financial_titles:read", "cheques:create"]);

function scope(yardIds: readonly string[], organizationWide = false): EffectiveUserAccessScope {
  return { organizationWide, branchIds: new Set(), yardIds: new Set(yardIds), teamIds: new Set(), authorityIds: new Set() };
}

function world(accountYards: Record<string, string[]> = { [ACCOUNT]: [YARD_1], [INACTIVE]: [YARD_1] }) {
  const titles = new InMemoryFinancialTitleRepository();
  const entries = new InMemoryFinancialEntryRepository((tenantId, accountId, yardId) =>
    tenantId === TENANT && (accountYards[accountId] ?? []).includes(yardId),
  );
  const cheques = new InMemoryChequeRepository();
  const periods = new InMemoryFinancialPeriodCloseRepository();
  const uow = createMemoryFinancialUnitOfWork({
    titles,
    entries,
    cheques,
    periodCloses: periods,
    workOrderItems: { snapshotTenantForUow: () => [], restoreTenantForUow: () => undefined } as never,
    customers: { snapshotTenantForUow: () => [], restoreTenantForUow: () => undefined } as never,
    suppliers: { snapshotTenantForUow: () => [], restoreTenantForUow: () => undefined } as never,
  });
  const batches = new Map<string, CreateSettlementBatchRecord & { id: string }>();
  const state = { openSessions: new Map([[ACCOUNT, SESSION]]), visibleYards: [YARD_1], opened: 0 };

  const detail = (row: CreateSettlementBatchRecord & { id: string }): SettlementBatchDetails => {
    const lines = [
      ...entries.snapshotTenantForUow(row.tenantId)
        .filter((entry) => entry.settlementBatchId === row.id)
        .map((entry) => ({
          id: entry.id, financialTitleId: entry.titleId ?? null, accountId: entry.accountId,
          amount: entry.amount, paymentMethod: entry.paymentMethod, reversed: false,
        })),
      ...cheques.snapshotTenantForUow(row.tenantId)
        .filter((cheque) => cheque.settlementBatchId === row.id)
        .map((cheque) => ({
          id: cheque.id, financialTitleId: cheque.titleId ?? null, accountId: cheque.accountId,
          amount: cheque.amount, paymentMethod: "check", chequeStatus: cheque.status, reversed: false,
        })),
    ];
    return {
      id: row.id, yardId: row.yardId, actorUserId: row.actorUserId, occurredAt: row.occurredAt,
      direction: row.direction, currency: row.currency, status: "registered",
      total: lines.reduce((total, line) => total + line.amount, 0), lines,
    };
  };
  const own = (fin: SettlementBatchTransaction["fin"]): SettlementBatchTransaction => ({
    fin,
    canAccessYard: async (_tenantId, _userId, yardId) => state.visibleYards.includes(yardId),
    findReplay: async (_tenantId, userId, key): Promise<StoredSettlementBatch | undefined> => {
      const row = [...batches.values()].find((item) => item.actorUserId === userId && item.clientActionId === key);
      if (!row) return undefined;
      const list = (await entries.list({ tenantId: TENANT, includeDeleted: false, limit: 1000, offset: 0 })).items;
      const chequeList = (await cheques.list({ tenantId: TENANT, includeDeleted: false, limit: 1000, offset: 0 })).items;
      const mine = [...list, ...chequeList].filter((item) => item.settlementBatchId === row.id);
      return {
        id: row.id,
        yardId: row.yardId,
        status: row.status,
        clientActionId: row.clientActionId,
        occurredAt: row.occurredAt,
        titleIds: [...new Set(mine.map((item) => item.titleId!))].sort(),
        entryIds: list.filter((item) => item.settlementBatchId === row.id).map((item) => item.id).sort(),
        chequeIds: chequeList.filter((item) => item.settlementBatchId === row.id).map((item) => item.id).sort(),
        replayed: true,
        requestFingerprint: row.requestFingerprint,
      };
    },
    linkedYardIds: async (_tenantId, accountId) => (accountId === ACCOUNT || accountId === INACTIVE ? [YARD_1] : [YARD_2]),
    lockCashSessions: async (_tenantId, _yardId, accountIds, required) => {
      if (required && accountIds.some((id) => !state.openSessions.has(id))) throw cashSessionRequiredError();
      return state.openSessions;
    },
    reserveAccounts: async (_tenantId, _currency, accountIds) => {
      if (accountIds.includes(INACTIVE)) throw accountInactiveError();
    },
    listAccounts: async () => [{ id: ACCOUNT, name: "Conta", kind: "cash" }],
    chequeNumberInUse: async (tenantId, accountId, number) =>
      cheques.snapshotTenantForUow(tenantId).some((item) => item.accountId === accountId && item.chequeNumber === number),
    listBatches: async ({ tenantId }, { yardId, limit, offset }) => {
      if (yardId !== undefined && !state.visibleYards.includes(yardId)) return undefined;
      const accessible = [...batches.values()].filter((row) =>
        row.tenantId === tenantId && state.visibleYards.includes(row.yardId) && (yardId === undefined || row.yardId === yardId));
      return { items: accessible.slice(offset, offset + limit).map(detail), total: accessible.length, limit, offset };
    },
    getBatch: async ({ tenantId }, id) => {
      const row = batches.get(id);
      return row && row.tenantId === tenantId && state.visibleYards.includes(row.yardId) ? detail(row) : undefined;
    },
    createBatch: async (input) => {
      const id = randomUUID();
      batches.set(id, { ...input, id });
      return { id };
    },
  });
  const categories = new Map<string, { isActive: boolean; kind: string }>();
  const service = new FinancialSettlementBatchService(
    {
      run: async (tenantId, work) => {
        state.opened += 1;
        const before = new Map(batches);
        try {
          return await uow.run(tenantId, (fin) => work(own(fin)));
        } catch (error) {
          batches.clear();
          for (const [id, row] of before) batches.set(id, row);
          throw error;
        }
      },
    },
    { financialCategory: async (_tenantId, id) => categories.get(id) as never },
  );
  const title = async (amount = 100, extra: Record<string, unknown> = {}) =>
    (
      await titles.create({
        tenantId: TENANT,
        direction: "receivable",
        partyType: "customer",
        partyName: "Cliente",
        amount,
        currency: "BRL",
        issueDate: new Date(WHEN),
        dueDate: new Date(WHEN),
        status: "open",
        competencia: COMPETENCIA,
        yardId: YARD_1,
        ...extra,
      })
    ).id;
  const snapshot = () =>
    JSON.stringify({
      titles: titles.snapshotTenantForUow(TENANT).map((row) => [row.id, row.paidAmount, row.status]),
      entries: entries.snapshotTenantForUow(TENANT).length,
      cheques: cheques.snapshotTenantForUow(TENANT).length,
      batches: batches.size,
    });
  return { titles, entries, cheques, periods, uow, batches, state, categories, service, title, snapshot };
}

const part = (amount: unknown, payment_method = "pix", extra: Record<string, unknown> = {}) => ({ amount, payment_method, account_id: ACCOUNT, ...extra });
const chequePart = (amount: number, cheque_number: string) => part(amount, "check", { cheque: { bank: "001", cheque_number, is_sight: true } });
const item = (financial_title_id: string, ...parts: unknown[]) => ({ financial_title_id, parts });
const body = (titles: unknown[], extra: Record<string, unknown> = {}) => ({
  yard_id: YARD_1,
  client_action_id: "j4-acao-1",
  occurred_at: WHEN,
  direction: "in",
  titles,
  ...extra,
});

async function refused(w: ReturnType<typeof world>, who: Actor, raw: Record<string, unknown>, statusCode: number, reason: string) {
  const before = w.snapshot();
  await assert.rejects(() => w.service.settleBatch(who, raw), { statusCode, reason });
  assert.equal(w.snapshot(), before, `${reason}: algo ficou gravado`);
}

describe("Leituras da baixa agrupada", () => {
  it("T-LEITURA-01 prévia preserva todos os registros e coincide com 200 lotes gravados", async () => {
    const cents = (amount: number) => Math.round(amount * 100);
    for (let i = 0; i < 200; i++) {
      const w = world();
      const payable = i % 2 === 1;
      // O CAS em memória soma paidAmount e abatementAmount como Number, sem arredondar a soma.
      // Valores múltiplos de 25 centavos exercitam abatimento sem depender do arredondamento binário.
      // Os outros casos exercitam os centavos arbitrários sem abatimento.
      const withAbatement = i % 3 !== 0;
      const alreadyPaid = withAbatement ? 25 * (i + 1) : 101 + i;
      const abatement = withAbatement ? 25 * (i % 11 + 1) : 0;
      const split = withAbatement ? 25 * (i % 17 + 1) : 17 + i;
      const other = withAbatement ? 25 * (i % 13 + 1) : 251 + i * 3;
      const total = split + other;
      const paid = await w.title((alreadyPaid + abatement + total) / 100, { direction: payable ? "payable" : "receivable" });
      const [row] = w.titles.snapshotTenantForUow(TENANT);
      w.titles.restoreTenantForUow(TENANT, [{ ...row!, paidAmount: alreadyPaid / 100, abatementAmount: abatement / 100, status: "partially_paid" }]);
      const pending = 501 + i * 31;
      const byCheque = await w.title(pending / 100, { direction: payable ? "payable" : "receivable" });
      const first = ["cash", "card", "pix", "boleto", "transfer"][i % 5]!;
      const second = ["card", "pix", "boleto", "transfer", "cash"][i % 5]!;
      const raw = body([item(paid, part(split / 100, first), part(other / 100, second)), item(byCheque, chequePart(pending / 100, "9001"))],
        { direction: payable ? "out" : "in" });
      const snapshot = () => structuredClone({
        titles: w.titles.snapshotTenantForUow(TENANT),
        entries: w.entries.snapshotTenantForUow(TENANT),
        cheques: w.cheques.snapshotTenantForUow(TENANT),
        periods: w.periods.listRows(TENANT),
        batches: [...w.batches],
      });
      const before = snapshot();
      const preview = await w.service.previewBatch(FULL, raw);
      assert.deepEqual(snapshot(), before);
      const result = await w.service.settleBatch(FULL, raw);
      assert.equal(result.replayed, false);
      const entries = w.entries.snapshotTenantForUow(TENANT);
      const cheques = w.cheques.snapshotTenantForUow(TENANT);
      assert.equal(cents(preview.total), [...entries, ...cheques].reduce((sum, line) => sum + cents(line.amount), 0));
      assert.deepEqual(preview.totalsByPaymentMethod, { [first]: split / 100, [second]: other / 100, check: pending / 100 });
      assert.equal(preview.installmentCount, 2);
      for (const line of preview.installments) {
        const saved = (await w.titles.findById(TENANT, line.financialTitleId))!;
        assert.equal(cents(line.remainingBalance), cents(saved.amount) - cents(saved.paidAmount) - cents(saved.abatementAmount));
      }
      if (i === 0) {
        const after = snapshot();
        assert.deepEqual(await w.service.previewBatch(FULL, raw), preview);
        assert.deepEqual(snapshot(), after);
        await assert.rejects(() => w.service.previewBatch(FULL, { ...raw, titles: [item(paid, part(1))] }),
          { statusCode: 409, reason: "client_action_collision" });
      }
    }
  });

  it("T-LEITURA-02 prévia usa as recusas do ato", async () => {
    const w = world();
    const id = await w.title();
    const bad = body([item(id, part(99))]);
    for (const request of [bad, { ...bad, yard_id: YARD_2 }]) {
      const error = request.yard_id === YARD_2 ? { statusCode: 404, reason: "title_not_found" } :
        { statusCode: 422, reason: "settlement_amount_mismatch" };
      await assert.rejects(() => w.service.previewBatch(FULL, request), error);
      await assert.rejects(() => w.service.settleBatch(FULL, request), error);
    }
    const first = body([item(id, chequePart(100, "9001"))]);
    await w.service.settleBatch(FULL, first);
    const second = body([item(await w.title(), chequePart(100, "9001"))], { client_action_id: "outro" });
    const before = w.snapshot();
    await assert.rejects(() => w.service.previewBatch(FULL, second), { statusCode: 409, reason: "cheque_number_exists" });
    await assert.rejects(() => w.service.settleBatch(FULL, second), { statusCode: 409, reason: "cheque_number_exists" });
    assert.equal(w.snapshot(), before);
  });

  it("T-LEITURA-03 lote com cheque pendente aparece e pátio alheio recebe 404", async () => {
    const w = world();
    const id = await w.title();
    const batch = await w.service.settleBatch(FULL, body([item(id, chequePart(100, "9001"))]));
    const list = await w.service.listBatches(FULL, {});
    assert.equal(list.total, 1);
    assert.equal(list.items[0]?.id, batch.id);
    const detail = await w.service.getBatch(FULL, batch.id);
    assert.equal(detail.total, 100);
    assert.equal(detail.status, "registered");
    assert.deepEqual(detail.lines.map((line) => [line.paymentMethod, line.chequeStatus]), [["check", "registered"]]);
    w.state.visibleYards = [YARD_2];
    await assert.rejects(() => w.service.getBatch(FULL, batch.id), { statusCode: 404, reason: "settlement_batch_not_found" });
    await assert.rejects(() => w.service.listBatches(FULL, { yard_id: YARD_1 }), { statusCode: 404, reason: "settlement_batch_not_found" });
    assert.equal((await w.service.listBatches(FULL, {})).total, 0);
  });
});
describe("B-J4 baixa agrupada", () => {
  it("T-J4-01 lote multi-meio é uma unidade e cheque fica pendente", async () => {
    const w = world();
    const paid = await w.title(100);
    const byCheque = await w.title(50);
    const result = await w.service.settleBatch(FULL, body([item(paid, part(60, "cash"), part(40, "card")), item(byCheque, chequePart(50, "9001"))]));

    assert.equal(result.status, "pending_cheque");
    assert.equal(result.replayed, false);
    const entries = w.entries.snapshotTenantForUow(TENANT);
    assert.deepEqual(
      entries.map((row) => [row.paymentMethod, row.amount, row.titleId, row.yardId, row.settlementBatchId, row.cashSessionId]).sort(),
      [
        ["card", 40, paid, YARD_1, result.id, undefined],
        ["cash", 60, paid, YARD_1, result.id, SESSION],
      ].sort(),
    );
    const [cheque] = w.cheques.snapshotTenantForUow(TENANT);
    assert.equal(cheque!.isSight, true);
    assert.equal(cheque!.dueDate, undefined);
    assert.deepEqual(
      [cheque!.status, cheque!.titleId, cheque!.yardId, cheque!.settlementBatchId, cheque!.amount],
      ["registered", byCheque, YARD_1, result.id, 50],
    );
    const settled = await w.titles.findById(TENANT, paid);
    const pending = await w.titles.findById(TENANT, byCheque);
    assert.deepEqual([settled!.paidAmount, settled!.status], [100, "paid"]);
    assert.deepEqual([pending!.paidAmount, pending!.status], [0, "open"], "cheque não paga antes de compensar");
  });

  it("F17 lote aceita bom para e desfaz tudo ao repetir número de cheque ativo", async () => {
    const w = world();
    const one = await w.title(100);
    const dated = part(100, "check", { cheque: { bank: "001", cheque_number: "lote-data", due_date: "2027-01-02" } });
    const result = await w.service.settleBatch(FULL, body([item(one, dated)]));
    const first = w.cheques.snapshotTenantForUow(TENANT).find(c => c.id === result.chequeIds[0]);
    assert.equal(first?.isSight, false);
    assert.equal(first?.dueDate?.toISOString().slice(0, 10), "2027-01-02");
    const two = await w.title(100);
    const before = w.snapshot();
    await assert.rejects(() => w.service.settleBatch(FULL, body([item(two, chequePart(100, "lote-data"))], { client_action_id: "f17-outro" })), { statusCode: 409, reason: "cheque_number_exists" });
    assert.equal(w.snapshot(), before);
  });

  it("T-J4-01 falha na última escrita desfaz o lote inteiro", async () => {
    const w = world();
    const first = await w.title(100);
    const second = await w.title(100);
    const apply = w.titles.applyPaymentGuarded.bind(w.titles);
    w.titles.applyPaymentGuarded = async (input) => {
      if (input.financialTitleId === second) throw new Error("falha no meio");
      return apply(input);
    };
    const before = w.snapshot();
    await assert.rejects(() => w.service.settleBatch(FULL, body([item(first, part(100)), item(second, part(100))])), /falha no meio/);
    assert.equal(w.snapshot(), before);
  });

  it("T-J4-11 cheque compartilhado, misturado ou de valor diferente é recusado; dinheiro e cartão dividem", async () => {
    const w = world();
    const a = await w.title(100);
    const b = await w.title(50);
    await refused(w, FULL, body([item(a, chequePart(100, "same")), item(b, chequePart(50, "SAME"))]), 422, "check_shared_across_titles");
    await refused(w, FULL, body([item(a, chequePart(50, "x"), part(50, "cash"))]), 422, "check_must_cover_title_alone");
    await refused(w, FULL, body([item(a, chequePart(99, "x"))]), 422, "settlement_amount_mismatch");
    const ok = await w.service.settleBatch(FULL, body([item(a, part(60, "cash"), part(40, "card"))]));
    assert.equal(ok.status, "settled");
  });

  it("T-J4-15 T-J4-16 T-J4-17 T-J4-18 cada recusa da baixa vale no lote, com o mesmo motivo e nada gravado", async () => {
    const w = world();
    const good = await w.title(100);
    const withBad = (id: string, ...parts: unknown[]) => body([item(good, part(100)), item(id, ...parts)]);

    await refused(w, FULL, withBad(await w.title(100), part(100, "pix", { account_id: INACTIVE })), 422, "account_inactive");
    const inactiveCheque = part(100, "check", { account_id: INACTIVE, cheque: { bank: "1", cheque_number: "1", is_sight: true } });
    await refused(w, FULL, withBad(await w.title(100), inactiveCheque), 422, "account_inactive");
    await refused(w, FULL, withBad(await w.title(100), part(100, "pix", { account_id: randomUUID() })), 422, "account_not_linked_to_yard");
    await refused(w, FULL, withBad(await w.title(100, { status: "cancelled" }), part(100)), 422, "title_cancelled");

    const alreadyPaid = await w.title(100);
    await w.titles.applyPaymentGuarded({ tenantId: TENANT, financialTitleId: alreadyPaid, amount: 100 });
    await refused(w, FULL, withBad(alreadyPaid, part(100)), 422, "title_already_paid");

    const pending = await w.title(100);
    await w.cheques.create({ tenantId: TENANT, accountId: ACCOUNT, titleId: pending, direction: "received", chequeNumber: "1", bank: "1", amount: 100, currency: "BRL" });
    await refused(w, FULL, withBad(pending, part(100)), 422, "title_has_pending_cheque");
    await refused(w, FULL, withBad(pending, chequePart(100, "outro")), 422, "title_has_pending_cheque");

    w.state.openSessions = new Map();
    await refused(w, FULL, withBad(await w.title(100), part(100, "cash")), 422, "cash_session_required");
    w.periods.isPeriodClosed = async () => true;
    await refused(w, FULL, withBad(await w.title(100), part(100)), 422, "period_closed");
  });

  it("dinheiro exige caixa aberto; PIX e cartão não", async () => {
    const w = world();
    w.state.openSessions = new Map();
    const ok = await w.service.settleBatch(FULL, body([item(await w.title(100), part(60), part(40, "card"))]));
    assert.equal(ok.status, "settled");
    assert.ok(w.entries.snapshotTenantForUow(TENANT).every((row) => row.cashSessionId === undefined));
  });

  it("T-J4-19 pátio fora do acesso, título de outro pátio e inexistente respondem igual", async () => {
    const w = world();
    const other = await w.title(100, { yardId: YARD_2 });
    const legacy = await w.title(100, { yardId: undefined });
    const messages = new Set<string>();
    for (const raw of [
      body([item(other, part(100))], { yard_id: YARD_2 }),
      body([item(other, part(100))]),
      body([item(legacy, part(100))]),
      body([item(randomUUID(), part(100))]),
    ]) {
      await assert.rejects(
        () => w.service.settleBatch(FULL, raw),
        (error: { statusCode: number; reason: string; code: string; message: string }) => {
          messages.add(JSON.stringify([error.statusCode, error.reason, error.code, error.message]));
          return true;
        },
      );
    }
    assert.equal(messages.size, 1);
    assert.match([...messages][0]!, /404,"title_not_found"/);
  });

  it("T-J4-20 a repetição devolve a mesma resposta e pedido diferente com a mesma chave é 409", async () => {
    const w = world();
    const a = await w.title(100);
    const b = await w.title(50);
    const raw = body([item(a, part(60, "cash"), part(40)), item(b, part(50))]);
    const first = await w.service.settleBatch(FULL, raw);
    const before = w.snapshot();
    const reordered = body([item(b.toUpperCase(), part("50.00")), item(a, part(40), part(60, "cash"))]);
    for (const again of [raw, reordered]) {
      assert.deepEqual(await w.service.settleBatch(FULL, again), { ...first, replayed: true });
    }
    assert.equal(w.snapshot(), before);
    await refused(w, FULL, body([item(await w.title(10), part(10))]), 409, "client_action_collision");
  });

  it("T-J4-21 centavos válidos passam e milésimos não", async () => {
    const w = world();
    for (const amount of [1.1, 0.29, 19.99, 9999999999.98]) {
      const id = await w.title(amount);
      await w.service.settleBatch(FULL, body([item(id, part(amount))], { client_action_id: `c-${amount}` }));
      assert.equal((await w.titles.findById(TENANT, id))!.status, "paid");
    }
    const id = await w.title(1.1);
    for (const amount of [1.105, 0, -1, "", null, true, "1,10"]) await refused(w, FULL, body([item(id, part(amount))]), 400, "invalid_amount");
  });

  it("T-J4-24 lote recusa o lado que o usuário não vê, em envio novo e em repetição", async () => {
    const w = world();
    const payable = await w.title(100, { direction: "payable" });
    const receivable = await w.title(100);
    const onlyReceivable = actor(["financial_entries:create", "financial_receivables:read"]);
    const onlyPayable = actor(["financial_entries:create", "financial_payables:read"]);
    const generalDenied = actor(["financial_entries:create", "financial_titles:read"], ["financial_payables:read"]);
    const out = body([item(payable, part(100))], { direction: "out" });

    await refused(w, onlyReceivable, out, 403, "direction_forbidden");
    await refused(w, generalDenied, out, 403, "direction_forbidden");
    await refused(w, onlyPayable, body([item(receivable, part(100))]), 403, "direction_forbidden");
    // O pedido que mente o lado: 422 confirmaria que o título existe do lado que ele não vê.
    await refused(w, onlyReceivable, body([item(payable, part(100))]), 403, "direction_forbidden");

    await w.service.settleBatch(FULL, out);
    await refused(w, onlyReceivable, out, 403, "direction_forbidden");
  });

  it("T-J4-24 E-1 parte em cheque exige cheques:create: legacy_finance é recusado sem abrir a gravação", async () => {
    const w = world();
    const id = await w.title(100);
    const legacy = actor(ROLE_PERMISSIONS.legacy_finance);
    assert.ok((legacy.permissions as readonly string[]).includes("financial_entries:create"));
    assert.ok(!(legacy.permissions as readonly string[]).includes("cheques:create"));
    const raw = body([item(id, chequePart(100, "1"))]);

    await refused(w, legacy, raw, 403, "cheque_create_forbidden");
    await refused(w, actor([...FULL.permissions], ["cheques:create"]), raw, 403, "cheque_create_forbidden");
    assert.equal(w.state.opened, 0, "a recusa vem antes de abrir a transação");

    await w.service.settleBatch(FULL, raw);
    await refused(w, legacy, raw, 403, "cheque_create_forbidden"); // nem repetindo lote alheio à permissão
    // Sem cheque, o mesmo perfil segue baixando em lote.
    await w.service.settleBatch(legacy, body([item(await w.title(10), part(10))], { client_action_id: "sem-cheque" }));
  });

  it("T-J4-25 lote recusa categoria inativa, de outro tipo e inexistente", async () => {
    const w = world();
    const [active, inactive, origin] = [randomUUID(), randomUUID(), randomUUID()];
    w.categories.set(active, { isActive: true, kind: "HISTORICO" });
    w.categories.set(inactive, { isActive: false, kind: "HISTORICO" });
    w.categories.set(origin, { isActive: true, kind: "ORIGEM" });
    const [a, b] = [await w.title(100), await w.title(100)];
    for (const bad of [inactive, origin, randomUUID()]) {
      const raw = body([item(a, part(100, "pix", { financial_category_id: active })), item(b, part(100, "pix", { financial_category_id: bad }))]);
      await refused(w, FULL, raw, 400, "invalid_financial_category_reference");
    }
    assert.equal(w.state.opened, 0);
    await w.service.settleBatch(FULL, body([item(a, part(100, "pix", { financial_category_id: active }))]));
    assert.equal(w.entries.snapshotTenantForUow(TENANT)[0]!.financialCategoryId, active);
  });

  it("T-J4-26 cem pagamentos passam no teto e cento e um não abrem transação", async () => {
    const w = world();
    const ids = await Promise.all(Array.from({ length: 10 }, () => w.title(100)));
    const ten = Array.from({ length: 10 }, () => part(10));
    const extra = await w.title(1);
    await refused(w, FULL, body([...ids.map((id) => item(id, ...ten)), item(extra, part(1))]), 422, "settlement_batch_too_large");
    assert.equal(w.state.opened, 0);
    const ok = await w.service.settleBatch(FULL, body(ids.map((id) => item(id, ...ten))));
    assert.equal(ok.entryIds.length, 100);
  });

  it("T-J4-04 predicado de permissão das rotas", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\s+/g, " ");
    const batch = read("../src/modules/financial-entries/financial-settlement-batch.routes.ts");
    const cash = read("../src/modules/financial-cash-sessions/financial-cash-session.routes.ts");
    assert.match(batch, /post\( "\/financial-title-settlement-batches", requirePermission\(FINANCIAL_ENTRY_PERMISSIONS\.create\)/);
    assert.match(cash, /get\( "\/financial-cash-sessions\/current", requirePermission\(FINANCIAL_ENTRY_PERMISSIONS\.read\)/);
    assert.match(cash, /post\( "\/financial-cash-sessions\/open", requirePermission\(FINANCIAL_ENTRY_PERMISSIONS\.create\)/);
    assert.match(cash, /post\( "\/financial-cash-sessions\/:cashSessionId\/close", requirePermission\(FINANCIAL_ENTRY_PERMISSIONS\.update\)/);
  });
});

describe("B-J4 pátio na baixa, no avulso, no extrato e no cheque", () => {
  function entryWorld(who: EffectiveUserAccessScope, accountYards: Record<string, string[]> = { [ACCOUNT]: [YARD_1, YARD_2] }, uow?: FinancialUnitOfWork) {
    const w = world(accountYards);
    const access: FinancialYardAccess = {
      resolveScope: async () => who,
      assertUsable: async (_actor, yardId) => {
        if (!canAccessRequiredYard(who, yardId) || ![YARD_1, YARD_2].includes(yardId)) throw yardNotFoundError();
      },
      linkedYardIds: async (_tenantId, accountId) => accountYards[accountId] ?? [],
      accountReach: async () => {
        if (who.organizationWide) return { organizationWide: true, reachable: new Set(Object.keys(accountYards)), consolidated: new Set(Object.keys(accountYards)) };
        const links = Object.entries(accountYards).flatMap(([account_id, yards]) => yards.map((yard_id) => ({ account_id, yard_id })));
        const entries = w.entries.snapshotTenantForUow(TENANT).filter((row) => row.deletedAt == null).map((row) => ({ account_id: row.accountId, yard_id: row.yardId ?? null }));
        return accountReachFromYards(links, entries, who.yardIds);
      },
      involvedYardIds: async (_tenantId, accountId) => [
        ...new Set([
          ...(accountYards[accountId] ?? []),
          ...w.entries.snapshotTenantForUow(TENANT).filter((row) => row.accountId === accountId).map((row) => row.yardId ?? LEGACY_WITHOUT_YARD),
        ]),
      ],
    };
    const accounts = {
      findAccount: async (_tenantId: string, id: string) => ({ id, name: "Conta", currency: "BRL", isActive: true, openingBalance: 1000 }),
    };
    const titleService = new FinancialTitleService(w.titles, w.periods, async () => true, async () => w.uow, undefined, undefined, undefined, undefined, access);
    const resolveUow = async () => uow ?? w.uow;
    const service = new FinancialEntryService(w.entries, w.periods, accounts, async () => titleService, resolveUow, async () => w.cheques as never, {
      yardAccess: access,
      resolveChequePendingReader: async () => w.cheques as never,
    });
    const cheques = new ChequeService(w.cheques, accounts, resolveUow, async () => titleService, access);
    return { ...w, entryService: service, chequeService: cheques, access };
  }
  const who = actor(["financial_entries:create", "financial_entries:update", "financial_entries:read", "financial_titles:read"]);
  const base = { tenantId: TENANT, accountId: ACCOUNT, direction: "in", currency: "BRL", paymentMethod: "pix", occurredAt: new Date(WHEN), competencia: COMPETENCIA };
  const loose = { account_id: ACCOUNT, direction: "in", amount: 10, payment_method: "pix" };
  const pay = { account_id: ACCOUNT, amount: 100, payment_method: "pix" };

  it("T-J4-03 lista, detalhe, agregado e escrita recortam pelo pátio, e o legado sem pátio só aparece à organização inteira", async () => {
    const restricted = entryWorld(scope([YARD_1]));
    const mine = await restricted.entries.create({ ...base, amount: 10, yardId: YARD_1 });
    const other = await restricted.entries.create({ ...base, amount: 20, yardId: YARD_2 });
    const legacy = await restricted.entries.create({ ...base, amount: 40 });

    const list = await restricted.entryService.list(who, {});
    assert.deepEqual([list.total, list.items.map((row) => row.id)], [1, [mine.id]]);
    const aggregate = await restricted.entryService.aggregate(who, {});
    assert.deepEqual(aggregate.items.map((row) => [row.count, row.inflow]), [[1, 10]]);
    await restricted.entryService.get(who, mine.id);
    for (const hidden of [other.id, legacy.id, randomUUID()]) {
      for (const call of [
        () => restricted.entryService.get(who, hidden),
        () => restricted.entryService.update(who, hidden, { description: "x" }),
        () => restricted.entryService.delete(who, hidden),
        () => restricted.entryService.reverse(who, hidden),
        () => restricted.entryService.reconcile(who, hidden, { reconciled: true, expected_reconciled: false, expected_reconciled_at: null }),
      ]) {
        await assert.rejects(call, { statusCode: 404, reason: "entry_not_found" });
      }
    }

    const nobody = entryWorld(scope([]));
    await nobody.entries.create({ ...base, amount: 10, yardId: YARD_1 });
    assert.equal((await nobody.entryService.list(who, {})).total, 0, "sem concessão nenhuma, nada");

    const wide = entryWorld(scope([], true));
    await wide.entries.create({ ...base, amount: 40 });
    await wide.entries.create({ ...base, amount: 10, yardId: YARD_1 });
    assert.equal((await wide.entryService.list(who, {})).total, 2);
  });

  it("T-J4-09 lançamento novo carimba um pátio visível e vinculado à conta, e nunca o adivinha", async () => {
    const w = entryWorld(scope([YARD_1]));
    await assert.rejects(() => w.entryService.create(who, loose), { statusCode: 400, reason: "yard_id_required" });
    await assert.rejects(() => w.entryService.create(who, { ...loose, yard_id: YARD_2 }), { statusCode: 404, reason: "yard_not_found" });
    await assert.rejects(() => w.entryService.create(who, { ...loose, yard_id: randomUUID() }), { statusCode: 404, reason: "yard_not_found" });
    assert.equal((await w.entryService.create(who, { ...loose, yard_id: YARD_1.toUpperCase() })).yardId, YARD_1);

    const both = entryWorld(scope([YARD_1, YARD_2]), { [ACCOUNT]: [YARD_1] });
    await assert.rejects(() => both.entryService.create(who, { ...loose, yard_id: YARD_2 }), { statusCode: 422, reason: "account_not_linked_to_yard" });
    assert.equal((await both.entryService.create(who, loose)).yardId, YARD_1, "conta de um pátio só");
    assert.equal(both.entries.snapshotTenantForUow(TENANT).length, 1);

    const wide = entryWorld(scope([], true));
    await assert.rejects(() => wide.entryService.create(who, { ...loose, yard_id: randomUUID() }), { statusCode: 404, reason: "yard_not_found" });
  });

  it("T-J4-09 baixa de título de pátio alheio é 404 igual ao inexistente; a do próprio carimba o pátio do título", async () => {
    const w = entryWorld(scope([YARD_1]));
    for (const id of [await w.title(100, { yardId: YARD_2 }), randomUUID()]) {
      await assert.rejects(() => w.entryService.payTitle(who, id, { ...pay, yard_id: YARD_1 }), { statusCode: 404, reason: "title_not_found" });
    }
    // Sem pedir pátio: a recusa é a do título, igual à do inexistente, e não a do pátio.
    const other = await w.title(100, { yardId: YARD_2 });
    await assert.rejects(() => w.entryService.payTitle(who, other, pay), { statusCode: 404, reason: "title_not_found" });
    const mine = await w.title(100);
    await assert.rejects(() => w.entryService.payTitle(who, mine, { ...pay, yard_id: YARD_2 }), { statusCode: 404, reason: "title_not_found" });
    assert.equal(w.entries.snapshotTenantForUow(TENANT).length, 0);
    assert.equal((await w.entryService.payTitle(who, mine, pay)).yardId, YARD_1);
  });

  it("T-J4-30 só receber exige caixa: saída e estorno não", async () => {
    assert.deepEqual(
      [requiresOpenCashSession("in"), requiresOpenCashSession("out"), requiresOpenCashSession("in", "x"), requiresOpenCashSession("out", "x")],
      [true, false, false, false],
    );
    const w = world();
    w.state.openSessions = new Map();
    const id = await w.title(100, { direction: "payable" });
    const paid = await w.service.settleBatch(FULL, body([item(id, part(100, "cash"))], { direction: "out" }));
    assert.equal(paid.status, "settled");
    assert.equal(w.entries.snapshotTenantForUow(TENANT)[0]!.cashSessionId, undefined);
  });

  it("T-J4-31 conta sem pátio segue sem pátio, só para quem vê a organização inteira", async () => {
    const wide = entryWorld(scope([], true), {});
    assert.equal((await wide.entryService.create(who, loose)).yardId, undefined);
    assert.equal((await wide.entryService.payTitle(who, await wide.title(100, { yardId: undefined }), pay)).yardId, undefined);
    const restricted = entryWorld(scope([YARD_1]), {});
    await assert.rejects(() => restricted.entryService.create(who, loose), { statusCode: 400, reason: "yard_id_required" });
    const shared = entryWorld(scope([], true));
    await assert.rejects(() => shared.entryService.create(who, loose), { statusCode: 400, reason: "yard_id_required" });
  });

  it("T-J4-32 título sem pátio só se paga por quem vê a organização inteira, em baixa e em cheque", async () => {
    const other = randomUUID();
    const accounts = { [ACCOUNT]: [YARD_1], [other]: [YARD_2] };
    const raw = { direction: "received", amount: 100, cheque_number: "1", bank: "001", is_sight: true };
    for (const reach of [scope([YARD_1]), scope([])]) {
      const w = entryWorld(reach, accounts);
      const old = await w.title(100, { yardId: undefined });
      for (const account_id of [ACCOUNT, other]) {
        await assert.rejects(() => w.entryService.payTitle(who, old, { ...pay, account_id }), { statusCode: 404, reason: "title_not_found" });
      }
      for (const extra of [{}, { title_id: old }]) {
        await assert.rejects(() => w.chequeService.create(who, { ...raw, account_id: other, ...extra }), { statusCode: 400, reason: "invalid_account_reference" });
      }
      assert.equal(w.entries.snapshotTenantForUow(TENANT).length + w.cheques.snapshotTenantForUow(TENANT).length, 0);
    }
    const restricted = entryWorld(scope([YARD_1]), accounts);
    const hidden = await restricted.title(100, { yardId: undefined });
    await assert.rejects(() => restricted.chequeService.create(who, { ...raw, account_id: ACCOUNT, title_id: hidden }), { statusCode: 400, reason: "invalid_title_reference" });

    const wide = entryWorld(scope([], true), accounts);
    assert.equal((await wide.entryService.payTitle(who, await wide.title(100, { yardId: undefined }), pay)).yardId, YARD_1);
    const cheque = await wide.chequeService.create(who, { ...raw, account_id: ACCOUNT, title_id: await wide.title(100, { yardId: undefined }) });
    assert.equal(cheque.yardId, YARD_1);
    assert.equal((await wide.chequeService.create(who, { ...raw, account_id: other })).yardId, YARD_2);
  });

  it("T-J4-33 lista e detalhe do título trazem o pátio", async () => {
    const w = world();
    const [withYard, old] = [(await w.titles.findById(TENANT, await w.title()))!, (await w.titles.findById(TENANT, await w.title(10, { yardId: undefined })))!];
    assert.deepEqual([withYard, old].map((row) => toFinancialTitleDto(row).yardId), [YARD_1, null]);
    const list = toFinancialTitleListDto({ items: [withYard, old], total: 2, limit: 20, offset: 0 });
    assert.deepEqual(list.items.map((row) => row.yardId), [YARD_1, null]);
  });

  it("T-J4-09 saldo e extrato: consolidado só para quem vê todos os pátios da conta", async () => {
    const seed = async (yards: EffectiveUserAccessScope, withLegacy = false) => {
      const w = entryWorld(yards);
      await w.entries.create({ ...base, amount: 10, yardId: YARD_1 });
      await w.entries.create({ ...base, amount: 20, yardId: YARD_2 });
      if (withLegacy) await w.entries.create({ ...base, amount: 40 });
      return w;
    };
    const partial = await seed(scope([YARD_1]));
    assert.deepEqual(await partial.entryService.balance(who, ACCOUNT), {
      accountId: ACCOUNT, currency: "BRL", openingBalance: null, in: null, out: null, balance: null, consolidated: false,
    });
    const slice = await partial.entryService.statement(who, ACCOUNT, {});
    assert.deepEqual(slice.items.map((row) => [row.entry.yardId, row.saldoCorrenteCents]), [[YARD_1, null]]);
    assert.deepEqual(
      [slice.consolidated, slice.account.openingBalance, slice.openingBalanceCents, slice.totals, slice.closingBalanceCents, slice.accountBalanceCents, slice.total],
      [false, null, null, null, null, null, 1],
    );

    const all = await seed(scope([YARD_1, YARD_2]));
    const balance = await all.entryService.balance(who, ACCOUNT);
    assert.deepEqual([balance.consolidated, balance.balance], [true, 1030]);
    assert.equal((await all.entryService.statement(who, ACCOUNT, {})).accountBalanceCents, 103000);

    const legacyHidden = await seed(scope([YARD_1, YARD_2]), true);
    assert.equal((await legacyHidden.entryService.balance(who, ACCOUNT)).consolidated, false, "o saldo incluiria dinheiro antigo que ele não vê");
    const wide = await seed(scope([], true), true);
    assert.equal((await wide.entryService.balance(who, ACCOUNT)).balance, 1070);

    const outsider = await seed(scope([randomUUID()]));
    await assert.rejects(() => outsider.entryService.balance(who, ACCOUNT), { statusCode: 404, reason: "account_not_found" });
    await assert.rejects(() => outsider.entryService.statement(who, ACCOUNT, {}), { statusCode: 404, reason: "account_not_found" });
  });

  it("T-J4-28 dinheiro de caixa fechado não se exclui; de caixa aberto e sem caixa, sim", async () => {
    let open = false;
    const w = entryWorld(scope([YARD_1]));
    const guarded: FinancialUnitOfWork = { run: (tenantId, work) => w.uow.run(tenantId, (ctx) => work({ ...ctx, lockCashSessionIfOpen: async (id) => id === SESSION && open })) };
    (w.entryService as unknown as { resolveUow: () => Promise<FinancialUnitOfWork> }).resolveUow = async () => guarded;
    const counted = await w.entries.create({ ...base, amount: 77, paymentMethod: "cash", yardId: YARD_1, reserved: { accountsReserved: true, cashSessionId: SESSION } });
    const free = await w.entries.create({ ...base, amount: 5, yardId: YARD_1 });
    await assert.rejects(() => w.entryService.delete(who, counted.id), { statusCode: 409, reason: "cash_session_closed" });
    assert.equal((await w.entries.findById(TENANT, counted.id))!.deletedAt, undefined);
    await w.entryService.delete(who, free.id);
    open = true;
    await w.entryService.delete(who, counted.id);
  });

  it("T-J4-22 o estorno leva o pátio do original e não herda o caixa dele", async () => {
    const w = entryWorld(scope([YARD_1]));
    const original = await w.entries.create({ ...base, amount: 77, paymentMethod: "cash", yardId: YARD_1, reserved: { accountsReserved: true, cashSessionId: SESSION } });
    const counter = await w.entryService.reverse(who, original.id);
    assert.deepEqual([counter.yardId, counter.cashSessionId, counter.direction], [YARD_1, undefined, "out"]);
  });

  it("T-J4-29 compensar e devolver cheque gravam o pátio; pátios diferentes não se vinculam", async () => {
    const w = entryWorld(scope([], true));
    const raw = { account_id: ACCOUNT, direction: "received", amount: 100, cheque_number: "1", bank: "001", is_sight: true };
    const fromTitle = await w.chequeService.create(who, { ...raw, title_id: await w.title(100, { yardId: YARD_2 }) });
    assert.equal(fromTitle.yardId, YARD_2, "o cheque vinculado herda o pátio do título");
    await assert.rejects(async () => w.chequeService.create(who, { ...raw, yard_id: YARD_1, title_id: await w.title(100, { yardId: YARD_2 }) }), {
      reason: "invalid_title_reference",
    });

    for (const cheque of [fromTitle, await w.chequeService.create(who, { ...raw, cheque_number: "2", yard_id: YARD_1 })]) {
      await w.chequeService.deposit(who, cheque.id);
      const cleared = await w.chequeService.clear(who, cheque.id);
      const bounced = await w.chequeService.bounce(who, cheque.id, { reason: "sem fundos" });
      for (const entryId of [cleared.clearedEntryId!, bounced.bounceEntryId!]) {
        assert.equal((await w.entries.findById(TENANT, entryId))!.yardId, cheque.yardId);
      }
    }

    // B-SEG-FINANCEIRO-PATIO (§4.2-3): conta de dois pátios sem escolha é recusada; o cheque antigo sem pátio ganha o do título.
    await assert.rejects(() => w.chequeService.create(who, raw), { statusCode: 400, reason: "yard_id_required" });
    const late = await w.cheques.create({ tenantId: TENANT, accountId: ACCOUNT, direction: "received", chequeNumber: "3", bank: "001", amount: 100, currency: "BRL", isSight: true });
    const linked = await w.chequeService.update(who, late.id, { title_id: await w.title(100) });
    assert.equal(linked.yardId, YARD_1);
  });
});
