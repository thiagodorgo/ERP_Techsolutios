import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { adaptPresentationsResponse, adaptRepairTerm, termMatches } from "../frontend/src/modules/patios/presentations/presentations.adapter.js";
import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M02-12a — emissão versionada de termos. TS-1 exige apenas release:process na rota;
// a chave de tela segue delegável no catálogo. O servidor deriva o conteúdo da emissão
// e a reimpressão usa a versão congelada.

const SCREEN_KEY = "screen:patios:termos:imprimir";
const DEFAULT_PARTY_ID = "00000000-0000-4000-8000-0000000000f1";

const DOCUMENT_TYPE_LABELS: Record<string, string> = {
  RELEASE_RECEIPT: "Termo de liberação",
  AUCTION_COMMITMENT_TERM: "Termo de compromisso do arrematante",
  REPAIR_PRESENTATION_TERM: "Termo de reapresentação após reparo",
  JUDICIAL_RELEASE_TERM: "Termo de liberação judicial",
};

test("T-12A-01: catálogo inclui a chave de impressão de termos, sem grant por papel (catalog-only)", () => {
  assert.ok(PERMISSION_CATALOG.includes(SCREEN_KEY), "chave ausente do catálogo");

  // ZERO papéis herdam a chave: delegated-only — nem super_admin/platform_admin/tenant_admin.
  for (const role of Object.keys(ROLE_PERMISSIONS)) {
    assert.ok(
      !(ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] as readonly string[]).includes(SCREEN_KEY),
      `${role} não deve herdar ${SCREEN_KEY}`,
    );
  }

  const fixturePath = "tests/fixtures/census-contracts/rbac/changes/b-leg-m14-09z-m02-12-terms-print-rbac.json";
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    operations: { kind: string; key?: string; role?: string; permission?: string; after?: string }[];
  };

  assert.equal(fixture.operations.length, 1);
  assert.deepEqual(fixture.operations[0], { kind: "catalog-only", key: SCREEN_KEY, after: "parties:update_address" });
});

test("T-12A-03: release:process permite emitir e imprimir sem a chave de tela", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, counts }) => {
    const processId = randomUUID();
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);

    const url = `/api/v1/impound-processes/${processId}/documents/RELEASE_RECEIPT/issue-and-print`;

    const resposta = await requestJson(baseUrl, url, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]),
      body: {},
    });
    assert.equal(resposta.status, 201, JSON.stringify(resposta.body));
    assert.ok(resposta.body.data.document.id);
    assert.ok(resposta.body.data.print.id);
    assert.equal(counts.versions(), 1);
    assert.equal(counts.prints(), 1);
    assert.equal(counts.logs(), 1);
  });
});

test("T-12A-04: papel com a chave de tela mas sem domínio não emite", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, counts }) => {
    const processId = randomUUID();
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);

    const url = `/api/v1/impound-processes/${processId}/documents/RELEASE_RECEIPT/issue-and-print`;

    const resposta = await requestJson(baseUrl, url, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", [SCREEN_KEY]),
      body: {},
    });
    assert.equal(resposta.status, 403);
    assert.equal(resposta.body.error.reason, "permission_required");
    assert.equal(counts.versions(), 0);
    assert.equal(counts.prints(), 0);
    assert.equal(counts.logs(), 0);
  });
});

