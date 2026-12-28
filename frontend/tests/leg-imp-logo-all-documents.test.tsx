// B-LEG-IMPRESSOS-F2b (Emendas 4 e 5: E4.1, E5.3, §14.6) — o LOGO nos três documentos impressos fora do termo
// (modal do dossiê com o dossiê impresso, e notificação ao proprietário), carregado À PARTE do cadastro:
//   T-logo-web-01 — com os cadastros do pátio e da filial negados (403) e a rota binária do pátio em 200, cada consumidor
//                   faz UMA busca da imagem e a desenha; matriz do timbre padrão da E5.3 (fallback e alt);
//   T-logo-web-02 — Imprimir espera a imagem decodificar (promessa controlada, sem sleep); 404/500/erro de decode
//                   liberam a impressão sem imagem e revogam a URL criada; o hook cadastral em modo external não busca
//                   imagem nenhuma;
//   T-logo-web-03 — trocar de contexto/pátio não conserva a marca anterior em quadro nenhum; URLs revogadas na troca e
//                   na desmontagem; só leituras (GET) na rede.
// A borda de rede (fetch) e a decodificação (Image) são os únicos dublês. Dados fictícios (repositório público).

import assert from "node:assert/strict";
import test from "node:test";

import type { Branch } from "../../src/modules/branches/branch.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

// ----------------------------------------- URLs de objeto contadas e revogações -----------------------------------------
let createdUrls: string[] = [];
let revokedUrls: string[] = [];
const urlWithObjectUrls = URL as unknown as { createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void };
urlWithObjectUrls.createObjectURL = () => {
  const url = `blob:logo-${createdUrls.length + 1}`;
  createdUrls.push(url);
  return url;
};
urlWithObjectUrls.revokeObjectURL = (url: string) => {
  revokedUrls.push(url);
};

// ------------------------------------------- Decodificação controlada (Image) -------------------------------------------
type Deferred = { readonly promise: Promise<void>; readonly resolve: () => void; readonly reject: (error: Error) => void };
function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
// "auto" decodifica na hora; "manual" deixa cada decodificação pendente até o teste decidir; "fail" rejeita.
let decodeMode: "auto" | "manual" | "fail" = "auto";
let pendingDecodes = new Map<string, Deferred>();
let decodeCalls: string[] = [];
class ControlledImage {
  src = "";
  decode(): Promise<void> {
    decodeCalls.push(this.src);
    if (decodeMode === "auto") return Promise.resolve();
    if (decodeMode === "fail") return Promise.reject(new Error("imagem ilegível"));
    const pending = deferred();
    pendingDecodes.set(this.src, pending);
    return pending.promise;
  }
}
(globalThis as unknown as { Image: unknown }).Image = ControlledImage;

