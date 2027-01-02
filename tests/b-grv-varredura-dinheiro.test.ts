// VARREDURA DE DINHEIRO POR PROPRIEDADE — teste permanente (B-GRV-TESTES-1111).
//
// Propriedade: nenhuma chave de dinheiro com valor (nome que casa com TOKEN_DINHEIRO
// e número diferente de zero) sai para quem não tem `charging:read`; e o Operador de pátio, que vê só o DÉBITO do
// veículo (B-OPERADOR-VE-DEBITOS-LIBERACAO), recebe exatamente as chaves listadas em `debitosDaLiberacao` no fixture,
// cada uma com o motivo, e nenhuma outra. Duas pernas:
//
//   PERNA A — app inteiro em memória, organização com TODOS os módulos ligados e um usuário de cada papel que lê
//     custódia sem ver valores, mais o Operador de pátio: percorre toda rota do router-stack e congela no fixture o conjunto alcançável. Só a
//     falta da PERMISSÃO (ou 401) tira a rota do censo; recusa por tela, módulo ou recorte conta como alcançável,
//     porque no banco real a tela e o módulo podem estar ligados. Rota nova alcançável → VERMELHO até alguém
//     conferir e atualizar o fixture. Os corpos também passam pelo escâner, mas o armazenamento nasce quase
//     vazio: aqui a prova forte é o censo, não o conteúdo.
//   PERNA B — roteadores reais de custódia, cobrança, liberação, leilão, painel de pátios e tabela de
//     preços com serviços dublados cheios de sentinelas, para TODO papel do catálogo que lê custódia sem ver valores
//     e para TODO papel que lê custódia e só vê débito (`charging:read` sem quitar, lançar nem auditar; o Operador de
//     pátio é um deles): ter `charging:read` não tira ninguém da varredura. Papel novo entra sozinho. Todo corpo passa pelo escâner.
//
// Contra o verde vazio: (1) mínimo de respostas 2xx com corpo; (2) as ROTAS_DE_DINHEIRO têm de responder 2xx com
// corpo ao operador de pátio E mostrar valor a quem tem `charging:read` — logo a sentinela chega à resposta;
// (3) nenhuma rota pode ficar sem resposta.
//
// LIMITE DECLARADO: as rotas em que o corpo "{}" ou o dublê genérico não chegam ao 2xx são exercidas só até a
// recusa; o diagnóstico publica quantas são. O escâner ignora zero e não reconhece dinheiro sem nome de dinheiro.
// O registro (quarentena) vive no fixture, por rota e chave exatas e com motivo; entrada que não casa com achado
// nenhum é registro morto → vermelho.
//
// Sem banco: CORE_SAAS_PERSISTENCE=memory. Um processo por passada (route-walk intercepta Router.prototype antes
// de qualquer app nascer).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { receptionDocumentsView } from "../src/modules/impound/reception-documents.rules.js";

import { instalarRegistroDeCaminhos, percorrerApp, preencherParametros } from "./helpers/route-walk.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";
process.env.LOG_LEVEL = "silent";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

instalarRegistroDeCaminhos();

const FIXTURE = new URL("./fixtures/b-grv-varredura-alcancaveis.json", import.meta.url);
const GERAR = process.env.VARREDURA_GERAR === "1";

const TOKEN_DINHEIRO = /(settled|amount|total|price|unit|debt|value|currency|hammer|balance|claim|shortfall|cost|saldo)/i;

function temValorMonetario(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v) && v !== 0;
  if (typeof v === "string") {
    const t = v.trim();
    if (!/^-?\d+([.,]\d+)?$/.test(t)) return false;
    return Number(t.replace(",", ".")) !== 0;
  }
  return false;
}

// Varredura recursiva: devolve os caminhos de chave ("a.items[0].total") cujo NOME casa com um token de
// dinheiro e cujo VALOR é numérico não-nulo. Profundidade limitada (14) contra ciclo; null/ausente não conta.
function varrerCorpo(body: unknown): string[] {
  const hits: string[] = [];
  (function walk(v: unknown, p: string, depth: number) {
    if (depth > 14 || v === null || v === undefined) return;
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, `${p}[${i}]`, depth + 1));
      return;
    }
    if (typeof v === "object") {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        const pk = p ? `${p}.${k}` : k;
        if (TOKEN_DINHEIRO.test(k) && temValorMonetario(val)) hits.push(pk);
        walk(val, pk, depth + 1);
      }
    }
  })(body, "", 0);
  return hits;
}

type Entrada = { readonly rota: string; readonly chaves: readonly string[]; readonly tipo: "contagem" | "tabela-de-precos" | "vazamento"; readonly motivo: string };
type Debito = { readonly rota: string; readonly chaves: readonly string[]; readonly motivo: string };
type Fixture = { readonly alcancaveis: readonly string[]; readonly quarentena: readonly Entrada[]; readonly debitosDaLiberacao: readonly Debito[] };

// O Operador de pátio: vê o débito do veículo e nenhum outro dinheiro. As chaves dele são conferidas uma a uma.
const PAPEL_DE_DEBITO = "legacy_yard_operator";
// Quem cuida de dinheiro. Cópia escrita à mão da regra de canReadNonDebtMoney, de propósito: se a varredura perguntasse à
// própria função, afrouxá-la tiraria o perfil da varredura em vez de deixá-la vermelha.
// Receber no balcão só conta junto de quem conduz o processo: o Operador do escritório recebe e segue sem ver a venda.
const CUIDA_DE_DINHEIRO = ["charging:create", "audit:read"];
const RECEBE_A_VENDA = ["charging:settle", "impound:transition"];
// Dinheiro que não é débito: nunca pode virar entrada de `debitosDaLiberacao`.
const NAO_E_DEBITO = /sold|hammer|balanceAmount|ownerBalance|saldo|breakdown|declared|revenue|claim|shortfall|cost|allocations|appraisal|bid/i;

// Índice de lista vira "[]" para o registro valer para qualquer posição; fora isso, casamento exato de rota e chave.
const achado = (rota: string, chave: string) => `${rota} · ${chave.replace(/\[\d+\]/g, "[]")}`;

