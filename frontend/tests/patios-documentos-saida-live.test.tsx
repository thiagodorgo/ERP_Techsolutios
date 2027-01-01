import { fixtureMenuResponse } from "./helpers/fixture-menu";
// B-LEG-M08-06b — T-F3 a T-F8: a casca de impressão e o painel "Documentos de saída" do dossiê, montados de verdade
// (React + mini-DOM) com a borda de rede (fetch) como único dublê, na receita de `leg-imp-release.test.tsx`. Prende: a
// impressão só sai depois do POST 201 (409/422/rede não imprimem); o botão espera a carga e o logo; os estados §7 da
// folha e do painel, com "tentar de novo"; a lista no padrão D-PADRAO-BLOCOS-CLICAVEIS (uma linha, sem botão, um detalhe
// aberto por vez, teclado); tokens e texto de negócio; e quem emite (`release:process`), com o painel na seção de
// liberação do dossiê, depois do painel de Liberação. Todos os dados são fictícios (repositório público).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { toImpoundDocumentDto, toImpoundDocumentListDto } from "../../src/modules/impound/impound.document.dto";
import type { ImpoundDocumentType, ImpoundProcessDocument } from "../../src/modules/impound/impound.document.types";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

let objectUrlSeq = 0;
const urlStatics = URL as unknown as { createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void };
urlStatics.createObjectURL = () => {
  objectUrlSeq += 1;
  return `blob:logo-${objectUrlSeq}`;
};
urlStatics.revokeObjectURL = () => undefined;

// Decodificação do logo sob controle do teste (sem relógio): com o portão fechado, `decode()` espera.
type Gate = { promise: Promise<void>; open: () => void };
let decodeGate: Gate | null = null;
function holdDecode(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  decodeGate = { promise, open };
  return decodeGate;
}
class ControlledImage {
  src = "";
  decode(): Promise<void> {
    return decodeGate ? decodeGate.promise : Promise.resolve();
  }
}
(globalThis as unknown as { Image: unknown }).Image = ControlledImage;

// Linha do tempo: cada chamada de rede e cada `window.print()`, na ordem em que aconteceram.
let timeline: string[] = [];
/** O que estava na folha no instante de cada `window.print()`. */
let printedSheets: string[] = [];
(dom.win as unknown as { print: () => void }).print = () => {
  timeline.push("PRINT");
  printedSheets.push(elements(dom.doc.body, (el) => el.getAttribute("data-exit-folha") !== null).map((el) => text(el)).join("|"));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { ExitDocumentPrint } = await import("../src/modules/patios/processes/components/documents/ExitDocumentPrint");
const { ExitDocumentsPanel } = await import("../src/modules/patios/processes/components/ExitDocumentsPanel");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

const settle = async () => {
  for (let step = 0; step < 10; step += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const FIX = JSON.parse(readFileSync(new URL("./fixtures/impressos/exit-documents.json", import.meta.url), "utf8")) as {
  casos: { exemplo: { payload: Record<string, unknown> } };
};

// ================================================ Arnês ================================================

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const byAria = (root: MiniDomNode, label: string) => all(root, (el) => el.getAttribute("aria-label") === label)[0];
const buttonByText = (root: MiniDomNode, label: string) => all(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const isDisabled = (el: MiniDomElement) => Boolean(propsOf(el).disabled);
const sheets = (root: MiniDomNode) => all(root, (el) => el.getAttribute("data-exit-folha") !== null);

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node);
  });
  return {
    container,
    rerender: async (node: React.ReactElement) => {
      await act(async () => root.render(node));
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `elemento para clicar não encontrado: ${what}`);
  const onClick = propsOf(el).onClick as ((event: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em ${what}`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

async function key(el: MiniDomElement, name: string) {
  const onKeyDown = propsOf(el).onKeyDown as ((event: unknown) => void) | undefined;
  assert.equal(typeof onKeyDown, "function", "a linha responde ao teclado");
  await act(async () => {
    onKeyDown!({ key: name, preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

// Rede: só o dublê de fetch. Cada rota responde pelo que o caso configurou.
const PID = "550e8400-e29b-41d4-a716-446655440000";
const BRANCH = "770e8400-e29b-41d4-a716-446655440000";
const BASE = `/impound-processes/${PID}/exit-documents`;
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

type Reply = number | "network";
type Server = {
  /** O que o perfil vê de valores; ausente = nada. */
  money?: Parameters<typeof toImpoundDocumentDto>[1];
  document: Reply[];
  print: Reply[];
  list: Reply[];
  listItems?: unknown[];
  snapshotPrintIds?: string[];
  standalonePrints?: Record<string, unknown>[];
  logo?: number;
  payload?: Record<string, unknown>;
  /** Retratos persistidos, serializados pelo DTO de produção ao listar. */
  issued?: ImpoundProcessDocument[];
  /** Respostas do `POST …/issue-and-print`; "network-saved" guarda e perde a resposta. */
  issue?: (Reply | "network-saved")[];
  /** Linha que o servidor devolve ao reimprimir, quando a linhagem ganhou versão depois da leitura da tela. */
  reprint?: ImpoundProcessDocument;
  invalidIssue?: boolean;
  issueStatus?: number;
  transportRejection?: "transporter_not_authorized" | "transporter_choice_required";
};
let networkGate: Promise<void> | null = null;
function holdNetwork(): () => void {
  let open!: () => void;
  networkGate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    networkGate = null;
    open();
  };
}

function payloadFor(slug: string, server: Server) {
  const data = JSON.parse(JSON.stringify(server.payload ?? FIX.casos.exemplo.payload)) as Record<string, unknown>;
  data.documentType = { "transport-authorization": "TRANSPORT_AUTHORIZATION", "driver-term": "DRIVER_TERM", "repair-shop-term": "REPAIR_SHOP_TERM" }[slug];
  return data;
}

function record(slug: string, id = "print-novo") {
  const documentType = { "transport-authorization": "TRANSPORT_AUTHORIZATION", "driver-term": "DRIVER_TERM", "repair-shop-term": "REPAIR_SHOP_TERM" }[slug];
  return { id, processId: PID, documentType, documentTypeLabel: "Autorização de transporte", withPersonalData: false, printedBy: "user-1", printedAt: "2026-12-12T15:00:00.000Z" };
}

/** A próxima resposta da fila; a última se repete. */
const next = (queue: Reply[]) => (queue.length > 1 ? queue.shift()! : queue[0]);

const DOCUMENTS = `/impound-processes/${PID}/documents`;
let issueBodies: unknown[] = [];
let transportRejections: string[] = [];
let issueSeq = 0;

/** Um termo guardado: o retrato traz a placa do dia em que foi emitido. */
function issuedDocument(documentType: ImpoundDocumentType, documentId: string, plate: string, issuedAt: string) {
  const documentFields = JSON.parse(JSON.stringify(FIX.casos.exemplo.payload)) as Record<string, any>;
  documentFields.documentType = documentType;
  documentFields.process.vehiclePlate = plate;
  return {
    id: `linha-${documentId}`, tenantId: "ten-org-saida", documentId, processId: PID, documentType,
    title: documentType, version: 1, issuedAt: new Date(issuedAt), issuedBy: "user-1", reason: undefined,
    payload: { schemaVersion: 1, documentFields },
  };
}

function installFetch(server: Server) {
  timeline = [];
  printedSheets = [];
  issueBodies = [];
  transportRejections = [];
  networkGate = null;
  const standaloneSnapshot = payloadFor("transport-authorization", server);
  let standaloneSeq = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    const { pathname: path, search } = new URL(`http://x${raw}`);
    timeline.push(`${method} ${path}${path.endsWith("/logo") || new URLSearchParams(search).has("print_id") ? search : ""}`);
    if (networkGate) await networkGate;
    if (method === "GET" && /^\/branches\/[^/]+\/logo$/.test(path)) {
      if ((server.logo ?? 200) !== 200) return apiError(server.logo!, "logo_error");
      if (search) return new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', { headers: { "content-type": "image/svg+xml" } });
      return new Response(PNG_BYTES.slice() as BodyInit, { status: 200, headers: { "content-type": "image/png" } });
    }
    if (method === "GET" && path === `${BASE}/prints`) {
      const reply = next(server.list);
      if (reply === "network") throw new TypeError("rede caiu");
      return reply === 200 ? json(200, { data: server.listItems ?? [], meta: { nextBefore: null, snapshotPrintIds: server.snapshotPrintIds ?? [] } }) : apiError(reply, "list_error");
    }
    if (method === "GET" && /^\/attachments\/[^/]+\/download$/.test(path)) {
      return apiError(403, "permission_required");
    }
    if (method === "GET" && path === DOCUMENTS) return json(200, toImpoundDocumentListDto(server.issued ?? []));
    if (method === "GET" && path.startsWith(DOCUMENTS + "/")) {
      const [id, , version] = path.slice(DOCUMENTS.length + 1).split("/");
      const documentId = decodeURIComponent(id);
      const document = (server.issued ?? [])
        .filter((item) => item.documentId === documentId && (version === undefined || item.version === Number(version)))
        .sort((a, b) => b.version - a.version)[0];
      if (!document) return apiError(404, "document_not_found");
      return json(200, { data: toImpoundDocumentDto(document, server.money) });
    }
    const issueMatch = /\/documents\/([A-Z_]+)\/issue-and-print$/.exec(path);
    if (method === "POST" && issueMatch) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { documentId?: string; version?: number };
      issueBodies.push(body);
      const reply = next((server.issue ?? [201]) as Reply[]) as Reply | "network-saved";
      if (reply === "network") throw new TypeError("rede caiu");
      if (typeof reply === "number" && reply !== 201) return apiError(reply, reply === 409 ? "status_released" : "permission_required");
      let document = (body.documentId ? server.reprint : undefined) ?? (server.issued ?? []).find((item) => item.documentId === body.documentId && (body.version === undefined || item.version === body.version));
      if (!document) {
        if (issueMatch[1] === "TRANSPORT_AUTHORIZATION" && server.transportRejection) {
          transportRejections.push(`422 ${server.transportRejection}`);
          return apiError(422, server.transportRejection);
        }
        issueSeq += 1;
        document = issuedDocument(issueMatch[1] as ImpoundDocumentType, `doc-novo-${issueSeq}`, "NOV1A00", "2026-12-20T15:00:00.000Z");
        if (issueMatch[1] === "TRANSPORT_AUTHORIZATION") {
          document.payload.documentFields.personalData = false;
          document.payload.documentFields.party = { id: "transporte-da-fixture" };
        }
        server.issued = [...(server.issued ?? []), document];
      }
      if (reply === "network-saved") throw new TypeError("rede caiu");
      const slug = issueMatch[1] === "DRIVER_TERM" ? "driver-term" : issueMatch[1] === "TRANSPORT_AUTHORIZATION" ? "transport-authorization" : "repair-shop-term";
      const dto = toImpoundDocumentDto(document);
      return json(server.issueStatus ?? 201, { data: { document: server.invalidIssue ? { ...dto, payload: null } : dto, print: record(slug) } });
    }
    const printMatch = /^\/impound-processes\/[^/]+\/exit-documents\/([a-z-]+)\/prints$/.exec(path);
    if (method === "POST" && printMatch) {
      const reply = next(server.print);
      if (reply === "network") throw new TypeError("rede caiu");
      if (reply === 201) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { print_id?: string };
        server.standalonePrints?.push(body);
        return json(201, { data: record(printMatch[1], "avulsa-" + ++standaloneSeq) });
      }
      return apiError(reply, reply === 409 ? "status_not_allowed" : "document_validation_error");
    }
    const docMatch = /^\/impound-processes\/[^/]+\/exit-documents\/([a-z-]+)$/.exec(path);
    if (method === "GET" && docMatch) {
      const reply = next(server.document);
      if (reply === "network") throw new TypeError("rede caiu");
      return reply === 200 ? json(200, { data: new URLSearchParams(search).has("print_id") ? standaloneSnapshot : payloadFor(docMatch[1], server) }) : apiError(reply, "document_error");
    }
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

const printView = (documentType = "TRANSPORT_AUTHORIZATION", onPrinted?: (record: unknown) => void) =>
  h(ExitDocumentPrint, { processId: PID, documentType: documentType as never, canVersionTransport: true, context: {}, onClose: () => undefined, onPrinted });

function seed(permissions: readonly string[]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "ten-org-saida" }, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-org-saida",
      tenantName: "Organização de Teste",
      tenantStatus: "active",
      role: "manager",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "tenant",
    }),
  );
}