let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { MemoryRouter } = await import("react-router-dom");
const { toBranchDto } = await import("../../src/modules/branches/branch.dto");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { DossiePrintDocument } = await import("../src/modules/patios/processes/components/DossiePrintDocument");
const { VehicleDossieModal } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { NotificacaoProprietarioPrint } = await import("../src/modules/patios/notifications/components/NotificacaoProprietarioDocument");
const { adaptBranchResponse } = await import("../src/modules/registry/branches/branches.adapter");
const { loadIssuingBranch, loadIssuingLogo, useIssuingLogo } = await import("../src/modules/registry/branches/useIssuingBranch");
const { BranchLetterhead } = await import("../src/modules/registry/branches/components/BranchLetterhead");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async () => {
  for (let step = 0; step < 10; step += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// ============================================ Fixtures (fictícias) ============================================

const TENANT_ID = "ten-org-logo";
const ORG_NAME = "Organização de Teste";
const NOW = new Date("2026-12-01T00:00:00.000Z");
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const PROCESS_A = "550e8400-e29b-41d4-a716-446655440001";
const PROCESS_B = "550e8400-e29b-41d4-a716-446655440002";

function makeBranch(overrides: Partial<Branch> & Pick<Branch, "id" | "name" | "code">): Branch {
  return {
    tenantId: TENANT_ID,
    kind: "FILIAL",
    status: "active",
    cnpj: null,
    tradeName: null,
    stateRegistration: null,
    phone: null,
    companyEmail: null,
    postalCode: null,
    street: null,
    number: null,
    complement: null,
    district: null,
    city: null,
    cityIbge: null,
    state: null,
    contactName: null,
    contactEmail: null,
    contactPhone: null,
    accountantName: null,
    accountantEmail: null,
    accountantPhone: null,
    logoAttachmentId: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const FILIAL = makeBranch({
  id: "fil-a",
  name: "Matriz Exemplo",
  code: "MTZ",
  cnpj: "11222333000181",
  tradeName: "Pátio Exemplo",
  phone: "(11) 0000-0000",
  companyEmail: "contato@patio.example",
  street: "Rua Exemplo",
  number: "100",
  district: "Centro",
  city: "Cidade Exemplo",
  state: "SP",
  logoAttachmentId: "att-logo-a",
});

function processData(id: string, yardId: string) {
  return {
    id,
    vehiclePlate: "ABC1D23",
    vehicleUnidentified: false,
    yardId,
    profileId: "prof-1",
    status: "ACTIVE_CUSTODY",
    enteredAt: "2026-07-20T10:00:00.000Z",
    originAuthority: "Autoridade Exemplo",
    custodySeqHead: 3,
    createdAt: "2026-07-20T10:00:00.000Z",
    updatedAt: "2026-07-20T12:00:00.000Z",
    vehicleChassis: "9BWZZZ000XX000000",
    vehicleBrand: "Marca X",
    vehicleModel: "Modelo Y",
    vehicleColor: "Prata",
    incidentReportNumber: "RO-0001",
    legalBasis: "Art. 271 CTB",
  };
}

type ServerState = {
  /** Status do cadastro do pátio e da filial (403 = perfil sem `yard:read`/`branches:read`). */
  readonly registryStatus: number;
  /** Status da rota binária do logo por pátio. */
  readonly logoStatus: number;
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

let calls: string[] = [];
function installFetch(state: ServerState) {
  calls = [];
  createdUrls = [];
  revokedUrls = [];
  decodeCalls = [];
  pendingDecodes = new Map();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    const path = new URL(`http://x${raw}`).pathname;
    calls.push(`${method} ${path}`);
    if (method !== "GET") return apiError(405, "metodo_nao_previsto");
    if (path === `/impound-processes/${PROCESS_A}`) return json(200, { data: processData(PROCESS_A, "yard-1") });
    if (path === `/impound-processes/${PROCESS_B}`) return json(200, { data: processData(PROCESS_B, "yard-2") });
    if (/^\/impound-processes\/[^/]+\/issuing-letterhead$/.test(path)) {
      return json(200, {
        data: {
          source: "BRANCH",
          displayName: path.includes(PROCESS_B) ? "Pátio Exemplo B" : "Pátio Exemplo",
          cnpj: FILIAL.cnpj,
          phone: FILIAL.phone,
          companyEmail: FILIAL.companyEmail,
          address: { postalCode: FILIAL.postalCode, street: FILIAL.street, number: FILIAL.number, district: FILIAL.district, city: FILIAL.city, state: FILIAL.state },
        },
      });
    }
    const byYard = /^\/branches\/logo-by-yard\/([^/]+)$/.exec(path);
    if (byYard) {
      if (state.logoStatus !== 200) return apiError(state.logoStatus, state.logoStatus === 404 ? "logo_not_found" : "logo_error");
      return new Response(PNG_BYTES.slice() as BodyInit, { status: 200, headers: { "content-type": "image/png" } });
    }
    const yard = /^\/yards\/([^/]+)$/.exec(path);
    if (yard) {
      return state.registryStatus === 200 ? json(200, { data: { id: yard[1], name: "Pátio Exemplo 1", branchId: "fil-a" } }) : apiError(state.registryStatus, "forbidden");
    }
    if (/^\/branches\/fil-a\/logo$/.test(path)) {
      return new Response(PNG_BYTES.slice() as BodyInit, { status: 200, headers: { "content-type": "image/png" } });
    }
    if (path === "/branches/fil-a") {
      return state.registryStatus === 200 ? json(200, { data: toBranchDto(FILIAL) }) : apiError(state.registryStatus, "forbidden");
    }
    // As demais leituras do processo respondem vazio: o dossiê só imprime com todas concluídas.
    if (/^\/impound-processes\/[^/]+\/(events|verify|custody-history)$/.test(path)) return json(200, { data: null, items: [] });
    if (/^\/yards(\/[^/]+\/occupancy)?$/.test(path)) return json(200, { data: [], items: [] });
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

const REGISTRY_DENIED: ServerState = { registryStatus: 403, logoStatus: 200 };
const REGISTRY_OK: ServerState = { registryStatus: 200, logoStatus: 200 };

function seed(permissions: readonly string[]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["operator" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: ORG_NAME,
      tenantStatus: "active",
      role: "operator",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "tenant",
    }),
  );
}

// ============================================== Arnês de DOM mínimo ==============================================

const h = React.createElement;
const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const logos = (root: MiniDomNode) => all(root, (el) => el.localName === "img" && el.getAttribute("data-branch-logo") !== null);
const byAria = (root: MiniDomNode, label: string) => all(root, (el) => el.getAttribute("aria-label") === label)[0];
const isDisabled = (el: MiniDomElement | undefined) => {
  assert.ok(el, "botão presente");
  return Boolean(propsOf(el).disabled);
};
const binaryCalls = () => calls.filter((call) => call.startsWith("GET /branches/logo-by-yard/"));
const registryBinaryCalls = () => calls.filter((call) => /^GET \/branches\/[^/]+\/logo$/.test(call));
const dossiePrint = () => all(dom.doc.body, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("dossie-print"));

// Montagens vivas: um caso que falha no meio não deixa a sua árvore no <body> para o caso seguinte.
const liveViews = new Set<{ readonly unmount: () => Promise<void> }>();
test.beforeEach(async () => {
  for (const view of [...liveViews]) await view.unmount();
});

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node);
  });
  const view = {
    container,
    rerender: async (next: React.ReactElement) => {
      await act(async () => {
        root.render(next);
      });
    },
    unmount: async () => {
      if (!liveViews.delete(view)) return;
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
  liveViews.add(view);
  return view;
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

const CTX = {};
const dossieModal = () =>
  h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(VehicleDossieModal, { processId: PROCESS_A, onClose: () => undefined })))));