// Rotas que carregam valor por desenho e que o operador de pátio alcança: têm de responder com corpo, senão o verde é vazio.
const ROTAS_DE_DINHEIRO = [
  "GET /api/v1/patios/dashboard/summary",
  "GET /api/v1/auction-events/:eventId/result-differences",
  "GET /api/v1/impound-processes/:processId/auction",
  "GET /api/v1/impound-processes/:processId/auction/settlement",
  "GET /api/v1/impound-processes/:processId",
  "PATCH /api/v1/impound-processes/:processId/operational-profile",
  "GET /api/v1/impound-processes/:processId/events",
  "GET /api/v1/impound-processes/:processId/documents",
  "GET /api/v1/impound-processes/:processId/documents/:documentId/versions/:version",
  "GET /api/v1/impound-processes/:processId/documents/:documentId",
  "GET /api/v1/impound-processes/:processId/documents/:documentId/versions",
  "GET /api/v1/impound-processes/:processId/release",
  "GET /api/v1/impound-processes/:processId/release/term",
  "GET /api/v1/impound-processes/:processId/charges",
  "GET /api/v1/impound-processes/:processId/charges/statement",
  "GET /api/v1/impound-processes/entry-charge-preview",
  "POST /api/v1/impound-processes/:processId/release/transport",
];
const MINIMO_RESPOSTAS_COM_CORPO = 55;
const MINIMO_ROTAS_ALCANCAVEIS = 200;

// Vazamentos REAIS ainda abertos, por rota e chave, registrados no fixture. O número só DIMINUI: aumentar é registrar
// falha de produto, nunca aceite. Enquanto não for zero, é trava de deploy.
const VAZAMENTOS_ABERTOS = 0;

test("T-VAR-03a · controle do escâner: plantado pega, null/ausente/zero não", () => {
  assert.deepEqual(varrerCorpo({ a: { settledTotal: "1500.00" } }), ["a.settledTotal"]);
  assert.deepEqual(varrerCorpo({ items: [{ unitAmount: 50, total: "100.00" }] }), ["items[0].unitAmount", "items[0].total"]);
  assert.deepEqual(varrerCorpo({ settledTotal: null, debtOpenAmount: "0", total: 0, quantity: "2.00", currency: "BRL", nome: "Diaria" }), []);
  assert.deepEqual(varrerCorpo({ erro: { reason: "nao_encontrado" } }), []);
  assert.deepEqual(varrerCorpo(undefined), []);
});

