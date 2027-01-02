// B-LEG-M06-07 — retorno do leilão: uma pessoa lança o valor do lote ENVIADO, OUTRA confere, e só então há venda.
// Rotas reais, serviço de venda real e repositórios em memória. Corrida, trava e RLS ficam em auction-return-db.test.ts.
import assert from "node:assert/strict";
import { seedEligibleProcess } from "./helpers/auction-eligible-memory.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const { default: express } = await import("express");
const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
const { AuctionService } = await import("../src/modules/auction/auction.service.js");
const { InMemoryAuctionRepository } = await import("../src/modules/auction/auction.repository.js");
const { InMemoryAuctionReturnRepository } = await import("../src/modules/auction/auction-return.repository.js");
const { AuctionReturnService } = await import("../src/modules/auction/auction-return.service.js");
const { maskReturnDocument, maskReturnName, returnSituation } = await import("../src/modules/auction/auction-return.types.js");
const { localDateStr } = await import("../src/modules/charging/charge.accrual.js");
const { InMemoryImpoundRepository } = await import("../src/modules/impound/impound.repository.js");

const DAY = 86_400_000;
const LAUNCH = ["impound:read", "impound:transition", "auction:record_return"];
const REVIEW = [...LAUNCH, "charging:read", "charging:settle"];
const CPF = "52998224725";
type Scope = { scope_type: "ORGANIZATION" | "YARD"; yard_id?: string };

async function scenario(t: TestContext, { auctionInDays = -1 }: { auctionInDays?: number } = {}) {
  const tenantId = randomUUID();
  const eventId = randomUUID();
  const yardId = randomUUID();
  const branchId = randomUUID();
  const auctionOn = localDateStr(new Date(Date.now() + auctionInDays * DAY), "America/Sao_Paulo");
  const people = { ana: randomUUID(), bia: randomUUID(), caio: randomUUID() };
  const scopes = new Map<string, Scope[]>();
  const accessScopes = { listByUserForTenant: async (userId: string) => scopes.get(userId) ?? [{ scope_type: "ORGANIZATION" as const }] };
  const impound = getMemoryImpoundRepositoryForTests();
  const auctions = new InMemoryAuctionRepository(impound, async () => false);
  // A data da venda vem do leilão, como no banco.
  auctions.getEvent = async () => ({ id: eventId, tenantId, auctionOn: new Date(`${auctionOn}T00:00:00.000Z`), status: "PUBLISHED" }) as never;
  const sales = new AuctionService(
    auctions, impound, async () => undefined, async () => [], async () => undefined, async () => false,
    async () => ({ examined: true, accrued: 0, errors: 0 }), async () => undefined, async () => true, async () => true, undefined, accessScopes as never,
  );
  const returns = new InMemoryAuctionReturnRepository((tenant, process, date) => auctions.checkAuctionDate(tenant, process, date));
  returns.events.set(eventId, { id: eventId, tenantId, branchId, name: "Leilão de dezembro", auctionOn, status: "PUBLISHED" });

  const lot = async (lotNumber: string, plate: string) => {
    const processId = await seedEligibleProcess(tenantId, branchId);
    const lotId = randomUUID();
    const itemId = randomUUID();
    const enteredAt = new Date(Date.now() - 120 * DAY);
    const profileId = (await impound.findProcessById(tenantId, processId))!.profileId;
    auctions.setAuctionProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
    const process = {
      id: processId, tenantId, yardId, branchId, profileId, originAuthority: "Autoridade", vehicleUnidentified: true,
      enteredAt, custodySeqHead: 0, createdAt: enteredAt, updatedAt: enteredAt,
    };
    impound.seedProcessForTests({ ...process, status: "AUCTION_ELIGIBLE" });
    await auctions.registerEdictAtomic({ tenantId, processId, roundNumber: 1, actorId: people.ana, occurredAt: new Date() });
    auctions.mutateEdictForTests(tenantId, processId, 1, { conduct: "AUCTIONEER", status: "LOTTED", eventId });
    impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, processId))!, status: "LOTTED" });
    auctions.addLotForTests({ id: lotId, tenantId, eventId, processId, status: "PLANNED", createdAt: enteredAt, updatedAt: enteredAt } as never);
    returns.items.push({ tenantId, eventId, itemId, lotId, processId, yardId, lotNumber, plate, vehicle: "Sedan prata", roundNumber: 1 });
    return { itemId, processId };
  };

  const app = express();
  app.use(express.json());
  app.use(attachAuthenticatedActor(), createAuctionRouter(undefined, undefined, undefined, undefined, undefined, undefined,
    async () => new AuctionReturnService(returns, sales, accessScopes as never, { listYardBranches: async (ids) => ids.map((id) => ({ yardId: id, branchId })) })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auction-events/`;
  const call = async (person: string, permissions: string[], path: string, body?: unknown, organization = tenantId, event = eventId) => {
    const response = await fetch(`${base}${event}${path.startsWith("/lots") ? "" : "/return"}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-tenant-id": organization, "x-user-id": person, "x-role": "manager", "x-permissions": permissions.join(",") },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const json = JSON.parse(text) as Record<string, any>;
    return { status: response.status, reason: json.error?.reason as string | undefined, body: json, text };
  };
  const attempts = async (processId: string) => (await auctions.getState(tenantId, processId))?.attempts ?? [];
  const launchBody = (itemId: string, extra: object = {}) => ({ client_action_id: randomUUID(), item_id: itemId, sale_amount: "1500.00", ...extra });
  return { tenantId, eventId, yardId, people, scopes, returns, auctions, impound, lot, call, attempts, launchBody };
}

