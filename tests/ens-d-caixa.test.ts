import assert from "node:assert/strict";
import test from "node:test";

import { CashOutPaymentService } from "../src/modules/financial-cash-sessions/cash-out-payment.service.js";
import type { FinancialCashSessionActor } from "../src/modules/financial-cash-sessions/financial-cash-session.types.js";
import * as movements from "../src/modules/financial-cash-sessions/yard-cash-movements.js";
import { YardCashSessionService } from "../src/modules/financial-cash-sessions/yard-cash-session.service.js";

// Ensaio geral de 02/01, caixa do pátio no servidor: estorno de saída que diz o que é (D16), os pedidos da própria
// pessoa fora dos totais (D17), o que a saída mostra (D18) e o limite do dia na resposta do pedido (D19).

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const YARD = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_YARD = "aaaaaaaa-0000-4000-8000-000000000002";
const at = new Date("2027-01-02T12:00:00Z");
const operator: FinancialCashSessionActor = { tenantId: TENANT, userId: USER, roles: [], permissions: ["charging:settle", "charging:cash_out"] };
const row = { at, yardId: YARD, method: "cash", createdBy: USER, inDrawer: true, paidOn: null, processId: null, receiptId: null, processYardId: null, plate: null, model: null };
const ROWS = [
  { ...row, id: "estorno", kind: "other_in", amountCents: 3000n, cashOutReversalOf: { kind: "expense", destination: "Papelaria", description: "Papel" } },
  { ...row, id: "saida", kind: "other_out", amountCents: -3000n, cashOutRequestId: "pedido", cashOutKind: "expense", destination: "Papelaria", requestedBy: USER, cashOutDescription: "Papel", cashOutReceiptId: "foto", cashOutApprovedBy: "gestor", cashOutReversed: true },
];

function service(own: unknown[], asked: unknown[][] = []) {
  const ctx = {
    resolveScopeYards: async () => ({ organizationWide: false, yardIds: [YARD] }),
    sumDayByPerson: async () => [{ userId: USER, method: "cash", receivedCents: 7000n }],
    findDayRows: async () => ({ total: 2, rows: ROWS }),
    findUserNames: async () => new Map([[USER, "Lia"], ["gestor", "Caio"]]),
    findOwnCashOutRequests: async (...args: unknown[]) => { asked.push(args); return own; },
  };
  return new YardCashSessionService({ run: async (_tenant: string, work: (tx: unknown) => unknown) => work(ctx) } as never, {} as never);
}
const OWN = [
  { id: "p1", yardId: YARD, kind: "withdrawal", amountCents: 9000n, destination: "Banco", description: null, status: "pending", requestedAt: at, rejectReason: null },
  { id: "p2", yardId: YARD, kind: "expense", amountCents: 6000n, destination: "Chaveiro", description: "Cópia", status: "rejected", requestedAt: at, rejectReason: "Sem nota" },
];

test("D16: o estorno de saída diz de qual saída é, sem mudar o tipo da linha nem os totais", async () => {
  const day = await service([]).movements(operator, { day: "2027-01-02" });
  const reversal = day.items.find((item) => item.id === "estorno") as Record<string, unknown>;
  assert.equal(reversal.kind, "other_in");
  assert.deepEqual(reversal.cashOutReversalOf, { kind: "expense", destination: "Papelaria", description: "Papel" });
  assert.equal((day.items.find((item) => item.id === "saida") as Record<string, unknown>).cashOutReversed, true);
  assert.equal(day.totals.received, "70.00");
  assert.equal(day.total, 2);
});

test("D18: a saída traz o que é, o comprovante e quem autorizou pelo nome", async () => {
  const day = await service([]).movements(operator, { day: "2027-01-02" });
  const out = day.items.find((item) => item.id === "saida") as Record<string, unknown>;
  assert.equal(out.cashOutDescription, "Papel");
  assert.equal(out.cashOutReceiptId, "foto");
  assert.equal(out.cashOutApprovedBy, "Caio");
});

test("D17: os pedidos da própria pessoa vêm em campo à parte, pelos pátios do alcance, e não entram em lista nem total", async () => {
  const asked: unknown[][] = [];
  const without = await service([], asked).movements(operator, { day: "2027-01-02" });
  const day = await service(OWN).movements(operator, { day: "2027-01-02" }) as typeof without & { myCashOuts?: unknown };
  assert.deepEqual(asked.map((args) => args.slice(0, 3)), [[TENANT, USER, [YARD]]]);
  assert.deepEqual(day.myCashOuts, [
    { id: "p1", yardId: YARD, kind: "withdrawal", destination: "Banco", description: null, status: "pending", rejectReason: null, amount: "90.00", requestedAt: at.toISOString() },
    { id: "p2", yardId: YARD, kind: "expense", destination: "Chaveiro", description: "Cópia", status: "rejected", rejectReason: "Sem nota", amount: "60.00", requestedAt: at.toISOString() },
  ]);
  assert.deepEqual([day.totals, day.total, day.items], [without.totals, without.total, without.items]);
});

test("D17: pátio fora do alcance é recusado antes da leitura, e quem não movimenta saídas não recebe o campo", async () => {
  const asked: unknown[][] = [];
  await assert.rejects(service(OWN, asked).movements(operator, { day: "2027-01-02", yard_id: OTHER_YARD }));
  for (const actor of [{ ...operator, permissions: ["charging:settle"] }, { ...operator, deniedPermissions: ["charging:cash_out"] }] as FinancialCashSessionActor[]) {
    assert.equal("myCashOuts" in await service(OWN, asked).movements(actor, { day: "2027-01-02" }), false);
  }
  assert.deepEqual(asked, []);
  assert.equal(typeof (movements as Record<string, unknown>).mountMyCashOuts, "function");
});

test("D19: o pedido que fica em espera volta com o limite e o total já usado no dia, sem dizer de quem", async () => {
  const session = { id: "session", tenantId: TENANT, yardId: YARD, accountId: "account", status: "open", openingAmountCents: 50000n, openedBy: USER, openedAt: at };
  const ctx = {
    lockCashOutLimit: async () => undefined, lockActorScope: async () => undefined, lockFinancialPeriod: async () => undefined,
    lockYardForCashOut: async () => undefined, findOpenForUpdate: async () => session, canAccessYard: async () => true,
    findCashOutByClientAction: async () => undefined, sumCashMovements: async () => ({ inflowCents: 0n, outflowCents: 0n }),
    getCashOutLimit: async () => 5000, sumCashOutsByDestinationDay: async () => 4500n,
    createCashOut: async () => ({ id: "pedido", status: "pending" }),
  };
  const payment = new CashOutPaymentService({ run: async (_tenant: string, work: (tx: unknown) => unknown) => work(ctx) } as never);
  const result = await payment.register(operator, "session", { kind: "withdrawal", amount: "20.00", destination: "Banco", responsible_name: "Pessoa", client_action_id: "9a1a2a3a-1111-4111-8111-111111111111" });
  assert.deepEqual(result, { id: "pedido", status: "pending", limit: { limitCents: 5000, usedCents: 4500n } });
});
