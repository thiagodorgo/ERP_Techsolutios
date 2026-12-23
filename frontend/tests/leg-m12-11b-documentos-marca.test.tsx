// B-LEG-M12-11b (emenda E-M12-11b-A2-A3, itens 1 e 2') — a MARCA DA FILIAL nos documentos IMPRESSOS.
// Prende por comportamento executado, no output REAL de cada documento:
//   item 1  — Comprovante de liberação e Dossiê impresso (via VehicleDossieModal) saem com o logo da filial do pátio
//             do processo; sem logo, com o nome; e Imprimir só libera depois de a marca estar decidida;
//   item 2' — a Notificação ao proprietário sai no modelo do sistema antigo (título, texto fixo com a base legal e a
//             tabela de 8 colunas), com nome, CNPJ, endereço e logo vindos da filial cadastrada no ERP.
// A borda de rede (fetch) é o único dublê e responde com os BYTES do backend (toBranchDto de branch.dto). Todos os
// dados são fictícios (repositório público): nenhum CNPJ, endereço, placa ou nome real.

import assert from "node:assert/strict";
import test from "node:test";

import type { Branch } from "../../src/modules/branches/branch.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();

const urlWithObjectUrls = URL as unknown as { createObjectURL: (blob: Blob) => string; revokeObjectURL: (url: string) => void };
urlWithObjectUrls.createObjectURL = () => "blob:logo-mock";
urlWithObjectUrls.revokeObjectURL = () => undefined;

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
const { ComprovanteLiberacao } = await import("../src/modules/patios/release/components/ComprovanteLiberacao");
const { DossiePrintDocument } = await import("../src/modules/patios/processes/components/DossiePrintDocument");
const { VehicleDossieModal } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { NotificationActions } = await import("../src/modules/patios/notifications/components/NotificationActions");
const { NOTIFICACAO_COLUMNS, NotificacaoProprietarioDocument, NotificacaoProprietarioPrint } = await import(
  "../src/modules/patios/notifications/components/NotificacaoProprietarioDocument"
);
const { adaptBranchResponse } = await import("../src/modules/registry/branches/branches.adapter");
const { loadIssuingBranch } = await import("../src/modules/registry/branches/useIssuingBranch");
const { BranchLetterhead } = await import("../src/modules/registry/branches/components/BranchLetterhead");
const { readFileSync } = await import("node:fs");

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

const TENANT_ID = "ten-org-docs";
const NOW = new Date("2026-12-01T00:00:00.000Z");
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const PROCESS_ID = "550e8400-e29b-41d4-a716-446655440000";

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