const notificacao = (processId: string, fallbackName?: string) =>
  h(NotificacaoProprietarioPrint, { context: CTX, processId, recipientLabel: "Destinatário Exemplo", fallbackName, onClose: () => undefined });

const READY_BRANCH = { status: "ready", branch: adaptBranchResponse({ data: toBranchDto(FILIAL) })!, logoUrl: null } as const;
const READY_BRANCH_OLD_LOGO = { ...READY_BRANCH, logoUrl: "blob:logo-do-cadastro" } as const;
const LOGO_READY = { status: "ready", logoUrl: "blob:logo-externo" } as const;
const DOSSIE_PROPS = {
  process: { ...processData(PROCESS_A, "yard-1"), statusLabel: "Custódia ativa", frozenAt: null, custodyHashHead: "seal-head-01" } as never,
  issuedAt: "2026-07-25T14:30:00.000Z",
  yardName: "Pátio Exemplo 1",
  currentSpot: null,
  inspection: null,
  verify: null,
  events: [],
  statement: null,
  canReadChecklist: false,
  checklistRuns: [],
  historyItems: [],
} as const;

// ============================== T-logo-web-01 — logo nos três consumidores sem cadastro ==============================

test("T-logo-web-01: cadastros negados (403) e rota binária 200 — o modal do dossiê busca a imagem UMA vez e o dossiê impresso a desenha", async () => {
  seed(["impound:read"]);
  installFetch(REGISTRY_DENIED);
  decodeMode = "auto";
  const view = await mount(dossieModal());
  await settle();
  assert.deepEqual(calls.filter((call) => call.endsWith("/issuing-letterhead")), [`GET /impound-processes/${PROCESS_A}/issuing-letterhead`]);
  assert.equal(calls.some((call) => /^GET \/(yards|branches)\/[^/]+$/.test(call)), false, "nenhum cadastro é consultado");
  assert.deepEqual(binaryCalls(), ["GET /branches/logo-by-yard/yard-1"], "uma busca binária pelo carregador do logo");
  assert.deepEqual(registryBinaryCalls(), [], "nenhuma busca binária pelo cadastro");
  const [printDoc] = dossiePrint();
  assert.ok(printDoc, "o dossiê impresso está montado");
  const [logo] = logos(printDoc);
  assert.ok(logo, "o dossiê impresso traz a imagem mesmo sem o cadastro da filial");
  assert.equal(logo.getAttribute("src"), "blob:logo-1");
  assert.equal(logo.getAttribute("alt"), "Logo de Pátio Exemplo");
  const head = all(printDoc, (el) => el.getAttribute("data-doc-letterhead") !== null)[0];
  assert.equal(head?.getAttribute("data-doc-letterhead"), "filial");
  assert.match(text(head), /Pátio Exemplo/);
  assert.match(text(printDoc), /CNPJ 11\.222\.333\/0001-81/, "o timbre estreito traz o dado autorizado");
  assert.ok(calls.every((call) => call.startsWith("GET ")), "só leituras");
  await view.unmount();
});

