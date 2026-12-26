import assert from "node:assert/strict";
import test from "node:test";
import { CashOutReviewService } from "../src/modules/financial-cash-sessions/cash-out-review.service.js";

const actor = { tenantId: "tenant", userId: "manager", roles: [], permissions: [] } as const;
const session = { id: "session", tenantId: "tenant", yardId: "yard", accountId: "account", status: "open" as const, openingAmountCents: 10000n, openedBy: "user", openedAt: new Date() };
const request = { id: "request", status: "pending", cashSessionId: "session", yardId: "yard", requestedBy: "user", requestedAt: new Date(), input: { kind: "withdrawal" as const, amountCents: 3000, destination: "Banco", responsibleName: "Pessoa", clientActionId: "action" } };

function harness(overrides: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const ctx = {
    lockCashOutLimit: async () => { calls.push("limit-lock"); },
    lockActorScope: async () => { calls.push("actor-lock"); },
    lockFinancialPeriod: async () => { calls.push("period-lock"); },
    resolveScopeYards: async () => ({ organizationWide: false, yardIds: ["yard"] }),
    findYardForPending: async (_tenant: string, yard: string) => yard === "yard",
    listPendingCashOuts: async (_tenant: string, yards: readonly string[] | null) => { calls.push(`list:${yards?.join(",") ?? "all"}`); return { rows: [request], total: 1 }; },
    findUserNames: async () => new Map([["user", "Operador"]]),
    findCashOutById: async () => request,
    findSessionWithYard: async () => ({ session }),
    findOpenForUpdate: async () => { calls.push("session-lock"); return session; },
    canAccessYard: async () => { calls.push("scope"); return true; },
    lockYardForCashOut: async () => { calls.push("yard-lock"); },
    findCashOutForUpdate: async () => { calls.push("request-lock"); return request; },
    receiptForReview: async () => true,
    sumCashMovements: async () => ({ inflowCents: 0n, outflowCents: 0n }),
    getCashOutLimit: async () => 5000,
    sumCashOutsByDestinationDay: async () => 3000n,
    createCashOutEntry: async (_tenant: string, _session: unknown, user: string) => { calls.push(`entry:${user}`); return "entry"; },
    markCashOutApproved: async (_tenant: string, _id: string, _entry: string, user: string) => { calls.push(`approved:${user}`); return { id: "request", status: "paid", entryId: "entry" }; },
    markCashOutRejected: async (_tenant: string, _id: string, user: string, reason: string) => { calls.push(`rejected:${user}:${reason}`); return { id: "request", status: "rejected" }; },
    ...overrides,
  };
  const uow = { run: async (_tenant: string, work: (tx: typeof ctx) => Promise<unknown>) => { calls.push("begin"); const value = await work(ctx); calls.push("commit"); return value; } };
  return { service: new CashOutReviewService(uow as never), calls };
}

test("autorização paga com lançamento do solicitante e aprovação do gestor", async () => {
  const { service, calls } = harness();
  const result = await service.approve(actor, "request");
  assert.equal(result.status, "paid");
  assert.deepEqual(calls, ["begin", "limit-lock", "actor-lock", "period-lock", "scope", "session-lock", "yard-lock", "request-lock", "entry:user", "approved:manager", "commit"]);
});

test("gestor autoriza saída acima do limite", async () => {
  const { service, calls } = harness({ sumCashOutsByDestinationDay: async () => 6000n });
  assert.equal ( (await service.approve(actor, "request")).status, "paid" );
  assert.ok(calls.includes("approved:manager"));
});

test("solicitante não aprova o próprio pedido", async () => {
  const { service, calls } = harness();
  await assert.rejects(service.approve({ ...actor, userId: "user" }, "request"), (error: unknown) => (error as { reason?: string }).reason === "cash_out_self_approval_forbidden");
  assert.ok(!calls.includes("entry:user"));
});

test("gestor não autoriza sem saldo suficiente na gaveta", async () => {
  const { service, calls } = harness({ sumCashMovements: async () => ({ inflowCents: 0n, outflowCents: 8000n }) });
  await assert.rejects(service.approve(actor, "request"), (error: unknown) => (error as { reason?: string }).reason === "cash_out_insufficient_drawer");
  assert.ok(!calls.includes("entry:user"));
});