// Filial do pátio do processo (com logo) e uma OUTRA filial da mesma organização (nunca pode aparecer).
const FILIAL_PATIO = makeBranch({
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
const FILIAL_OUTRA = makeBranch({ id: "fil-b", name: "Filial Outra", code: "OUT", tradeName: "Pátio Outro", cnpj: "12345678000195", logoAttachmentId: "att-logo-b" });

const PROCESS_DATA = {
  id: PROCESS_ID,
  vehiclePlate: "ABC1D23",
  vehicleUnidentified: false,
  yardId: "yard-1",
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

type ServerState = {
  yardBranchId: string | null;
  branches: Branch[];
  processStatus: number;
  logoStatus: number;
};

function freshServer(overrides: Partial<ServerState> = {}): ServerState {
  return { yardBranchId: "fil-a", branches: [FILIAL_PATIO, FILIAL_OUTRA].map((branch) => ({ ...branch })), processStatus: 200, logoStatus: 200, ...overrides };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

let calls: string[] = [];
// Portão da rede: enquanto fechado, toda resposta espera — é assim que se observa o estado "carregando".
let gate: Promise<void> | null = null;
function holdNetwork(): () => void {
  let open!: () => void;
  gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    gate = null;
    open();
  };
}

// B-LEG-IMPRESSOS-F2b — o termo como a rota da F2a o devolve: emitente = pessoa jurídica da organização (razão social e
// CNPJ da matriz, nunca os da filial); timbre da filial do pátio (ou do próprio pátio, sem filial).
const TERM_ISSUER = { legalName: "Remoção Exemplo Ltda", document: "99888777000199", configured: true } as const;
function termFor(state: ServerState) {
  const branch = state.branches.find((item) => item.id === state.yardBranchId);
  return {
    kind: "STANDARD",
    titleVariant: "DEFAULT",
    issuer: TERM_ISSUER,
    letterhead: branch
      ? { source: "BRANCH", branchId: branch.id, hasLogo: Boolean(branch.logoAttachmentId), address: "Rua Exemplo, 100 - Centro - Cidade Exemplo - SP", phone: branch.phone ?? "", email: branch.companyEmail ?? "" }
      : { source: "YARD", branchId: null, hasLogo: false, address: "Avenida do Depósito, 200 - Distrito Exemplo - Cidade Exemplo - SP", phone: "", email: "" },
    vehicle: { enteredDate: "20/07/2026", enteredTime: "07:00", origin: "Autoridade Exemplo", removalDocumentNumber: "", typeName: "", plate: "ABC1D23", brand: "Marca X", model: "Modelo Y", color: "Prata", chassis: "9BWZZZ000XX000000", renavam: "", ownerName: "", ownerDocument: "" },
    recipient: { name: "Pessoa Exemplo", document: "", documentKind: "CPF_CNPJ", phone: "" },
    yard: { addressLine: "Avenida do Depósito, 200", neighborhood: "Distrito Exemplo", cityState: "Cidade Exemplo - SP", city: "Cidade Exemplo" },
    amount: { receivedTotal: "150.00", paidAt: "2026-07-25T13:00:00.000Z", releasedAt: "2026-07-25T14:00:00.000Z" },
    personalDataMasked: false,
  };
}

function installFetch(state: ServerState) {
  calls = [];
  gate = null; // um teste que falhou com o portão fechado não contamina o seguinte
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    const path = new URL(`http://x${raw}`).pathname;
    calls.push(`${method} ${path}`);
    if (gate) await gate;
    if (method !== "GET") return apiError(405, "metodo_nao_previsto");
    if (path === `/impound-processes/${PROCESS_ID}`) {
      return state.processStatus === 200 ? json(200, { data: PROCESS_DATA }) : apiError(state.processStatus, "forbidden");
    }
    if (path === `/impound-processes/${PROCESS_ID}/issuing-letterhead`) {
      const branch = state.branches.find((item) => item.id === state.yardBranchId);
      if (!branch) return apiError(404, "letterhead_not_found");
      return json(200, {
        data: {
          source: "BRANCH",
          displayName: branch.tradeName ?? branch.name,
          cnpj: branch.cnpj,
          phone: branch.phone,
          companyEmail: branch.companyEmail,
          address: { postalCode: branch.postalCode, street: branch.street, number: branch.number, district: branch.district, city: branch.city, state: branch.state },
        },
      });
    }
    // B-LEG-IMPRESSOS-F2b — o termo de liberação (rota da F2a) e o logo por pátio (E4.1), derivados do mesmo estado.
    if (path === `/impound-processes/${PROCESS_ID}/release/term`) return json(200, { data: termFor(state) });
    if (path === "/branches/logo-by-yard/yard-1") {
      const branch = state.branches.find((item) => item.id === state.yardBranchId);
      if (!branch?.logoAttachmentId) return apiError(404, "logo_not_found");
      if (state.logoStatus !== 200) return apiError(state.logoStatus, "logo_forbidden");
      return new Response(PNG_BYTES.slice() as BodyInit, { status: 200, headers: { "content-type": "image/png" } });
    }
    if (path === "/yards/yard-1") {
      return json(200, { data: { id: "yard-1", name: "Pátio Exemplo 1", branchId: state.yardBranchId } });
    }
    const logo = /^\/branches\/([^/]+)\/logo$/.exec(path);
    if (logo) {
      const branch = state.branches.find((item) => item.id === logo[1]);
      if (!branch?.logoAttachmentId) return apiError(404, "logo_not_found");
      if (state.logoStatus !== 200) return apiError(state.logoStatus, "logo_forbidden");
      return new Response(PNG_BYTES.slice() as BodyInit, { status: 200, headers: { "content-type": "image/png" } });
    }
    const byId = /^\/branches\/([^/]+)$/.exec(path);
    if (byId) {
      const branch = state.branches.find((item) => item.id === byId[1]);
      return branch ? json(200, { data: toBranchDto(branch) }) : apiError(404, "not_found");
    }
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

function seed(permissions: readonly string[]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Organização de Teste",
      tenantStatus: "active",
      role: "manager",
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
// B-LEG-IMPRESSOS-F2b — no comprovante o logo é a imagem do timbre do termo (SVG da folha, <image> na caixa 20,15 70×70).
const termLogos = (root: MiniDomNode) => all(root, (el) => el.localName === "image" && el.getAttribute("data-branch-logo") !== null);
const byAria = (root: MiniDomNode, label: string) => all(root, (el) => el.getAttribute("aria-label") === label)[0];
const isDisabled = (el: MiniDomElement) => Boolean(propsOf(el).disabled);

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node);
  });
  return {
    container,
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

const PROCESS = {
  id: PROCESS_ID,
  vehiclePlate: "ABC1D23",
  vehicleUnidentified: false,
  yardId: "yard-1",
  profileId: "prof-1",
  status: "ACTIVE_CUSTODY",
  statusLabel: "Custódia ativa",
  enteredAt: "2026-07-20T10:00:00.000Z",
  frozenAt: null,
  originAuthority: "Autoridade Exemplo",
  custodySeqHead: 3,
  createdAt: "2026-07-20T10:00:00.000Z",
  vehicleChassis: "9BWZZZ000XX000000",
  vehicleRenavam: null,
  vehicleBrand: "Marca X",
  vehicleModel: "Modelo Y",
  vehicleColor: "Prata",
  vehicleYear: null,
  unidentifiedReason: null,
  originAgentName: null,
  authorityCaseNumber: null,
  incidentReportNumber: "RO-0001",
  legalBasis: "Art. 271 CTB",
  serviceOrderId: null,
  custodyHashHead: "seal-head-01",
  updatedAt: "2026-07-20T12:00:00.000Z",
} as never;

const RELEASE = {
  id: "rel-1",
  processId: PROCESS_ID,
  kind: "STANDARD",
  kindLabel: "Liberação",
  status: "RELEASED",
  statusLabel: "Liberado",
  authorityApprovedBy: null,
  authorityApprovedAt: null,
  authorityReference: null,
  authorityNote: null,
  recipientName: "Pessoa Exemplo",
  recipientDocument: null,
  recipientRelationship: "OWNER",
  recipientRelationshipLabel: "Proprietário",
  releasedAt: "2026-07-25T14:00:00.000Z",
  repairDeadline: null,
  repairOverdue: false,
  settledTotal: null,
  createdBy: "user-1",
  updatedBy: "user-1",
  createdAt: "2026-07-25T13:00:00.000Z",
  updatedAt: "2026-07-25T14:00:00.000Z",
} as never;

const READY_WITH_LOGO = { status: "ready", branch: adaptBranchResponse({ data: toBranchDto(FILIAL_PATIO) })!, logoUrl: "blob:logo-mock" } as const;
const READY_NO_LOGO = { status: "ready", branch: adaptBranchResponse({ data: toBranchDto({ ...FILIAL_PATIO, logoAttachmentId: null }) })!, logoUrl: null } as const;

// ====================================== Filial emissora = a do pátio do processo ======================================

test("B-LEG-M12-11b item 1: a filial emissora é a do PÁTIO do processo (yard → branchId), com o logo autenticado", async () => {
  installFetch(freshServer());
  const state = await loadIssuingBranch({}, "yard-1");
  assert.equal(state.status, "ready");
  assert.equal(state.status === "ready" ? state.branch.id : null, "fil-a");
  assert.equal(state.status === "ready" ? state.logoUrl : null, "blob:logo-mock");
  assert.deepEqual(calls, ["GET /yards/yard-1", "GET /branches/fil-a", "GET /branches/fil-a/logo"]);
  assert.ok(!calls.some((call) => call.includes("fil-b")), "nunca consulta outra filial");
});

test("B-LEG-M12-11b item 1: pátio sem filial → indisponível (sem marca de outra filial); logo negado → o nome desta filial", async () => {
  installFetch(freshServer({ yardBranchId: null }));
  assert.deepEqual(await loadIssuingBranch({}, "yard-1"), { status: "unavailable" });
  assert.deepEqual(calls, ["GET /yards/yard-1"]);

  installFetch(freshServer({ logoStatus: 403 }));
  const state = await loadIssuingBranch({}, "yard-1");
  assert.equal(state.status, "ready");
  assert.equal(state.status === "ready" ? state.branch.id : null, "fil-a");
  assert.equal(state.status === "ready" ? state.logoUrl : "x", null);
});

// ================================================ Comprovante de liberação ================================================

test("B-LEG-M12-11b item 1: comprovante de liberação — logo da filial no documento e Imprimir só depois da marca decidida", async () => {
  installFetch(freshServer());
  printCalls = 0;
  const release = holdNetwork();
  const view = await mount(h(ComprovanteLiberacao, { release: RELEASE, process: PROCESS, onClose: () => undefined, context: {} }));
  const button = byAria(view.container, "Imprimir comprovante");
  assert.ok(button, "botão Imprimir presente");
  assert.equal(isDisabled(button), true, "antes de a marca chegar, Imprimir fica bloqueado");
  assert.match(text(button), /Preparando/);
  assert.equal(printCalls, 0);

  release();
  await settle();
  const printButton = byAria(view.container, "Imprimir comprovante");
  assert.equal(isDisabled(printButton), false, "com a marca decidida, Imprimir libera");
  const [logo] = termLogos(view.container);
  assert.ok(logo, "o comprovante traz o logo da filial");
  assert.equal(logo.getAttribute("href"), "blob:logo-mock");
  assert.equal(logo.getAttribute("aria-label"), "Logo de Remoção Exemplo Ltda");
  const body = text(view.container);
  assert.match(body, /Remoção Exemplo Ltda/);
  assert.match(body, /CNPJ: 99\.888\.777\/0001-99/);
  assert.doesNotMatch(body, /Pátio Outro/);
  assert.ok(!calls.includes("GET /yards/yard-1"), "o comprovante não lê o cadastro do pátio");
  assert.ok(!calls.includes("GET /branches/fil-a"), "o comprovante não lê o cadastro da filial");
  assert.ok(calls.includes("GET /branches/fil-a/logo"), "a imagem vem pela filial indicada no termo");

  await press(printButton, "Imprimir comprovante");
  assert.equal(printCalls, 1, "Imprimir chama window.print");
  await view.unmount();
});

test("B-LEG-M12-11b item 1: comprovante — filial sem logo sai com o NOME; sem filial, sem marca de outra", async () => {
  installFetch(freshServer({ branches: [{ ...FILIAL_PATIO, logoAttachmentId: null }, FILIAL_OUTRA] }));
  const view = await mount(h(ComprovanteLiberacao, { release: RELEASE, process: PROCESS, onClose: () => undefined, context: {} }));
  await settle();
  assert.equal(termLogos(view.container).length, 0, "sem logo não há imagem");
  assert.match(text(view.container), /Remoção Exemplo Ltda/);
  assert.ok(!calls.includes("GET /branches/fil-a/logo"), "sem logo cadastrado, não busca o binário");
  await view.unmount();

  installFetch(freshServer({ yardBranchId: null }));
  const semFilial = await mount(h(ComprovanteLiberacao, { release: RELEASE, process: PROCESS, onClose: () => undefined, context: {} }));
  await settle();
  assert.equal(termLogos(semFilial.container).length, 0);
  assert.doesNotMatch(text(semFilial.container), /Pátio Outro|Pátio Exemplo/);
  assert.ok(!calls.some((call) => call.endsWith("/logo")), "pátio sem filial: nenhuma busca de logo");
  assert.equal(isDisabled(byAria(semFilial.container, "Imprimir comprovante")), false, "sem filial a marca está decidida: imprime");
  await semFilial.unmount();
});

// ===================================================== Dossiê impresso =====================================================

const DOSSIE_PROPS = {
  process: PROCESS,
  issuedAt: "2026-07-25T14:30:00.000Z",
  orgName: "Organização de Teste",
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

test("B-LEG-M12-11b item 1: dossiê impresso — com a filial pronta, o cabeçalho traz o logo e o nome; sem filial, o nome da organização", () => {
  const html = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, issuingBranch: READY_WITH_LOGO }));
  assert.match(html, /<img[^>]*src="blob:logo-mock"/);
  assert.match(html, /alt="Logo de Pátio Exemplo"/);
  assert.match(html, /CNPJ (?:<!-- -->)?11\.222\.333\/0001-81/);

  const semLogo = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, issuingBranch: READY_NO_LOGO }));
  assert.doesNotMatch(semLogo, /<img[^>]*data-branch-logo/);
  assert.match(semLogo, /Pátio Exemplo/);

  const semFilial = renderToString(h(DossiePrintDocument as never, { ...DOSSIE_PROPS, issuingBranch: { status: "unavailable" } }));
  assert.doesNotMatch(semFilial, /data-branch-logo|Pátio Exemplo</);
  assert.match(semFilial, /Organização de Teste/);
});