test("T-logo-web-01: cadastros negados (403) e rota binária 200 — a notificação busca a imagem UMA vez e a desenha, com e sem nome", async () => {
  for (const fallbackName of [ORG_NAME, undefined]) {
    installFetch(REGISTRY_DENIED);
    decodeMode = "auto";
    const view = await mount(notificacao(PROCESS_A, fallbackName));
    await settle();
    assert.deepEqual(binaryCalls(), ["GET /branches/logo-by-yard/yard-1"], "uma busca binária pelo carregador do logo");
    assert.deepEqual(registryBinaryCalls(), [], "nenhuma busca binária pelo cadastro");
    const [logo] = logos(view.container);
    assert.ok(logo, `a notificação traz a imagem sem o cadastro (nome: ${fallbackName ?? "ausente"})`);
    assert.equal(logo.getAttribute("src"), "blob:logo-1");
    assert.equal(logo.getAttribute("alt"), "Logo de Pátio Exemplo");
    const head = all(view.container, (el) => el.getAttribute("data-doc-letterhead") !== null)[0];
    assert.equal(head?.getAttribute("data-doc-letterhead"), "filial");
    assert.match(text(head), /Pátio Exemplo/);
    assert.equal(isDisabled(byAria(view.container, "Imprimir notificação")), false, "decidida a marca, Imprimir libera");
    assert.ok(calls.every((call) => call.startsWith("GET ")), "só leituras: carregar o logo não envia notificação");
    await view.unmount();
  }
});

test("T-logo-web-01: DossiePrintDocument — cadastro indisponível com logo pronto desenha a imagem; sem logo, o nome antigo", () => {
  const withName = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, orgName: ORG_NAME, issuingBranch: { status: "unavailable" }, printLogo: LOGO_READY }));
  assert.match(withName, /<img[^>]*src="blob:logo-externo"/);
  assert.match(withName, /alt="Logo do emitente"/);
  assert.match(withName, /data-doc-letterhead="organizacao"/);
  assert.match(withName, new RegExp(`${ORG_NAME}</p>`));

  const withoutName = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, orgName: null, issuingBranch: { status: "unavailable" }, printLogo: LOGO_READY }));
  assert.match(withoutName, /<img[^>]*src="blob:logo-externo"/, "sem nome, a imagem não some");

  const cadastroAusente = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, orgName: ORG_NAME, printLogo: LOGO_READY }));
  assert.match(cadastroAusente, /<img[^>]*src="blob:logo-externo"/, "cadastro omitido + logo pronto: imagem");

  const semLogo = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, orgName: ORG_NAME, issuingBranch: { status: "unavailable" }, printLogo: { status: "unavailable" } }));
  assert.doesNotMatch(semLogo, /data-branch-logo|data-doc-letterhead/);
  assert.match(semLogo, new RegExp(`${ORG_NAME}</p>`), "sem logo, o nome da organização como antes");

  const nada = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, orgName: null, issuingBranch: { status: "unavailable" }, printLogo: { status: "unavailable" } }));
  assert.doesNotMatch(nada, /data-branch-logo|data-doc-letterhead/);
});