test("gestor sem alcance do pátio não autoriza", async () => {
  const { service, calls } = harness({ canAccessYard: async () => false });
  await assert.rejects(service.approve(actor, "request"), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  assert.ok(!calls.includes("entry:user"));
});

test("recusa registra o ator autenticado e motivo, sem lançamento", async () => {
  const { service, calls } = harness();
  const result = await service.reject(actor, "request", { reason: "Justificativa" });
  assert.equal(result.status, "rejected");
  assert.ok(calls.includes("rejected:manager:Justificativa"));
  assert.ok(!calls.includes("entry:user"));
});


test("pendências respeitam o alcance do ator e mostram apenas dados públicos", async () => {
  const { service, calls } = harness();
  const result = await service.listPending(actor, {});
  assert.equal(result.total, 1);
  assert.equal(result.items[0]?.requestedBy, "Operador");
  assert.equal(result.items[0]?.destination, "Banco");
  assert.ok(calls.includes("list:yard"));
  assert.ok(!("clientActionId" in result.items[0]!));
});

test("filtro de pátio fora do alcance devolve 404 sem consultar pendências", async () => {
  const { service, calls } = harness({ canAccessYard: async () => false });
  await assert.rejects(service.listPending(actor, { yard_id: "9a1a2a3a-1111-4111-8111-111111111111" }), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  assert.ok(!calls.some((call) => call.startsWith("list:")));
});

test("autorização consulta destino com mesma grafia gravada, sem converter no JavaScript", async () => {
  let summed: string | undefined;
  const mixed = { ...request, input: { ...request.input, destination: "SİMİT CENTRAL" } };
  const { service } = harness({
    findCashOutById: async () => mixed,
    findCashOutForUpdate: async () => mixed,
    sumCashOutsByDestinationDay: async (_tenant: string, _yard: string, destination: string) => { summed = destination; return 3000n; },
  });
  await service.approve(actor, "request");
  assert.equal(summed, "SİMİT CENTRAL");
});

test("aprovação usa o dia e a data de pagamento depois das travas", async () => {
  const RealDate = Date;
  let instant = "2026-08-02T02:59:59Z";
  let start: Date | undefined;
  let approvedAt: Date | undefined;
  const { service } = harness({
    lockYardForCashOut: async () => { instant = "2026-08-02T03:00:01Z"; },
    sumCashOutsByDestinationDay: async (_tenant: string, _yard: string, _destination: string, from: Date) => { start = from; return 0n; },
    markCashOutApproved: async (_tenant: string, _id: string, _entry: string, _user: string, at: Date) => { approvedAt = at; return { id: "request", status: "paid", entryId: "entry" }; },
  });
  globalThis.Date = class extends RealDate {
    constructor(value?: string | number) { super(value === undefined ? instant : value); }
    static now(): number { return RealDate.parse(instant); }
  } as DateConstructor;
  try { await service.approve(actor, "request"); } finally { globalThis.Date = RealDate; }
  assert.equal(start?.toISOString(), "2026-08-02T03:00:00.000Z");
  assert.equal(approvedAt?.toISOString(), "2026-08-02T03:00:01.000Z");
});

test("virada de competência da aprovação recomeça sem pagar no mês antigo", async () => {
  const RealDate = Date;
  let instant = "2026-08-01T02:59:59Z";
  const periods: string[] = [];
  let entries = 0;
  const { service } = harness({
    lockFinancialPeriod: async (_tenant: string, period: string) => { periods.push(period); },
    lockYardForCashOut: async () => { instant = "2026-08-01T03:00:01Z"; },
    sumCashOutsByDestinationDay: async () => 0n,
    createCashOutEntry: async () => { entries++; return "entry"; },
  });
  globalThis.Date = class extends RealDate {
    constructor(value?: string | number) { super(value === undefined ? instant : value); }
    static now(): number { return RealDate.parse(instant); }
  } as DateConstructor;
  try { await service.approve(actor, "request"); } finally { globalThis.Date = RealDate; }
  assert.deepEqual(periods, ["2026-07", "2026-08"]);
  assert.equal(entries, 1);
});

test("virada durante soma acima do limite não recusa pelo dia antigo", async () => {
  const RealDate = Date;
  let instant = "2026-08-02T02:59:59Z";
  let sums = 0;
  let entries = 0;
  const { service } = harness({
    sumCashOutsByDestinationDay: async () => { sums++; instant = "2026-08-02T03:00:01Z"; return sums === 1 ? 9000n : 0n; },
    createCashOutEntry: async () => { entries++; return "entry"; },
  });
  globalThis.Date = class extends RealDate {
    constructor(value?: string | number) { super(value === undefined ? instant : value); }
    static now(): number { return RealDate.parse(instant); }
  } as DateConstructor;
  try { assert.equal((await service.approve(actor, "request")).status, "paid"); } finally { globalThis.Date = RealDate; }
  assert.equal(sums, 2);
  assert.equal(entries, 1);
});