test("B-LEG-M12-11b item 1: dossiê pelo VehicleDossieModal — o documento impresso real sai com o logo da filial do pátio", async () => {
  seed(["impound:read"]);
  installFetch(freshServer());
  const view = await mount(
    h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(VehicleDossieModal, { processId: PROCESS_ID, onClose: () => undefined }))))),
  );
  await settle();
  const printDocs = all(dom.doc.body, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("dossie-print"));
  assert.equal(printDocs.length, 1, "o documento de impressão está montado no <body>");
  const [logo] = logos(printDocs[0]);
  assert.ok(logo, "o dossiê impresso traz o logo da filial do pátio");
  assert.equal(logo.getAttribute("src"), "blob:logo-mock");
  assert.ok(calls.includes("GET /branches/logo-by-yard/yard-1"), "a imagem vem pela rota do pátio (E4.1)");
  assert.ok(!calls.some((call) => call.includes("fil-b")));
  await view.unmount();
});

// ================================================ Notificação ao proprietário ================================================

test("B-LEG-M12-11b item 2': notificação no modelo do sistema antigo — título, texto legal, 8 colunas e a filial do ERP", () => {
  const html = renderToString(
    h(NotificacaoProprietarioDocument, { process: PROCESS, issuingBranch: READY_WITH_LOGO, issuedAt: "2026-12-02T15:00:00.000Z", recipientLabel: "Destinatário Exemplo" }),
  );
  assert.match(html, /<img[^>]*src="blob:logo-mock"/);
  assert.match(html, /Notificação de retirada de veículo 12\/2026/);
  assert.match(html, /Lei Federal nº 13\.160\/2015/);
  assert.match(html, /Art\. 5º da Resolução 623\/2016 do CONTRAN/);
  assert.match(html, /no depósito Pátio Exemplo, situado em Rua Exemplo, 100/);
  assert.match(html, /CNPJ do depósito 11\.222\.333\/0001-81/);
  assert.equal(NOTIFICACAO_COLUMNS.length, 8);
  for (const column of NOTIFICACAO_COLUMNS) assert.ok(html.includes(column), `coluna do modelo: ${column}`);
  for (const cell of ["RO-0001", "Destinatário Exemplo", "ABC1D23", "9BWZZZ000XX000000", "Marca X", "Modelo Y", "Prata"]) {
    assert.ok(html.includes(cell), `célula: ${cell}`);
  }

  const semLogo = renderToString(h(NotificacaoProprietarioDocument, { process: PROCESS, issuingBranch: READY_NO_LOGO, issuedAt: "2026-12-02T15:00:00.000Z" }));
  assert.doesNotMatch(semLogo, /data-branch-logo/);
  assert.match(semLogo, /Pátio Exemplo/);
});