test("retorno: lançar não vende; a conferência de OUTRA pessoa grava a venda, com a autoria de quem lançou", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("12", "ABC1D23");
  const launched = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId, { winner_name: "Maria de Souza Lima", winner_document_type: "CPF", winner_document_number: "529.982.247-25" }));
  assert.equal(launched.status, 201, launched.text);
  assert.deepEqual(await s.attempts(processId), [], "antes da conferência não existe venda");
  assert.equal((await s.impound.findProcessById(s.tenantId, processId))?.status, "LOTTED");

  const confirmed = await s.call(s.people.bia, REVIEW, `/entries/${launched.body.id}/confirm`, {});
  assert.equal(confirmed.status, 200, confirmed.text);
  const [sale] = await s.attempts(processId);
  assert.equal(sale?.soldAmount, "1500.00");
  assert.equal(sale?.recordedBy, s.people.ana);
  assert.equal((await s.impound.findProcessById(s.tenantId, processId))?.status, "AUCTIONED");
});

test("retorno: quem lançou não confere, e quem não vê valores também não", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("1", "ABC1D23");
  const { body: { id } } = await s.call(s.people.ana, REVIEW, "/entries", s.launchBody(itemId));
  const self = await s.call(s.people.ana, REVIEW, `/entries/${id}/confirm`, {});
  assert.deepEqual([self.status, self.reason], [403, "self_review_forbidden"]);
  const blind = await s.call(s.people.bia, LAUNCH, `/entries/${id}/confirm`, {});
  assert.deepEqual([blind.status, blind.reason], [403, "return_review_requires_money"]);
  assert.deepEqual(await s.attempts(processId), []);
  // A gravação recusa a mesma pessoa mesmo sem a checagem do serviço.
  await assert.rejects(async () => s.returns.confirmInSale({ tenantId: s.tenantId, entryId: id, actorId: s.people.ana, occurredAt: new Date() })(undefined, randomUUID()),
    { reason: "return_entry_already_decided" });
});

test("retorno: menos de R$ 100,00 é recusado; R$ 100,00 exatos passam; sem teto", async (t) => {
  const s = await scenario(t);
  const [a, b] = [await s.lot("1", "AAA1A11"), await s.lot("2", "BBB2B22")];
  const low = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(a.itemId, { sale_amount: "99.99" }));
  assert.deepEqual([low.status, low.reason], [409, "sale_below_min_bid"]);
  for (const sale_amount of [100, "100", "100,00", "-100.00", "1e3", "", null]) {
    assert.equal((await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(a.itemId, { sale_amount }))).reason, "invalid_sale_amount", String(sale_amount));
  }
  assert.equal((await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(a.itemId, { sale_amount: "100.00" }))).status, 201);
  assert.equal((await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(b.itemId, { sale_amount: "9999999.99" }))).status, 201);
});