const panelView = (processStatus = "ACTIVE_CUSTODY", processId = PID) =>
  h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ExitDocumentsPanel, { processId, processStatus, context: {} })))));

async function openPanel(view: { container: MiniDomNode }) {
  await press(buttonByText(view.container, "Abrir documentos"), "Abrir documentos");
}

const PRINT_PATH = `POST ${DOCUMENTS}/TRANSPORT_AUTHORIZATION/issue-and-print`;

// ================================================ T-F3 ================================================

test("T-F3 impressão só depois do POST 201", async () => {
  for (const failure of [409, 422, "network"] as const) {
    decodeGate = null;
    installFetch({ document: [200], print: [201], issue: [failure], list: [200] });
    const printed: unknown[] = [];
    const view = await mount(printView("TRANSPORT_AUTHORIZATION", (rec) => printed.push(rec)));
    await settle();
    const button = byAria(view.container, "Emitir e imprimir autorização de transporte");
    assert.equal(isDisabled(button), false, `${failure}: pronto para imprimir`);
    await press(button, "Imprimir");
    assert.ok(timeline.includes(PRINT_PATH), `${failure}: tentou registrar`);
    assert.equal(timeline.includes("PRINT"), false, `${failure}: sem registro, a folha NÃO vai para a impressora`);
    assert.equal(printed.length, 0, `${failure}: nada registrado no painel`);
    assert.match(text(view.container), /A impressão não foi registrada/, `${failure}: o aviso aparece`);
    assert.match(text(view.container), /O documento não foi impresso\./, `${failure}: diz que não imprimiu`);
    await view.unmount();
  }

  // 201: registra, e só então imprime.
  decodeGate = null;
  installFetch({ document: [200], print: [201], list: [200] });
  const printed: unknown[] = [];
  const view = await mount(printView("TRANSPORT_AUTHORIZATION", (rec) => printed.push(rec)));
  await settle();
  await press(byAria(view.container, "Emitir e imprimir autorização de transporte"), "Imprimir");
  const postAt = timeline.indexOf(PRINT_PATH);
  const printAt = timeline.indexOf("PRINT");
  assert.ok(postAt >= 0 && printAt > postAt, `o POST vem antes da impressão: ${timeline.join(" | ")}`);
  assert.equal(timeline.filter((entry) => entry === "PRINT").length, 1, "imprime uma vez");
  assert.equal(timeline.filter((entry) => entry === PRINT_PATH).length, 1, "registra uma vez");
  assert.equal(printed.length, 1, "o painel recebe o registro");
  assert.equal(/A impressão não foi registrada/.test(text(view.container)), false, "sem aviso de falha");
  await view.unmount();
});

// ================================================ T-F4 ================================================

test("T-F4 botão espera carga, pátio e logo decididos", async () => {
  // Carga a caminho: o botão existe e está desabilitado.
  decodeGate = null;
  installFetch({ document: [200], print: [201], list: [200] });
  const release = holdNetwork();
  const view = await mount(printView());
  await settle();
  const label = "Emitir e imprimir autorização de transporte";
  assert.equal(isDisabled(byAria(view.container, "Imprimir autorização de transporte")), true, "sem carga: desabilitado");
  assert.equal(sheets(view.container).length, 0, "sem carga: sem folha");

  // Carga chegou, logo ainda decodificando: segue desabilitado.
  const gate = holdDecode();
  release();
  await settle();
  assert.equal(sheets(view.container).length, 1, "a folha chegou");
  assert.equal(isDisabled(byAria(view.container, label)), true, "logo indeciso: desabilitado");

  // Logo decidido: habilita.
  gate.open();
  await settle();
  assert.equal(isDisabled(byAria(view.container, label)), false, "carga e logo decididos: habilitado");
  assert.equal(timeline.includes("PRINT"), false, "nada impresso antes do clique");
  await view.unmount();

  // Logo que falha também decide (caixa vazia), e o botão habilita.
  decodeGate = null;
  installFetch({ document: [200], print: [201], list: [200], logo: 500 });
  const semLogo = await mount(printView());
  await settle();
  assert.equal(isDisabled(byAria(semLogo.container, label)), false, "logo indisponível decidido: habilitado");
  await semLogo.unmount();

  // Carga sem o pátio (fora do contrato): erro, nunca folha fabricada, e o botão segue desabilitado.
  const semPatio = JSON.parse(JSON.stringify(FIX.casos.exemplo.payload)) as Record<string, any>;
  delete semPatio.print.yard;
  installFetch({ document: [200], print: [201], list: [200], payload: semPatio });
  const quebrada = await mount(printView());
  await settle();
  assert.equal(sheets(quebrada.container).length, 0, "sem pátio: sem folha");
  assert.equal(isDisabled(byAria(quebrada.container, "Imprimir autorização de transporte")), true, "sem pátio: desabilitado");
  assert.match(text(quebrada.container), /Não foi possível carregar o documento/);
  await quebrada.unmount();
});

// ================================================ T-F5 ================================================