test("T-logo-web-01: matriz E5.3 do timbre padrão — fallback, alt e nenhuma ressurreição do logo do cadastro", () => {
  const render = (props: Record<string, unknown>) => renderToString(h(BranchLetterhead as never, props));
  for (const state of [{ status: "unavailable" }, { status: "idle" }, { status: "loading" }]) {
    // cadastro indisponível + logo externo pronto + nome
    const a = render({ state, printLogo: LOGO_READY, fallbackName: ORG_NAME });
    assert.match(a, /<div[^>]*data-doc-letterhead="organizacao"/, `${state.status}: wrapper organizacao`);
    assert.match(a, /<img[^>]*src="blob:logo-externo"[^>]*alt="Logo do emitente"[^>]*width="120"[^>]*height="48"[^>]*style="object-fit:contain;max-height:48px"/);
    assert.match(a, new RegExp(`<p[^>]*>${ORG_NAME}</p>`));
    assert.doesNotMatch(a, /CNPJ|Rua Exemplo|Tel\./, "nenhum dado cadastral");
    // cadastro indisponível + logo externo pronto, sem nome: imagem, sem texto vazio, nunca null
    const b = render({ state, printLogo: LOGO_READY });
    assert.match(b, /<img[^>]*src="blob:logo-externo"[^>]*alt="Logo do emitente"/, `${state.status}: sem nome, a imagem não some`);
    assert.doesNotMatch(b, /<p/);
  }
  // cadastro indisponível + logo não pronto (ou omitido) + nome: nome, sem imagem
  for (const printLogo of [undefined, { status: "loading" }, { status: "unavailable" }, { status: "idle" }]) {
    const c = render({ state: { status: "unavailable" }, printLogo, fallbackName: ORG_NAME });
    assert.doesNotMatch(c, /<img/);
    assert.match(c, new RegExp(`${ORG_NAME}</p>`));
    // sem nome: nada
    assert.equal(render({ state: { status: "unavailable" }, printLogo }), "");
  }
  // cadastro pronto + logo externo pronto: a imagem externa, com nome e dados do cadastro autorizado
  const d = render({ state: READY_BRANCH_OLD_LOGO, printLogo: LOGO_READY });
  assert.match(d, /<div[^>]*data-doc-letterhead="filial"/);
  assert.match(d, /<img[^>]*src="blob:logo-externo"[^>]*alt="Logo de Pátio Exemplo"/);
  assert.match(d, /CNPJ (?:<!-- -->)?11\.222\.333\/0001-81/);
  // cadastro pronto + logo externo fornecido mas não pronto: sem imagem, sem voltar à do cadastro, textos preservados
  for (const printLogo of [{ status: "loading" }, { status: "unavailable" }, { status: "idle" }]) {
    const e = render({ state: READY_BRANCH_OLD_LOGO, printLogo });
    assert.doesNotMatch(e, /<img|blob:logo-do-cadastro/, `logo externo ${printLogo.status}: nunca a imagem do cadastro`);
    assert.match(e, /Pátio Exemplo/);
  }
  // cadastro pronto + logo externo omitido: comportamento anterior (a imagem do cadastro)
  assert.match(render({ state: READY_BRANCH_OLD_LOGO }), /<img[^>]*src="blob:logo-do-cadastro"/);
});