test("retorno: repetir o lançamento ou a conferência não duplica nada", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("1", "ABC1D23");
  const body = s.launchBody(itemId);
  const first = await s.call(s.people.ana, LAUNCH, "/entries", body);
  const again = await s.call(s.people.ana, LAUNCH, "/entries", body);
  assert.deepEqual([again.status, again.body], [200, { id: first.body.id, repeated: true }]);
  const changed = await s.call(s.people.ana, LAUNCH, "/entries", { ...body, sale_amount: "1600.00" });
  assert.deepEqual([changed.status, changed.reason], [409, "idempotency_conflict"]);
  const other = await s.call(s.people.bia, REVIEW, "/entries", s.launchBody(itemId));
  assert.deepEqual([other.status, other.reason], [409, "return_entry_pending"]);

  const path = `/entries/${first.body.id}/confirm`;
  assert.deepEqual((await s.call(s.people.bia, REVIEW, path, {})).body.repeated, false);
  assert.deepEqual((await s.call(s.people.bia, REVIEW, path, {})).body, { id: first.body.id, repeated: true });
  const third = await s.call(s.people.caio, REVIEW, path, {});
  assert.deepEqual([third.status, third.reason], [409, "return_entry_already_decided"]);
  assert.equal((await s.attempts(processId)).length, 1);
  const sold = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId));
  assert.deepEqual([sold.status, sold.reason], [409, "return_item_sold"]);
});

// As duas chamadas chegam à barreira de findEvent; cada ordem de vitória é exercitada sem depender do escalonador.
test("retorno: dois lançamentos ao mesmo tempo: o idêntico repete o gravado; o diferente é recusado", async (t) => {
  const s = await scenario(t);
  const scope = { organizationWide: true } as never;
  const launch = (itemId: string, clientActionId: string, saleAmount: string) => s.returns.launch(
    { tenantId: s.tenantId, eventId: s.eventId, itemId, clientActionId, saleAmount, actorId: s.people.ana, scope });
  const race = async (second: { key?: string; amount?: string }, winner: number) => {
    const { itemId } = await s.lot("1", "ABC1D23");
    const key = randomUUID();
    const inputs = [{ key, amount: "1500.00" }, { key: second.key ?? key, amount: second.amount ?? "1500.00" }];
    const findEvent = s.returns.findEvent.bind(s.returns);
    let arrived = 0;
    let bothReady!: () => void;
    const ready = new Promise<void>((resolve) => { bothReady = resolve; });
    const release: Array<() => void> = [];
    s.returns.findEvent = async (...args: Parameters<typeof findEvent>) => {
      const gate = new Promise<void>((resolve) => { release.push(resolve); });
      if (++arrived === 2) bothReady();
      await gate;
      return findEvent(...args);
    };
    const calls = inputs.map((input) => launch(itemId, input.key, input.amount));
    const settled = Promise.allSettled(calls);
    try {
      await Promise.race([ready, ...calls.map((call) => call.then(
        () => { throw new Error("lançamento terminou antes da barreira"); },
        (error: unknown) => { throw error; },
      ))]);
      release[winner]!();
      await calls[winner];
    } finally {
      for (const unblock of release) unblock();
      s.returns.findEvent = findEvent;
    }
    const results = await settled;
    const pending = (await s.returns.listItems(s.tenantId, s.eventId)).find((item) => item.itemId === itemId)!;
    return { results, inputs, entry: pending.entry! };
  };

  for (const expectedWinner of [0, 1]) {
    const same = await race({}, expectedWinner);
    assert.deepEqual(same.results.map((row) => row.status === "fulfilled" && row.value)
      .sort((a, b) => Number(a && a.created) - Number(b && b.created)), [
      { entryId: same.entry.id, created: false }, { entryId: same.entry.id, created: true },
    ]);
    assert.equal(same.entry.clientActionId, same.inputs[0]!.key);
    assert.equal(same.entry.saleAmount, same.inputs[0]!.amount);
    for (const [second, reason] of [[{ amount: "1600.00" }, "idempotency_conflict"], [{ key: randomUUID() }, "return_entry_pending"]] as const) {
      const { results, inputs, entry } = await race(second, expectedWinner);
      assert.deepEqual(results.map((row) => (row.status === "fulfilled" ? "ok" : (row.reason as { reason: string }).reason)).sort(), ["ok", reason].sort());
      const winner = results.findIndex((row) => row.status === "fulfilled");
      assert.equal(winner, expectedWinner);
      const saved = results[winner]! as PromiseFulfilledResult<{ entryId: string; created: boolean }>;
      assert.deepEqual(saved.value, { entryId: entry.id, created: true });
      assert.equal(entry.clientActionId, inputs[winner]!.key);
      assert.equal(entry.saleAmount, inputs[winner]!.amount);
    }
  }
});