test("T-12A-05: emissão deriva payload no servidor e ignora conteúdo do cliente (4 tipos)", async () => {
  await withEmissionController(async (ctx) => {
    const processId = randomUUID();
    const releasePartyId = randomUUID();
    ctx.registerProcess(processId);
    ctx.registerRelease(processId, {
      recipientName: "MARIA SOUZA",
      releasedAt: new Date("2026-11-29T10:00:00.000Z"),
      settledTotal: "120.50",
      recipientPartyId: releasePartyId,
    });
    ctx.registerSale(processId, { winnerRef: "ARREMATANTE-001", soldAmount: "5000.00", roundNumber: 3, saleNoteReference: "NF-2026-0123" });
    ctx.registerPresentation(processId, {
      dueAt: new Date("2026-12-10T10:00:00.000Z"),
      presentedAt: new Date("2026-12-12T14:30:00.000Z"),
    });
    ctx.registerJudicial(processId, {
      yardName: "Pátio Central",
      courtCaseNumber: "0001111-22.2026.8.26.0000",
      courtName: "3ª Vara Cível",
      officerName: "Oficial de Justiça",
      orderReference: "Ofício 123/2026",
      exitAt: new Date("2026-12-01T09:00:00.000Z"),
      debtOpenAmount: "120.50",
    });

    // Corpo hostil: documentId vazio + conteúdo/title/tenant_id do cliente devem ser IGNORADOS — a autoridade é o servidor.
    const hostileBody = { documentId: "", title: "TITULO INJETADO", payload: { recipientName: "INJETADO", tenant_id: "vazou" }, tenant_id: "vazou" };

    const cases = [
      { type: "RELEASE_RECEIPT", asserts(d: Record<string, any>, p: Record<string, any>) {
        assert.equal(d.payload.recipientName, "MARIA SOUZA");
        assert.equal(d.payload.settledTotal, "120.50");
        assert.equal(p.withPersonalData, true);
        assert.equal(p.partyId, releasePartyId);
      } },
      { type: "AUCTION_COMMITMENT_TERM", asserts(d: Record<string, any>, p: Record<string, any>) {
        assert.equal(d.payload.winnerRef, "ARREMATANTE-001");
        assert.equal(d.payload.soldAmount, "5000.00");
        assert.equal(p.withPersonalData, false);
        assert.equal(p.partyId, null);
      } },
      { type: "REPAIR_PRESENTATION_TERM", asserts(d: Record<string, any>, p: Record<string, any>) {
        assert.equal(d.payload.dueAt, "2026-12-10T10:00:00.000Z");
        assert.equal(p.withPersonalData, false);
        assert.equal(p.partyId, null);
      } },
      { type: "JUDICIAL_RELEASE_TERM", asserts(d: Record<string, any>, p: Record<string, any>) {
        assert.equal(d.payload.courtCaseNumber, "0001111-22.2026.8.26.0000");
        assert.equal(d.payload.exitAt, "2026-12-01T09:00:00.000Z");
        assert.equal(p.withPersonalData, false);
        assert.equal(p.partyId, null);
      } },
    ];

    for (const { type, asserts } of cases) {
      const result = await ctx.issueAndPrint(processId, type, hostileBody);
      assert.equal(result.status, 201, type);
      const document = result.data.document;
      const print = result.data.print;
      assert.equal(document.documentType, type);
      assert.equal(document.version, 1);
      assert.equal(document.title, DOCUMENT_TYPE_LABELS[type]);
      assert.notEqual(document.title, "TITULO INJETADO");
      // payload do cliente foi IGNORADO: o marcador injetado nunca vira chave do retrato derivado no servidor.
      assert.notEqual(document.payload.recipientName, "INJETADO", "payload do cliente deve ser ignorado");
      assert.equal(document.payload.tenant_id, undefined, "payload do cliente deve ser ignorado");
      assert.equal(print.documentType, type);
      assert.equal(print.documentTypeLabel, DOCUMENT_TYPE_LABELS[type]);
      asserts(document, print);
    }
  });
});

test("T-12A-06: reimpressão lê a versão congelada e não deriva do estado vivo", async () => {
  await withEmissionController(async (ctx) => {
    const processId = randomUUID();
    ctx.registerProcess(processId);
    ctx.registerRelease(processId, {
      recipientName: "MARIA SOUZA",
      releasedAt: new Date("2026-11-29T10:00:00.000Z"),
      settledTotal: "120.50",
      recipientPartyId: randomUUID(),
    });

    const primeira = await ctx.issueAndPrint(processId, "RELEASE_RECEIPT", {});
    assert.equal(primeira.status, 201);
    const documentId = primeira.data.document.documentId as string;
    assert.equal(primeira.data.document.version, 1);
    assert.equal(primeira.data.document.payload.recipientName, "MARIA SOUZA");
    assert.equal(ctx.counts.versions(), 1);
    assert.equal(ctx.counts.prints(), 1);

    // O estado vivo muda; a reimpressão NÃO pode recomputar — lê a versão congelada.
    ctx.registerRelease(processId, {
      recipientName: "OUTRA PESSOA",
      releasedAt: new Date("2026-12-01T09:00:00.000Z"),
      settledTotal: "999.99",
      recipientPartyId: DEFAULT_PARTY_ID,
    });

    const reimpressao = await ctx.issueAndPrint(processId, "RELEASE_RECEIPT", { documentId });
    assert.equal(reimpressao.status, 201);
    assert.equal(reimpressao.data.document.documentId, documentId);
    assert.equal(reimpressao.data.document.version, 1);
    assert.equal(reimpressao.data.document.payload.recipientName, "MARIA SOUZA");
    assert.equal(reimpressao.data.document.payload.settledTotal, "120.50");
    assert.equal(ctx.counts.versions(), 1);
    assert.equal(ctx.counts.prints(), 2);
  });
});