// ================================= T-logo-web-02 — a impressão aguarda a decodificação =================================

test("T-logo-web-02: notificação — logo pendente de decode bloqueia Imprimir; decodificado, libera com a imagem", async () => {
  installFetch(REGISTRY_OK);
  decodeMode = "manual";
  printCalls = 0;
  const view = await mount(notificacao(PROCESS_A, ORG_NAME));
  await settle();
  assert.deepEqual(binaryCalls(), ["GET /branches/logo-by-yard/yard-1"], "uma busca da imagem pelo carregador");
  assert.deepEqual(registryBinaryCalls(), [], "o cadastro em modo external não busca imagem");
  assert.ok(calls.includes(`GET /impound-processes/${PROCESS_A}/issuing-letterhead`), "o texto vem da leitura estreita");
  assert.ok(!calls.includes("GET /branches/fil-a"), "o cadastro não é lido para o timbre");
  assert.deepEqual([...pendingDecodes.keys()], ["blob:logo-1"], "a decodificação está pendente");
  assert.equal(isDisabled(byAria(view.container, "Imprimir notificação")), true, "logo pendente: Imprimir bloqueado");
  assert.equal(logos(view.container).length, 0, "nenhuma imagem antes de decodificar");

  await act(async () => pendingDecodes.get("blob:logo-1")!.resolve());
  await settle();
  const button = byAria(view.container, "Imprimir notificação");
  assert.equal(isDisabled(button), false, "decodificado: Imprimir libera");
  const [logo] = logos(view.container);
  assert.equal(logo?.getAttribute("src"), "blob:logo-1");
  assert.equal(logo?.getAttribute("alt"), "Logo de Pátio Exemplo");
  await press(button, "Imprimir notificação");
  assert.equal(printCalls, 1);
  assert.ok(calls.every((call) => call.startsWith("GET ")), "imprimir não envia nem grava notificação");
  await view.unmount();
  assert.ok(revokedUrls.includes("blob:logo-1"), "desmontar revoga a URL");
});

test("T-logo-web-02: modal do dossiê — logo pendente de decode bloqueia o Imprimir do dossiê; decodificado, libera", async () => {
  seed(["impound:read"]);
  installFetch(REGISTRY_OK);
  decodeMode = "manual";
  const view = await mount(dossieModal());
  await settle();
  assert.deepEqual(binaryCalls(), ["GET /branches/logo-by-yard/yard-1"]);
  assert.deepEqual(registryBinaryCalls(), [], "o cadastro em modo external não busca imagem");
  assert.equal(isDisabled(byAria(dom.doc.body, "Imprimir ou salvar o dossiê")), true, "logo pendente: Imprimir bloqueado");
  await act(async () => pendingDecodes.get("blob:logo-1")!.resolve());
  await settle();
  assert.equal(isDisabled(byAria(dom.doc.body, "Imprimir ou salvar o dossiê")), false, "decodificado: Imprimir libera");
  assert.equal(logos(dossiePrint()[0]!)[0]?.getAttribute("src"), "blob:logo-1");
  await view.unmount();
});

test("T-logo-web-02: 404, 500 e erro de decode liberam a impressão sem imagem; a URL criada é revogada no erro", async () => {
  for (const [label, server, mode] of [
    ["404", { registryStatus: 403, logoStatus: 404 }, "auto"],
    ["500", { registryStatus: 403, logoStatus: 500 }, "auto"],
    ["decode", { registryStatus: 403, logoStatus: 200 }, "fail"],
  ] as const) {
    installFetch(server);
    decodeMode = mode;
    const view = await mount(notificacao(PROCESS_A, ORG_NAME));
    await settle();
    assert.deepEqual(binaryCalls(), ["GET /branches/logo-by-yard/yard-1"], `${label}: uma tentativa, sem nova tentativa automática`);
    assert.equal(logos(view.container).length, 0, `${label}: sem imagem`);
    assert.equal(isDisabled(byAria(view.container, "Imprimir notificação")), false, `${label}: a impressão não fica presa`);
    assert.match(text(view.container), /Pátio Exemplo/, `${label}: o timbre textual independe da imagem`);
    if (label === "decode") assert.deepEqual(revokedUrls, ["blob:logo-1"], "decode falhou: a URL criada é revogada");
    else assert.deepEqual(createdUrls, [], `${label}: nenhuma URL criada`);
    await view.unmount();
  }
});