test("B-LEG-M12-11b item 2': imprimir notificação — carrega o processo e a filial, mostra o logo e só então libera Imprimir", async () => {
  installFetch(freshServer());
  printCalls = 0;
  const release = holdNetwork();
  const view = await mount(h(NotificacaoProprietarioPrint, { context: {}, processId: PROCESS_ID, recipientLabel: "Destinatário Exemplo", onClose: () => undefined }));
  assert.equal(isDisabled(byAria(view.container, "Imprimir notificação")), true, "carregando: Imprimir bloqueado");
  release();
  await settle();
  const button = byAria(view.container, "Imprimir notificação");
  assert.equal(isDisabled(button), false);
  const [logo] = logos(view.container);
  assert.ok(logo, "a notificação impressa traz o logo da filial");
  assert.equal(logo.getAttribute("alt"), "Logo de Pátio Exemplo");
  assert.match(text(view.container), /Notificação de retirada de veículo/);
  await press(button, "Imprimir notificação");
  assert.equal(printCalls, 1);
  await view.unmount();
});

test("B-LEG-M12-11b item 2': notificação — 403 no processo mostra 'Acesso não permitido' e Imprimir fica bloqueado", async () => {
  installFetch(freshServer({ processStatus: 403 }));
  const view = await mount(h(NotificacaoProprietarioPrint, { context: {}, processId: PROCESS_ID, onClose: () => undefined }));
  await settle();
  assert.match(text(view.container), /Acesso não permitido/);
  assert.equal(isDisabled(byAria(view.container, "Imprimir notificação")), true);
  assert.equal(logos(view.container).length, 0);
  assert.ok(!calls.some((call) => call.startsWith("GET /branches")), "sem o processo não busca filial");
  await view.unmount();
});

