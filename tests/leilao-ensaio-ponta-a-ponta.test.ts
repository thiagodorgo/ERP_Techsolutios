// B-LEILAO-ENVIO-E-RETORNO (L13) — ensaio do leilão de ponta a ponta com correio FALSO: montar o lote, enviar, o leiloeiro
// ver no portal, lançar o retorno, outra pessoa conferir, corrigir com a decisão de outra pessoa e fechar o dinheiro.
// Rotas, serviços e compositor do e-mail são os do produto; o transporte de SMTP é um dublê, e nada sai da máquina.
// Dublês declarados: a gravação do envio e a passagem ao leiloeiro (só existem no PostgreSQL; ver leilao-ensaio-ponta-a-ponta-db)
// e a leitura do portal sobre essa mesma gravação.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.PORTAL_AUCTIONEER_LINK_SECRET = "test-secret-with-more-than-thirty-two-bytes";

type DispatchRepository = import("../src/modules/auction/auction-lot-dispatch.repository.js").AuctionLotDispatchRepository;
type PortalRepository = import("../src/modules/auction/auctioneer-portal.repository.js").AuctioneerPortalRepository;
type SmtpMail = import("../src/modules/auction/auction-lot-smtp-mailer.js").SmtpOutgoingMail;

const { default: express, Router } = await import("express");
const { AuctionLotDispatchService } = await import("../src/modules/auction/auction-lot-dispatch.service.js");
const { SmtpAuctionLotMailer } = await import("../src/modules/auction/auction-lot-smtp-mailer.js");
const { InMemoryAuctionReturnRepository } = await import("../src/modules/auction/auction-return.repository.js");
const { AuctionReturnService } = await import("../src/modules/auction/auction-return.service.js");
const { createAuctionRouter } = await import("../src/modules/auction/auction.routes.js");
const { createMemoryAuctionService, getMemoryAuctionEventRepositoryForTests, getMemoryAuctionRepositoryForTests } = await import("../src/modules/auction/auction.service.js");
const { createAuctioneerPortalRouter } = await import("../src/modules/auction/auctioneer-portal-public.routes.js");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
const { createPortalApp } = await import("../src/portal-app.js");
const { localDateStr } = await import("../src/utils/local-calendar.js");
const { novaOrganizacaoDeLeilao, novaPessoa, novoPatio, novoVeiculo } = await import("./helpers/leilao-memoria.js");

const PERMISSIONS = [
  "impound:read", "impound:transition", "auction:manage", "auction:send_lot", "auction:record_return", "auction:record_result",
  "charging:read", "charging:project", "charging:settle",
];
const TODAY = localDateStr(new Date(), "America/Sao_Paulo");