test("T-logo-web-02: carregadores — uma busca e uma decodificação por carga; o cadastro em external não busca imagem", async () => {
  const fetched: string[] = [];
  const decoded: string[] = [];
  const logoDeps = {
    fetchYardLogoObjectUrl: async (_context: unknown, yardId: string) => {
      fetched.push(yardId);
      return `blob:${yardId}`;
    },
    decodeImage: async (url: string) => {
      decoded.push(url);
    },
  };
  assert.deepEqual(await loadIssuingLogo({}, "yard-1", logoDeps as never), { status: "ready", logoUrl: "blob:yard-1" });
  assert.deepEqual(fetched, ["yard-1"]);
  assert.deepEqual(decoded, ["blob:yard-1"]);

  revokedUrls = [];
  const failing = await loadIssuingLogo({}, "yard-9", { ...logoDeps, decodeImage: async () => Promise.reject(new Error("ilegível")) } as never);
  assert.deepEqual(failing, { status: "unavailable" });
  assert.deepEqual(revokedUrls, ["blob:yard-9"], "erro de decode revoga a URL criada");

  const registryLogoFetches: string[] = [];
  const registryDecodes: string[] = [];
  const branchDeps = {
    getYardBranchId: async () => "fil-a",
    getBranch: async () => READY_BRANCH.branch,
    fetchLogoObjectUrl: async (_context: unknown, branchId: string) => {
      registryLogoFetches.push(branchId);
      return "blob:cadastro";
    },
    decodeImage: async (url: string) => {
      registryDecodes.push(url);
    },
  };
  const external = await loadIssuingBranch({}, "yard-1", branchDeps as never, { logoMode: "external" });
  assert.equal(external.status, "ready");
  assert.equal(external.status === "ready" ? external.logoUrl : "x", null);
  assert.deepEqual(registryLogoFetches, [], "external: zero busca binária pelo hook cadastral");
  assert.deepEqual(registryDecodes, [], "external: zero decodificação pelo hook cadastral");
  const internal = await loadIssuingBranch({}, "yard-1", branchDeps as never);
  assert.equal(internal.status === "ready" ? internal.logoUrl : null, "blob:cadastro", "internal (padrão): comportamento anterior");
  assert.deepEqual(registryLogoFetches, ["fil-a"]);
});

// ============================= T-logo-web-03 — trocar de contexto não conserva a marca =============================

type Frame = { readonly tag: string; readonly yardId: string | null; readonly status: string; readonly logoUrl: string | null };