test("B-LEG-M12-11b item 2': a fila de notificações oferece 'Imprimir notificação', que abre o documento", async () => {
  installFetch(freshServer());
  const view = await mount(h(NotificationActions, { context: {}, processId: PROCESS_ID, notificationId: "ntf-1", onDone: () => undefined }));
  await settle();
  const open = all(view.container, (el) => el.localName === "button" && text(el).includes("Imprimir notificação"))[0];
  await press(open, "Imprimir notificação (fila)");
  assert.ok(byAria(view.container, "Notificação ao proprietário"), "o documento abriu");
  assert.equal(logos(view.container).length, 1);
  await view.unmount();
});

// ================== B-LEG-IMPRESSOS-CONF F1 — T-imp-01: timbre do termo no MOLDE do sistema velho ==================
// Oráculo: `tests/fixtures/impressos/letterhead.json`, transcrito do fonte do velho (imprLiberacao, jsPDF A4 em pt).
// Prende a SEQUÊNCIA (campo → rótulo → valor, na ordem) e a GEOMETRIA (logo 70×70 em 20/15; texto em x 130 nas linhas
// de base 42/53/61/69/77; 16 pt negrito no nome, 8 pt no resto; cinza 40) nos estados com logo, sem logo,
// indisponível e sem CNPJ. Razão social e CNPJ vêm do emitente (Q1 = A), nunca do nome/CNPJ da filial.