test("T-012 servidor: reimprime a versão solicitada depois de uma correção", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, counts, loggedPartyIds }) => {
    const processId = randomUUID();
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]);
    const documents = `/api/v1/impound-processes/${processId}/documents`;
    const post = (path: string, body: Record<string, unknown>) =>
      requestJson(baseUrl, path, { method: "POST", headers, body });
    const printPath = `${documents}/RELEASE_RECEIPT/issue-and-print`;
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);

    const first = await post(printPath, {});
    assert.equal(first.status, 201);
    const original = first.body.data.document;
    const { documentId } = original;
    const correctedParty = randomUUID();
    assert.equal(first.body.data.print.partyId, DEFAULT_PARTY_ID);
    assert.equal(original.payload.recipientPartyId, undefined);
    registerRelease(seed.tenantA.id, processId, {
      recipientName: "DESTINATÁRIO CORRIGIDO",
      releasedAt: new Date("2026-11-29T10:00:00.000Z"),
      settledTotal: "120.50",
      recipientPartyId: correctedParty,
    });
    const correction = await post(`${documents}/${documentId}/versions`, { reason: "Correção do destinatário" });
    assert.equal(correction.status, 201);
    assert.equal(correction.body.data.version, 2);

    const historical = await post(printPath, { documentId, version: 1 });
    assert.equal(historical.status, 201);
    assert.deepEqual(historical.body.data.document, original);
    assert.equal(historical.body.data.print.partyId, DEFAULT_PARTY_ID);
    assert.deepEqual(loggedPartyIds(), [DEFAULT_PARTY_ID, DEFAULT_PARTY_ID]);

    const latest = await post(printPath, { documentId });
    assert.equal(latest.status, 201);
    assert.equal(latest.body.data.document.version, 2);
    assert.equal(latest.body.data.print.partyId, correctedParty);
    assert.deepEqual(loggedPartyIds(), [DEFAULT_PARTY_ID, DEFAULT_PARTY_ID, correctedParty]);
    assert.equal(latest.body.data.document.payload.recipientName, "DESTINATÁRIO CORRIGIDO");

    const effects = () => [counts.versions(), counts.prints(), counts.logs()];
    assert.deepEqual(effects(), [2, 3, 3]);
    for (const body of [{ version: 1 }, { documentId, version: 0 }, { documentId, version: "1" }, { documentId, version: null }]) {
      assert.equal((await post(printPath, body)).status, 400);
      assert.deepEqual(effects(), [2, 3, 3]);
    }
    const missing = await post(printPath, { documentId, version: 3 });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.reason, "document_not_found");
    assert.deepEqual(effects(), [2, 3, 3]);
  });
});