test("T-logo-web-03: troca de contexto e de pátio — nenhum quadro mostra a marca anterior; URLs revogadas na troca e na desmontagem", async () => {
  revokedUrls = [];
  const decodes = new Map<string, Deferred>();
  const fetched: string[] = [];
  const deps = {
    fetchYardLogoObjectUrl: async (context: { tag: string }, yardId: string) => {
      fetched.push(`${context.tag}:${yardId}`);
      return `blob:${context.tag}-${yardId}`;
    },
    decodeImage: (url: string) => {
      const pending = deferred();
      decodes.set(url, pending);
      return pending.promise;
    },
  };
  const frames: Frame[] = [];
  function Probe({ context, yardId }: { readonly context: { tag: string }; readonly yardId: string | null }) {
    const state = useIssuingLogo(context as never, yardId, deps as never);
    frames.push({ tag: context.tag, yardId, status: state.status, logoUrl: state.status === "ready" ? state.logoUrl : null });
    return null;
  }
  const ctxA = { tag: "A" };
  const ctxB = { tag: "B" };
  const framesOf = (tag: string, yardId: string) => frames.filter((frame) => frame.tag === tag && frame.yardId === yardId);

  const view = await mount(h(Probe, { context: ctxA, yardId: "yard-1" }));
  await settle();
  assert.deepEqual(fetched, ["A:yard-1"]);
  assert.ok(decodes.has("blob:A-yard-1"), "a decodificação de A está pendente");

  // Troca de contexto ANTES de A decodificar: o primeiro quadro de B já não é de A.
  await view.rerender(h(Probe, { context: ctxB, yardId: "yard-1" }));
  await settle();
  assert.equal(framesOf("B", "yard-1")[0]?.status, "loading", "o primeiro quadro de B está carregando");
  await act(async () => decodes.get("blob:A-yard-1")!.resolve());
  await settle();
  assert.ok(revokedUrls.includes("blob:A-yard-1"), "a resposta atrasada de A é descartada e revogada");
  assert.ok(frames.every((frame) => frame.logoUrl !== "blob:A-yard-1"), "nenhum quadro mostra a marca de A");
  await act(async () => decodes.get("blob:B-yard-1")!.resolve());
  await settle();
  assert.equal(frames.at(-1)?.logoUrl, "blob:B-yard-1", "B tem a sua imagem");

  // Troca de pátio com B já pronto: no MESMO quadro da troca a imagem anterior some.
  const before = frames.length;
  await view.rerender(h(Probe, { context: ctxB, yardId: "yard-2" }));
  const firstAfter = frames[before];
  assert.equal(firstAfter?.yardId, "yard-2");
  assert.equal(firstAfter?.logoUrl, null, "o quadro da troca não mostra a imagem do pátio anterior");
  await settle();
  assert.ok(revokedUrls.includes("blob:B-yard-1"), "a URL anterior é revogada na troca");
  assert.ok(framesOf("B", "yard-2").every((frame) => frame.logoUrl !== "blob:B-yard-1"));
  await act(async () => decodes.get("blob:B-yard-2")!.resolve());
  await settle();
  assert.equal(frames.at(-1)?.logoUrl, "blob:B-yard-2");

  await view.unmount();
  assert.ok(revokedUrls.includes("blob:B-yard-2"), "desmontar revoga a URL corrente");
});

test("T-logo-web-03: notificação trocando de processo (outro pátio) — sem a imagem anterior, só leituras na rede", async () => {
  installFetch(REGISTRY_DENIED);
  decodeMode = "manual";
  const view = await mount(notificacao(PROCESS_A, ORG_NAME));
  await settle();
  assert.deepEqual([...pendingDecodes.keys()], ["blob:logo-1"]);
  await act(async () => pendingDecodes.get("blob:logo-1")!.resolve());
  await settle();
  assert.equal(logos(view.container)[0]?.getAttribute("src"), "blob:logo-1", "processo A com a sua imagem");

  await view.rerender(notificacao(PROCESS_B, ORG_NAME));
  assert.equal(logos(view.container).length, 0, "no quadro da troca, a imagem de A já não está");
  await settle();
  assert.ok(revokedUrls.includes("blob:logo-1"), "a URL de A é revogada");
  assert.deepEqual(binaryCalls(), ["GET /branches/logo-by-yard/yard-1", "GET /branches/logo-by-yard/yard-2"]);
  assert.equal(logos(view.container).length, 0, "B pendente de decode: sem imagem, nunca a de A");
  assert.equal(isDisabled(byAria(view.container, "Imprimir notificação")), true);
  await act(async () => pendingDecodes.get("blob:logo-2")!.resolve());
  await settle();
  assert.equal(logos(view.container)[0]?.getAttribute("src"), "blob:logo-2", "B tem a sua imagem");
  await view.unmount();
  assert.ok(revokedUrls.includes("blob:logo-2"), "desmontar revoga a URL de B");
  assert.ok(calls.length > 0 && calls.every((call) => call.startsWith("GET ")), "nenhum POST/PATCH: carregar o logo não emite notificação");
});