type LetterheadFixture = {
  readonly pagina_largura_pt: number;
  readonly cor_texto_cinza: number;
  readonly logo: { readonly x: number; readonly y: number; readonly largura: number; readonly altura: number };
  readonly linhas: readonly {
    readonly ordem: number;
    readonly campo: string;
    readonly rotulo: string;
    readonly x: number;
    readonly y: number;
    readonly fonte_pt: number;
    readonly negrito: boolean;
  }[];
  readonly separadores_endereco: { readonly rua_numero: string; readonly entre_partes: string };
};

const MOLDE = JSON.parse(readFileSync(new URL("./fixtures/impressos/letterhead.json", import.meta.url), "utf8")) as LetterheadFixture;
const EMITENTE = { legalName: "Remoção Exemplo Ltda", document: "99888777000199" } as const;
const EMITENTE_CNPJ_FORMATADO = "99.888.777/0001-99";

const decodeHtml = (value: string) =>
  value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'");

function attrsOf(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of raw.matchAll(/([\w:-]+)="([^"]*)"/g)) out[match[1]] = decodeHtml(match[2]);
  return out;
}

/** Linhas de texto do timbre do termo, na ordem do DOM renderizado. */
function termoLines(html: string) {
  return [...html.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].map((match) => ({ attrs: attrsOf(match[1]), value: decodeHtml(match[2]) }));
}

