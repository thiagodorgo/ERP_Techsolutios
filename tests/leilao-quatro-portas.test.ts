// B-LEILAO-ENVIO-E-RETORNO (L1) — as quatro portas por onde um veículo chega ao leilão (lista de aptos, inclusão avulsa,
// inclusão em massa e marcação de aptidão), pelas rotas reais e com as fábricas de memória do produto: cada porta passa o
// veículo pronto, dá o MESMO motivo ao incompleto e trata pátio fora do alcance como inexistente.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
// A marcação de aptidão só abre na condução interna; com condução externa ela responde 409 a todos.
process.env.AUCTION_INTERNAL_CONDUCT_ENABLED = "true";

const { default: express } = await import("express");
const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
const { AuctionEventService, AuctionService, getMemoryAuctionEventRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
const { localDateStr } = await import("../src/utils/local-calendar.js");
const { novaOrganizacaoDeLeilao, novaPessoa, novoPatio, novoVeiculo } = await import("./helpers/leilao-memoria.js");

const PERMISSIONS = ["impound:read", "impound:transition", "auction:manage", "charging:project", "charging:read", "charging:settle"];
const IN_TEN_DAYS = new Date(Date.now() + 10 * 86_400_000);

async function scenario(t: TestContext, ...services: Parameters<typeof createAuctionRouter>) {
  const { tenantId } = await novaOrganizacaoDeLeilao();
  const yardId = await novoPatio(tenantId, "Pátio Central");
  const manager = await novaPessoa(tenantId, "organização");
  const { event } = await getMemoryAuctionEventRepositoryForTests().create(tenantId, manager, randomUUID(), {
    branchId: null, name: "Leilão", auctionOn: new Date(localDateStr(IN_TEN_DAYS, "America/Sao_Paulo")), edictOn: null,
    classification: "CONSERVED", legacyClassificationLabel: null,
  });
  const app = express();
  app.use(express.json());
  app.use(attachAuthenticatedActor(), createAuctionRouter(...services));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = async (path: string, body?: unknown, { person = manager, organization = tenantId } = {}) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-tenant-id": organization, "x-user-id": person, "x-role": "manager", "x-permissions": PERMISSIONS.join(",") },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const events = `/auction-events/${event.id}`;
  type Who = { person?: string; organization?: string };
  const doors = {
    lista: (id: string, who?: Who) => call(`${events}/eligible?process_id=${id}`, undefined, who),
    avulsa: (id: string, who?: Who) => call(`${events}/lots`, { process_id: id, classification: "CONSERVED" }, who),
    massa: (id: string, who?: Who) => call(`${events}/lots`, { process_ids: [id], classification: "CONSERVED" }, who),
    aptidão: (id: string, who?: Who) => call(`/impound-processes/${id}/auction/eligibility`, {}, who),
  };
  const saved = async (id: string) => ({
    status: (await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, id))!.status,
    lots: (await getMemoryAuctionEventRepositoryForTests().listLots(tenantId, event.id, 0, 50)).items.filter(({ lot }) => lot.processId === id).length,
  });
  return { tenantId, yardId, manager, call, doors, saved, event };
}

test("L1: cada uma das quatro portas passa o veículo pronto", async (t) => {
  const s = await scenario(t);
  const listed = await s.doors.lista(await novoVeiculo(s.tenantId, s.yardId));
  assert.deepEqual([listed.status, listed.body.total, listed.body.items[0]?.eligible], [200, 1, true], JSON.stringify(listed.body));
  for (const door of ["avulsa", "massa"] as const) {
    const id = await novoVeiculo(s.tenantId, s.yardId);
    const answer = await s.doors[door](id);
    assert.equal(answer.status, 201, `${door}: ${JSON.stringify(answer.body)}`);
    assert.deepEqual(await s.saved(id), { status: "ACTIVE_CUSTODY", lots: 1 }, door);
  }
  const marked = await novoVeiculo(s.tenantId, s.yardId);
  const answer = await s.doors.aptidão(marked);
  assert.ok(answer.status < 300, JSON.stringify(answer.body));
  assert.deepEqual(await s.saved(marked), { status: "AUCTION_ELIGIBLE", lots: 0 });
});

test("L1: o saldo da lista é o da cobrança, na data do leilão e com o usuário de verdade", async (t) => {
  const s = await scenario(t);
  const id = await novoVeiculo(s.tenantId, s.yardId);
  const { items: [item] } = (await s.doors.lista(id)).body;
  const charge = await createDefaultChargeService();
  const actor = { tenantId: s.tenantId, userId: s.manager, roles: ["manager"], permissions: PERMISSIONS } as never;
  const statement = await charge.getStatement(actor, id, new Date(), localDateStr(IN_TEN_DAYS, "America/Sao_Paulo"));
  assert.equal(item.balance, statement.projection!.balance);
  // 90 dias já corridos mais 10 até o leilão, a R$ 40,00, com o reboque de R$ 150,00.
  assert.ok([4150, 4190].includes(Number(item.balance)), item.balance);
});