test("retorno: se a conferência não pode ser gravada, a venda também não fica", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("1", "ABC1D23");
  const { body: { id } } = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId));
  s.returns.confirmInSale = () => async () => { throw new Error("falha provocada na conferência"); };
  assert.notEqual((await s.call(s.people.bia, REVIEW, `/entries/${id}/confirm`, {})).status, 200);
  assert.deepEqual(await s.attempts(processId), []);
  assert.equal((await s.impound.findProcessById(s.tenantId, processId))?.status, "LOTTED");
});

test("retorno: a venda que já existe não é aproveitada por um lançamento", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("1", "ABC1D23");
  const { body: { id } } = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId));
  s.auctions.seedAttemptForTests({ id: randomUUID(), tenantId: s.tenantId, processId, roundNumber: 1, outcome: "SOLD", soldAmount: "1500.00", origin: "MANUAL", createdAt: new Date(), updatedAt: new Date() } as never);
  const result = await s.call(s.people.bia, REVIEW, `/entries/${id}/confirm`, {});
  assert.deepEqual([result.status, result.reason], [409, "auction_round_already_sold"]);
});

test("retorno: devolver pede motivo, libera o lote e guarda quem devolveu", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("1", "ABC1D23");
  const { body: { id } } = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId));
  assert.equal((await s.call(s.people.bia, REVIEW, `/entries/${id}/send-back`, { reason: "  " })).reason, "reason_invalid");
  assert.equal((await s.call(s.people.bia, LAUNCH, `/entries/${id}/send-back`, { reason: "valor" })).reason, "return_review_requires_money");
  assert.equal((await s.call(s.people.bia, REVIEW, `/entries/${id}/send-back`, { reason: "Valor diferente do comprovante" })).status, 200);
  assert.equal((await s.call(s.people.bia, REVIEW, `/entries/${id}/send-back`, { reason: "Valor diferente do comprovante" })).body.repeated, true);
  assert.equal((await s.call(s.people.bia, REVIEW, `/entries/${id}/confirm`, {})).reason, "return_entry_already_decided");
  assert.deepEqual(await s.attempts(processId), []);
  const [item] = (await s.call(s.people.ana, REVIEW, "")).body.items;
  assert.deepEqual([item.situation, item.entry.status, item.entry.review_reason], ["awaiting", "RETURNED", "Valor diferente do comprovante"]);
  assert.equal((await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId))).status, 201);
});

test("retorno: outra organização e outro pátio recebem o mesmo não encontrado, e nada é gravado", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("1", "ABC1D23");
  const { body: { id } } = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId));
  const stranger = randomUUID();
  for (const [path, body] of [["", undefined], ["/entries", s.launchBody(itemId)], [`/entries/${id}/confirm`, {}], [`/entries/${id}/send-back`, { reason: "x" }]] as const) {
    const result = await s.call(s.people.bia, REVIEW, path, body, stranger);
    assert.deepEqual([result.status, result.reason], [404, "event_not_found"], path);
  }
  s.scopes.set(s.people.caio, [{ scope_type: "YARD", yard_id: randomUUID() }]);
  const list = await s.call(s.people.caio, REVIEW, "");
  assert.deepEqual([list.body.total, list.body.counts], [0, { awaiting: 0, to_review: 0, sold: 0, out: 0 }]);
  const confirm = await s.call(s.people.caio, REVIEW, `/entries/${id}/confirm`, {});
  assert.deepEqual([confirm.status, confirm.reason], [404, "return_entry_not_found"]);
  const launch = await s.call(s.people.caio, REVIEW, "/entries", s.launchBody(itemId));
  assert.deepEqual([launch.status, launch.reason], [404, "return_item_not_found"]);
  assert.deepEqual(await s.attempts(processId), []);
});