test("G1 vínculo histórico: reimprime recibo antigo com a pessoa da liberação concluída original", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, storeLegacyReceipt, loggedPartyIds }) => {
    const processId = randomUUID();
    const oldPartyId = randomUUID();
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]);
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId, {
      recipientName: "DESTINATÁRIO ANTIGO",
      releasedAt: new Date("2026-11-28T10:00:00.000Z"),
      settledTotal: "120.50",
      recipientPartyId: oldPartyId,
    });
    const legacy = await storeLegacyReceipt(processId);
    registerRelease(seed.tenantA.id, processId);
    const response = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/documents/RELEASE_RECEIPT/issue-and-print`, {
      method: "POST", headers, body: { documentId: legacy.documentId, version: 1 },
    });
    assert.equal(response.status, 201);
    assert.equal(response.body.data.document.payload.recipientName, "DESTINATÁRIO ANTIGO");
    assert.equal(response.body.data.print.partyId, oldPartyId);
    assert.deepEqual(loggedPartyIds(), [oldPartyId]);
  });
});

test("G1 legado: recibo sem vínculo congelado não atribui a impressão ao destinatário atual", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, storeLegacyReceipt, counts }) => {
    const processId = randomUUID();
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process", "impound:read"]);
    const path = `/api/v1/impound-processes/${processId}/documents`;
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);
    const legacy = await storeLegacyReceipt(processId);
    const assertReprintRejected = async () => {
      const response = await requestJson(baseUrl, `${path}/RELEASE_RECEIPT/issue-and-print`, {
        method: "POST", headers, body: { documentId: legacy.documentId, version: 1 },
      });
      assert.equal(response.status, 409);
      assert.equal(response.body.error.reason, "receipt_recipient_snapshot_unavailable");
      assert.deepEqual([counts.versions(), counts.prints(), counts.logs()], [1, 0, 0]);
    };
    await assertReprintRejected();
    const historicalRelease = {
      recipientName: "DESTINATÁRIO ANTIGO",
      releasedAt: new Date("2026-11-28T10:00:00.000Z"),
      settledTotal: "120.50",
    };
    registerRelease(seed.tenantA.id, processId, { ...historicalRelease, settledTotal: "999.99", recipientPartyId: randomUUID() });
    await assertReprintRejected();
    registerRelease(seed.tenantA.id, processId, { ...historicalRelease, recipientPartyId: randomUUID() });
    await assertReprintRejected();

    const detail = await requestJson(baseUrl, `${path}/${legacy.documentId}/versions/1`, { headers });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.payload.recipientName, "DESTINATÁRIO ANTIGO");
  });
});

test("TV-012: histórico pagina versões sem entregar o conteúdo do termo", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, counts }) => {
    const processId = randomUUID();
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process", "impound:read"]);
    const path = `/api/v1/impound-processes/${processId}/documents`;
    const post = (url: string, body: Record<string, unknown>) =>
      requestJson(baseUrl, url, { method: "POST", headers, body });
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);

    const issued = await post(`${path}/RELEASE_RECEIPT/issue-and-print`, {});
    assert.equal(issued.status, 201);
    const history = `${path}/${issued.body.data.document.documentId}/versions`;
    const correct = async () => assert.equal((await post(history, { reason: "Correção para MARIA SOUZA" })).status, 201);
    await correct();
    await correct();

    const readPage = async (query: string, version: number, nextBeforeVersion: number | null) => {
      const result = await requestJson(baseUrl, `${history}?${query}`, { headers });
      assert.equal(result.status, 200);
      assert.deepEqual(result.body.versions.map((item: { version: number }) => item.version), [version]);
      assert.equal(result.body.nextBeforeVersion, nextBeforeVersion);
      assert.deepEqual(Object.keys(result.body.versions[0]).sort(), ["documentId", "documentType", "documentTypeLabel", "issuedAt", "title", "version"]);
    };
    await readPage("limit=1", 3, 3);
    await correct();
    await readPage("limit=1&before_version=3", 2, 2);
    await readPage("limit=1&before_version=2", 1, null);
    assert.equal((await requestJson(baseUrl, `${history}?limit=0`, { headers })).status, 400);
    assert.equal((await requestJson(baseUrl, `${history}?before_version=1.5`, { headers })).status, 400);

    const unpaged = await requestJson(baseUrl, history, { headers });
    assert.equal(unpaged.status, 200);
    assert.deepEqual(unpaged.body.versions.map((item: { version: number }) => item.version), [4, 3, 2, 1]);
    assert.equal(unpaged.body.nextBeforeVersion, undefined);
    assert.ok(!JSON.stringify(unpaged.body).includes("MARIA SOUZA"));
    assert.ok(!JSON.stringify(unpaged.body).includes(DEFAULT_PARTY_ID));
    const collection = await requestJson(baseUrl, path, { headers });
    assert.equal(collection.status, 200);
    assert.ok(!JSON.stringify(collection.body).includes("MARIA SOUZA"));
    const original = await requestJson(baseUrl, history + "/1", { headers });
    assert.equal(original.status, 200);
    assert.equal(original.body.data.payload.recipientName, "MARIA SOUZA");
    assert.equal(counts.prints(), 1);
  });
});

test("B-LEG-M02-11: termo de reapresentação com presentation_id só emite para a reapresentação escolhida pelo servidor", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerPresentation, counts }) => {
    const processId = randomUUID();
    const atual = randomUUID();
    const deOutraOrganizacao = randomUUID();
    const dueAt = new Date("2026-12-10T10:00:00.000Z");
    registerProcess(seed.tenantA.id, processId);
    registerProcess(seed.tenantB.id, processId);
    registerPresentation(seed.tenantA.id, processId, { id: atual, version: 1, dueAt });
    registerPresentation(seed.tenantB.id, processId, { id: deOutraOrganizacao, version: 1, dueAt });

    const emitir = (body: Record<string, unknown>, alvo = processId) =>
      requestJson(baseUrl, `/api/v1/impound-processes/${alvo}/documents/REPAIR_PRESENTATION_TERM/issue-and-print`, {
        method: "POST",
        headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]),
        body,
      });
    const nadaGravado = () => assert.deepEqual([counts.versions(), counts.prints()], [0, 0]);

    for (const presentation_id of [randomUUID(), deOutraOrganizacao]) {
      const recusa = await emitir({ presentation_id });
      assert.equal(recusa.status, 409, JSON.stringify(recusa.body));
      assert.equal(recusa.body.error.reason, "presentation_changed");
      nadaGravado();
    }
    for (const presentation_id of ["abc", "", 7, null]) {
      const invalida = await emitir({ presentation_id });
      assert.equal(invalida.status, 400, `${String(presentation_id)}: ${JSON.stringify(invalida.body)}`);
      nadaGravado();
    }
    assert.equal((await emitir({ presentation_id: atual }, randomUUID())).status, 404);
    nadaGravado();

    const emitido = await emitir({ presentation_id: atual });
    assert.equal(emitido.status, 201, JSON.stringify(emitido.body));
    assert.equal(emitido.body.data.document.payload.dueAt, dueAt.toISOString());
    const documentId = emitido.body.data.document.documentId;

    const reimpressaoRecusada = await emitir({ presentation_id: randomUUID(), documentId });
    assert.equal(reimpressaoRecusada.status, 409, JSON.stringify(reimpressaoRecusada.body));
    assert.deepEqual([counts.versions(), counts.prints()], [1, 1]);
    const reimpresso = await emitir({ presentation_id: atual, documentId });
    assert.equal(reimpresso.status, 201, JSON.stringify(reimpresso.body));
    assert.deepEqual([counts.versions(), counts.prints()], [1, 2]);
  });
});

test("G3: reabrir e imprimir o termo de reapresentação reutiliza o documento da coleção", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerPresentation, counts }) => {
    const processId = randomUUID();
    const presentation = { id: randomUUID(), version: 3, presentedAt: null };
    const dueAt = new Date("2026-12-10T10:00:00.000Z");
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process", "impound:read"]);
    const path = `/api/v1/impound-processes/${processId}/documents`;
    const emit = (documentId?: string) => requestJson(baseUrl, `${path}/REPAIR_PRESENTATION_TERM/issue-and-print`, {
      method: "POST",
      headers,
      body: { presentation_id: presentation.id, ...(documentId ? { documentId } : {}) },
    });
    registerProcess(seed.tenantA.id, processId);
    registerPresentation(seed.tenantA.id, processId, { id: presentation.id, version: presentation.version, dueAt });

    const first = await emit();
    assert.equal(first.status, 201);
    const collection = await requestJson(baseUrl, path, { headers });
    assert.equal(collection.status, 200);
    const [item] = adaptPresentationsResponse({
      total: 1,
      items: [{ ...presentation, processId, dueAt: dueAt.toISOString(), state: "OPEN" }],
    }).items;
    assert.ok(item);
    const selected = (collection.body.items as unknown[]).map(adaptRepairTerm)
      .find((term) => term !== null && termMatches(term, item));

    const reprint = await emit(selected?.documentId);
    assert.equal(reprint.status, 201);
    assert.deepEqual([counts.versions(), counts.prints()], [1, 2]);
    assert.equal(reprint.body.data.document.documentId, first.body.data.document.documentId);
    assert.deepEqual(collection.body.items[0].payload, {
      dueAt: dueAt.toISOString(), sourceAct: { kind: "REPAIR_PRESENTATION", id: presentation.id, version: presentation.version },
    });
  });
});

test("B-LEG-M05-08a T-A09: reimprime o termo de obrigação anterior com os campos congelados e registra a impressão", async () => {
  await withEmissionController(async (ctx) => {
    const processId = randomUUID();
    const anterior = randomUUID();
    const atual = randomUUID();
    const dueAt = new Date("2026-12-10T10:00:00.000Z");
    const emitir = (body: Record<string, unknown>) => ctx.issueAndPrint(processId, "REPAIR_PRESENTATION_TERM", body);
    const recusada = (body: Record<string, unknown>) =>
      assert.rejects(emitir(body), (error: any) => error.statusCode === 409 && error.reason === "presentation_changed");
    ctx.registerProcess(processId);

    ctx.registerPresentation(processId, { id: anterior, version: 1, dueAt });
    const primeira = await emitir({ presentation_id: anterior });
    const termoAnterior = primeira.data.document;
    assert.equal(termoAnterior.payload.dueAt, dueAt.toISOString());
    assert.equal(termoAnterior.payload.presentedAt, null);

    const presentedAt = new Date("2026-12-09T10:00:00.000Z");
    ctx.registerPresentation(processId, { id: anterior, version: 1, dueAt, presentedAt });
    ctx.registerPresentation(processId, { id: atual, version: 1, dueAt, presentedAt });
    await recusada({ presentation_id: atual, documentId: termoAnterior.documentId });
    await recusada({ presentation_id: anterior });
    assert.deepEqual([ctx.counts.versions(), ctx.counts.prints()], [1, 1]);

    const reimpressao = await emitir({ presentation_id: anterior, documentId: termoAnterior.documentId });
    assert.equal(reimpressao.status, 201);
    assert.deepEqual(reimpressao.data.document, termoAnterior);
    assert.notEqual(reimpressao.data.print.id, primeira.data.print.id);
    assert.equal(reimpressao.data.print.processId, processId);
    assert.equal(reimpressao.data.print.documentType, "REPAIR_PRESENTATION_TERM");
    assert.equal(reimpressao.data.print.withPersonalData, false);
    assert.deepEqual([ctx.counts.versions(), ctx.counts.prints(), ctx.counts.logs()], [1, 2, 0]);

    const termoAtual = (await emitir({ presentation_id: atual })).data.document;
    assert.deepEqual(termoAtual.payload.sourceAct, { kind: "REPAIR_PRESENTATION", id: atual, version: 1 });
    assert.equal((await emitir({ presentation_id: atual, documentId: termoAtual.documentId })).status, 201);
    assert.deepEqual([ctx.counts.versions(), ctx.counts.prints()], [2, 4]);

    // Prazo corrigido: a obrigação é a mesma, mas o termo guardado é o do prazo antigo.
    ctx.registerPresentation(processId, { id: atual, version: 2, dueAt: new Date("2026-12-20T10:00:00.000Z") });
    const anteriorAoPrazoCorrigido = await emitir({ presentation_id: atual, documentId: termoAtual.documentId });
    assert.deepEqual(anteriorAoPrazoCorrigido.data.document, termoAtual);
    assert.deepEqual([ctx.counts.versions(), ctx.counts.prints()], [2, 5]);
  });
});

// ── Harness em memória ─────────────────────────────────────────────────────────────────────────────────

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly adminB: User;
};

type EmissionApiContext = {
  readonly baseUrl: string;
  readonly loggedPartyIds: () => string[];
  readonly storeLegacyReceipt: (processId: string) => Promise<{ documentId: string }>;
  readonly seed: SeedData;
  readonly registerProcess: (tenantId: string, processId: string) => void;
  readonly registerRelease: (tenantId: string, processId: string, subject?: ReleaseSubject) => void;
  readonly registerSale: (tenantId: string, processId: string, subject: SaleSubject) => void;
  readonly registerPresentation: (tenantId: string, processId: string, subject: PresentationSubject) => void;
  readonly registerJudicial: (tenantId: string, processId: string, subject: JudicialSubject) => void;
  readonly counts: { versions: () => number; prints: () => number; logs: () => number };
};

type ReleaseSubject = { recipientName: string; releasedAt: Date; settledTotal: string; recipientPartyId?: string };
type SaleSubject = { winnerRef: string; soldAmount: string; roundNumber: number; saleNoteReference?: string };
type PresentationSubject = import("../src/modules/impound/impound.document.types.js").RepairPresentationDocumentSubject;
type JudicialSubject = {
  yardName?: string;
  courtCaseNumber: string;
  courtName: string;
  officerName: string;
  orderReference: string;
  exitAt: Date;
  debtOpenAmount: string;
};

async function withEmissionApi(callback: (context: EmissionApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;

  const [
    { createApp },
    { getMemoryImpoundDocumentRepositoryForTests, resetImpoundDocumentRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/impound/impound.document.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetImpoundDocumentRuntimeForTests();
  const repository = getMemoryImpoundDocumentRepositoryForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const yardId = randomUUID();
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: seed.tenantA.id,
    userId: seed.adminA.id,
    actorUserId: seed.adminA.id,
    scopes: [{ scopeType: "YARD", resourceId: yardId }],
  });
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({
      baseUrl,
      loggedPartyIds: () => repository.dataAccessLogEntriesForTests().map((entry) => entry.partyId),
      storeLegacyReceipt: (processId) => repository.createDocument({
        tenantId: seed.tenantA.id,
        processId,
        documentType: "RELEASE_RECEIPT",
        title: "Termo de liberação",
        payload: { recipientName: "DESTINATÁRIO ANTIGO", releasedAt: "2026-11-28T10:00:00.000Z", settledTotal: "120.50" },
        issuedBy: seed.adminA.id,
      }),
      seed,
      registerProcess: (tenantId, processId) => repository.registerProcessForTests(tenantId, processId, { yardId }),
      registerRelease: (tenantId, processId, subject) =>
        repository.registerCompletedReleaseForTests(tenantId, processId, subject ?? {
          recipientName: "MARIA SOUZA",
          releasedAt: new Date("2026-11-29T10:00:00.000Z"),
          settledTotal: "120.50",
          recipientPartyId: DEFAULT_PARTY_ID,
        }),
      registerSale: (tenantId, processId, subject) => repository.registerEffectiveSaleForTests(tenantId, processId, subject),
      registerPresentation: (tenantId, processId, subject) => repository.registerRepairPresentationForTests(tenantId, processId, subject),
      registerJudicial: (tenantId, processId, subject) => repository.registerJudicialReleaseForTests(tenantId, processId, subject),
      counts: {
        versions: () => repository.countDocumentVersionsForTests(),
        prints: () => repository.countPrintsForTests(),
        logs: () => repository.countDataAccessLogsForTests(),
      },
    });
  } finally {
    await closeServer(server);
    resetImpoundDocumentRuntimeForTests();
  }
}

type EmissionControllerContext = {
  readonly issueAndPrint: (processId: string, documentType: string, body: Record<string, unknown>) => Promise<{
    status: number;
    data: { document: Record<string, any>; print: Record<string, any> };
  }>;
  readonly registerProcess: (processId: string) => void;
  readonly registerRelease: (processId: string, subject?: ReleaseSubject) => void;
  readonly registerSale: (processId: string, subject: SaleSubject) => void;
  readonly registerPresentation: (processId: string, subject: PresentationSubject) => void;
  readonly registerJudicial: (processId: string, subject: JudicialSubject) => void;
  readonly counts: { versions: () => number; prints: () => number; logs: () => number };
};

// Harness no nível do CONTROLLER (sem os middlewares RBAC da rota): a chave de tela é delegated-only, então
// nenhum papel passa pelos gates HTTP em memória. Aqui o ator já é quem chegou ao serviço com release:process;
// o que se prova é a allowlist de seletores do controller (ignora título/payload/tenant_id do corpo) e o
// payload server-derived + reimpressão congelada do SERVICE.
async function withEmissionController(callback: (context: EmissionControllerContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;

  const [
    { ImpoundDocumentController },
    { createMemoryImpoundDocumentService, getMemoryImpoundDocumentRepositoryForTests, resetImpoundDocumentRuntimeForTests },
  ] = await Promise.all([
    import("../src/modules/impound/impound.document.controller.js"),
    import("../src/modules/impound/impound.document.service.js"),
  ]);

  resetImpoundDocumentRuntimeForTests();
  const repository = getMemoryImpoundDocumentRepositoryForTests();
  const service = createMemoryImpoundDocumentService();
  const controller = new ImpoundDocumentController(async () => service);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId,
    scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });

  try {
    await callback({
      issueAndPrint: async (processId, documentType, body) => {
        const request = {
          params: { processId, documentType },
          body,
          // O ator é a Liberação com a tela de impressão concedida à pessoa: libera, vê o débito e quita. O valor do arremate
          // pede ver o débito, quitar e conduzir o processo (canReadNonDebtMoney); quem só vê débito recebe vazio: tests/b-operador-ve-debitos.test.ts.
          // AJUSTE-PEQUENO B-LEG-M06-06: a emissão do compromisso agora exige parties:read_personal + reports:money:read
          // (D-DONO-2712-TERMOS-LEILAO/E-03); a fixture do ator inclui as duas chaves para conservar os casos dos demais tipos.
          tenantContext: { tenantId, userId, roles: [], permissions: ["screen:patios:termos:imprimir", "release:process", "charging:read", "charging:settle", "parties:read_personal", "reports:money:read", "impound:read", "impound:transition"] },
        } as unknown as import("express").Request;
        const result = await controller.issueAndPrintDocument(request);
        return result as { status: number; data: { document: Record<string, any>; print: Record<string, any> } };
      },
      registerProcess: (processId) => repository.registerProcessForTests(tenantId, processId),
      registerRelease: (processId, subject) =>
        repository.registerCompletedReleaseForTests(tenantId, processId, subject ?? {
          recipientName: "MARIA SOUZA",
          releasedAt: new Date("2026-11-29T10:00:00.000Z"),
          settledTotal: "120.50",
          recipientPartyId: DEFAULT_PARTY_ID,
        }),
      registerSale: (processId, subject) => repository.registerEffectiveSaleForTests(tenantId, processId, subject),
      registerPresentation: (processId, subject) => repository.registerRepairPresentationForTests(tenantId, processId, subject),
      registerJudicial: (processId, subject) => repository.registerJudicialReleaseForTests(tenantId, processId, subject),
      counts: {
        versions: () => repository.countDocumentVersionsForTests(),
        prints: () => repository.countPrintsForTests(),
        logs: () => repository.countDataAccessLogsForTests(),
      },
    });
  } finally {
    resetImpoundDocumentRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Emission A" });
  const tenantB = service.createTenant({ name: "Tenant Emission B" });
  const adminA = service.createUser({ tenantId: tenantA.id, name: "Admin A", email: "emission-admin-a@example.com", roles: ["tenant_admin"] });
  const adminB = service.createUser({ tenantId: tenantB.id, name: "Admin B", email: "emission-admin-b@example.com", roles: ["tenant_admin"] });

  return { tenantA, tenantB, adminA, adminB };
}

function authHeaders(tenant: Tenant, user: User, role = "tenant_admin", permissions?: readonly string[]): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
    ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
test("J1-TERMO-PRAZO-CORRIGIDO", async () => {
  await withEmissionController(async (ctx) => {
    const processId = randomUUID();
    const id = randomUUID();
    const dueAt = new Date("2026-12-10T10:00:00.000Z");
    const after = new Date("2026-12-20T10:00:00.000Z");
    const print = (body: Record<string, unknown>) => ctx.issueAndPrint(processId, "REPAIR_PRESENTATION_TERM", body);
    const vehicle = { plate: "ABC1D23", brand: "Marca original", model: "Modelo original", color: null };
    const issuer = { displayName: "Filial original", cnpj: null, phone: null,
      address: { street: null, number: null, district: null, city: "Cidade original", state: "SP", postalCode: null } };
    const printSnapshot = { vehicle, issuer, originLabel: "importado do sistema antigo" };
    ctx.registerProcess(processId);
    ctx.registerPresentation(processId, { id, version: 1, dueAt, printSnapshot });
    const first = await print({ presentation_id: id });
    assert.deepEqual(first.data.document.payload.printSnapshot, printSnapshot);
    const documentId = first.data.document.documentId;
    const same = await print({ presentation_id: id, documentId });
    assert.equal(same.data.document.payload.dueAt, dueAt.toISOString());
    ctx.registerPresentation(processId, { id, version: 2, dueAt: after, printSnapshot: {
      ...printSnapshot, vehicle: { ...vehicle, color: "Verde" }, issuer: null,
    } });
    try {
      const repeated = await print({ presentation_id: id, documentId });
      assert.deepEqual(repeated.data.document.payload, first.data.document.payload);
      const updated = await print({ presentation_id: id });
      assert.notEqual(updated.data.document.documentId, documentId);
      assert.equal(updated.data.document.payload.dueAt, after.toISOString());
      assert.deepEqual(updated.data.document.payload.printSnapshot, {
        ...printSnapshot, vehicle: { ...vehicle, color: "Verde" }, issuer: null,
      });
    } catch (error) {
      const { statusCode, reason } = error as { statusCode?: number; reason?: string };
      console.log("TERMO", JSON.stringify({ statusCode, reason, prazoPersistido: first.data.document.payload.dueAt, prazoCorrigido: after, prints: ctx.counts.prints() }));
      throw error;
    }
  });
});


test("J1-TERMO-RETRATO: a emissão usa o veículo da versão e o cabeçalho da filial", async () => {
  const { PrismaImpoundDocumentRepository } = await import("../src/modules/impound/impound.document-prisma.repository.js");
  const date = new Date("2026-12-20T10:00:00Z");
  const reads: unknown[] = [];
  const client = {
    impoundPresentation: { findFirst: async () => ({
      id: "obrigacao", version: 2, due_at: date, presented_at: null, origin: "LEGACY_IMPORT",
      process: { yard_id: "patio", vehicle_plate: "VEL1A23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Preto" },
    }) },
    impoundPresentationVersion: { findFirst: async ({ where }: { where: unknown }) => {
      reads.push(where);
      return { snapshot: { vehiclePlate: "NOV1B23", vehicleColor: null } };
    } },
    yard: { findFirst: async () => ({ branch_id: "filial" }) },
    branch: { findFirst: async () => ({
      name: "Filial", trade_name: "  Nome da filial  ", cnpj: null, phone: null, postal_code: null,
      letterhead_geometry: null, street: null, number: null, district: null, city: "Cidade", state: "SP",
    }) },
  } as unknown as import("@prisma/client").Prisma.TransactionClient;
  const repo = new PrismaImpoundDocumentRepository(client);
  const subject = await repo.findRepairPresentationSubject("org", "processo");
  assert.deepEqual(subject?.printSnapshot, {
    vehicle: { plate: "NOV1B23", brand: "Marca", model: "Modelo", color: null },
    issuer: { displayName: "Nome da filial", cnpj: null, phone: null,
      address: { postalCode: null, street: null, number: null, district: null, city: "Cidade", state: "SP" } },
    originLabel: "importado do sistema antigo",
  });
  assert.equal((await repo.findRepairPresentationSubject("org", "processo", "obrigacao"))?.printSnapshot, undefined);
  assert.deepEqual(reads, [{ tenant_id: "org", process_id: "processo", presentation_id: "obrigacao", version: 2 }]);
});
