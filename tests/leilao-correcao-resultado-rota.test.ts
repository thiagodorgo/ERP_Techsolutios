// B-LEILAO-ENVIO-E-RETORNO (V2) — a correção de um resultado já gravado, pelas rotas reais: uma pessoa pede, OUTRA
// decide. Piso da venda, valores escondidos de quem não os vê, alcance por pátio e o que não muda antes da decisão.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const { default: express } = await import("express");
const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
const { AuctionService } = await import("../src/modules/auction/auction.service.js");
const { AuctionResultDifferenceService } = await import("../src/modules/auction/auction-result-difference.service.js");
const { InMemoryAuctionRepository } = await import("../src/modules/auction/auction.repository.js");
const { InMemoryImpoundRepository } = await import("../src/modules/impound/impound.repository.js");

const ACT = ["impound:read", "impound:transition", "auction:record_result"];
const MONEY = [...ACT, "charging:read", "charging:settle"];
type Scope = { scope_type: "ORGANIZATION" | "YARD" | "BRANCH"; yard_id?: string; branch_id?: string };

async function scenario(t: TestContext, { conduct = "AUCTIONEER", reserve }: { conduct?: string; reserve?: string } = {}) {
  const tenantId = randomUUID();
  const eventId = randomUUID();
  const yardId = randomUUID();
  const branchId = randomUUID();
  const processId = randomUUID();
  const people = { ana: randomUUID(), bia: randomUUID() };
  const scopes = new Map<string, Scope[]>();
  const accessScopes = { listByUserForTenant: async (userId: string) => scopes.get(userId) ?? [{ scope_type: "ORGANIZATION" as const }] };
  const impound = new InMemoryImpoundRepository();
  const auctions = new InMemoryAuctionRepository(impound, async () => false);
  auctions.getEvent = async (tenant: string, id: string) => (tenant === tenantId && id === eventId
    ? { id, tenantId, branchId, auctionOn: new Date("2026-12-01T00:00:00.000Z"), status: "PUBLISHED" } : undefined) as never;
  const at = new Date("2026-11-01T12:00:00.000Z");
  const process = {
    id: processId, tenantId, yardId, profileId: randomUUID(), originAuthority: "Autoridade", vehicleUnidentified: false, vehiclePlate: "ABC1D23",
    vehicleBrand: "Fiat", vehicleModel: "Uno", enteredAt: at, custodySeqHead: 0, createdAt: at, updatedAt: at,
  };
  impound.seedProcessForTests({ ...process, status: "AUCTION_ELIGIBLE" });
  await auctions.registerEdictAtomic({ tenantId, processId, roundNumber: 1, actorId: people.ana, occurredAt: at });
  auctions.mutateEdictForTests(tenantId, processId, 1, { conduct, status: "SOLD", eventId, minBidAmount: reserve } as never);
  auctions.seedAttemptForTests({ id: randomUUID(), tenantId, processId, roundNumber: 1, outcome: "SOLD", soldAmount: "1500.00", createdAt: at, updatedAt: at });
  impound.seedProcessForTests({ ...process, status: "AUCTIONED", frozenAt: at });
  const differences = new AuctionResultDifferenceService(auctions, {
    processYard: async (tenant, id) => (await impound.findProcessById(tenant, id))?.yardId,
    isGroupManager: async () => false,
    saleRules: async (tenant, id, round) => (await auctions.getState(tenant, id))?.edicts.find((edict) => edict.roundNumber === round),
    describeVehicle: async () => ({ plate: "ABC1D23", vehicle: "Fiat Uno" }),
  });
  const service = new AuctionService(
    auctions, impound, async () => undefined, async () => [], async () => undefined, async () => false,
    async () => ({ examined: true, accrued: 0, errors: 0 }), async () => undefined, async () => true, async () => true, undefined, accessScopes as never,
    undefined, undefined, undefined, undefined, differences,
  );
  const app = express();
  app.use(express.json());
  app.use(attachAuthenticatedActor(), createAuctionRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auction-events/`;
  const call = async (person: string, permissions: string[], path = "", body?: unknown, organization = tenantId) => {
    const response = await fetch(`${base}${eventId}/result-differences${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-tenant-id": organization, "x-user-id": person, "x-role": "manager", "x-permissions": permissions.join(",") },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const json = JSON.parse(text) as Record<string, any>;
    return { status: response.status, reason: json.error?.reason as string | undefined, body: json, text };
  };
  const sale = async () => (await auctions.getState(tenantId, processId))!.attempts[0]!;
  const pending = (soldAmount?: string) => auctions.createPending({
    tenantId, eventId, processId, roundNumber: 1, saved: { outcome: "SOLD", soldAmount: "1500.00" }, proposed: { outcome: "SOLD", soldAmount },
    changedFields: ["sold_amount"], proposedBy: people.ana, proposedAt: new Date(),
  });
  const correct = (value: string) => ({ process_id: processId, outcome: "SOLD", sold_amount: value });
  const decide = (id: string, decision = "confirm") => ({ difference_ids: [id], decision, reason: "Valor trocado no documento" });
  return { tenantId, processId, yardId, branchId, people, scopes, impound, process, call, sale, pending, correct, decide };
}

test("correção: pedir não muda a venda; outra pessoa confirma e só então o valor muda", async (t) => {
  const s = await scenario(t);
  const asked = await s.call(s.people.ana, MONEY, "", s.correct("1800.00"));
  assert.equal(asked.status, 201, asked.text);
  assert.equal((await s.sale()).soldAmount, "1500.00");
  // Repetir o mesmo pedido não empilha; pedir outro valor com um em aberto é recusado.
  const again = await s.call(s.people.ana, MONEY, "", s.correct("1800.00"));
  assert.deepEqual([again.status, again.body.id, again.body.repeated], [200, asked.body.id, true]);
  const other = await s.call(s.people.bia, MONEY, "", s.correct("1900.00"));
  assert.deepEqual([other.status, other.reason], [409, "result_difference_pending"]);

  const mine = await s.call(s.people.ana, MONEY);
  const { proposed_at, id, ...view } = mine.body.differences[0];
  assert.ok(proposed_at && id === asked.body.id);
  assert.deepEqual(view, {
    event_id: view.event_id, process_id: s.processId, round_number: 1, saved: { outcome: "SOLD", sold_amount: "1500.00" },
    proposed: { outcome: "SOLD", sold_amount: "1800.00" }, changed: ["sold_amount"], status: "PENDING", plate: "ABC1D23", vehicle: "Fiat Uno", is_mine: true,
  });
  const self = await s.call(s.people.ana, MONEY, "/decide", s.decide(id));
  assert.deepEqual([self.status, self.reason], [409, "self_confirmation_forbidden"]);
  const confirmed = await s.call(s.people.bia, MONEY, "/decide", s.decide(id));
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal((await s.sale()).soldAmount, "1800.00");
  assert.deepEqual((await s.call(s.people.bia, MONEY)).body.differences, []);
});

test("correção: recusar deixa a venda como estava e libera um pedido novo", async (t) => {
  const s = await scenario(t);
  const { body: { id } } = await s.call(s.people.ana, MONEY, "", s.correct("1800.00"));
  assert.equal((await s.call(s.people.bia, MONEY, "/decide", s.decide(id, "reject"))).status, 200);
  assert.equal((await s.sale()).soldAmount, "1500.00");
  assert.equal((await s.call(s.people.ana, MONEY, "", s.correct("1900.00"))).status, 201);
});

test("correção: o piso da venda vale no pedido e na decisão, também para valor ilegível da planilha", async (t) => {
  const s = await scenario(t);
  const low = await s.call(s.people.ana, MONEY, "", s.correct("99.99"));
  assert.deepEqual([low.status, low.reason], [409, "sale_below_min_bid"]);
  const row = await s.pending("99.99");
  const refused = await s.call(s.people.bia, MONEY, "/decide", s.decide(row.id));
  assert.deepEqual([refused.status, refused.reason], [409, "sale_below_min_bid"]);
  assert.equal((await s.call(s.people.bia, MONEY, "/decide", s.decide(row.id, "reject"))).status, 200, "recusar continua possível");
  const broken = await s.pending(undefined);
  assert.equal((await s.call(s.people.bia, MONEY, "/decide", s.decide(broken.id))).reason, "sale_below_min_bid");
  assert.equal((await s.sale()).soldAmount, "1500.00");
});

test("correção: na venda interna a reserva do edital também vale, sem revelar o valor dela", async (t) => {
  const s = await scenario(t, { conduct: "INTERNAL", reserve: "1000.00" });
  const below = await s.call(s.people.ana, MONEY, "", s.correct("999.99"));
  assert.deepEqual([below.status, below.reason], [409, "sale_below_min_bid"]);
  assert.doesNotMatch(below.text, /1000|1\.000/);
  assert.equal((await s.call(s.people.ana, MONEY, "", s.correct("1000.00"))).status, 201);
});

test("correção: quem não vê valores não os recebe, não pede e não decide", async (t) => {
  const s = await scenario(t);
  const row = await s.pending("1800.00");
  const blind = await s.call(s.people.bia, ACT);
  assert.equal(blind.body.can_correct, false);
  assert.doesNotMatch(blind.text, /1800|1500/);
  for (const [path, body] of [["", s.correct("1900.00")], ["/decide", s.decide(row.id)]] as const) {
    const answer = await s.call(s.people.bia, ACT, path, body);
    assert.deepEqual([answer.status, answer.reason], [403, "return_review_requires_money"]);
  }
  assert.equal((await s.call(s.people.bia, ["impound:read", "charging:read", "charging:settle"], "/decide", s.decide(row.id))).status, 403);
  assert.equal((await s.call(s.people.bia, MONEY)).body.can_correct, true);
});

test("correção: outro pátio e outra organização respondem como inexistente", async (t) => {
  const s = await scenario(t);
  const row = await s.pending("1800.00");
  assert.equal((await s.call(s.people.bia, MONEY, "", s.correct("1900.00"), randomUUID())).status, 404);
  s.scopes.set(s.people.bia, [{ scope_type: "YARD", yard_id: randomUUID() }]);
  assert.equal((await s.call(s.people.bia, MONEY, "", s.correct("1900.00"))).status, 404);
  assert.equal((await s.call(s.people.bia, MONEY, "/decide", s.decide(row.id))).status, 404);
  // Vê o leilão da filial, mas não o pátio deste veículo: continua inexistente, e a lista não o mostra.
  s.scopes.set(s.people.bia, [{ scope_type: "BRANCH", branch_id: s.branchId }]);
  const listed = await s.call(s.people.bia, MONEY);
  assert.deepEqual([listed.status, listed.body.differences], [200, []]);
  assert.equal((await s.call(s.people.bia, MONEY, "", s.correct("1900.00"))).status, 404);
  assert.equal((await s.call(s.people.bia, MONEY, "/decide", s.decide(row.id))).status, 404);
  assert.equal((await s.sale()).soldAmount, "1500.00");
});

test("correção: pagamento confirmado, valor igual e corpo fora do contrato são recusados", async (t) => {
  const s = await scenario(t);
  for (const [body, status, reason] of [
    [s.correct("1500.00"), 422, "result_unchanged"], [s.correct("1500"), 422, "invalid_sale_amount"],
    [{ process_id: s.processId, outcome: "DESERTED", sold_amount: "200.00" }, 422, "invalid_sale_amount"],
    [{ ...s.correct("1600.00"), tenant_id: randomUUID() }, 400, "invalid_result_difference_body"],
    [{ process_id: s.processId, outcome: "NO_PAYMENT" }, 422, "outcome_invalid"],
  ] as const) {
    const answer = await s.call(s.people.ana, MONEY, "", body);
    assert.deepEqual([answer.status, answer.reason], [status, reason]);
  }
  for (const status of ["AUCTION_CLOSED", "TRANSFERRED_OUT"] as const) {
    s.impound.seedProcessForTests({ ...s.process, status });
    assert.equal((await s.call(s.people.ana, MONEY, "", s.correct("1600.00"))).reason, "vehicle_moved_on");
  }
});

test("correção: veículo já entregue não volta para o lote por uma correção pendente", async (t) => {
  const s = await scenario(t);
  const asked = await s.call(s.people.ana, MONEY, "", { process_id: s.processId, outcome: "DESERTED" });
  assert.equal(asked.status, 201, asked.text);
  s.impound.seedProcessForTests({ ...s.process, status: "TRANSFERRED_OUT" });
  const late = await s.call(s.people.bia, MONEY, "/decide", s.decide(asked.body.id));
  assert.deepEqual([late.status, late.reason], [409, "vehicle_moved_on"]);
  assert.equal((await s.sale()).outcome, "SOLD");
});