function termoLogo(html: string) {
  const match = html.match(/<image([^>]*)\/?>/);
  return match ? attrsOf(match[1]) : null;
}

function renderTermo(state: unknown, issuer: unknown = EMITENTE) {
  return renderToString(h(BranchLetterhead as never, { state, variant: "termo", issuer }));
}

/** Valores esperados, montados pelo rótulo e pelos separadores do molde (não pelo componente). */
function expectedValues(opts: { branch: boolean; cnpj: boolean }) {
  const sep = MOLDE.separadores_endereco;
  const rotulo = (campo: string) => MOLDE.linhas.find((linha) => linha.campo === campo)!.rotulo;
  return {
    razao_social: `${rotulo("razao_social")}${EMITENTE.legalName}`,
    cnpj: opts.cnpj ? `${rotulo("cnpj")}${EMITENTE_CNPJ_FORMATADO}` : "",
    endereco: opts.branch
      ? `Rua Exemplo${sep.rua_numero}100${sep.entre_partes}Centro${sep.entre_partes}Cidade Exemplo${sep.entre_partes}SP`
      : "",
    telefone: opts.branch ? `${rotulo("telefone")}(11) 0000-0000` : "",
    email: opts.branch ? `${rotulo("email")}contato@patio.example` : "",
  } as Record<string, string>;
}

function assertSequenceAndGeometry(html: string, expected: Record<string, string>, caso: string) {
  const svg = html.match(/<svg([^>]*)>/);
  assert.ok(svg, `${caso}: o timbre do termo é desenhado no sistema de coordenadas da página`);
  const svgAttrs = attrsOf(svg[1]);
  assert.equal(svgAttrs["data-doc-letterhead"], "termo", `${caso}: variante do termo`);
  assert.equal(Number(svgAttrs.viewBox.split(" ")[2]), MOLDE.pagina_largura_pt, `${caso}: largura A4 em pt`);
  const lines = termoLines(html);
  const molde = [...MOLDE.linhas].sort((a, b) => a.ordem - b.ordem);
  assert.deepEqual(
    lines.map((line) => line.attrs["data-campo"]),
    molde.map((linha) => linha.campo),
    `${caso}: sequência do molde (razão social → CNPJ → endereço → telefone → e-mail)`,
  );
  const cinza = MOLDE.cor_texto_cinza.toString(16).padStart(2, "0");
  molde.forEach((linha, index) => {
    const line = lines[index];
    assert.equal(Number(line.attrs.x), linha.x, `${caso}/${linha.campo}: x`);
    assert.equal(Number(line.attrs.y), linha.y, `${caso}/${linha.campo}: linha de base`);
    assert.equal(Number(line.attrs["font-size"]), linha.fonte_pt, `${caso}/${linha.campo}: corpo da fonte`);
    assert.equal(line.attrs["font-weight"], linha.negrito ? "bold" : "normal", `${caso}/${linha.campo}: peso`);
    assert.equal(line.attrs.fill.toLowerCase(), `#${cinza}${cinza}${cinza}`, `${caso}/${linha.campo}: cinza ${MOLDE.cor_texto_cinza}`);
    assert.equal(line.value, expected[linha.campo], `${caso}/${linha.campo}: valor e rótulo literal`);
  });
}