test("T-F5 estados da tela e retry", async () => {
  decodeGate = null;
  // Folha: carregando → erro → tentar de novo → pronta.
  installFetch({ document: [500, 200], print: [201], list: [200] });
  const release = holdNetwork();
  const view = await mount(printView());
  await settle();
  assert.ok(byAria(view.container, "Carregando o documento"), "carregando");
  release();
  await settle();
  assert.match(text(view.container), /Não foi possível carregar o documento/, "erro");
  assert.equal(sheets(view.container).length, 0, "erro: sem folha");
  await press(buttonByText(view.container, "Tentar de novo"), "Tentar de novo");
  assert.equal(timeline.filter((entry) => entry === `GET ${BASE}/transport-authorization`).length, 2, "tentou de novo");
  assert.equal(sheets(view.container).length, 1, "pronta depois do retry");
  await view.unmount();

  // Folha: 403 → acesso não permitido, sem folha e sem impressão.
  installFetch({ document: [403], print: [201], list: [200] });
  const forbidden = await mount(printView());
  await settle();
  assert.match(text(forbidden.container), /Acesso não permitido/, "403: acesso não permitido");
  assert.equal(sheets(forbidden.container).length, 0, "403: sem folha");
  assert.equal(isDisabled(byAria(forbidden.container, "Imprimir autorização de transporte")), true, "403: não imprime");
  await forbidden.unmount();

  // Painel: só carrega ao abrir; erro → tentar de novo → vazio; 403 → acesso não permitido.
  seed(["impound:read"]);
  installFetch({ document: [200], print: [201], list: [500, 200], listItems: [] });
  const panel = await mount(panelView());
  await settle();
  assert.equal(timeline.some((entry) => entry.startsWith(`GET ${BASE}/prints`)), false, "fechado: não busca");
  await openPanel(panel);
  assert.match(text(panel.container), /Não foi possível carregar as impressões registradas/, "painel: erro");
  await press(buttonByText(panel.container, "Tentar de novo"), "Tentar de novo (painel)");
  assert.match(text(panel.container), /Nenhuma impressão registrada/, "painel: vazio depois do retry");
  await panel.unmount();

  installFetch({ document: [200], print: [201], list: [403] });
  const panelForbidden = await mount(panelView());
  await settle();
  await openPanel(panelForbidden);
  assert.match(text(panelForbidden.container), /Acesso não permitido/, "painel: 403");
  await panelForbidden.unmount();

  installFetch({ document: [200], print: [201], list: [200], listItems: [] });
  const panelLoading = await mount(panelView());
  await settle();
  const hold = holdNetwork();
  await press(buttonByText(panelLoading.container, "Abrir documentos"), "Abrir documentos (carregando)");
  assert.ok(byAria(panelLoading.container, "Carregando as impressões registradas"), "painel: carregando");
  hold();
  await settle();
  assert.match(text(panelLoading.container), /Nenhuma impressão registrada/, "painel: vazio");
  await panelLoading.unmount();
});

// ================================================ T-F6 ================================================

const driverPrint = { ...record("driver-term", "print-2"), documentTypeLabel: "Termo do condutor", printedBy: "user-2", printedAt: "2026-12-11T15:00:00.000Z" };
const ITEMS = [
  { ...record("transport-authorization", "print-1"), documentTypeLabel: "Autorização de transporte", printedAt: "2026-12-12T15:00:00.000Z",
    term: { documentId: "doc-transporte", version: 1 } },
  { ...driverPrint, term: { documentId: "doc-antes-da-saida", version: 1 } },
  { ...record("repair-shop-term", "print-3"), documentTypeLabel: "Termo da oficina", printedAt: "2026-12-10T15:00:00.000Z" },
];

