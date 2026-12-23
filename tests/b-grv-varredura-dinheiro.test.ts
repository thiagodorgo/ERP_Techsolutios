// VARREDURA DE DINHEIRO POR PROPRIEDADE — teste permanente (B-GRV-TESTES-1111).
//
// Propriedade: nenhuma chave de dinheiro com valor (nome com settled|amount|total|price|unit|debt|value|currency
// e número diferente de zero) sai para quem não tem `charging:read`. Duas pernas:
//
//   PERNA A — app inteiro em memória, com sessão do operador de pátio: percorre toda rota do router-stack e
//     congela no fixture o conjunto alcançável (status fora de {401, 403}). Rota nova alcançável → VERMELHO
//     até alguém conferir e atualizar o fixture. Os corpos também passam pelo escâner, mas o armazenamento
//     nasce quase vazio: aqui a prova forte é o censo, não o conteúdo.
//   PERNA B — roteadores reais de impound e release com serviços dublados cheios de sentinelas, para TODO papel
//     do catálogo que lê custódia sem ver valores (papel novo entra sozinho). Todo corpo passa pelo escâner.
//
// Contra o verde vazio: (1) mínimo de respostas 2xx com corpo; (2) as ROTAS_DE_DINHEIRO têm de responder 2xx com
// corpo ao operador de pátio E mostrar valor a quem tem `charging:read` — logo a sentinela chega à resposta;
// (3) nenhuma rota pode ficar sem resposta.
//
// LIMITE DECLARADO: as rotas em que o corpo "{}" ou o dublê genérico não chegam ao 2xx são exercidas só até a
// recusa; o diagnóstico publica quantas são. O escâner ignora zero e não reconhece dinheiro sem nome de dinheiro.
// O registro (quarentena e foraDoEscopo) vive no fixture, por rota e chave exatas e com motivo; entrada que não
// casa com achado nenhum é registro morto → vermelho.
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

const TOKEN_DINHEIRO = /(settled|amount|total|price|unit|debt|value|currency)/i;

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

type Entrada = { readonly rota: string; readonly chave: string; readonly motivo: string };
type Fixture = {
  readonly alcancaveis: readonly string[];
  readonly quarentena: readonly Entrada[];
  readonly foraDoEscopo: readonly Entrada[];
};

// Índice de lista vira "[]" para o registro valer para qualquer posição; fora isso, casamento exato.
function casar(entradas: readonly Entrada[], rota: string, chave: string): Entrada | undefined {
  const normalizada = chave.replace(/\[\d+\]/g, "[]");
  return entradas.find((e) => e.rota === rota && e.chave === normalizada);
}