test("retorno: sem a permissão própria responde 403, mesmo com a de registrar resultado", async (t) => {
  const s = await scenario(t);
  const { itemId } = await s.lot("1", "ABC1D23");
  const { body: { id } } = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId));
  const without = ["impound:read", "impound:transition", "auction:record_result", "charging:read", "charging:settle"];
  for (const permissions of [without, ["impound:read", "auction:record_return", "charging:read", "charging:settle"]]) {
    for (const [path, body] of [["/entries", s.launchBody(itemId)], [`/entries/${id}/confirm`, {}], [`/entries/${id}/send-back`, { reason: "x" }]] as const) {
      assert.equal((await s.call(s.people.bia, permissions, path, body)).status, 403, path);
    }
  }
  const read = await s.call(s.people.bia, ["impound:read"], "");
  assert.deepEqual([read.status, read.body.can_launch, read.body.can_review], [200, false, false]);
});

test("retorno: sobrenome e meio do CPF escondidos em toda resposta; valor some para quem não vê dinheiro", async (t) => {
  assert.equal(maskReturnName("Maria de Souza Lima"), "Maria de S*** L***");
  assert.equal(maskReturnDocument("CPF", CPF), "529.***.247-25");
  assert.equal(maskReturnDocument("CNPJ", "11222333000181"), "11.***.***/0001-81");
  assert.equal(maskReturnDocument("OUTRO", "AB123456"), "***456");
  const s = await scenario(t);
  const { itemId } = await s.lot("1", "ABC1D23");
  const winner = { winner_name: "Maria de Souza Lima", winner_document_type: "CPF", winner_document_number: CPF };
  const { body: { id } } = await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId, winner));
  const seen = await s.call(s.people.bia, REVIEW, "");
  assert.deepEqual([seen.body.items[0].entry.sale_amount, seen.body.items[0].entry.winner_name, seen.body.items[0].entry.winner_document], ["1500.00", "Maria de S*** L***", "529.***.247-25"]);
  await s.call(s.people.bia, REVIEW, `/entries/${id}/confirm`, {});
  for (const permissions of [REVIEW, LAUNCH]) {
    const { text } = await s.call(s.people.bia, permissions, "");
    // Identificador e horário sorteados podem conter "982"; saem antes de procurar o meio do CPF.
    const visible = text.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "").replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "");
    assert.doesNotMatch(visible, /Souza|Lima|982|52998224725/);
    assert.equal(text.includes("1500.00"), permissions === REVIEW);
  }
  assert.equal((await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId, { ...winner, winner_document_number: "52998224724" }))).reason, "winner_document_invalid");
  assert.equal((await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(itemId, { winner_name: "Maria" }))).reason, "winner_incomplete");
});

test("retorno: só o que foi enviado aparece, com contagem e filtro; campo a mais é recusado; leilão futuro espera", async (t) => {
  const s = await scenario(t);
  const [a] = [await s.lot("1", "AAA1A11"), await s.lot("2", "BBB2B22")];
  await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(a.itemId));
  const list = await s.call(s.people.bia, REVIEW, "?situation=awaiting&limit=1");
  assert.deepEqual(list.body.counts, { awaiting: 1, to_review: 1, sold: 0, out: 0 });
  assert.deepEqual(list.body.items.map((item: { plate: string }) => item.plate), ["BBB2B22"]);
  assert.equal((await s.call(s.people.bia, REVIEW, "?situation=todos")).reason, "situation_invalid");
  assert.equal((await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(randomUUID()))).reason, "return_item_not_found");
  assert.equal((await s.call(s.people.ana, LAUNCH, "/entries", s.launchBody(a.itemId, { file: "x" }))).reason, "invalid_return_body");

  const later = await scenario(t, { auctionInDays: 3 });
  const future = await later.lot("1", "ABC1D23");
  assert.deepEqual((await later.call(later.people.ana, LAUNCH, "/entries", later.launchBody(future.itemId))).reason, "auction_not_held");
});