test("T-imp-01: timbre do termo COM logo — sequência, rótulo e geometria do molde do velho", () => {
  const html = renderTermo(READY_WITH_LOGO);
  assertSequenceAndGeometry(html, expectedValues({ branch: true, cnpj: true }), "com logo");
  const logo = termoLogo(html);
  assert.ok(logo, "com logo: a imagem está no lugar do logo antigo");
  assert.equal(logo.href, "blob:logo-mock");
  assert.deepEqual(
    [Number(logo.x), Number(logo.y), Number(logo.width), Number(logo.height)],
    [MOLDE.logo.x, MOLDE.logo.y, MOLDE.logo.largura, MOLDE.logo.altura],
    "com logo: 70×70 em (20, 15)",
  );
  // Fonte semântica (Q1 = A): razão social e CNPJ do emitente, nunca o nome de exibição nem o CNPJ da filial.
  assert.doesNotMatch(html, /Pátio Exemplo|Matriz Exemplo|11\.222\.333/);
});

test("T-imp-01: timbre do termo SEM logo — mesmas linhas e posições, lugar do logo vazio (sem a marca antiga)", () => {
  const html = renderTermo(READY_NO_LOGO);
  assertSequenceAndGeometry(html, expectedValues({ branch: true, cnpj: true }), "sem logo");
  assert.equal(termoLogo(html), null, "sem logo: nenhuma imagem");
  assert.match(html, /data-letterhead-status="filial"/);
});

test("T-imp-01: timbre do termo com a filial INDISPONÍVEL — sem marca nem dado de filial, mesmas posições", () => {
  for (const state of [{ status: "unavailable" }, { status: "idle" }, { status: "loading" }]) {
    const html = renderTermo(state);
    assertSequenceAndGeometry(html, expectedValues({ branch: false, cnpj: true }), `indisponível/${state.status}`);
    assert.equal(termoLogo(html), null, `indisponível/${state.status}: nunca a marca de outra filial`);
    assert.match(html, /data-letterhead-status="indisponivel"/);
    assert.doesNotMatch(html, /Pátio Outro|Pátio Exemplo|Rua Exemplo/);
  }
});

test("T-imp-01: timbre do termo SEM CNPJ — a linha do CNPJ fica vazia no lugar dela, como no velho", () => {
  const html = renderTermo(READY_WITH_LOGO, { ...EMITENTE, document: null });
  assertSequenceAndGeometry(html, expectedValues({ branch: true, cnpj: false }), "sem CNPJ");
  assert.doesNotMatch(html, /CNPJ/);
  // Sem emitente algum: razão social também vazia, sem trocar pelo nome da filial nem da organização.
  const semEmitente = termoLines(renderToString(h(BranchLetterhead as never, { state: READY_WITH_LOGO, variant: "termo", fallbackName: "Organização de Teste" })));
  assert.equal(semEmitente[0].value, "");
  assert.equal(semEmitente[1].value, "");
});

test("T-imp-01: a variante padrão (carta, dossiê, comprovante de hoje) não muda", () => {
  const html = renderToString(h(BranchLetterhead as never, { state: READY_WITH_LOGO }));
  assert.match(html, /data-doc-letterhead="filial"/);
  assert.doesNotMatch(html, /<svg|data-doc-letterhead="termo"/);
  assert.match(html, /<img[^>]*src="blob:logo-mock"[^>]*width="120"[^>]*height="48"/);
  assert.match(html, /CNPJ (?:<!-- -->)?11\.222\.333\/0001-81/);
});