for (const [missing, reason] of [
  ["vistoria", "auction_custody_inspection_incomplete"],
  ["reboque", "auction_custody_removal_charge_missing"],
  ["aviso", "notification_incomplete"],
] as const) {
  test(`L1: sem ${missing}, as quatro portas recusam pelo mesmo motivo e nada é gravado`, async (t) => {
    const s = await scenario(t);
    const id = await novoVeiculo(s.tenantId, s.yardId, missing);
    const listed = await s.doors.lista(id);
    assert.equal(listed.body.items[0]?.eligible, false, JSON.stringify(listed.body));
    const reasons = listed.body.items[0].reasons as string[];
    assert.ok(reasons.includes(reason), `${reason}: ${reasons.join()}`);
    for (const [door, status] of [["avulsa", 422], ["massa", 422], ["aptidão", 409]] as const) {
      const answer = await s.doors[door](id);
      assert.equal(answer.status, status, `${door}: ${JSON.stringify(answer.body)}`);
      assert.deepEqual(answer.body.error.items, [{ process_id: id, reasons }], door);
    }
    assert.deepEqual(await s.saved(id), { status: "ACTIVE_CUSTODY", lots: 0 });
  });
}

test("L1: pátio fora do alcance e outra organização são inexistentes nas quatro portas", async (t) => {
  const s = await scenario(t);
  const id = await novoVeiculo(s.tenantId, s.yardId);
  const neighbour = await novaPessoa(s.tenantId, { yardId: await novoPatio(s.tenantId, "Pátio Norte") });
  const stranger = { organization: randomUUID(), person: randomUUID() };
  for (const who of [{ person: neighbour }, stranger]) {
    for (const door of ["avulsa", "massa", "aptidão"] as const) {
      assert.equal((await s.doors[door](id, who)).status, 404, door);
    }
    const listed = await s.doors.lista(id, who);
    assert.ok(listed.status === 404 || listed.body.total === 0, JSON.stringify(listed.body));
  }
  assert.deepEqual(await s.saved(id), { status: "ACTIVE_CUSTODY", lots: 0 });
  // A lista confere o pátio de novo, mesmo que a consulta de candidatos esqueça o recorte.
  const careless = await scenario(t, undefined, undefined, async () => new AuctionEventService(
    getMemoryAuctionEventRepositoryForTests(),
    { listByUserForTenant: async () => [{ scope_type: "YARD" as const, yard_id: randomUUID() }] } as never,
    (async () => [{ processId: id, yardId: s.yardId, authorityId: randomUUID(), status: "ACTIVE_CUSTODY", enteredAt: new Date(0), restrictionAlerts: [], timezone: "America/Sao_Paulo" }]) as never,
    (async () => null) as never,
    { listYardBranches: async (ids: readonly string[]) => ids.map((yardId) => ({ yardId, branchId: null })) },
  ));
  const forgotten = await careless.doors.lista(id);
  assert.deepEqual([forgotten.status, forgotten.body.total], [200, 0], JSON.stringify(forgotten.body));
});

test("L1: quem alcança só o pátio do veículo passa: a recusa é do alcance, não da rota", async (t) => {
  const s = await scenario(t);
  const id = await novoVeiculo(s.tenantId, s.yardId);
  const local = await novaPessoa(s.tenantId, { yardId: s.yardId });
  assert.equal((await s.doors.lista(id, { person: local })).body.total, 1);
  assert.ok((await s.doors.aptidão(id, { person: local })).status < 300);
});

test("L1: porta desligada na montagem recusa; nunca responde como se não houvesse veículo", async (t) => {
  const repository = getMemoryAuctionEventRepositoryForTests();
  const reach = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
  const nothing = async () => [];
  const s = await scenario(t, async () => new AuctionService(...([] as unknown as ConstructorParameters<typeof AuctionService>)), undefined,
    async () => new AuctionEventService(repository));
  const id = randomUUID();
  for (const [door, answer] of Object.entries({
    lista: await s.doors.lista(id), avulsa: await s.doors.avulsa(id), massa: await s.doors.massa(id), aptidão: await s.doors.aptidão(id),
  })) assert.equal(answer.status, 503, door);
  // Com o alcance ligado, faltando a régua ou faltando o saldo.
  for (const ports of [[undefined, async () => null], [nothing, undefined]] as const) {
    const partial = await scenario(t, undefined, undefined, async () => new AuctionEventService(repository, reach as never, ports[0] as never, ports[1] as never));
    for (const door of ["lista", "avulsa", "massa"] as const) assert.equal((await partial.doors[door](id)).status, 500, door);
  }
});