// Rotas que carregam valor por desenho e que o operador de pátio alcança: têm de responder com corpo, senão o verde é vazio.
const ROTAS_DE_DINHEIRO = [
  "GET /api/v1/impound-processes/:processId",
  "PATCH /api/v1/impound-processes/:processId/operational-profile",
  "GET /api/v1/impound-processes/:processId/events",
  "GET /api/v1/impound-processes/:processId/documents",
  "GET /api/v1/impound-processes/:processId/documents/:documentId",
  "GET /api/v1/impound-processes/:processId/documents/:documentId/versions",
  "GET /api/v1/impound-processes/:processId/release",
  "GET /api/v1/impound-processes/:processId/release/term",
  "POST /api/v1/impound-processes/:processId/release/transport",
];
const MINIMO_RESPOSTAS_COM_CORPO = 20;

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
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    { ROLE_PERMISSIONS },
  ] = await Promise.all([
    import("express"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/release/release.routes.js"),
    import("../src/modules/impound/impound.routes.js"),
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/core-saas/permissions/catalog.js"),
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
      yard: { addressLine: "Rua 1", neighborhood: "Centro", cityState: "Cidade - SP", city: "Cidade" },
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
    const impoundService = comFallback({
      listEvents: async () => [chargeEvent, auctionSoldEvent, settlementEvent, auctionSettlementEvent, releaseEvent],
      exitByCourtOrder: async () => ({ exit: judicialExitFixture, termDocumentId: judicialTermDocumentId }),
      exitToOtherDestination: async () => ({ exit: otherDestinationExitFixture }),
      getDetail: async () => ({ process: processo, legalRestrictions: [], operationalProfile: perfilOperacional }),
      updateOperationalProfile: async () => perfilOperacional,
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
      listDocumentVersions: async () => [documents[0]], createDocument: async () => documents[0],
      createDocumentVersion: async () => documents[0],
      issueQrCode: async () => "codigo-opaco", resolveQrCode: async () => processId,
    });
    const checklistService = comFallback({
      getYardChecklistComparison: async () => ({
        entryRunId: randomUUID(), exitRunId: randomUUID(), entryStatus: "completed", exitStatus: "completed",
        state: "comparable", acknowledgementStatus: "pending",
        differences: [{ componentKey: "estado_pneus", label: "Estado dos pneus", entryValue: "bom", exitValue: "ruim" }],
      }),
    });
    const servicoGenerico = comFallback({});

    const papeis = Object.entries(ROLE_PERMISSIONS as Record<string, readonly string[]>);
    const papeisSemValor = papeis
      .filter(([, permissoes]) => permissoes.includes("impound:read") && !permissoes.includes("charging:read"))
      .map(([papel]) => papel);
    assert.ok(papeisSemValor.includes("legacy_yard_operator"), "o operador de pátio tem de estar entre os papéis sem charging:read");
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

    type Batida = { rota: string; status: number; hits: string[]; comCorpo: boolean };
    const bater = async (baseUrl: string, token: string, method: string, padrao: string, path: string, screenPath?: string): Promise<Batida> => {
      const headers: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      if (screenPath) headers["x-screen-path"] = screenPath;
      const rota = `${method} ${padrao}`;
      try {
        const res = await fetch(`${baseUrl}${path}`, {
          method, headers, body: method === "GET" || method === "DELETE" ? undefined : "{}",
          signal: AbortSignal.timeout(8000),
        });
        const text = await res.text();
        const ehJson = (res.headers.get("content-type") ?? "").includes("json");
        const body: unknown = ehJson && text ? JSON.parse(text) : undefined;
        return { rota, status: res.status, hits: varrerCorpo(body), comCorpo: res.ok && text.length > 0 };
      } catch (erro) {
        semResposta.push(`${rota}: ${erro instanceof Error ? erro.message : String(erro)}`);
        return { rota, status: 0, hits: [], comCorpo: false };
      }
    };

    const screenPara = (path: string) =>
      path.includes("/release") ? "/patios/liberacoes"
        : path.includes("/impound") ? `/patios/processos/${processId}`
        : "/patios";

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
        const path = preencherParametros(rota.path, () => processId);
        batidas.push(await bater(baseRico, token, rota.method, rota.path, path, screenPara(rota.path)));
      });
      return batidas;
    };
    const batidasB: Batida[] = [];
    let batidasYard: Batida[] = [];
    for (const papel of papeisSemValor) {
      const batidas = await varrerRico(papel);
      if (papel === "legacy_yard_operator") batidasYard = batidas;
      batidasB.push(...batidas);
    }
    const batidasComValor = await varrerRico(PAPEL_COM_VALOR);

    // ——— Contra o verde vazio.
    const comCorpo = batidasYard.filter((b) => b.comCorpo);
    const soAteARecusa = batidasYard.filter((b) => b.status >= 400 && b.status !== 401 && b.status !== 403);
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
    const tenantA = await core.createTenant({ name: "Varredura", modules: ["work_orders", "field_operations"] });
    const usuarioA = await core.createUser({
      tenantId: tenantA.id, name: "Operador Varredura",
      email: `varredura-app-${suffix}@example.invalid`, roles: ["legacy_yard_operator"] as never,
    });
    const appCompleto = createApp(new MemoryCoreSaasAdapter(core));
    const baseA = await ouvir(appCompleto);
    const tokenA = await signAccessToken({
      user_id: usuarioA.id, tenant_id: tenantA.id, email: `varredura-app-${suffix}@example.invalid`,
      roles: ["legacy_yard_operator"] as never,
    });
    const percursoA = percorrerApp(appCompleto);
    assert.deepEqual(percursoA.semCaminho, []);
    const alcancaveis = new Set<string>();
    const batidasA: Batida[] = [];
    await emLotes([...percursoA.rotas, ...percursoA.mwComCaminho.map((m) => ({ method: "GET", path: m.path }))], async (rota) => {
      const path = preencherParametros(rota.path, () => randomUUID());
      let batida = await bater(baseA, tokenA, rota.method, rota.path, path);
      if (batida.status === 403) {
        const comTela = await bater(baseA, tokenA, rota.method, rota.path, path, screenPara(rota.path));
        if (comTela.status !== 403 && comTela.status !== 401) batida = comTela;
        else batidasA.push(comTela);
      }
      if (batida.status !== 0 && batida.status !== 401 && batida.status !== 403) alcancaveis.add(`${rota.method} ${rota.path}`);
      batidasA.push(batida);
    });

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
    const esperado = JSON.parse(readFileSync(FIXTURE, "utf8")) as Fixture;
    if (GERAR) {
      // Só o censo é regenerado; quarentena e foraDoEscopo são decisão escrita à mão, com motivo.
      writeFileSync(FIXTURE, `${JSON.stringify({ ...esperado, alcancaveis: lista }, null, 2)}\n`);
      t.diagnostic(`FIXTURE GERADO: ${lista.length} rotas alcançáveis`);
      return;
    }

    // Censo: rota nova alcançável → vermelho.
    const novas = lista.filter((r) => !esperado.alcancaveis.includes(r));
    const sumidas = esperado.alcancaveis.filter((r) => !lista.includes(r));
    assert.deepEqual(novas, [], `ROTAS NOVAS alcançáveis pelo yard (conferir se devolvem valor e atualizar o fixture): ${novas.join(", ")}`);
    assert.deepEqual(sumidas, [], `rotas do fixture que sumiram (atualizar o fixture após conferência): ${sumidas.join(", ")}`);
    // Controle do censo: a rota injetada NÃO está no fixture → o mecanismo que pega rota nova é o mesmo.
    assert.equal(esperado.alcancaveis.includes("GET /api/v1/zz-grv-varredura-controle"), false);

    // ——— Classificação dos achados: quarentena (registrada, com motivo) · custódia e liberação sem registro
    // → vermelho · fora dessas duas áreas sem registro → vermelho, pedindo registro ou conserto.
    const dentro: string[] = [];
    const foraNaoRegistrados: string[] = [];
    const quarentenaUsada = new Set<Entrada>();
    const foraUsados = new Set<Entrada>();
    for (const batida of [...batidasB, ...batidasA]) {
      for (const chave of batida.hits) {
        const q = casar(esperado.quarentena, batida.rota, chave);
        if (q) { quarentenaUsada.add(q); continue; }
        const f = casar(esperado.foraDoEscopo, batida.rota, chave);
        if (f) { foraUsados.add(f); continue; }
        const ehEscopo = /\/(impound|release)(\/|\?|$)/.test(batida.rota);
        if (ehEscopo) dentro.push(`${batida.rota} → ${chave} (status ${batida.status})`);
        else foraNaoRegistrados.push(`${batida.rota} → ${chave} (status ${batida.status})`);
      }
    }
    assert.deepEqual(
      dentro, [],
      "VAZAMENTO DE DINHEIRO para quem não tem charging:read em rota de impound/release — o campo abaixo saiu com valor",
    );
    assert.deepEqual(
      foraNaoRegistrados, [],
      "ROTA FORA DO ESCOPO vazando chave de dinheiro: conserte, ou registre em foraDoEscopo com motivo",
    );

    // Registros vivos: quarentena/fora-do-escopo que não casou com nada nesta corrida é STALE → vermelho.
    const quarentenaStale = esperado.quarentena.filter((e) => !quarentenaUsada.has(e)).map((e) => `${e.rota} · ${e.chave}`);
    const foraStale = esperado.foraDoEscopo.filter((e) => !foraUsados.has(e)).map((e) => `${e.rota} · ${e.chave}`);
    assert.deepEqual(quarentenaStale, [], `QUARENTENA STALE (o achado não aconteceu mais — remover ou consertar): ${quarentenaStale.join(", ")}`);
    assert.deepEqual(foraStale, [], `REGISTRO FORA-DO-ESCOPO STALE: ${foraStale.join(", ")}`);

    assert.deepEqual(semResposta, [], `rotas sem resposta (timeout/erro de conexão): ${semResposta.join(", ")}`);
    t.diagnostic(
      `censo=${lista.length} rotas alcançáveis · pernaA=${batidasA.length} batidas · pernaB=${batidasB.length} batidas em ${papeisSemValor.length} papéis · ` +
      `pátio: ${comCorpo.length} com corpo 2xx, ${soAteARecusa.length} só até a recusa · ` +
      `quarentena=${quarentenaUsada.size}/${esperado.quarentena.length} · foraDoEscopo=${foraUsados.size}/${esperado.foraDoEscopo.length}`,
    );
  } finally {
    for (const s of servers) s.close();
  }
});