test("T-F6 linha da lista abre um detalhe", async () => {
  seed(["impound:read", "release:process", "screen:patios:termos:imprimir"]);
  installFetch({ document: [200], print: [201], list: [200], listItems: ITEMS, snapshotPrintIds: ["print-1"] });
  const view = await mount(panelView());
  await settle();
  await openPanel(view);
  const rows = () => all(view.container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-ab-row"));
  const details = () => all(view.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-detail-row");
  assert.equal(rows().length, 3, "uma linha por impressão");

  // Linha de UMA altura (≤ 44 px na regra da classe), sem botão, com o texto inteiro no `title`.
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const rule = /\.pat-ab-row\s*\{[^}]*height:\s*(\d+)px/.exec(css);
  assert.ok(rule && Number(rule[1]) <= 44, "a linha tem altura fixa de até 44 px");
  for (const row of rows()) {
    assert.equal(all(row, (el) => el.localName === "button").length, 0, "nenhum botão na linha");
    const [first] = all(row, (el) => el.localName === "td");
    assert.equal(first.getAttribute("title"), text(first), "o texto inteiro no title");
  }
  assert.equal(details().length, 0, "nada aberto");

  await press(rows()[0], "linha 1");
  assert.equal(details().length, 1, "clique abre um detalhe");
  assert.match(text(details()[0]), /Autorização de transporte/);
  assert.match(text(details()[0]), /Dados pessoais no papel/);
  assert.match(text(details()[0]), /Você/, "quem imprimiu, em linguagem de negócio");
  assert.ok(buttonByText(details()[0], "Imprimir de novo"), "a ação fica no detalhe");

  await press(rows()[1], "linha 2");
  assert.equal(details().length, 1, "um detalhe aberto por vez");
  assert.match(text(details()[0]), /Termo do condutor/);
  assert.match(text(details()[0]), /Outro usuário/);

  await key(rows()[2], "Enter");
  assert.equal(details().length, 1, "Enter troca o aberto");
  assert.match(text(details()[0]), /Termo da oficina/);
  await key(rows()[2], " ");
  assert.equal(details().length, 0, "Espaço fecha");
  await key(rows()[0], " ");
  assert.equal(details().length, 1, "Espaço abre");
  await key(rows()[0], "Escape");
  assert.equal(details().length, 0, "Escape fecha");
  await view.unmount();
});

// ================================================ T-F7 ================================================

const HEX = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi;
const NEW_FILES = [
  "../src/modules/patios/processes/components/documents/ExitDocumentPrint.tsx",
  "../src/modules/patios/processes/components/documents/AutorizacaoTransporteDocument.tsx",
  "../src/modules/patios/processes/components/documents/TermoCondutorDocument.tsx",
  "../src/modules/patios/processes/components/documents/TermoOficinaDocument.tsx",
  "../src/modules/patios/processes/components/ExitDocumentsPanel.tsx",
  "../src/modules/patios/processes/exit-documents.adapter.ts",
  "../src/modules/patios/processes/exit-documents.service.ts",
  "../src/modules/patios/processes/exit-documents.types.ts",
  "../src/modules/patios/processes/useExitDocuments.ts",
];
const MODEL_FILES = ["../src/modules/patios/release/components/ComprovanteLiberacao.tsx", "../src/modules/patios/release/components/TermoLiberacaoFolha.tsx"];
const colors = (path: string) => new Set((readFileSync(new URL(path, import.meta.url), "utf8").match(HEX) ?? []).map((value) => value.toLowerCase().replace(/\s+/g, "")));
const TECH_TERMS = /\b(tenant|party|payload|null|undefined|TRANSPORT_AUTHORIZATION|DRIVER_TERM|REPAIR_SHOP_TERM|release:process|impound:read|exit-documents|api\/v1|uuid|PLANNED|TODO|WIP)\b/i;

test("T-F7 tokens e texto de negócio", async () => {
  // Nenhuma cor nova: tudo o que os arquivos novos usam já está na tela-modelo (comprovante + folha do termo).
  const allowed = new Set<string>();
  for (const path of MODEL_FILES) for (const value of colors(path)) allowed.add(value);
  for (const path of NEW_FILES) {
    for (const value of colors(path)) assert.ok(allowed.has(value), `${path}: cor ${value} fora da tela-modelo`);
  }
  // As classes novas do app.css só usam token.
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const start = css.indexOf("/* B-LEG-M08-06b");
  const end = css.indexOf("/* fim B-LEG-M08-06b */");
  assert.ok(start >= 0 && end > start, "o bloco do 06b no app.css");
  const block = css.slice(start, end);
  assert.deepEqual(block.match(HEX) ?? [], [], "sem cor fixa no bloco");
  for (const cls of ["exit-documents-hint", "exit-documents-detail", "exit-documents-props"]) assert.ok(block.includes(`.${cls}`), `${cls} definida`);
  assert.ok((block.match(/var\(--/g) ?? []).length >= 5, "as regras usam tokens");

  // Texto de negócio, sem termo técnico, na folha, nos estados e no painel.
  decodeGate = null;
  seed(["impound:read", "release:process"]);
  installFetch({ document: [200], print: [201], issue: [409], list: [200], listItems: ITEMS });
  const folha = await mount(printView());
  await settle();
  await press(byAria(folha.container, "Emitir e imprimir autorização de transporte"), "Imprimir");
  assert.doesNotMatch(text(folha.container), TECH_TERMS, "folha e aviso sem termo técnico");
  await folha.unmount();

  const panel = await mount(panelView());
  await settle();
  assert.doesNotMatch(text(panel.container), TECH_TERMS, "painel fechado");
  await openPanel(panel);
  const [first] = all(panel.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
  await press(first, "linha 1");
  assert.doesNotMatch(text(panel.container), TECH_TERMS, "painel aberto com detalhe");
  assert.match(text(panel.container), /Documentos de saída/);
  await panel.unmount();
});

// ================================================ T-F8 ================================================

test("T-F8 painel no dossiê respeita permissão", async () => {
  // O painel entra na seção de liberação do dossiê, depois do painel de Liberação (ERRATAS-CONF 3).
  const page = readFileSync(new URL("../src/modules/patios/processes/pages/ProcessoDossiePage.tsx", import.meta.url), "utf8");
  assert.equal((page.match(/<ExitDocumentsPanel\b/g) ?? []).length, 1, "um painel no dossiê");
  const release = page.indexOf("release: (");
  const auction = page.indexOf("auction: (", release);
  assert.ok(release >= 0 && auction > release, "a seção de liberação existe");
  const section = page.slice(release, auction);
  const liberacao = section.indexOf("<LiberacaoPanel");
  const saida = section.indexOf("<ExitDocumentsPanel processId={process.id} processStatus={process.status} enteredAt={process.enteredAt} context={context} />");
  assert.ok(liberacao >= 0 && saida > liberacao, "Documentos de saída vem depois da Liberação, na mesma seção");

  const emitir = ["Emitir autorização de transporte", "Emitir termo do condutor", "Emitir termo da oficina"];

  // Sem release:process: vê a lista, não emite.
  seed(["impound:read"]);
  installFetch({ document: [200], print: [201], list: [200], listItems: ITEMS });
  const without = await mount(panelView());
  await settle();
  await openPanel(without);
  for (const label of emitir) assert.equal(byAria(without.container, label), undefined, `sem release:process: sem "${label}"`);
  const [row] = all(without.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
  await press(row, "linha sem permissão");
  assert.equal(buttonByText(without.container, "Imprimir de novo"), undefined, "sem release:process: sem reimpressão");
  assert.equal(timeline.some((entry) => /\/exit-documents\/[a-z-]+(\/prints)?$/.test(entry) && !entry.endsWith("/exit-documents/prints")), false, "nenhum documento pedido");
  await without.unmount();

  // TS-1: a liberação habilita emissão e reimpressão de todos os documentos de saída.
  seed(["impound:read", "release:process"]);
  installFetch({ document: [200], print: [201], list: [200], listItems: ITEMS });
  const withIt = await mount(panelView());
  await settle();
  await openPanel(withIt);
  for (const label of emitir) assert.ok(byAria(withIt.container, label), `com release:process: "${label}"`);
  await press(byAria(withIt.container, "Emitir termo do condutor"), "Emitir termo do condutor");
  assert.ok(timeline.includes(`GET ${BASE}/driver-term`), "pediu o termo do condutor");
  assert.equal(sheets(withIt.container).length, 1, "a folha abriu");
  assert.equal(sheets(withIt.container)[0].getAttribute("data-exit-folha"), "termo-condutor");
  const before = timeline.filter((entry) => entry === `GET ${BASE}/prints`).length;
  await press(byAria(withIt.container, "Emitir e imprimir termo do condutor"), "Emitir e imprimir termo do condutor");
  assert.ok(timeline.includes(`POST ${DOCUMENTS}/DRIVER_TERM/issue-and-print`), "emitiu e registrou");
  assert.ok(timeline.filter((entry) => entry === `GET ${BASE}/prints`).length > before, "a lista é relida depois do registro");
  const driverRow = all(withIt.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row")[1];
  await press(driverRow, "linha do termo do condutor");
  assert.ok(buttonByText(withIt.container, "Imprimir de novo"), "release:process habilita a reimpressão do termo");
  await withIt.unmount();

  // Veículo liberado: o servidor recusa emitir os dois termos (409), mas repete o que já foi emitido.
  const guardado = issuedDocument("DRIVER_TERM", "doc-antes-da-saida", "SAI1A00", "2026-12-11T15:00:00.000Z");
  installFetch({ document: [409], print: [201], list: [200], listItems: ITEMS, issued: [guardado] });
  const released = await mount(panelView("RELEASED"));
  await settle();
  await openPanel(released);
  assert.deepEqual(emitir.map((label) => Boolean(byAria(released.container, label))), [true, false, false]);
  await press(all(released.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row")[1], "linha do termo do condutor");
  await press(buttonByText(released.container, "Imprimir de novo"), "Imprimir de novo, depois da saída");
  assert.match(text(sheets(released.container)[0]), /SAI1A00/, "a folha é a guardada");
  assert.equal(byAria(released.container, "Emitir de novo termo do condutor"), undefined, "emissão nova não");
  assert.doesNotMatch(text(released.container), /emita de novo/);
  await press(byAria(released.container, "Imprimir termo do condutor"), "Imprimir termo do condutor");
  assert.deepEqual(issueBodies, [{ documentId: guardado.documentId, version: guardado.version }], "repete a emissão que existe");
  assert.equal(printedSheets.length, 1, "o papel saiu");
  await released.unmount();

  // Nada emitido antes da saída: nem com a prévia na tela dá para emitir.
  installFetch({ document: [200], print: [201], list: [200], listItems: [driverPrint] });
  const semEmissao = await mount(panelView("RELEASED"));
  await settle();
  await openPanel(semEmissao);
  await press(all(semEmissao.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row")[0], "linha do termo do condutor");
  assert.equal(buttonByText(semEmissao.container, "Imprimir de novo"), undefined, "sem emissão guardada, não há ação de reimpressão");
  assert.match(text(semEmissao.container), /Esta via não guarda uma cópia para reimprimir/);
  assert.deepEqual(issueBodies, []);
  await semEmissao.unmount();
});

// ================================================ B-LEG-M02-12 ================================================

const TERMOS = [
  ["TRANSPORT_AUTHORIZATION", "transport-authorization", "autorização de transporte"],
  ["DRIVER_TERM", "driver-term", "termo do condutor"],
  ["REPAIR_SHOP_TERM", "repair-shop-term", "termo da oficina"],
] as const;
const VIVA = "ABC1D23"; // a placa do cadastro de hoje, na carga da prévia
const folhaTexto = (root: MiniDomNode) => sheets(root).map((el) => text(el)).join("|");

test("T04C-AVULSA-DOM aplica o retrato daquela impressão ao abrir a linha do histórico", async () => {
  seed(["impound:read", "release:process"]);
  const snapshot = JSON.parse(JSON.stringify(FIX.casos.exemplo.payload));
  snapshot.process.vehiclePlate = "OLD1B23";
  const standalonePrints: Record<string, unknown>[] = [];
  const server: Server = { document: [200], print: [201], list: [200], listItems: ITEMS, snapshotPrintIds: ["print-1"], payload: snapshot, standalonePrints };
  installFetch(server);
  const live = JSON.parse(JSON.stringify(snapshot));
  live.process.vehiclePlate = "NEW4D56";
  server.payload = live;
  const view = await mount(panelView());
  try {
    await settle();
    await openPanel(view);
    const [row] = all(view.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
    await press(row, "linha de impressão avulsa");
    await press(buttonByText(view.container, "Imprimir de novo"), "abrir retrato guardado");
    assert.match(folhaTexto(view.container), /OLD1B23/);
    assert.doesNotMatch(folhaTexto(view.container), /NEW4D56/);
    await press(byAria(view.container, "Imprimir autorização de transporte"), "imprimir retrato guardado");
    assert.deepEqual(standalonePrints, [{ print_id: "print-1" }]);
    assert.match(printedSheets[0] ?? "", /OLD1B23/);
  } finally {
    await view.unmount();
  }
});

test("T04C-AVULSA-LEITURA repete só a leitura quando o registro já voltou com 201", async () => {
  const standalonePrints: Record<string, unknown>[] = [];
  installFetch({ document: [200, 500, 200], print: [201], list: [200], standalonePrints });
  const view = await mount(h(ExitDocumentPrint, { processId: PID, documentType: "TRANSPORT_AUTHORIZATION",
    context: {}, canVersionTransport: false, onClose: () => {} }));
  try {
    await settle();
    const print = () => byAria(view.container, "Imprimir autorização de transporte");
    await press(print(), "registrar antes da leitura da folha");
    assert.deepEqual(standalonePrints, [{}]);
    assert.equal(printedSheets.length, 0);
    assert.match(text(view.container), /O registro foi salvo/);
    await press(print(), "repetir só a leitura da folha");
    assert.deepEqual(standalonePrints, [{}]);
    assert.equal(printedSheets.length, 1);
  } finally {
    await view.unmount();
  }
});

test("T-12T-01 emitir imprime o retrato que o servidor guardou, não a prévia", async () => {
  decodeGate = null;
  for (const [type, slug, label] of TERMOS) {
    installFetch({ document: [200], print: [201], list: [200] });
    const printed: unknown[] = [];
    const view = await mount(printView(type, (rec) => printed.push(rec)));
    await settle();
    assert.match(text(view.container), /Prévia, ainda não emitida/, `${type}: avisa que é prévia`);
    assert.ok(folhaTexto(view.container).includes(VIVA), `${type}: a prévia tem os dados de hoje`);
    await press(byAria(view.container, `Emitir e imprimir ${label}`), "Emitir e imprimir");
    assert.deepEqual(issueBodies, [{}], `${type}: corpo exato da emissão nova`);
    assert.equal(printedSheets.length, 1, `${type}: imprime uma vez`);
    assert.ok(printedSheets[0].includes("NOV1A00") && !printedSheets[0].includes(VIVA), `${type}: o papel é o retrato devolvido`);
    assert.ok(timeline.indexOf(`POST ${DOCUMENTS}/${type}/issue-and-print`) < timeline.indexOf("PRINT"), `${type}: guarda antes de imprimir`);
    assert.equal(timeline.includes(`POST ${BASE}/${slug}/prints`), false, `${type}: a rota sem retrato não é usada`);
    assert.equal(printed.length, 1, `${type}: o painel recebe o registro`);
    assert.match(text(view.container), /Emitido em/, `${type}: passa a mostrar como emitido`);
    await view.unmount();
  }
});

test("T-12T-02 termo já emitido abre e reimprime o retrato, mesmo com o cadastro mudado", async () => {
  decodeGate = null;
  for (const [type, slug, label] of TERMOS) {
    installFetch({ document: [200], print: [201], list: [200], issued: [issuedDocument(type, "doc-1", "ANT1G00", "2026-12-10T15:00:00.000Z"), issuedDocument("RELEASE_RECEIPT", "doc-x", "OUT0000", "2026-12-24T15:00:00.000Z")] });
    const view = await mount(printView(type));
    try {
      await settle();
      if (type === "TRANSPORT_AUTHORIZATION") {
        assert.equal(sheets(view.container).length, 0, "o histórico de transporte traz só metadados");
      } else {
        assert.ok(folhaTexto(view.container).includes("ANT1G00"), `${type}: mostra o emitido`);
      }
      assert.equal(folhaTexto(view.container).includes(VIVA), false, `${type}: nada do cadastro de hoje`);
      assert.equal(timeline.includes(`GET ${BASE}/${slug}`), false, `${type}: nem pede os dados de hoje`);
      assert.equal(timeline.includes(`GET ${DOCUMENTS}/doc-1/versions/1`), type !== "TRANSPORT_AUTHORIZATION", `${type}: só os termos buscam o retrato individual`);
      await press(byAria(view.container, `Imprimir ${label}`), "Imprimir");
      assert.deepEqual(issueBodies, [{ documentId: "doc-1", version: 1 }], `${type}: reimprime a emissão existente`);
      assert.ok(printedSheets.length === 1 && printedSheets[0].includes("ANT1G00"), `${type}: o papel repete o retrato`);
    } finally {
      await view.unmount();
    }
  }
});

test("T-12T-03 emitir de novo guarda outro retrato e o anterior continua disponível", async () => {
  decodeGate = null;
  installFetch({ document: [200], print: [201], list: [200], issued: [issuedDocument("DRIVER_TERM", "doc-1", "ANT1G00", "2026-12-10T15:00:00.000Z")] });
  const view = await mount(printView("DRIVER_TERM"));
  await settle();
  await press(byAria(view.container, "Emitir de novo termo do condutor"), "Emitir de novo");
  assert.deepEqual(issueBodies, [{}], "emissão nova");
  assert.ok(printedSheets[0].includes("NOV1A00"), "imprime a nova");
  const [select] = all(view.container, (el) => el.localName === "select");
  assert.equal(all(select, (el) => el.localName === "option").length, 2, "as duas emissões na escolha");
  await act(async () => (propsOf(select).onChange as (event: unknown) => void)({ target: { value: "doc-1:1" } }));
  await settle();
  assert.ok(folhaTexto(view.container).includes("ANT1G00"), "a anterior volta à folha");
  assert.equal(timeline.filter((entry) => entry === `GET ${DOCUMENTS}/doc-1/versions/1`).length, 2, "o retrato anterior é lido ao voltar à emissão");
  await press(byAria(view.container, "Imprimir termo do condutor"), "Imprimir a anterior");
  assert.deepEqual(issueBodies[1], { documentId: "doc-1", version: 1 });
  assert.ok(printedSheets[1].includes("ANT1G00"));
  await view.unmount();
});

test("T-12T-04 recusa ou falha não imprime; resposta perdida relê antes de oferecer outra emissão", async () => {
  decodeGate = null;
  for (const failure of [403, 409] as const) {
    installFetch({ document: [200], print: [201], list: [200], issue: [failure] });
    const view = await mount(printView("DRIVER_TERM"));
    await settle();
    await press(byAria(view.container, "Emitir e imprimir termo do condutor"), "Emitir");
    assert.equal(printedSheets.length, 0, `${failure}: não imprime`);
    assert.match(text(view.container), /O documento não foi impresso\./, `${failure}: avisa`);
    await view.unmount();
  }
  installFetch({ document: [200], print: [201], list: [200], issue: ["network-saved", 201] });
  const view = await mount(printView("DRIVER_TERM"));
  await settle();
  await press(byAria(view.container, "Emitir e imprimir termo do condutor"), "Emitir");
  assert.equal(printedSheets.length, 0, "sem resposta: não imprime");
  assert.match(text(view.container), /Emitido em/, "a emissão guardada aparece");
  await press(byAria(view.container, "Imprimir termo do condutor"), "Imprimir");
  assert.equal(typeof (issueBodies[1] as { documentId?: string }).documentId, "string", "não nasce uma segunda emissão");
  await view.unmount();
});

test("T-12T-09 reimprimir usa o retrato que o servidor devolve, e cada termo aparece uma vez", async () => {
  decodeGate = null;
  const first = issuedDocument("DRIVER_TERM", "doc-1", "VEL1A00", "2026-12-18T15:00:00.000Z");
  const second = { ...issuedDocument("DRIVER_TERM", "doc-1", "VEL2A00", "2026-12-19T15:00:00.000Z"), id: "linha-2", version: 2 };
  const returned = { ...issuedDocument("DRIVER_TERM", "doc-1", "RET2A00", "2026-12-19T15:00:00.000Z"), id: "linha-2", version: 2 };
  installFetch({ document: [200], print: [201], list: [200], issued: [first, second], reprint: returned });
  const view = await mount(printView("DRIVER_TERM"));
  await settle();
  assert.match(text(sheets(view.container)[0]), /VEL2A00/, "abre com a última versão do termo");
  assert.equal(all(view.container, (el) => el.localName === "option").length <= 1, true, "um termo só, sem repetir a versão anterior");
  await press(byAria(view.container, "Imprimir termo do condutor"), "Imprimir");
  assert.deepEqual(issueBodies, [{ documentId: "doc-1", version: 2 }]);
  assert.equal(printedSheets.length, 1);
  assert.match(printedSheets[0], /RET2A00/, "o papel traz o retrato devolvido na reimpressão");
  await view.unmount();
});

test("T-12T-05 emissão ilegível é erro, nunca os dados de hoje", async () => {
  const quebrada = issuedDocument("DRIVER_TERM", "doc-1", "ANT1G00", "2026-12-10T15:00:00.000Z");
  installFetch({ document: [200], print: [201], list: [200], issued: [{ ...quebrada, payload: null } as never] });
  const view = await mount(printView("DRIVER_TERM"));
  await settle();
  assert.equal(sheets(view.container).length, 0, "sem folha");
  assert.match(text(view.container), /Não foi possível carregar o documento/);
  assert.equal(timeline.includes(`GET ${BASE}/driver-term`), false, "não troca pelos dados de hoje");
  await view.unmount();
});

test("T-JUNTA-02: reabrir e reimprimir os termos usa o anexo guardado após duas trocas de logo", async () => {
  await act(async () => seed(["impound:read", "release:process", "screen:patios:termos:imprimir"]));
  decodeGate = null;
  for (const [type, , label] of TERMOS) {
    const issued = ["logo-antigo", "logo-segundo", "logo-terceiro"].map((logo, index) => {
      const doc = issuedDocument(type, `doc-${index}`, "ANT1G00", `2026-12-1${index}T15:00:00.000Z`);
      Object.assign(doc.payload.documentFields.print.letterhead, { branchId: BRANCH, logoAttachmentId: logo, hasLogo: true });
      return doc;
    });
    installFetch({ document: [200], print: [201], list: [200], issued });
    const view = await mount(printView(type));
    try {
      await settle();
      const transport = type === "TRANSPORT_AUTHORIZATION";
      const latestLogo = `GET /branches/${BRANCH}/logo?attachmentId=logo-terceiro`;
      if (transport) {
        assert.equal(timeline.includes(latestLogo), false, "os metadados não carregam o logo");
        await press(byAria(view.container, `Imprimir ${label}`), "Imprimir a mais recente");
      }
      assert.ok(timeline.includes(latestLogo), type);
      const [select] = all(view.container, (el) => el.localName === "select");
      for (const [id, logo] of [["doc-1", "logo-segundo"], ["doc-0", "logo-antigo"]]) {
        await act(async () => (propsOf(select).onChange as (event: unknown) => void)({ target: { value: `${id}:1` } }));
        await settle();
        const logoGet = `GET /branches/${BRANCH}/logo?attachmentId=${logo}`;
        if (transport) {
          assert.equal(timeline.includes(logoGet), false, "selecionar não solicita o logo privado do retrato");
          await press(byAria(view.container, `Imprimir ${label}`), "Imprimir a emissão selecionada");
        }
        assert.ok(timeline.includes(logoGet), type);
        const [image] = all(view.container, (el) => el.getAttribute("data-branch-logo") !== null);
        assert.match(image?.getAttribute("href") ?? "", /^blob:logo-/, type);
      }
      if (transport) {
        assert.deepEqual(issueBodies, [{ documentId: "doc-2", version: 1 }, { documentId: "doc-1", version: 1 }, { documentId: "doc-0", version: 1 }]);
        assert.equal(printedSheets.length, 3);
      } else {
        await press(byAria(view.container, `Imprimir ${label}`), "Imprimir");
        assert.deepEqual(issueBodies, [{ documentId: "doc-0", version: 1 }]);
        assert.equal(printedSheets.length, 1);
      }
      assert.equal(timeline.includes(`GET /branches/${BRANCH}/logo`), false);
      assert.equal(timeline.some((entry) => entry.startsWith("GET /attachments/")), false);
    } finally {
      await view.unmount();
    }
  }
});

test("T-LOGO-AVISO: falha no logo guardado avisa e permite imprimir os dois termos", async () => {
  for (const [type, , label] of TERMOS) {
    const doc = issuedDocument(type, "doc-1", "ANT1G00", "2026-12-10T15:00:00.000Z");
    Object.assign(doc.payload.documentFields.print.letterhead, { branchId: BRANCH, logoAttachmentId: "logo-antigo", hasLogo: true });
    installFetch({ document: [200], print: [201], list: [200], issued: [doc], logo: 404 });
    const view = await mount(printView(type));
    try {
      await settle();
      if (type === "TRANSPORT_AUTHORIZATION") {
        assert.equal(timeline.some((entry) => entry.startsWith(`GET /branches/${BRANCH}/logo`)), false);
        await press(byAria(view.container, `Imprimir ${label}`), "Imprimir");
        assert.match(text(view.container), /Não foi possível carregar o logo guardado/);
      } else {
        assert.match(text(view.container), /Não foi possível carregar o logo guardado/);
        await press(byAria(view.container, `Imprimir ${label}`), "Imprimir");
      }
      assert.equal(printedSheets.length, 1);
    } finally {
      await view.unmount();
    }
  }
});

test("T-JUNTA-03: retrato antigo sem campo conserva o logo da filial e retrato novo com null sai sem logo", async () => {
  for (const [type] of TERMOS) {
    for (const frozen of [false, true]) {
      const doc = issuedDocument(type, "doc-1", "ANT1G00", "2026-12-10T15:00:00.000Z");
      Object.assign(doc.payload.documentFields.print.letterhead, { branchId: BRANCH, hasLogo: true },
        frozen ? { logoAttachmentId: null } : {});
      installFetch({ document: [200], print: [201], list: [200], issued: [doc] });
      const view = await mount(printView(type));
      try {
        await settle();
        if (type === "TRANSPORT_AUTHORIZATION") {
          await press(byAria(view.container, "Imprimir autorização de transporte"), "Imprimir");
          assert.equal(printedSheets.length, 1);
        }
        assert.equal(timeline.includes(`GET /branches/${BRANCH}/logo`), !frozen, type);
        assert.equal(timeline.some((entry) => entry.startsWith("GET /attachments/")), false);
      } finally {
        await view.unmount();
      }
    }
  }
});


test("T-12D-02 transporte seleciona emissão e imprime a versão retornada", async () => {
  decodeGate = null;
  const older = issuedDocument("TRANSPORT_AUTHORIZATION", "doc-antigo", "ANT1G00", "2026-12-10T15:00:00.000Z");
  const newer = issuedDocument("TRANSPORT_AUTHORIZATION", "doc-novo", "NOV2A00", "2026-12-20T15:00:00.000Z");
  const returned = issuedDocument("TRANSPORT_AUTHORIZATION", "doc-antigo", "RET1D00", "2026-12-21T15:00:00.000Z");
  installFetch({ document: [200], print: [201], list: [200], issued: [older, newer], reprint: returned });
  const view = await mount(printView());
  await settle();
  const [select] = all(view.container, (el) => el.localName === "select");
  await act(async () => (propsOf(select).onChange as (event: unknown) => void)({ target: { value: "doc-antigo:1" } }));
  await settle();
  await press(byAria(view.container, "Imprimir autorização de transporte"), "Imprimir");
  assert.deepEqual(issueBodies, [{ documentId: "doc-antigo", version: 1 }]);
  assert.match(printedSheets[0], /RET1D00/);
  assert.equal(timeline.includes(`POST ${BASE}/transport-authorization/prints`), false);
  await view.unmount();
});

test("T-12D-03 transporte recusa resposta ilegível ou identificador divergente", async () => {
  decodeGate = null;
  const existing = issuedDocument("TRANSPORT_AUTHORIZATION", "doc-1", "ANT1G00", "2026-12-10T15:00:00.000Z");
  for (const extra of [{ invalidIssue: true }, { issueStatus: 200 }, { reprint: issuedDocument("TRANSPORT_AUTHORIZATION", "outro", "ERR1D00", "2026-12-20T15:00:00.000Z") }]) {
    installFetch({ document: [200], print: [201], list: [200], issued: [existing], ...extra });
    const view = await mount(printView());
    await settle();
    await press(byAria(view.container, "Imprimir autorização de transporte"), "Imprimir");
    assert.deepEqual(issueBodies, [{ documentId: "doc-1", version: 1 }]);
    assert.equal(printedSheets.length, 0);
    assert.equal(timeline.includes(`POST ${BASE}/transport-authorization/prints`), false);
    await view.unmount();
  }
});


test("T-12D-03 resposta perdida relê emissão de transporte antes de repetir", async () => {
  decodeGate = null;
  installFetch({ document: [200], print: [201], list: [200], issue: ["network-saved", 201] });
  const view = await mount(printView());
  await settle();
  await press(byAria(view.container, "Emitir e imprimir autorização de transporte"), "Emitir");
  assert.equal(printedSheets.length, 0);
  await press(byAria(view.container, "Imprimir autorização de transporte"), "Imprimir");
  assert.equal(typeof (issueBodies[1] as { documentId?: string }).documentId, "string");
  assert.equal(timeline.includes(`POST ${BASE}/transport-authorization/prints`), false);
  await view.unmount();
});

test("CA-2812-M02-12D release sem chave de tela registra e imprime pela via legada", async () => {
  seed(["impound:read", "release:process", "parties:screen_authorized_transporters"]);
  decodeGate = null;
  const saved = issuedDocument("TRANSPORT_AUTHORIZATION", "doc-guardado", "ANT1G00", "2026-12-10T15:00:00.000Z");
  const standalonePrints: Record<string, unknown>[] = [];
  installFetch({ document: [200], print: [201], list: [200], issued: [saved], issue: [403], standalonePrints });
  const view = await mount(panelView());
  try {
    await openPanel(view);
    await press(byAria(view.container, "Emitir autorização de transporte"), "Emitir autorização de transporte");
    const button = byAria(view.container, "Imprimir autorização de transporte");
    await press(button, "Imprimir autorização de transporte");

    assert.equal(printedSheets.length, 1, "o perfil histórico ainda imprime");
    assert.doesNotMatch(printedSheets[0], /ANT1G00/);
    await press(byAria(view.container, "Imprimir autorização de transporte"), "Imprimir outra vez pela via legada");
    assert.equal(printedSheets.length, 2);
    assert.equal(printedSheets[1], printedSheets[0]);
    assert.deepEqual(timeline.filter((entry) => entry.includes("/transport-authorization") || entry.includes(DOCUMENTS)), [
      `GET ${BASE}/transport-authorization`,
      `POST ${BASE}/transport-authorization/prints`,
      `GET ${BASE}/transport-authorization?print_id=avulsa-1`,
      `POST ${BASE}/transport-authorization/prints`,
      `GET ${BASE}/transport-authorization?print_id=avulsa-2`,
    ]);
    assert.deepEqual(standalonePrints, [{}, { print_id: "avulsa-1" }]);
    assert.equal(byAria(view.container, "Emitir de novo autorização de transporte"), undefined);
    assert.equal(timeline.some((entry) => entry.startsWith("GET /parties/")), false);
    assert.equal(all(view.container, (el) => el.localName === "select").length, 0);
  } finally {
    await view.unmount();
  }
});

test("CA-2812-M02-12D/b · T-12D-01 e T-12D-03 emite com a sessão mínima e reimprime com o DTO real", async () => {
  seed(["impound:read", "release:process", "screen:patios:termos:imprimir"]);
  decodeGate = null;
  const server: Server = { document: [200], print: [201], list: [200] };
  installFetch(server);
  const view = await mount(panelView());
  try {
    await openPanel(view);
    await press(byAria(view.container, "Emitir autorização de transporte"), "Abrir autorização de transporte");
    await press(byAria(view.container, "Emitir e imprimir autorização de transporte"), "Primeira emissão");

    assert.equal(printedSheets.length, 1, transportRejections.join(", "));
    assert.deepEqual(issueBodies, [{}]);
    assert.match(printedSheets[0], /NOV1A00/);
    const [saved] = server.issued ?? [];
    assert.ok(saved);
    assert.deepEqual(toImpoundDocumentListDto([saved]).items, [{
      documentId: saved.documentId, processId: PID, documentType: "TRANSPORT_AUTHORIZATION",
      documentTypeLabel: "Autorização de Transporte", title: "Autorização de Transporte", version: 1,
      issuedAt: saved.issuedAt.toISOString(), withPersonalData: false, payload: null,
    }]);

    await press(byAria(view.container, "Fechar documento"), "Fechar após emitir");
    server.transportRejection = "transporter_not_authorized";
    server.payload = {
      ...FIX.casos.exemplo.payload,
      process: { ...(FIX.casos.exemplo.payload.process as Record<string, unknown>), vehiclePlate: "ATU1A00" },
    };
    await press(byAria(view.container, "Emitir autorização de transporte"), "Reabrir autorização de transporte");
    const reprint = byAria(view.container, "Imprimir autorização de transporte");
    assert.ok(reprint && !isDisabled(reprint), text(view.container));
    assert.equal(sheets(view.container).length, 0, "o histórico traz só metadados");
    await press(reprint, "Reimprimir a emissão guardada");

    assert.equal(printedSheets.length, 2);
    assert.match(printedSheets[1], /NOV1A00/);
    assert.doesNotMatch(printedSheets[1], /ATU1A00/);
    assert.deepEqual(issueBodies, [{}, { documentId: saved.documentId, version: saved.version }]);
    assert.equal(timeline.some((entry) => entry.startsWith("GET /parties/")), false);
    assert.deepEqual(timeline.filter((entry) => entry.includes("/transport-authorization") || entry.includes(DOCUMENTS)), [
      `GET ${DOCUMENTS}`,
      `GET ${BASE}/transport-authorization`,
      PRINT_PATH,
      `GET ${DOCUMENTS}`,
      PRINT_PATH,
    ]);
  } finally {
    await view.unmount();
  }
});

test("T-12D-01 mostra a recusa do serviço e mantém a reimpressão por ID", async () => {
  decodeGate = null;
  const existing = issuedDocument("TRANSPORT_AUTHORIZATION", "doc-guardado", "ANT1G00", "2026-12-10T15:00:00.000Z");
  for (const [reason, notice] of [
    ["transporter_not_authorized", /Falta um transportador autorizado neste processo/],
    // B-LEG-M02-12 12d: não é falha, abre a escolha (o dublê desta suíte não serve a lista de pessoas).
    ["transporter_choice_required", /Escolher o transportador/],
  ] as const) {
    seed(["impound:read", "release:process", "screen:patios:termos:imprimir"]);
    const server: Server = { document: [200], print: [201], list: [200], transportRejection: reason };
    installFetch(server);
    const view = await mount(panelView());
    try {
      await openPanel(view);
      await press(byAria(view.container, "Emitir autorização de transporte"), "Abrir sem emissão anterior");
      await press(byAria(view.container, "Emitir e imprimir autorização de transporte"), "Pedir primeira emissão");
      assert.deepEqual(issueBodies, [{}]);
      assert.deepEqual(transportRejections, [`422 ${reason}`]);
      assert.match(text(view.container), notice);
      assert.equal(printedSheets.length, 0);
      assert.equal(server.issued, undefined);

      await press(byAria(view.container, "Fechar documento"), "Fechar documento");
      server.issued = [existing];
      await press(byAria(view.container, "Emitir autorização de transporte"), "Abrir com emissão anterior");
      await press(byAria(view.container, "Imprimir autorização de transporte"), "Reimprimir");
      assert.deepEqual(issueBodies, [{}, { documentId: existing.documentId, version: existing.version }]);
      assert.equal(printedSheets.length, 1);
      assert.match(printedSheets[0], /ANT1G00/);
      assert.equal(timeline.some((entry) => entry.startsWith("GET /parties/")), false);
      assert.equal(timeline.includes(`POST ${BASE}/transport-authorization/prints`), false);
    } finally {
      await view.unmount();
    }
  }
});

test("T-12D-01 emitir de novo envia corpo vazio com a sessão mínima", async () => {
  seed(["impound:read", "release:process", "screen:patios:termos:imprimir"]);
  decodeGate = null;
  const existing = issuedDocument("TRANSPORT_AUTHORIZATION", "doc-guardado", "ANT1G00", "2026-12-10T15:00:00.000Z");
  installFetch({ document: [200], print: [201], list: [200], issued: [existing] });
  const view = await mount(panelView());
  try {
    await openPanel(view);
    await press(byAria(view.container, "Emitir autorização de transporte"), "Abrir autorização");
    await press(byAria(view.container, "Emitir de novo autorização de transporte"), "Emitir de novo");
    assert.equal(printedSheets.length, 1, transportRejections.join(", "));
    assert.deepEqual(issueBodies, [{}]);
    assert.match(printedSheets[0], /NOV1A00/);
    assert.equal(timeline.some((entry) => entry.startsWith("GET /parties/")), false);
  } finally {
    await view.unmount();
  }
});

test("CA-2812-M02-12D chave de tela sem release não mostra ação de transporte", async () => {
  seed(["impound:read", "screen:patios:termos:imprimir"]);
  installFetch({ document: [200], print: [201], list: [200], listItems: ITEMS });
  const view = await mount(panelView());
  try {
    await openPanel(view);
    assert.equal(byAria(view.container, "Emitir autorização de transporte"), undefined);
    const [row] = all(view.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
    await press(row, "registro antigo de transporte");
    assert.equal(buttonByText(view.container, "Imprimir de novo"), undefined);
    assert.equal(printedSheets.length, 0);
    assert.equal(timeline.some((entry) => entry.includes("/transport-authorization") || entry.includes(DOCUMENTS)), false);
  } finally {
    await view.unmount();
  }
});

test("histórico: termos emitidos só são lidos a pedido e a reimpressão manda o documento escolhido", async () => {
  seed(["impound:read", "release:process"]);
  decodeGate = null;
  const older = issuedDocument("DRIVER_TERM", "doc-antigo", "ANT1G00", "2026-12-10T15:00:00.000Z");
  const newer = issuedDocument("DRIVER_TERM", "doc-novo", "NOV2A00", "2026-12-20T15:00:00.000Z");
  installFetch({ document: [200], print: [201], list: [200], issued: [newer, older], reprint: older });
  const view = await mount(panelView());
  try {
    await openPanel(view);
    assert.equal(timeline.includes(`GET /impound-processes/${PID}/documents`), false, "abrir o painel não lê o histórico");
    const button = (label: RegExp) => all(view.container, (el) => el.localName === "button" && label.test(text(el)))[0];
    await press(button(/Termos emitidos/), "Termos emitidos");
    assert.equal(timeline.filter((entry) => entry === `GET ${DOCUMENTS}`).length, 1);
    assert.equal(timeline.some((entry) => entry.startsWith(`GET ${DOCUMENTS}/`)), false, "abrir histórico só lê metadados");
    const rows = all(view.container, (el) => el.localName === "tr" && /Termo do condutor/.test(text(el)) && /10\/12\/2026/.test(text(el)));
    assert.equal(rows.length, 1);
    await press(rows[0], "abrir a emissão antiga");
    await press(button(/Reimprimir/), "Reimprimir");
    await press(byAria(view.container, "Imprimir termo do condutor"), "Imprimir");
    assert.deepEqual(issueBodies, [{ documentId: "doc-antigo", version: 1 }]);
  } finally {
    await view.unmount();
  }
});

test("D-HISTORICO-POR-PROCESSO só abre o histórico do novo processo após nova ação", async () => {
  seed(["impound:read", "release:process"]);
  installFetch({ document: [200], print: [201], list: [200] });
  const nextId = "550e8400-e29b-41d4-a716-446655440001";
  const nextDocuments = "GET /impound-processes/" + nextId + "/documents";
  const view = await mount(panelView());
  try {
    await openPanel(view);
    await press(buttonByText(view.container, "Termos emitidos"), "Termos emitidos");
    assert.equal(timeline.filter((entry) => entry === "GET " + DOCUMENTS).length, 1);

    await view.rerender(panelView("ACTIVE_CUSTODY", nextId));
    assert.equal(timeline.includes(nextDocuments), false, "o histórico do novo processo ainda não foi solicitado");
    await openPanel(view);
    assert.equal(timeline.includes(nextDocuments), false, "abrir o painel não consulta os termos");
    await press(buttonByText(view.container, "Termos emitidos"), "Termos emitidos do novo processo");
    assert.equal(timeline.filter((entry) => entry === nextDocuments).length, 1);
  } finally {
    await view.unmount();
  }
});

test("T-12D-HIST-01 a impressão antiga abre a versão vinculada, mesmo com outra vigente", async () => {
  seed(["impound:read", "release:process"]);
  decodeGate = null;
  const first = issuedDocument("DRIVER_TERM", "doc-historico", "ANT1G00", "2026-12-10T15:00:00.000Z");
  const latest = { ...issuedDocument("DRIVER_TERM", first.documentId, "NOV2A00", "2026-12-20T15:00:00.000Z"), version: 2 };
  const linked = { ...ITEMS[1], term: { documentId: first.documentId, version: 1 } };
  installFetch({ document: [200], print: [201], list: [200], listItems: [linked], issued: [latest, first] });
  const view = await mount(panelView());
  try {
    await openPanel(view);
    const [row] = all(view.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
    assert.match(text(row), /Termo do condutor.*Versão 1/);
    await press(row, "abrir registro de impressão");
    await press(buttonByText(view.container, "Imprimir de novo"), "reimprimir");
    await press(byAria(view.container, "Imprimir termo do condutor"), "confirmar impressão");
    assert.deepEqual(issueBodies, [{ documentId: first.documentId, version: 1 }]);
    assert.match(printedSheets[0], /ANT1G00/);
  } finally {
    await view.unmount();
  }
});


test("T-12D-G1 via sem vínculo explica a falta da cópia e nunca imprime outro termo", async () => {
  seed(["impound:read", "release:process"]);
  const current = { ...issuedDocument("DRIVER_TERM", "doc-atual", "NOV2A00", "2026-12-20T15:00:00.000Z"), version: 2 };
  installFetch({ document: [200], print: [201], list: [200], listItems: [driverPrint], issued: [current] });
  const view = await mount(panelView());
  try {
    await openPanel(view);
    const [row] = all(view.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
    await press(row, "via sem vínculo");
    const reprint = buttonByText(view.container, "Imprimir de novo");
    if (reprint) {
      await press(reprint, "ação indevida da via sem vínculo");
      await press(byAria(view.container, "Imprimir termo do condutor"), "confirmar a via escolhida pela ação");
    }
    assert.deepEqual(issueBodies, []);
    assert.deepEqual(printedSheets, []);
    assert.equal(Boolean(reprint), false);
    assert.match(text(view.container), /Esta via não guarda uma cópia para reimprimir/);
  } finally {
    await view.unmount();
  }
});

for (const [personalData, canReadPersonal, expected] of [
  [true, false, false], [true, true, true], [false, false, true],
] as const) {
  test(`T-12D-TERMOS-PII dados pessoais=${personalData}, permissão=${canReadPersonal}`, async () => {
    seed(["impound:read", "release:process", "screen:patios:termos:imprimir",
      ...(canReadPersonal ? ["parties:read_personal"] : [])]);
    const document = issuedDocument("TRANSPORT_AUTHORIZATION", "doc-transporte", "TRA1A00", "2026-12-20T15:00:00.000Z");
    document.payload.documentFields.personalData = personalData;
    document.payload.documentFields.party = { id: "parte", name: "Pessoa de exemplo" };
    installFetch({ document: [200], print: [201], list: [200], issued: [document] });
    const view = await mount(panelView());
    try {
      await openPanel(view);
      await press(buttonByText(view.container, "Termos emitidos"), "Termos emitidos");
      const [row] = all(view.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
      await press(row, "autorização emitida");
      assert.equal(Boolean(buttonByText(view.container, "Reimprimir")), expected);
      assert.equal(timeline.some((entry) => entry.startsWith("GET " + DOCUMENTS + "/")), false);
    } finally {
      await view.unmount();
    }
  });
}

const transportPrintAccessCases = [
  { name: "T-12D-HIST-04 sem a chave de termos", screen: [], withPersonalData: false },
  { name: "T-12D-HIST-05 sem acesso aos dados pessoais guardados na via", screen: ["screen:patios:termos:imprimir"], withPersonalData: true },
];
for (const item of transportPrintAccessCases) {
  test(item.name + " oculta a reimpressão da autorização vinculada", async () => {
    seed(["impound:read", "release:process", ...item.screen]);
    const linked = {
      ...ITEMS[0], withPersonalData: item.withPersonalData, term: { documentId: "transporte-autorizado", version: 2 },
    };
    installFetch({ document: [200], print: [201], list: [200], listItems: [linked] });
    const view = await mount(panelView());
    try {
      await openPanel(view);
      const [row] = all(view.container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
      await press(row, "abrir via de transporte vinculada");
      assert.equal(buttonByText(view.container, "Imprimir de novo"), undefined);
      assert.equal(timeline.some((entry) => entry.startsWith("GET " + DOCUMENTS)), false);
    } finally {
      await view.unmount();
    }
  });
}

// Termo de liberação judicial: o servidor grava na saída; a tela tem de abrir e imprimir a folha guardada.
function judicialDocument(payload: Record<string, unknown> = {}) {
  const base = issuedDocument("JUDICIAL_RELEASE_TERM", "doc-judicial", "JUD1C00", "2026-12-20T15:00:00.000Z");
  return { ...base, payload: {
    title: "TERMO DE LIBERAÇÃO DE VEÍCULO REMOVIDO AO PÁTIO", vehiclePlate: "JUD1C00", vehicleBrand: "Marca", vehicleModel: "Modelo",
    enteredAt: "2026-12-01T15:00:00.000Z", officerName: "Oficial de Exemplo", officerFunctionalId: "MAT-123", yardName: "Pátio de Exemplo",
    courtCaseNumber: "0001234-56.2026.8.00.0001", courtName: "1ª Vara Cível", orderReference: "Ordem 77", debtOpenAmount: "1234.50",
    exitAt: "2026-12-20T15:00:00.000Z", ...payload,
  } } as ImpoundProcessDocument;
}
const judicialSheet = () => elements(dom.doc.body, (el) => el.getAttribute("class") === "termo-judicial-print").map((el) => text(el)).join("|");

test("termo judicial: a saída por ordem judicial oferece o termo num clique e a folha traz o que foi guardado", async () => {
  seed(["impound:read"]);
  decodeGate = null;
  installFetch({ document: [200], print: [201], list: [200], issued: [judicialDocument()], money: { chargingRead: true, nonDebtMoneyRead: false, commitmentTermRead: false } });
  const view = await mount(panelView("RELEASED_BY_COURT"));
  try {
    await press(buttonByText(view.container, "Termo de liberação judicial"), "abrir o termo judicial");
    const sheet = judicialSheet();
    for (const expected of ["JUD1C00", "Oficial de Exemplo", "MAT-123", "(Liberado por Ordem Judicial)", "Saldo Devedor: R$ 1.234,50", "Data da Saída: 20/12/2026"]) {
      assert.ok(sheet.includes(expected), `a folha traz ${expected}`);
    }
    assert.equal(sheet.includes("RECIBO de quitação"), false, "termo judicial não é recibo");
    assert.ok(text(dom.doc.body).includes("0001234-56.2026.8.00.0001"), "o número do processo aparece na tela");
    await press(buttonByText(dom.doc.body, "Imprimir"), "Imprimir");
    assert.equal(timeline.filter((entry) => entry === "PRINT").length, 1);
    assert.equal(timeline.some((entry) => entry.startsWith("POST")), false, "abrir e imprimir não grava nada");
  } finally {
    await view.unmount();
  }
});

test("termo judicial: aparece em Termos emitidos com o botão de abrir a versão guardada", async () => {
  seed(["impound:read"]);
  installFetch({ document: [200], print: [201], list: [200], issued: [judicialDocument()] });
  const view = await mount(panelView("CLOSED"));
  try {
    assert.equal(Boolean(buttonByText(view.container, "Termo de liberação judicial")), false, "o atalho é só da saída judicial");
    await openPanel(view);
    await press(buttonByText(view.container, "Termos emitidos"), "Termos emitidos");
    const [row] = all(view.container, (el) => el.localName === "tr" && /Termo de liberação judicial/.test(text(el)));
    await press(row, "termo judicial");
    await press(buttonByText(view.container, "Abrir e imprimir"), "Abrir e imprimir");
    assert.ok(timeline.includes(`GET ${DOCUMENTS}/doc-judicial/versions/1`));
    assert.match(judicialSheet(), /JUD1C00/);
  } finally {
    await view.unmount();
  }
});

test("termo judicial: valor oculto não vira zero, e retrato incompleto não é impresso", async () => {
  seed(["impound:read"]);
  for (const [payload, expected] of [[{ debtOpenAmount: null }, "Valor não disponível para o seu perfil"], [{ courtName: "" }, null]] as const) {
    installFetch({ document: [200], print: [201], list: [200], issued: [judicialDocument(payload)] });
    const view = await mount(panelView("RELEASED_BY_COURT"));
    try {
      await press(buttonByText(view.container, "Termo de liberação judicial"), "abrir");
      if (expected) {
        assert.ok(judicialSheet().includes(expected));
        assert.ok(judicialSheet().includes("(Liberado por Ordem Judicial)"));
      } else {
        assert.equal(judicialSheet(), "");
        assert.match(text(dom.doc.body), /Termo incompleto/);
      }
    } finally {
      await view.unmount();
    }
  }
});

test("B1 termo de vistoria de saída só é oferecido com a prova completa; sem ela, diz o que falta", async () => {
  seed(["impound:read", "release:process", "screen:patios:termos:imprimir"]);
  for (const proof of ["missing_exit", "satisfied"] as const) {
    installFetch({ list: [200] });
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("yard-checklist-comparison")
        ? new Response(JSON.stringify({ data: { state: "comparable", differences: [], acknowledgementStatus: "pending", hasRelease: true, exitProofStatus: proof } }), { status: 200, headers: { "content-type": "application/json" } })
        : inner(input, init)) as typeof fetch;
    const view = await mount(panelView());
    await openPanel(view);
    await settle();
    const button = buttonByText(view.container, "Termo de vistoria de saída");
    if (proof === "satisfied") assert.ok(button, "com a prova completa o botão aparece");
    else {
      assert.equal(button, undefined);
      assert.match(text(view.container), /Termo de vistoria de saída indisponível: vistoria de saída ainda não feita/);
    }
    await view.unmount();
  }
});

test("B2 sem entrada confirmada não há oferta de documento de saída, e o painel diz por quê", async () => {
  seed(["impound:read", "release:process", "screen:patios:termos:imprimir"]);
  installFetch({ list: [200] });
  const view = await mount(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ExitDocumentsPanel, { processId: PID, processStatus: "ACTIVE_CUSTODY", enteredAt: null, context: {} }))))));
  await openPanel(view);
  await settle();
  assert.equal(byAria(view.container, "Emitir autorização de transporte"), undefined);
  assert.match(text(view.container), /entrada do veículo ainda não foi confirmada/);
  await view.unmount();
});
