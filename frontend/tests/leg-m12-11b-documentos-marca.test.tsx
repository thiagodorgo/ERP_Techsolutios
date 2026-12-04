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
  const [logo] = logos(view.container);
  assert.ok(logo, "o comprovante traz o logo da filial");
  assert.equal(logo.getAttribute("src"), "blob:logo-mock");
  assert.equal(logo.getAttribute("alt"), "Logo de Pátio Exemplo");
  const body = text(view.container);
  assert.match(body, /Pátio Exemplo/);
  assert.match(body, /CNPJ 11\.222\.333\/0001-81/);
  assert.doesNotMatch(body, /Pátio Outro/);

  await press(printButton, "Imprimir comprovante");
  assert.equal(printCalls, 1, "Imprimir chama window.print");
  await view.unmount();
});

test("B-LEG-M12-11b item 1: comprovante — filial sem logo sai com o NOME; sem filial, sem marca de outra", async () => {
  installFetch(freshServer({ branches: [{ ...FILIAL_PATIO, logoAttachmentId: null }, FILIAL_OUTRA] }));
  const view = await mount(h(ComprovanteLiberacao, { release: RELEASE, process: PROCESS, onClose: () => undefined, context: {} }));
  await settle();
  assert.equal(logos(view.container).length, 0, "sem logo não há <img>");
  assert.match(text(view.container), /Pátio Exemplo/);
  assert.ok(!calls.includes("GET /branches/fil-a/logo"), "sem logo cadastrado, não busca o binário");
  await view.unmount();

  installFetch(freshServer({ yardBranchId: null }));
  const semFilial = await mount(h(ComprovanteLiberacao, { release: RELEASE, process: PROCESS, onClose: () => undefined, context: {} }));
  await settle();
  assert.equal(logos(semFilial.container).length, 0);
  assert.doesNotMatch(text(semFilial.container), /Pátio Outro|Pátio Exemplo/);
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
  assert.ok(calls.includes("GET /branches/fil-a/logo"));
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