async function listen(t: TestContext, app: ReturnType<typeof express>): Promise<string> {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function rehearsal(t: TestContext, { mailAccepted = true } = {}) {
  const { tenantId } = await novaOrganizacaoDeLeilao();
  const yardId = await novoPatio(tenantId, "Pátio Central");
  const people = { monta: await novaPessoa(tenantId, "organização"), confere: await novaPessoa(tenantId, "organização") };
  const events = getMemoryAuctionEventRepositoryForTests();
  const auctions = getMemoryAuctionRepositoryForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const { event } = await events.create(tenantId, people.monta, randomUUID(), {
    branchId: null, name: "Leilão de ensaio", auctionOn: new Date(TODAY), edictOn: null, classification: "CONSERVED", legacyClassificationLabel: null,
  });

  const auctioneer = { id: randomUUID(), branchId: null, email: "leiloeiro@example.invalid", status: "ACTIVE" };
  const key = { id: randomUUID(), secret: "s".repeat(43) };
  const dispatches = new Map<string, { id: string; status: string; auctioneerId: string; recipientEmail: string; confirmedAt: Date | null; lotIds: string[] }>();
  const downloads: string[] = [];
  const lots = async () => (await events.listLots(tenantId, event.id, 0, 50)).items;
  const record = (row: { id: string; status: string; auctioneerId: string; recipientEmail: string; lotIds: string[] }) => ({
    ...row, tenantId, eventId: event.id, eventName: event.name, branchId: null, eventBranchId: null, itemCount: row.lotIds.length,
    vehicleYardIds: row.lotIds.map(() => yardId), artifactRef: "pacote-do-ensaio", version: 1, createdAt: new Date(), updatedAt: new Date(),
  });
  const own = (tenant: string, id: string) => tenant === tenantId ? dispatches.get(id) : undefined;
  const dispatchRepository: DispatchRepository = {
    findEvent: async (tenant, id) => tenant === tenantId && id === event.id ? { id, branchId: null } : undefined,
    findAuctioneer: async (tenant, id) => tenant === tenantId && id === auctioneer.id ? auctioneer : undefined,
    async createDispatch(input) {
      const id = randomUUID();
      dispatches.set(id, {
        id, status: "READY", auctioneerId: input.auctioneerId, recipientEmail: input.recipientEmail, confirmedAt: null,
        lotIds: (await lots()).map(({ lot }) => lot.id),
      });
      return { id };
    },
    listDispatches: async () => [...dispatches.values()].map((row) => ({ ...record(row), downloadedAt: null })),
    findDispatch: async (tenant, _event, id) => { const row = own(tenant, id); return row && record(row); },
    listAuthorizedCopyEmails: async () => ["gestor@example.invalid"],
    async createSendAttempt({ dispatchId }) {
      dispatches.get(dispatchId)!.status = "SENDING";
      return { attemptId: randomUUID(), attemptNo: 1 };
    },
  };
  const portalRepository: PortalRepository = {
    findKey: async (tenant, id) => tenant === tenantId && id === key.id
      ? { id, auctioneerId: auctioneer.id, auctioneerName: "Leiloeiro de ensaio", secretHash: hashOpaqueValue(key.secret), live: true } : undefined,
    recordEntry: async () => undefined,
    async listDispatches() {
      const all = await lots();
      return [...dispatches.values()].filter((row) => ["SENT", "CONFIRMED"].includes(row.status)).map((row) => ({
        id: row.id, version: 1, eventName: event.name, auctionOn: event.auctionOn, confirmedAt: row.confirmedAt,
        lots: all.filter(({ lot }) => row.lotIds.includes(lot.id)).map(({ lot }) => ({ lotNumber: lot.lotNumber ?? null, plate: null, model: null, withdrawn: false })),
      }));
    },
    findPackage: async (tenant, _key, id) => own(tenant, id) && { artifactRef: "pacote-do-ensaio", eventId: event.id, version: 1 },
    async recordDownload(tenant, _use, id) { if (!own(tenant, id)) return false; downloads.push(id); return true; },
    async confirm(tenant, _use, id) { const row = own(tenant, id); if (!row) return false; Object.assign(row, { status: "CONFIRMED", confirmedAt: new Date() }); return true; },
  };

  const reach = {
    listByUserForTenant: async (userId: string, tenant: string) =>
      (await getMemoryUserAccessScopeStoreForTests().listByUserForTenant(userId, tenant)),
  };
  const yards = { listYardBranches: async (ids: readonly string[]) => ids.map((id) => ({ yardId: id, branchId: null })) };
  const dispatchService = new AuctionLotDispatchService(dispatchRepository, reach as never,
    { providerAvailable: true, senderDomain: "example.invalid", portalBaseUrl: "https://portal.example.invalid" }, yards);
  const returns = new InMemoryAuctionReturnRepository();
  returns.events.set(event.id, { id: event.id, tenantId, branchId: null, name: event.name, auctionOn: TODAY, status: "PUBLISHED" });

  // O correio: composição e envelope do produto, transporte falso.
  const outgoing: SmtpMail[] = [];
  const mailer = new SmtpAuctionLotMailer({ host: "correio.invalid", port: 587, username: "u", password: "p", timeoutMs: 1000 }, {
    send: async (mail) => { outgoing.push(mail); return { messageId: mailAccepted ? "recibo-do-ensaio" : null }; },
  });
  // Papel do trabalho de envio e da passagem ao leiloeiro: só com o recibo do correio o lote passa.
  const deliver = async (dispatchId: string, mail: Parameters<typeof mailer.send>[0]) => {
    await mailer.send(mail);
    const row = dispatches.get(dispatchId)!;
    row.status = "SENT";
    for (const { lot } of (await lots()).filter((item) => row.lotIds.includes(item.lot.id))) {
      await auctions.registerEdictAtomic({ tenantId, processId: lot.processId, roundNumber: 1, eventId: event.id, actorId: people.monta, occurredAt: new Date() });
      auctions.mutateEdictForTests(tenantId, lot.processId, 1, { conduct: "AUCTIONEER", status: "LOTTED", eventId: event.id });
      impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, lot.processId))!, status: "LOTTED" });
      returns.items.push({ tenantId, eventId: event.id, itemId: randomUUID(), lotId: lot.id, processId: lot.processId, yardId, lotNumber: lot.lotNumber ?? null, plate: null, vehicle: null, roundNumber: 1 });
    }
  };
  let queued: { dispatchId: string; mail: Parameters<typeof mailer.send>[0] } | undefined;
  const send = dispatchService.send.bind(dispatchService);
  dispatchService.send = async (actor, eventId, dispatchId, ...rest) => {
    const result = await send(actor, eventId, dispatchId, ...rest);
    queued = { dispatchId, mail: result.mail };
    return result;
  };

  const app = express();
  app.use(express.json());
  app.use(attachAuthenticatedActor(), createAuctionRouter(undefined, undefined, undefined, async () => dispatchService, undefined, undefined,
    async () => new AuctionReturnService(returns, createMemoryAuctionService(), reach as never, yards)));
  const erp = await listen(t, app);
  const call = async (person: keyof typeof people, path: string, body?: unknown) => {
    const response = await fetch(`${erp}/auction-events/${event.id}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": people[person], "x-role": "manager", "x-permissions": PERMISSIONS.join(",") },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as Record<string, any> };
  };

  const router = Router();
  router.use("/acesso", createAuctioneerPortalRouter({
    tenantId, enabled: () => true, repository: portalRepository, store: { open: async () => Readable.from("conteudo-do-pacote") } as never,
    cutoverAdmission: { begin: async () => "recibo", complete: async () => undefined },
  }));
  const portal = `${await listen(t, createPortalApp({ auctioneerRouter: router }) as never)}/portal/v1/auctioneer/acesso`;
  const visit = (path: string, fields: Record<string, string>) => fetch(portal + path, { method: "POST", body: new URLSearchParams(fields) });
  const enter = async () => {
    const page = await (await visit("", { chave: `${key.id}.${key.secret}` })).text();
    return { page, sessao: /name="sessao" value="([^"]+)"/.exec(page)?.[1] ?? "", envio: /name="envio" value="([^"]+)"/.exec(page)?.[1] ?? "" };
  };
  return {
    tenantId, yardId, people, event, auctioneer, call, visit, enter, outgoing, downloads, dispatches, returns,
    deliver: () => deliver(queued!.dispatchId, queued!.mail),
    status: async (id: string) => (await impound.findProcessById(tenantId, id))!.status,
    sale: async (id: string) => (await auctions.getState(tenantId, id))?.attempts.find((attempt) => attempt.outcome === "SOLD"),
    async due(id: string) {
      const charges = await createDefaultChargeService();
      return (await charges.getStatement({ tenantId, userId: people.monta, roles: ["manager"], permissions: PERMISSIONS } as never, id, new Date(), TODAY)).projection!.balance;
    },
  };
}

test("L13: do lote ao resultado final, com correio falso e o dinheiro conferido em cada passo", async (t) => {
  const s = await rehearsal(t);
  const processId = await novoVeiculo(s.tenantId, s.yardId);

  // 1. Montar o lote.
  const included = await s.call("monta", "/lots", { process_ids: [processId], classification: "CONSERVED" });
  assert.equal(included.status, 201, included.text);
  const owed = await s.due(processId);
  // 90 dias corridos de pátio a R$ 40,00 (91 diárias se o relógio virou a hora) mais o reboque de R$ 150,00.
  assert.ok(["3750.00", "3790.00"].includes(String(owed)), String(owed));

  // 2. Enviar. Antes do recibo do correio nada muda para o veículo nem para o leiloeiro.
  const prepared = await s.call("monta", "/lot-dispatches", { auctioneer_id: s.auctioneer.id });
  assert.equal(prepared.status, 201, prepared.text);
  const queued = await s.call("monta", `/lot-dispatches/${prepared.body.id}/send`, {});
  assert.equal(queued.status, 202, queued.text);
  assert.equal(s.outgoing.length, 0);
  assert.match((await s.enter()).page, /Nenhum lote enviado/);
  assert.equal(await s.status(processId), "ACTIVE_CUSTODY");
  await s.deliver();
  assert.deepEqual(s.outgoing.map(({ envelopeFrom, recipients }) => ({ envelopeFrom, recipients })),
    [{ envelopeFrom: "leilao@example.invalid", recipients: [s.auctioneer.email, "gestor@example.invalid"] }]);
  assert.equal(s.outgoing[0]!.data.match(/https:\/\/portal\.example\.invalid\/portal\/v1\/auctioneer\/links\//g)?.length, 2);
  assert.doesNotMatch(s.outgoing[0]!.data, new RegExp(`${processId}|${owed}`));
  assert.equal(await s.status(processId), "LOTTED");

  // 3. O leiloeiro vê, baixa e confirma no portal.
  const { page, sessao, envio } = await s.enter();
  assert.match(page, /Leilão de ensaio/);
  assert.equal(envio, prepared.body.id);
  assert.doesNotMatch(page, new RegExp(`${owed}|R\\$`));
  assert.equal(await (await s.visit("/pacote", { sessao, envio })).text(), "conteudo-do-pacote");
  assert.deepEqual(s.downloads, [envio]);
  assert.equal((await s.visit("/confirmar", { sessao, envio })).status, 200);
  assert.equal(s.dispatches.get(envio)!.status, "CONFIRMED");

  // 4. Retorno: quem lança não vende e não confere o próprio lançamento.
  const [item] = (await s.call("monta", "/return")).body.items;
  const launched = await s.call("monta", "/return/entries", { client_action_id: randomUUID(), item_id: item.item_id, sale_amount: "1500.00" });
  assert.equal(launched.status, 201, launched.text);
  assert.equal(await s.sale(processId), undefined);
  assert.equal((await s.call("monta", `/return/entries/${launched.body.id}/confirm`, {})).body.error.reason, "self_review_forbidden");

  // 5. Conferência por outra pessoa: nasce a venda, com a dívida fotografada.
  const confirmed = await s.call("confere", `/return/entries/${launched.body.id}/confirm`, {});
  assert.equal(confirmed.status, 200, confirmed.text);
  const sale = (await s.sale(processId))!;
  assert.deepEqual([sale.soldAmount, sale.debtSnapshotAmount, sale.recordedBy], ["1500.00", owed, s.people.monta]);
  assert.equal(await s.status(processId), "AUCTIONED");

  // 6. Correção: pedir não muda; quem pediu não decide; outra pessoa decide.
  const asked = await s.call("monta", "/result-differences", { process_id: processId, outcome: "SOLD", sold_amount: "1800.00" });
  assert.equal(asked.status, 201, asked.text);
  const decision = { difference_ids: [asked.body.id], decision: "confirm", reason: "Valor trocado na digitação" };
  assert.equal((await s.call("monta", "/result-differences/decide", decision)).body.error.reason, "self_confirmation_forbidden");
  assert.equal((await s.sale(processId))!.soldAmount, "1500.00");
  const decided = await s.call("confere", "/result-differences/decide", decision);
  assert.equal(decided.status, 200, decided.text);

  // 7. Resultado final: só o valor da venda mudou; a dívida fotografada, a cobrança e a custódia não.
  const final = (await s.sale(processId))!;
  assert.deepEqual([final.id, final.soldAmount, final.debtSnapshotAmount], [sale.id, "1800.00", owed]);
  assert.equal(await s.due(processId), owed);
  assert.equal(await s.status(processId), "AUCTIONED");
  assert.deepEqual((await s.call("confere", "/result-differences")).body.differences, []);
  assert.equal(s.outgoing.length, 1, "nenhum outro e-mail saiu");
});

test("L13: sem recibo do correio, o lote não passa ao leiloeiro e o portal não mostra nada", async (t) => {
  const s = await rehearsal(t, { mailAccepted: false });
  const processId = await novoVeiculo(s.tenantId, s.yardId);
  await s.call("monta", "/lots", { process_ids: [processId], classification: "CONSERVED" });
  const prepared = await s.call("monta", "/lot-dispatches", { auctioneer_id: s.auctioneer.id });
  await s.call("monta", `/lot-dispatches/${prepared.body.id}/send`, {});
  await assert.rejects(s.deliver());
  assert.equal(await s.status(processId), "ACTIVE_CUSTODY");
  assert.match((await s.enter()).page, /Nenhum lote enviado/);
  assert.deepEqual((await s.call("monta", "/return")).body.items, []);
});