test("retorno: situação do lote", () => {
  const base = { withdrawn: false, lotted: true, roundNumber: 1, roundOutcome: null, defaulted: false, hasPending: false };
  assert.equal(returnSituation(base), "awaiting");
  assert.equal(returnSituation({ ...base, hasPending: true }), "to_review");
  assert.equal(returnSituation({ ...base, lotted: false, roundOutcome: "SOLD" }), "sold");
  for (const change of [{ withdrawn: true }, { lotted: false }, { roundNumber: null }, { roundOutcome: "DESERTED" }, { roundOutcome: "SOLD", defaulted: true }]) {
    assert.equal(returnSituation({ ...base, ...change }), "out", JSON.stringify(change));
  }
});

type Scenario = Awaited<ReturnType<typeof scenario>>;
const OTHER = (s: Scenario, extra: object = {}) => ({
  tenantId: s.tenantId, userId: s.people.bia, active: true, permissions: ["auction:record_return", "impound:transition"],
  scope: { organizationWide: true, yardIds: new Set<string>() } as never, ...extra,
});

test("retorno: sem outra pessoa habilitada no pátio, quem lançou confere sozinho, só com motivo", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("1", "ABC1D23");
  const elsewhere = { organizationWide: false, yardIds: new Set([randomUUID()]) };
  // Nenhuma destas conta: a própria pessoa, a inativa, a sem permissão (cada uma das duas) e a sem alcance no pátio.
  s.returns.reviewers = [
    OTHER(s, { userId: s.people.ana }), OTHER(s, { active: false }), OTHER(s, { permissions: ["impound:transition"] }),
    OTHER(s, { permissions: ["auction:record_return"] }), OTHER(s, { scope: elsewhere }),
  ];
  const { body: { id } } = await s.call(s.people.ana, REVIEW, "/entries", s.launchBody(itemId));
  assert.equal((await s.call(s.people.ana, REVIEW, "")).body.items[0].entry.can_confirm_alone, true);
  for (const body of [{}, { sole_reason: "   " }]) {
    const missing = await s.call(s.people.ana, REVIEW, `/entries/${id}/confirm`, body);
    assert.deepEqual([missing.status, missing.reason], [422, "sole_reason_required"]);
  }
  assert.deepEqual(await s.attempts(processId), []);
  const done = await s.call(s.people.ana, REVIEW, `/entries/${id}/confirm`, { sole_reason: "Só eu cuido deste pátio" });
  assert.equal(done.status, 200, done.text);
  assert.equal((await s.attempts(processId)).length, 1);
  assert.equal((await s.call(s.people.ana, REVIEW, `/entries/${id}/confirm`, { sole_reason: "Só eu cuido deste pátio" })).body.repeated, true);
  assert.equal((await s.attempts(processId)).length, 1);
});

test("retorno: havendo outra pessoa habilitada, ninguém confere o próprio lançamento, nem na hora da gravação", async (t) => {
  const s = await scenario(t);
  const { itemId, processId } = await s.lot("1", "ABC1D23");
  s.returns.reviewers = [OTHER(s, { scope: { organizationWide: false, yardIds: new Set([s.yardId]) } })];
  const { body: { id } } = await s.call(s.people.ana, REVIEW, "/entries", s.launchBody(itemId));
  assert.equal((await s.call(s.people.ana, REVIEW, "")).body.items[0].entry.can_confirm_alone, false);
  const refused = await s.call(s.people.ana, REVIEW, `/entries/${id}/confirm`, { sole_reason: "Quero conferir" });
  assert.deepEqual([refused.status, refused.reason], [403, "self_review_forbidden"]);
  // A outra pessoa aparece entre a primeira consulta e a gravação: a transação da venda recusa.
  s.returns.hasOtherReviewer = async () => false;
  const late = await s.call(s.people.ana, REVIEW, `/entries/${id}/confirm`, { sole_reason: "Quero conferir" });
  assert.deepEqual([late.status, late.reason], [403, "self_review_forbidden"]);
  assert.deepEqual(await s.attempts(processId), []);
});