test("T-VAR-01/02 · censo + varredura de dinheiro em toda rota alcançável por quem não vê valores", async (t) => {
  const [
    { default: express },
    { attachAuthenticatedActor },
    { signAccessToken },
    { createReleaseRouter },
    { createImpoundRouter },
    { createAuctionRouter },
    { createPatiosDashboardRouter },
    { createPriceTableRouter },
    { createChargeRouter },
    { chargeProcessNotFoundError },
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    { ROLE_PERMISSIONS },
    { CANONICAL_MODULE_KEYS },
    { AuctionResultDifferenceService },
  ] = await Promise.all([
    import("express"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/release/release.routes.js"),
    import("../src/modules/impound/impound.routes.js"),
    import("../src/modules/auction/auction.routes.js"),
    import("../src/modules/patios-dashboard/patios-dashboard.routes.js"),
    import("../src/modules/price-tables/price-table.routes.js"),
    import("../src/modules/charging/charge.routes.js"),
    import("../src/modules/charging/charge.process-access.js"),
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/core-saas/permissions/catalog.js"),
    import("../src/modules/platform/platform-modules.service.js"),
    import("../src/modules/auction/auction-result-difference.service.js"),
  ]);

  const suffix = randomUUID().slice(0, 8);
  const processId = randomUUID();
  const servers: Server[] = [];
  const semResposta: string[] = [];

  try {
    // ——— Fixtures ricos (sentinela em todo campo de dinheiro).
    const tenant = { id: randomUUID() };
    const release = {
      id: randomUUID(), tenantId: tenant.id, processId, kind: "STANDARD", status: "COMPLETED",
      recipientName: "Retirante", settledTotal: "120.50",
      releasedAt: new Date("2026-12-20T12:00:00.000Z"),
      createdAt: new Date("2026-12-20T10:00:00.000Z"),
      updatedAt: new Date("2026-12-20T12:00:00.000Z"),
    };
    const view = { release, checks: [] };
    const term = {
      kind: "STANDARD",
      issuer: { legalName: "Orgao", document: "", configured: true },
      letterhead: { source: "YARD", branchId: null, hasLogo: false, address: "Rua 1", phone: "", email: "" },
      vehicle: {
        enteredDate: "20/12/2026", enteredTime: "10:00", origin: "Orgao", removalDocumentNumber: "REM-1",
        typeName: "Automovel", plate: "AAA0A00", brand: "Marca", model: "Modelo", color: "Branca",
        chassis: "CHASSIS", renavam: "RENAVAM", ownerName: "Proprietario", ownerDocument: "00000000000",
        declaredVehicleValue: "12345.67",
      },
      recipient: { name: "Retirante", document: "11111111111", documentKind: "CPF_CNPJ", phone: "11999999999" },
      yard: { addressLine: "Rua 1", neighborhood: "Centro", cityState: "Cidade - SP", city: "Cidade", timeZone: "UTC" },
      amount: { receivedTotal: "120.50", paidAt: "2026-12-20T11:00:00.000Z", releasedAt: "2026-12-20T12:00:00.000Z" },
      charges: {
        items: [{ name: "Diaria", billingModeLabel: "Diaria", quantity: "2.00", maxQuantity: null, unitAmount: "50.00", total: "100.00", periodText: "18/12/2026 a 19/12/2026" }],
        showMaxQuantity: false, showPeriod: false, total: "120.50", currency: "BRL", observation: "Quitado no balcao",
      },
      personalDataRead: false,
    };
    const settlementEvent = {
      id: randomUUID(), tenantId: tenant.id, processId, seq: 3, type: "SETTLEMENT",
      payload: { event: "SETTLEMENT", settledTotal: "120.50", chargeIds: [randomUUID()] },
      occurredAt: new Date("2026-12-20T11:00:00.000Z"),
      prevHash: "a".repeat(64), hash: "b".repeat(64),
      createdAt: new Date("2026-12-20T11:00:00.000Z"),
    };
    const chargeEvent = {
      ...settlementEvent, id: randomUUID(), seq: 1, type: "CHARGE_ACCRUAL",
      payload: { chargeId: randomUUID(), kind: "DAILY", periodSeq: 2, refDate: "2026-12-20", quantity: "2.00", unitAmount: "50.00", totalAmount: "100.00", currency: "BRL", adjustmentOf: null },
    };
    const auctionSoldEvent = {
      ...settlementEvent, id: randomUUID(), seq: 2, type: "AUCTION_SOLD",
      payload: { event: "auction_sold", round: 1, soldAmount: "5000.00", noteRef: null, attemptId: randomUUID() },
    };
    const auctionSettlementEvent = {
      ...settlementEvent, id: randomUUID(), seq: 4, type: "AUCTION_SETTLEMENT",
      payload: { event: "auction_settlement", soldRound: 1, hammer: "5000.00", breakdown: [{ kind: "DEBT", amount: "4900.00" }], ownerBalance: "100.00" },
    };
    const releaseEvent = {
      ...settlementEvent, id: randomUUID(), seq: 5, type: "RELEASE",
      payload: { event: "RELEASE", releaseId: release.id, settledTotal: "120.50" },
    };
    const documentFixture = (documentType: string, payload: Record<string, unknown>) => ({
      id: randomUUID(), tenantId: tenant.id, processId, documentId: randomUUID(), documentType,
      title: "Documento", version: 1, reason: undefined, payload,
      issuedBy: randomUUID(), issuedAt: new Date("2026-12-20T12:00:00.000Z"),
    });
    const documents = [
      documentFixture("RELEASE_RECEIPT", { recipientName: "Retirante", settledTotal: "120.50" }),
      documentFixture("AUCTION_COMMITMENT_TERM", { winnerRef: "ARREMATANTE", soldAmount: "5000.00" }),
      documentFixture("JUDICIAL_RELEASE_TERM", { courtCaseNumber: "0001", debtOpenAmount: "99.90" }),
    ];
    const debtSnapshotFixture = {
      debtsSettled: false, reconciliationConsistent: true, settledTotal: "1500.00",
      persistedDailyCount: 2, nDueNow: 2, nAccrueAtFreeze: 0, dailyShortfall: 0,
      exigibleCount: 2, enteredAt: "2026-12-18T10:00:00.000Z", frozenAt: null,
    };
    const judicialTermDocumentId = randomUUID();
    const judicialExitFixture = {
      id: randomUUID(), tenantId: tenant.id, processId, kind: "JUDICIAL", destinationType: "AUTHORITY",
      destinationRef: "FUNC-1", destinationLabel: "Orgao publico",
      exitAt: new Date("2026-12-19T14:00:00.000Z"), recordedAt: new Date("2026-12-19T14:05:00.000Z"),
      courtCaseNumber: "0001234-56.2026.8.26.0100", courtName: "Vara da Fazenda Publica",
      officerName: "Oficial de Justica", orderReference: "ORD-2026-001",
      debtOpenAmount: "1500.00", debtSnapshot: debtSnapshotFixture, declaredVehicleValue: "12345.67",
      createdBy: randomUUID(), createdAt: new Date("2026-12-19T14:05:00.000Z"),
    };
    const otherDestinationExitFixture = {
      id: randomUUID(), tenantId: tenant.id, processId, kind: "OTHER_DESTINATION", destinationType: "OTHER",
      destinationRef: "DEST-EXTERNO-1", destinationLabel: "Outro destino",
      exitAt: new Date("2026-12-19T15:00:00.000Z"), recordedAt: new Date("2026-12-19T15:05:00.000Z"),
      reason: "Transferencia autorizada", createdBy: randomUUID(), createdAt: new Date("2026-12-19T15:05:00.000Z"),
    };

    // Stubs conhecidos + fallback Proxy: qualquer outro método devolve a união rica de sentinelas. Handler que
    // repassa o retorno do serviço sem filtro acende aqui; se o serviço real não devolve valor, o dublê ganha a forma real.
    // Forma real de ReleaseService.checkCarrier: só estes 4 campos, nenhum valor.
    const transportadora = { registered: true, authorized: true, authorizedUntil: null, reason: null };
    const perfilOperacional = {
      id: randomUUID(), processId, removalKm: "12.0", removalPlatformType: "PLATFORM",
      declaredVehicleValue: "12345.67", updatedAt: new Date("2026-12-20T12:00:00.000Z"),
    };
    const processo = {
      id: processId, vehiclePlate: "AAA0A00", vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
      originAuthority: "Orgao", custodySeqHead: 5,
      createdAt: new Date("2026-12-18T10:00:00.000Z"), updatedAt: new Date("2026-12-20T12:00:00.000Z"),
    };
    const encargo = {
      id: randomUUID(), tenantId: tenant.id, processId, kind: "DAILY", periodSeq: 1, refDate: "2026-12-19", quantity: "2.00",
      unitAmount: "50.00", totalAmount: "100.00", currency: "BRL", createdAt: new Date("2026-12-19T12:00:00.000Z"), updatedAt: new Date("2026-12-19T12:00:00.000Z"),
    };
    const extrato = {
      processId, currency: "BRL", lines: [encargo], subtotals: [{ kind: "DAILY", total: "100.00", paid: "40.00", balance: "60.00" }],
      total: "100.00", paidTotal: "40.00", balance: "60.00", asOfSource: "now", projection: null, cap: null,
      asOf: "2026-12-20T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
    };
    const itemDaEntrada = {
      source: "PROFILE_REMOVAL", serviceCatalogId: randomUUID(), serviceCatalogName: "Remoção", kind: "REMOVAL", kindLabel: "Remoção", billingMode: "AMOUNT",
      billingModeLabel: "Por valor", quantity: "1", unitAmount: "317.43", totalAmount: "317.43", currency: "BRL", tariffId: randomUUID(), editable: false,
    };
    const uniaoRica = () => ({
      exit: judicialExitFixture, termDocumentId: judicialTermDocumentId,
      view, release, term, documents,
      events: [chargeEvent, auctionSoldEvent, settlementEvent, auctionSettlementEvent, releaseEvent],
      items: [], photos: [], inspections: [], versions: [], options: [], history: [], restrictions: [],
      detail: {}, aggregates: {}, charges: term.charges, amount: term.amount, debtSnapshot: debtSnapshotFixture,
      transitioned: true, success: true, ok: true, authorized: true, carrierCheck: transportadora,
    });
    const comFallback = (base: Record<string, unknown>) =>
      new Proxy(base, {
        get: (alvo, prop) => {
          if (typeof prop !== "string") return (alvo as Record<symbol, unknown>)[prop as unknown as symbol];
          if (prop in alvo) return alvo[prop];
          // Sem esta guarda o proxy vira thenable: `await resolveService()` chamaria um then() que nunca resolve
          // e a rota ficaria pendurada, sem resposta.
          if (prop === "then") return undefined;
          return async () => uniaoRica();
        },
      });
    const releaseService = comFallback({
      get: async () => view, getTerm: async () => term, start: async () => view,
      setRecipient: async () => release, setTransport: async () => ({ release, carrierCheck: transportadora }),
      carrierCheck: async () => transportadora,
      consume: async () => view, startForRepair: async () => ({ transitioned: true, view }),
      returnFromRepair: async () => view,
    });
    const [{ ImpoundService }, { InMemoryImpoundRepository }, { getMemoryYardRepositoryForTests }] = await Promise.all([
      import("../src/modules/impound/impound.service.js"),
      import("../src/modules/impound/impound.repository.js"),
      import("../src/modules/yard/yard.service.js"),
    ]);
    const spotService = new ImpoundService(new InMemoryImpoundRepository());
    const spotYards = getMemoryYardRepositoryForTests();
    const spotYard = await spotYards.createYard({
      tenantId: tenant.id, branchId: randomUUID(), name: "Pátio da varredura",
      address: "Rua de teste", timezone: "America/Sao_Paulo",
    });
    const spotArea = await spotYards.createArea({ tenantId: tenant.id, yardId: spotYard.id, kind: "BLOCK", name: "A" });
    const spot = await spotYards.createSpot({
      tenantId: tenant.id, areaId: spotArea.id, code: "A01", vehicleClass: "CAR", covered: true,
    });
    const spotOptionsPath = "/api/v1/impound-processes/spot-options";
    const spotOptionsQuery = `${spotOptionsPath}?yard_id=${spotYard.id}`;
    const impoundService = comFallback({
      listSpotOptions: spotService.listSpotOptions.bind(spotService),
      readReceptionDocuments: async () => receptionDocumentsView(undefined, ["crlv"]),
      confirmReceptionDocuments: async () => receptionDocumentsView({
        version: 1, paper: ["crlv"], present: ["crlv"], checkedById: processId,
        checkedAt: new Date("2026-12-20T12:00:00.000Z"),
      }, ["crlv"]),
      listEvents: async () => [chargeEvent, auctionSoldEvent, settlementEvent, auctionSettlementEvent, releaseEvent],
      previewEntryCharges: async () => ({
        entryDate: new Date("2026-12-20T12:00:00.000Z"), currency: "BRL", items: [itemDaEntrada],
        daily: { ...itemDaEntrada, serviceCatalogName: "Diária", unitAmount: "41.87", previewOnly: true }, warnings: [],
      }),
      exitByCourtOrder: async () => ({ exit: judicialExitFixture, termDocumentId: judicialTermDocumentId }),
      exitToOtherDestination: async () => ({ exit: otherDestinationExitFixture }),
      // Lista com uma linha; o "total" da resposta é a contagem de processos.
      list: async () => ({ items: [processo], total: 1, limit: 20, offset: 0 }),
      getDetail: async () => ({ process: processo, legalRestrictions: [], operationalProfile: perfilOperacional, place: { yardName: null, vehicleTypeName: null, currentSpot: null } }),
      updateOperationalProfile: async () => perfilOperacional,
      // Lista de pátios de destino, com valores plantados que a resposta tem de descartar.
      listYardTransferOptions: async () => [{ ...uniaoRica(), id: randomUUID(), name: "Pátio 2", spots: [{ ...uniaoRica(), code: "A1" }] }],
      // Forma real: contagem de processos por etapa, não dinheiro (registrada na quarentena por causa do nome "total").
      auctionFunnel: async () => ({
        stages: [{ status: "AUCTION_ELIGIBLE", count: 3 }], total: 3,
        eligible_without_lot: { total: 2, by_vehicle_type: [{ vehicle_type_id: null, name: "Automovel", count: 2 }] },
      }),
      getInspectionPhotoDownload: async () => ({
        body: Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), fileName: "foto.png", mimeType: "image/png",
      }),
    });
    const documentService = comFallback({
      listDocuments: async () => documents, getDocument: async () => documents[0],
      getDocumentVersion: async () => documents[0],
      listDocumentVersions: async () => [documents[0]], createDocument: async () => documents[0],
      createDocumentVersion: async () => documents[0],
      issueQrCode: async () => "codigo-opaco", resolveQrCode: async () => processId,
    });
    const quando = new Date("2026-12-20T12:00:00.000Z");
    const arremate = {
      id: randomUUID(), tenantId: tenant.id, processId, roundNumber: 1, outcome: "SOLD", winnerRef: "ARREMATANTE",
      soldAmount: "5000.00", debtSnapshotAmount: "5900.00", createdAt: quando, updatedAt: quando,
    };
    const edital = {
      id: randomUUID(), tenantId: tenant.id, processId, roundNumber: 1, appraisalAmount: "7000.00",
      minBidAmount: "3500.00", status: "LOTTED", createdAt: quando, updatedAt: quando,
    };
    const auctionView = {
      attempts: [arremate], edicts: [edital], strikeCount: 1, maxAttempts: 2, status: "AUCTION_CLOSED", resalePending: false,
    };
    const venda = { attempt: arremate, created: true, status: "AUCTIONED" };
    const verLeilao = async () => auctionView;
    // A correção de resultado passa pelo serviço REAL: é ele que esconde o valor de quem não vê dinheiro.
    const diferencas = new AuctionResultDifferenceService({
      listPendingByEvent: async (tenantId: string, eventId: string) => [{
        id: randomUUID(), tenantId, eventId, processId, roundNumber: 1, status: "PENDING", changedFields: ["sold_amount"],
        savedOutcome: "SOLD", savedSoldAmount: "5000.00", proposedOutcome: "SOLD", proposedSoldAmount: "5100.00",
        proposedAt: quando,
      }],
    } as never, { processYard: async () => undefined });
    const auctionService = comFallback({
      listResultDifferences: async (actor: never, eventId: string) => ({ ...(await diferencas.list(actor, eventId, undefined)), can_correct: false }),
      // Forma real de AuctionService: só contagem e situação, sem valor.
      decideResultDifferences: async () => ({ decided: 1, status: "CONFIRMED" }),
      get: verLeilao, markEligible: verLeilao, reclassifyScrap: verLeilao, reclassifyUnrecoverable: verLeilao,
      prepareForAuction: verLeilao, lotForAuction: verLeilao, closeAuction: verLeilao, reclaim: verLeilao,
      recordDesertedAfterLot: verLeilao, relotForResale: verLeilao, withdrawSettled: verLeilao,
      registerEdict: async () => ({ edict: edital, created: true }),
      recordAttempt: async () => ({
        attempt: { ...arremate, outcome: "DESERTED", soldAmount: undefined, debtSnapshotAmount: undefined },
        strikeCount: 1, reclassified: false, created: true, status: "AUCTION_ELIGIBLE",
      }),
      recordSale: async () => venda, defaultAuction: async () => venda,
      // Forma real de AuctionService.recordResults: a linha leva o resultado do serviço sem passar por formato de saída.
      recordResults: async () => ({ rows: [{ row: 1, processId, result: venda, created: true }], appliedCount: 1, failedCount: 0 }),
      importResults: async () => ({
        importId: randomUUID(), fileSha256: "a".repeat(64), rowCount: 1, appliedCount: 1, status: "COMPLETE", created: true,
        rows: [{ row: 1, status: "APPLIED", attempt_id: arremate.id }],
      }),
    });
    const evento = {
      id: randomUUID(), branchId: null, branchName: null, name: "Leilao", auctionOn: quando, edictOn: null, classification: "CONSERVED",
      legacyClassificationLabel: null, status: "PUBLISHED", version: 1, publishedAt: null, cancelledAt: null, cancelledReason: null,
      createdAt: quando, updatedAt: quando,
    };
    const lote = {
      id: randomUUID(), eventId: evento.id, processId, classification: "CONSERVED", legacyClassificationLabel: null, status: "ACTIVE",
      balanceSnapshot: "1500.00", balanceAsOf: "2026-12-20", balanceAsOfSource: "CHARGES", createdAt: quando, updatedAt: quando,
    };
    const eventService = comFallback({
      // Forma real do serviço: só identificador e nome das filiais.
      writableBranches: async () => [{ id: randomUUID(), name: "Filial" }],
      create: async () => evento, update: async () => evento, cancel: async () => evento, publish: async () => evento,
      get: async () => ({ event: evento, changes: [] }), list: async () => ({ items: [{ event: evento, lotCount: 1 }], total: 1 }),
      // Forma real: contagens de eventos e lotes, sem dinheiro.
      summary: async () => ({ today: "2026-12-20", active: 1, published: 1, lots_upcoming: 1, by_month: [], next_event: null }),
      listLots: async () => ({ items: [{ lot: lote, process: null, process_restricted: true }], total: 1 }),
      addLot: async () => ({ lot: lote, created: true }),
      addLots: async () => ({ items: [{ lot: lote, created: true }], created_count: 1, skipped_count: 0 }),
      withdrawLot: async () => ({ lot: lote, processStatus: "AUCTION_ELIGIBLE" }),
      // Forma real sem charging:project: o serviço troca o saldo por balance_restricted.
      listEligible: async () => ({
        items: [{ process_id: processId, plate: "AAA0A00", days_in_yard: 90, balance_restricted: true, restriction_alerts: [], eligible: true, reasons: [] }],
        total: 1, offset: 0, limit: 50,
      }),
    });
    const dispatchService = comFallback({ list: async () => [] });
    const dashboardService = comFallback({
      getSummary: async () => ({
        occupancy: [], totalProcesses: 1, processesByPhase: {}, overdueNotifications: 0, releaseQueueDepth: 0, openLots: 0,
        auctionRevenue: {
          currentMonthTotal: "5000.00", grandTotal: "9000.00", byBeneficiary: [{ beneficiaryKind: "AUCTION_COST", totalAmount: "250.00" }],
        },
        deadlineAlerts: [],
      }),
    });
    const itemDePreco = {
      id: randomUUID(), yardPriceSheetId: randomUUID(), name: "Diaria", pricingMode: "VALUE", value: "50.00", createdAt: quando, updatedAt: quando,
    };
    const folhaDePreco = { id: itemDePreco.yardPriceSheetId, yardId: randomUUID(), vehicleCategory: "CAR", createdAt: quando, updatedAt: quando };
    const folhaService = comFallback({
      listItems: async () => [itemDePreco], getSheet: async () => ({ ...folhaDePreco, items: [itemDePreco] }),
      listSheets: async () => ({ items: [folhaDePreco], limit: 20, offset: 0, total: 1 }),
      createSheet: async () => folhaDePreco, createItem: async () => itemDePreco, updateItem: async () => itemDePreco,
    });
    const settlementView = {
      settlement: {
        id: randomUUID(), tenantId: tenant.id, processId, soldRound: 1, hammerAmount: "5000.00", auctionCostAmount: "250.00",
        removalStorageClaim: "1500.00", ownerBalanceAmount: "100.00", shortfallAmount: "30.00", currency: "BRL",
        status: "DISTRIBUTED", createdAt: quando, updatedAt: quando,
      },
      allocations: [{
        id: randomUUID(), orderSeq: 1, beneficiaryKind: "AUCTION_COST", amount: "250.00", claimAmount: "260.00", createdAt: quando,
      }],
      created: true, phase: "CLAIMED",
    };
    const settlementService = comFallback({
      get: async () => settlementView, distribute: async () => settlementView,
      claimBalance: async () => settlementView, revertToFunset: async () => settlementView,
    });
    const checklistService = comFallback({
      getYardChecklistComparison: async () => ({
        entryRunId: randomUUID(), exitRunId: randomUUID(), entryStatus: "completed", exitStatus: "completed",
        state: "comparable", acknowledgementStatus: "pending",
        differences: [{ componentKey: "estado_pneus", label: "Estado dos pneus", entryValue: "bom", exitValue: "ruim" }],
      }),
    });
    const servicoGenerico = comFallback({});
    const chargeService = comFallback({
      list: async () => [encargo], getStatement: async () => extrato,
      // Arquivo, não corpo JSON: o dublê responde "não encontrado" em vez de um arquivo de mentira.
      getSettlementReceiptLogo: async () => { throw chargeProcessNotFoundError(); },
      getEntryComposition: async () => ({ registered: true, exempt: false, exemptionReason: null, itemCount: 1, createdAt: "2026-12-19T12:00:00.000Z" }),
    });

    const papeis = Object.entries(ROLE_PERMISSIONS as Record<string, readonly string[]>);
    const papeisSemValor = papeis
      .filter(([, permissoes]) => permissoes.includes("impound:read") && !permissoes.includes("charging:read"))
      .map(([papel]) => papel);
    // A lista não pode esvaziar calada: hoje são os dois perfis de consulta.
    for (const papel of ["legacy_consultation", "legacy_management_consultation"]) assert.ok(papeisSemValor.includes(papel), `${papel} continua sem ver valores`);
    assert.equal(papeisSemValor.includes(PAPEL_DE_DEBITO), false, "o operador de pátio vê o débito do veículo");
    const papeisSoDebito = papeis
      .filter(([, p]) => p.includes("impound:read") && p.includes("charging:read") && !CUIDA_DE_DINHEIRO.some((chave) => p.includes(chave))
        && !RECEBE_A_VENDA.every((chave) => p.includes(chave)))
      .map(([papel]) => papel);
    for (const papel of [PAPEL_DE_DEBITO, "operator", "field_dispatcher", "technician", "field_technician", "viewer"]) {
      assert.ok(papeisSoDebito.includes(papel), `${papel} vê débito e continua na varredura do dinheiro que não é débito`);
    }
    // O censo de rotas (perna A) segue com os que não veem valor e o Operador de pátio.
    const papeisVarridos = [...papeisSemValor, PAPEL_DE_DEBITO];
    const PAPEL_COM_VALOR = "tenant_admin";
    assert.ok(papeis.some(([papel, p]) => papel === PAPEL_COM_VALOR && p.includes("charging:read")));
    const emitirToken = (papel: string) => signAccessToken({
      user_id: randomUUID(), tenant_id: tenant.id, email: `varredura-${papel}-${suffix}@example.invalid`,
      roles: [papel] as never,
    });

    const ouvir = async (app: unknown): Promise<string> => {
      const server = (app as { listen: (p: number, h: string) => Server }).listen(0, "127.0.0.1");
      servers.push(server);
      await new Promise<void>((resolve) => server.once("listening", resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };

    type Batida = { rota: string; status: number; hits: string[]; comCorpo: boolean; motivo?: string };
    const RECUSA_POR_PERMISSAO = new Set(["permission_required", "platform_permission_required", "role_required"]);
    // Só a falta de permissão tira a rota do alcance do papel. Qualquer outra recusa (tela, módulo, recorte) não tira.
    const semPermissao = (b: Batida) => b.status === 401 || (b.status === 403 && RECUSA_POR_PERMISSAO.has(b.motivo ?? ""));
    const bater = async (baseUrl: string, token: string, method: string, padrao: string, path: string): Promise<Batida> => {
      const headers: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const rota = `${method} ${padrao}`;
      try {
        const res = await fetch(`${baseUrl}${path}`, {
          method, headers, body: method === "GET" || method === "DELETE" ? undefined
            : /\/release\/(?:recipient|transport|consume)$/.test(path) ? JSON.stringify({ expected_version: `${randomUUID()}:1` }) : "{}",
          signal: AbortSignal.timeout(8000),
        });
        const text = await res.text();
        const ehJson = (res.headers.get("content-type") ?? "").includes("json");
        const body: unknown = ehJson && text ? JSON.parse(text) : undefined;
        const motivo = (body as { error?: { reason?: string } } | undefined)?.error?.reason;
        return { rota, status: res.status, hits: varrerCorpo(body), comCorpo: res.ok && text.length > 0, motivo };
      } catch (erro) {
        semResposta.push(`${rota}: ${erro instanceof Error ? erro.message : String(erro)}`);
        return { rota, status: 0, hits: [], comCorpo: false };
      }
    };

    // ——— PERNA B — sub-app impound+release com stubs ricos: varredura em toda rota/método.
    const appRico = express();
    appRico.use(express.json());
    appRico.use(
      "/api/v1",
      attachAuthenticatedActor(),
      createImpoundRouter(
        async () => impoundService as never,
        async () => servicoGenerico as never,
        async () => checklistService as never,
        async () => servicoGenerico as never,
        async () => documentService as never,
        async () => servicoGenerico as never,
        async () => servicoGenerico as never,
      ),
    );
    appRico.use("/api/v1", attachAuthenticatedActor(), createReleaseRouter(async () => releaseService as never));
    appRico.use("/api/v1", attachAuthenticatedActor(), createAuctionRouter(
      async () => auctionService as never,
      async () => settlementService as never,
      async () => eventService as never,
      async () => dispatchService as never,
    ));
    appRico.use("/api/v1", attachAuthenticatedActor(), createPatiosDashboardRouter(async () => dashboardService as never));
    appRico.use("/api/v1", attachAuthenticatedActor(), createPriceTableRouter(
      async () => servicoGenerico as never,
      async () => folhaService as never,
    ));
    appRico.use("/api/v1", attachAuthenticatedActor(), createChargeRouter(async () => chargeService as never));
    const baseRico = await ouvir(appRico);
    const percursoRico = percorrerApp(appRico);
    assert.ok(percursoRico.rotas.length >= 20, `perna B: esperava ≥20 rotas, vieram ${percursoRico.rotas.length}`);

    // Paralelismo em lotes: a ordem das batidas não importa (classificação compara conjuntos e arrays vazios).
    const emLotes = async <T>(itens: readonly T[], fn: (item: T) => Promise<void>, tamanho = 16): Promise<void> => {
      for (let i = 0; i < itens.length; i += tamanho) await Promise.all(itens.slice(i, i + tamanho).map(fn));
    };
    const varrerRico = async (papel: string): Promise<Batida[]> => {
      const token = await emitirToken(papel);
      const batidas: Batida[] = [];
      await emLotes(percursoRico.rotas, async (rota) => {
        const path = rota.path === spotOptionsPath
          ? spotOptionsQuery
          : preencherParametros(rota.path, () => processId);
        batidas.push(await bater(baseRico, token, rota.method, rota.path, path));
      });
      return batidas;
    };
    const batidasB: Batida[] = [];
    let batidasYard: Batida[] = [];
    for (const papel of papeisSemValor) batidasB.push(...(await varrerRico(papel)));
    assert.ok(batidasB.some((batida) => batida.rota === "GET /api/v1/impound-processes/:processId/reception-documents"
      && batida.comCorpo), "a conferência de documentos deve ser sondada com resposta de sucesso");
    const batidasSoDebito: Batida[] = [];
    for (const papel of papeisSoDebito) {
      const batidas = await varrerRico(papel);
      if (papel === PAPEL_DE_DEBITO) batidasYard = batidas;
      batidasSoDebito.push(...batidas);
    }
    const batidasComValor = await varrerRico(PAPEL_COM_VALOR);
    const spotResponse = await fetch(baseRico + spotOptionsQuery, {
      headers: { authorization: `Bearer ${await emitirToken(PAPEL_DE_DEBITO)}` },
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(spotResponse.status, 200);
    assert.deepEqual(await spotResponse.json(), {
      data: {
        yards: [{ id: spotYard.id, name: spotYard.name }],
        spots: [{ id: spot.id, code: spot.code, vehicleClass: "CAR", covered: true }],
      },
    });

    // ——— Contra o verde vazio.
    const comCorpo = batidasYard.filter((b) => b.comCorpo);
    const soAteARecusa = batidasYard.filter((b) => b.status >= 400 && !semPermissao(b));
    assert.ok(
      comCorpo.length >= MINIMO_RESPOSTAS_COM_CORPO,
      `verde vazio: só ${comCorpo.length} rotas responderam 2xx com corpo (mínimo ${MINIMO_RESPOSTAS_COM_CORPO})`,
    );
    assert.deepEqual(
      ROTAS_DE_DINHEIRO.filter((rota) => !comCorpo.some((b) => b.rota === rota)), [],
      "verde vazio: rota de dinheiro que não respondeu 2xx com corpo ao operador de pátio",
    );
    assert.deepEqual(
      ROTAS_DE_DINHEIRO.filter((rota) => !batidasComValor.some((b) => b.rota === rota && b.hits.length > 0)), [],
      "verde vazio: a sentinela não chegou à resposta nem para quem tem charging:read",
    );

    // ——— PERNA A — app inteiro em memória: censo de alcançáveis + varredura dos corpos produzidos.
    const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
    const tenantA = await core.createTenant({ name: "Varredura", modules: [...CANONICAL_MODULE_KEYS] as never });
    const appCompleto = createApp(new MemoryCoreSaasAdapter(core));
    const baseA = await ouvir(appCompleto);
    const percursoA = percorrerApp(appCompleto);
    assert.deepEqual(percursoA.semCaminho, []);
    const alcancaveis = new Set<string>();
    const batidasA: Batida[] = [];
    const batidasAYard: Batida[] = [];
    const barradasForaDaPermissao = new Set<string>();
    let tokenA = "";
    for (const papel of papeisVarridos) {
      const email = `varredura-app-${papel}-${suffix}@example.invalid`;
      const usuario = await core.createUser({ tenantId: tenantA.id, name: "Varredura", email, roles: [papel] as never });
      tokenA = await signAccessToken({ user_id: usuario.id, tenant_id: tenantA.id, email, roles: [papel] as never });
      await emLotes([...percursoA.rotas, ...percursoA.mwComCaminho.map((m) => ({ method: "GET", path: m.path }))], async (rota) => {
        const batida = await bater(baseA, tokenA, rota.method, rota.path, preencherParametros(rota.path, () => randomUUID()));
        if (batida.status !== 0 && !semPermissao(batida)) alcancaveis.add(batida.rota);
        if (batida.status === 403 && !semPermissao(batida)) barradasForaDaPermissao.add(`${batida.motivo} ${batida.rota}`);
        (papel === PAPEL_DE_DEBITO ? batidasAYard : batidasA).push(batida);
      });
    }

    // ——— M-VAR-01 / T-VAR-03b — controle: rota injetada com vazamento plantado.
    const appControle = express();
    appControle.get("/api/v1/zz-grv-varredura-controle", (_req, res) => {
      res.json({ zzSentinel: { plantedTotal: "666.60" }, zzLimpo: { settledTotal: null } });
    });
    const baseControle = await ouvir(appControle);
    const controle = await bater(baseControle, tokenA, "GET", "/api/v1/zz-grv-varredura-controle", "/api/v1/zz-grv-varredura-controle");
    assert.deepEqual(controle.hits, ["zzSentinel.plantedTotal"], "controle: escâner deve pegar o vazamento plantado e ignorar o null");
    assert.equal(controle.status, 200);

    // ——— Fixture: censo + quarentena + registro fora do escopo.
    const lista = [...alcancaveis].sort();
    assert.ok(lista.length >= MINIMO_ROTAS_ALCANCAVEIS, `censo estreito demais: ${lista.length} rotas (mínimo ${MINIMO_ROTAS_ALCANCAVEIS})`);
    if (process.env.VARREDURA_LISTAR === "1") {
      for (const b of [...barradasForaDaPermissao].sort()) t.diagnostic(`barrada: ${b}`);
      for (const b of batidasYard) t.diagnostic(`pernaB ${b.status} ${b.comCorpo ? "corpo" : b.motivo ?? "-"} ${b.rota}`);
      for (const b of [...batidasB, ...batidasA]) for (const h of b.hits) t.diagnostic(`achado ${achado(b.rota, h)}`);
      for (const b of [...batidasYard, ...batidasAYard]) for (const h of b.hits) t.diagnostic(`achado do pátio ${achado(b.rota, h)}`);
    }
    const esperado = JSON.parse(readFileSync(FIXTURE, "utf8")) as Fixture;
    if (GERAR) {
      // Só o censo é regenerado; a quarentena é decisão escrita à mão, com motivo.
      writeFileSync(FIXTURE, `${JSON.stringify({ ...esperado, alcancaveis: lista }, null, 2)}\n`);
      t.diagnostic(`FIXTURE GERADO: ${lista.length} rotas alcançáveis`);
      return;
    }

    // Censo: rota nova alcançável → vermelho.
    const novas = lista.filter((r) => !esperado.alcancaveis.includes(r));
    const sumidas = esperado.alcancaveis.filter((r) => !lista.includes(r));
    assert.deepEqual(novas, [], `ROTAS NOVAS alcançáveis por quem não vê valores (conferir se devolvem valor e atualizar o fixture): ${novas.join(", ")}`);
    assert.deepEqual(sumidas, [], `rotas do fixture que sumiram (atualizar o fixture após conferência): ${sumidas.join(", ")}`);
    // Controle do censo: a rota injetada NÃO está no fixture → o mecanismo que pega rota nova é o mesmo.
    assert.equal(esperado.alcancaveis.includes("GET /api/v1/zz-grv-varredura-controle"), false);

    // Registro do que já se sabe: não cresce calado, cada motivo diz o que é, e entrada sem achado é registro morto.
    for (const [tipo, quantidade] of [["contagem", 9], ["tabela-de-precos", 2]] as const) {
      const chaves = esperado.quarentena.filter((entrada) => entrada.tipo === tipo).flatMap((entrada) => entrada.chaves);
      assert.equal(chaves.length, quantidade, `o número de chaves de ${tipo} na quarentena mudou`);
    }
    const vazamentos = esperado.quarentena.filter((e) => e.tipo !== "contagem" && e.tipo !== "tabela-de-precos");
    assert.equal(
      vazamentos.reduce((n, e) => n + e.chaves.length, 0), VAZAMENTOS_ABERTOS,
      "o número de vazamentos registrados mudou: ele só diminui, com o conserto do produto",
    );
    for (const e of vazamentos) assert.match(e.motivo, /não é aceite.*trava de deploy/i, `motivo incompleto: ${e.rota}`);

    const registrados = new Set(esperado.quarentena.flatMap((e) => e.chaves.map((chave) => `${e.rota} · ${chave}`)));
    const achados = new Set([...batidasB, ...batidasA].flatMap((b) => b.hits.map((chave) => achado(b.rota, chave))));
    assert.deepEqual(
      [...achados].filter((a) => !registrados.has(a)).sort(), [],
      "VAZAMENTO DE DINHEIRO para quem não tem charging:read: conserte o produto; registrar no fixture é declarar falha aberta",
    );
    // O Operador de pátio: exatamente os débitos do veículo, chave a chave. Outra chave com valor → vermelho; entrada que
    // não acontece mais → vermelha; e nenhuma entrada pode ser dinheiro que não é débito.
    const debitos = new Set(esperado.debitosDaLiberacao.flatMap((e) => e.chaves.map((chave) => `${e.rota} · ${chave}`)));
    const achadosDoPatio = new Set([...batidasYard, ...batidasAYard].flatMap((b) => b.hits.map((chave) => achado(b.rota, chave))));
    assert.deepEqual(
      [...new Set([...achadosDoPatio, ...batidasSoDebito.flatMap((b) => b.hits.map((chave) => achado(b.rota, chave)))])]
        .filter((a) => !debitos.has(a) && !registrados.has(a)).sort(), [],
      "QUEM SÓ VÊ DÉBITO RECEBEU DINHEIRO QUE NÃO É DÉBITO DO VEÍCULO: conserte o produto",
    );
    assert.deepEqual([...debitos].filter((a) => !achadosDoPatio.has(a)).sort(), [], "débito listado que não chega ao Operador de pátio");
    assert.deepEqual([...debitos].filter((a) => NAO_E_DEBITO.test(a)), [], "valor declarado e dinheiro da venda nunca são débito da liberação");
    assert.deepEqual(esperado.debitosDaLiberacao.filter((e) => e.motivo.trim().length < 20).map((e) => e.rota), [], "cada débito diz por que se abriu");
    for (const a of achadosDoPatio) if (registrados.has(a)) achados.add(a);
    assert.deepEqual(
      [...registrados].filter((a) => !achados.has(a)).sort(), [],
      "REGISTRO MORTO: o achado não acontece mais; tire do fixture e baixe VAZAMENTOS_ABERTOS",
    );

    assert.deepEqual(semResposta, [], `rotas sem resposta (timeout/erro de conexão): ${semResposta.join(", ")}`);
    t.diagnostic(
      `censo=${lista.length} rotas alcançáveis (${barradasForaDaPermissao.size} recusas fora da permissão) · pernaA=${batidasA.length} batidas · pernaB=${batidasB.length} batidas em ${papeisSemValor.length} papéis sem valor e ${batidasSoDebito.length} em ${papeisSoDebito.length} papéis só com débito · ${debitos.size} chaves de débito do pátio · ` +
      `pátio: ${comCorpo.length} com corpo 2xx, ${soAteARecusa.length} só até a recusa · ` +
      `vazamentos abertos=${VAZAMENTOS_ABERTOS}`,
    );
  } finally {
    for (const s of servers) s.close();
  }
});