const SEND = ["impound:read", "auction:send_lot"];

async function outsideLot(s: Scenario, extra: object = {}) {
  const { itemId, processId } = await s.lot("7", "ABC1D23");
  s.returns.items.splice(s.returns.items.findIndex((item) => item.itemId === itemId), 1);
  const lotId = randomUUID();
  s.returns.lots.push({ tenantId: s.tenantId, eventId: s.eventId, lotId, processId, yardId: s.yardId, withdrawn: false, sentBySystem: false, ...extra });
  return { lotId, path: `/lots/${lotId}/sent-outside` };
}
const today = () => localDateStr(new Date(), "America/Sao_Paulo");
const mark = (extra: object = {}) => ({ sent_on: today(), reason: "Entregue em mãos ao leiloeiro", ...extra });

test("envio por fora: exige data não futura e motivo; marca uma vez só e o lote entra no retorno", async (t) => {
  const s = await scenario(t);
  const { lotId, path } = await outsideLot(s);
  const tomorrow = localDateStr(new Date(Date.now() + DAY), "America/Sao_Paulo");
  for (const [body, reason] of [[mark({ sent_on: tomorrow }), "sent_on_future"], [mark({ sent_on: "2026-02-30" }), "sent_on_invalid"], [mark({ sent_on: "" }), "sent_on_invalid"], [mark({ reason: " " }), "reason_invalid"]] as const) {
    const refused = await s.call(s.people.ana, SEND, path, body);
    assert.deepEqual([refused.status, refused.reason], [422, reason]);
  }
  assert.equal((await s.call(s.people.ana, SEND, path)).body.can_mark, true);
  assert.equal((await s.call(s.people.ana, LAUNCH, "")).body.total, 0);
  const both = await Promise.all([1, 2].map(() => s.call(s.people.ana, SEND, path, mark())));
  assert.deepEqual(both.map((row) => [row.status, row.body.repeated]).sort(), [[200, true], [201, false]]);
  const changed = await s.call(s.people.bia, SEND, path, mark({ reason: "Outro motivo" }));
  assert.deepEqual([changed.status, changed.reason], [409, "lot_already_marked_sent"]);
  const seen = await s.call(s.people.ana, SEND, path);
  assert.deepEqual([seen.body.sent_on, seen.body.reason, seen.body.can_mark], [today(), "Entregue em mãos ao leiloeiro", false]);
  const list = await s.call(s.people.ana, LAUNCH, "");
  assert.deepEqual(list.body.items.map((item: { item_id: string; situation: string }) => [item.item_id, item.situation]), [[lotId, "awaiting"]]);
});

test("envio por fora: sem permissão, fora da organização ou do pátio, já enviado ou retirado, nada é gravado", async (t) => {
  const s = await scenario(t);
  const { path } = await outsideLot(s);
  assert.equal((await s.call(s.people.ana, LAUNCH, path, mark())).status, 403);
  assert.equal((await s.call(s.people.ana, SEND, path, mark(), randomUUID())).status, 404);
  s.scopes.set(s.people.caio, [{ scope_type: "YARD", yard_id: randomUUID() }]);
  for (const body of [mark(), undefined]) {
    const hidden = await s.call(s.people.caio, SEND, path, body);
    assert.deepEqual([hidden.status, hidden.reason], [404, "lot_not_found"]);
  }
  for (const [extra, reason] of [[{ sentBySystem: true }, "lot_already_sent"], [{ withdrawn: true }, "lot_withdrawn"]] as const) {
    const lot = await outsideLot(s, extra);
    assert.equal((await s.call(s.people.ana, SEND, lot.path)).body.can_mark, false);
    const refused = await s.call(s.people.ana, SEND, lot.path, mark());
    assert.deepEqual([refused.status, refused.reason], [409, reason]);
  }
  assert.equal(s.returns.lots.filter((lot) => lot.outside).length, 0);
});
