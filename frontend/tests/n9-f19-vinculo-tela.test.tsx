import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// F19 — Configurações → Financeiro → Configuração fiscal (marco 4A, CA-4A), com o App real, sessão guardada e o servidor
// dublado pelo contrato. T-4A1 menu e endereço direto com `fiscal_config:manage` SEM a permissão de Configurações (mutação
// M-4c: o guard da rota de Configurações nesta rota); T-4A2 emissor sem configuração não entra e nada é lido; T-4A3 a linha
// mostra município, código, descrição e a pendência; T-4A4 a escolha envia uma cobrança e relê; T-4A5 trocar de pátio
// descarta a resposta atrasada; T-4A6 fonte oficial e publicação só com a capacidade do servidor; T-4A7 falha é erro, nunca
// lista vazia; T-4A8 cadastro só sai completo e a recusa aparece no campo.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { App } = await import("../src/App");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { buildSidebarNav, computeHiddenNavPaths } = await import("../src/layouts/appSidebarNav");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const PATH = "/administrator/settings/finance/fiscal";
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => new Promise((done) => setTimeout(done, 0)));
};

type Service = Record<string, unknown> & { id: string };
const service = (id: string, extra: Record<string, unknown> = {}): Service => ({
  id, branchId: null, allBranches: true, serviceCode: "16.01", municipalServiceCode: "160101", serviceMunicipalityCode: "1100205", municipalSourceRef: "https://prefeitura.example/servicos",
  description: "Guarda de veículos", isCte: false, status: "ACTIVE", effectiveFrom: "2026-01-01", effectiveTo: null, needsCompletion: false, ambiguous: false, ...extra,
});
const PUBLISHED = service("c-pub");
const DRAFT = service("c-draft", { serviceCode: "14.05", description: "Remoção de veículos", municipalServiceCode: "140501", status: "DRAFT" });
const NO_SOURCE = service("c-sem-fonte", { serviceCode: "17.01", description: "Vistoria", municipalServiceCode: null, serviceMunicipalityCode: null, municipalSourceRef: null, status: "DRAFT" });
const OTHER_BRANCH = service("c-outra", { serviceCode: "18.01", description: "De outra filial", branchId: "fil-9", allBranches: false, status: "DRAFT" });
const YARDS = [
  { id: "y-1", name: "Pátio Norte", branchId: "fil-1", cityIbgeCode: "1100205", active: true },
  { id: "y-2", name: "Pátio Sul", branchId: "fil-1", cityIbgeCode: "3550308", active: true },
];

function entries(linked: string | null) {
  return [
    { kind: "REMOVAL", serviceCatalogId: null, serviceCatalogName: null, classificationId: null, status: "unlinked", reason: "classification_required", options: [PUBLISHED] },
    { kind: "DAILY", serviceCatalogId: null, serviceCatalogName: null, classificationId: linked, status: linked ? "linked" : "unlinked", reason: linked ? null : "classification_required", options: [PUBLISHED] },
    { kind: "ADDITIONAL", serviceCatalogId: "s-1", serviceCatalogName: "Lavagem", classificationId: "c-draft", status: "invalidated", reason: "classification_not_active", options: [] },
  ];
}

type Call = { readonly key: string; readonly body: unknown };
type Server = { configuration: () => Response | Promise<Response>; links: (yardId: string) => Response | Promise<Response>; write: (key: string) => Response };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const configurationBody = () => ({
  data: {
    serviceClassifications: [PUBLISHED, DRAFT, NO_SOURCE, OTHER_BRANCH], taxRules: [], issuerSettings: [],
    municipalConfiguration: {
      configurableYards: YARDS,
      classifications: [
        { ...PUBLISHED, canRecordMunicipalEvidence: false, canActivate: false },
        { ...DRAFT, canRecordMunicipalEvidence: true, canActivate: true },
        { ...NO_SOURCE, canRecordMunicipalEvidence: true, canActivate: false },
      ],
    },
  },
});
const okServer: Server = {
  configuration: () => json(200, configurationBody()),
  links: (yardId) => json(200, { data: { yard: YARDS.find((yard) => yard.id === yardId), configurableYards: YARDS, entries: entries("c-pub") } }),
  write: () => json(200, { data: {} }),
};

async function open(permissions: string[], server: Partial<Server> = {}) {
  dom.storage.clear();
  const session = mockSessionForEmail("gestor.web@techsolutions.example");
  setStoredSessionPermissions({ ...session, tenant: { id: "org-1", name: "Organização" } }, permissions);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "tenant",
  }));
  const active = { ...okServer, ...server };
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").replace(/\?.*$/, "");
    const key = `${init?.method ?? "GET"} ${path}`;
    calls.push({ key, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    // O servidor só devolve o item a quem tem a chave fiscal (navigation.registry, tenant.fiscalConfiguration).
    if (path === "/navigation/menu") return json(200, {
      data: permissions.includes("fiscal_config:manage") ? [{ id: "tenant.fiscalConfiguration", label: "Configuração fiscal", path: PATH, icon: "Receipt", group: "finance", order: 426, status: "implemented", requiredPermissions: ["fiscal_config:manage"] }] : [],
      metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, governedPaths: [PATH], allowedScreenPermissions: [] },
    });
    const links = path.match(/^\/fiscal\/yards\/([^/]+)\/charge-service-links$/);
    if (path.startsWith("/fiscal/") && !key.startsWith("GET")) return active.write(key);
    if (links) return active.links(links[1]!);
    if (path === "/fiscal/configuration") return active.configuration();
    return json(200, { data: [] });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [PATH] }, h(App))));
  await settle();
  // As telas são carregadas sob demanda: espera a tela (ou a recusa) chegar.
  for (let i = 0; i < 40 && !/Configuração fiscal|Acesso não/.test(text(container)); i++) await act(async () => new Promise((done) => setTimeout(done, 50)));
  await settle();
  const node = container as unknown as MiniDomNode;
  return {
    node, calls, active,
    fiscal: () => calls.filter((call) => call.key.includes("/fiscal/")),
    writes: () => calls.filter((call) => call.key.includes("/fiscal/") && !call.key.startsWith("GET")),
    unmount: () => act(async () => root.unmount()),
  };
}

const all = (root: MiniDomNode, tag: string) => elements(root, (el) => el.localName === tag);
const main = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("data-screen") === "fiscal-configuration")[0]!;
const button = (root: MiniDomNode, label: string) => all(root, "button").find((el) => text(el).trim() === label);
async function click(target: MiniDomElement | undefined) {
  assert.ok(target, "alvo do clique ausente");
  await act(async () => {
    target.click();
  });
  await settle();
}
const row = (root: MiniDomNode, name: string) => all(root, "tr").find((el) => text(el).includes(name) && el.getAttribute("aria-expanded") !== null);
async function choose(root: MiniDomNode, label: string, value: string) {
  const field = all(root, "label").find((el) => text(el).trim().startsWith(label));
  assert.ok(field, `campo ${label}`);
  const control = elements(field, (el) => el.localName === "input" || el.localName === "select")[0]!;
  await act(async () => (propsOf(control).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
  await settle();
}
async function submit(root: MiniDomNode) {
  await act(async () => (propsOf(all(root, "form")[0]!).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}

test("T-4A1 com a chave fiscal e sem a de Configurações, o menu tem a entrada e o endereço direto abre", async () => {
  const screen = await open(["fiscal_config:manage"]);
  try {
    assert.ok(main(screen.node), "a tela abriu pelo endereço");
    assert.match(text(main(screen.node)), /Qual serviço fiscal cada pátio usa/);
    assert.equal(screen.calls.some((call) => call.key.includes("tenant-settings") || call.key.includes("/settings")), false, "não consulta os parâmetros gerais");
    const link = all(screen.node, "a").filter((el) => el.getAttribute("href") === PATH);
    assert.equal(link.length, 1, "a barra lateral tem a entrada, uma vez");
  } finally {
    await screen.unmount();
  }
  for (const role of ["Administrador", "Gestor Operacional", "Financeiro"]) {
    const paths = (permissions: string[]) => buildSidebarNav([role], computeHiddenNavPaths([], [], permissions)).flatMap((group) => group.items.map((item) => item.path));
    assert.equal(paths(["fiscal_config:manage"]).filter((path) => path === PATH).length, 1, role);
    assert.equal(paths(["tenant_settings:read", "fiscal_documents:issue"]).includes(PATH), false, role);
  }
});

test("T-4A2 quem emite sem configurar não vê a entrada, e o endereço direto é recusado sem ler nada", async () => {
  const screen = await open(["fiscal_documents:read", "fiscal_documents:issue", "tenant_settings:read"]);
  assert.equal(main(screen.node), undefined);
  assert.match(text(screen.node), /Acesso não autorizado/);
  assert.equal(all(screen.node, "a").some((el) => el.getAttribute("href") === PATH), false);
  assert.equal(screen.fiscal().length, 0);
  await screen.unmount();
});

test("T-4A3 cada cobrança mostra descrição, município, código e a pendência; o indicador filtra e o filtro sai", async () => {
  const screen = await open(["fiscal_config:manage"]);
  const view = main(screen.node);
  assert.match(text(row(view, "Diária")!), /16\.01 · Guarda de veículos.*1100205.*160101.*Pronta/s);
  assert.match(text(row(view, "Remoção")!), /Nenhum.*Falta escolher/s);
  assert.match(text(row(view, "Lavagem")!), /14\.05 · Remoção de veículos.*Precisa de correção/s);
  await click(row(view, "Lavagem"));
  assert.match(text(view), /não está publicado/);
  assert.match(text(view), /Nenhuma classificação publicada serve para este pátio/);
  await click(all(view, "button").find((el) => text(el).includes("Falta escolher o serviço")));
  assert.equal(row(view, "Diária"), undefined);
  assert.ok(row(view, "Remoção"));
  await click(all(view, "button").find((el) => el.getAttribute("aria-label") === "Limpar filtro"));
  assert.ok(row(view, "Diária"));
  assert.doesNotMatch(text(view), /classification_|linked|REMOVAL|yard/, "nenhum código interno na tela");
  await screen.unmount();
});

test("T-4A4 escolher envia só aquela cobrança, com os dois identificadores, e a lista é relida; retirar envia nulo", async () => {
  const screen = await open(["fiscal_config:manage"]);
  const view = main(screen.node);
  await click(row(view, "Remoção"));
  assert.equal(button(view, "Salvar escolha")!.hasAttribute("disabled"), true, "sem escolha não há o que salvar");
  await choose(view, "Serviço fiscal desta cobrança", "c-pub");
  const before = screen.fiscal().length;
  await click(button(view, "Salvar escolha"));
  assert.deepEqual(screen.writes(), [{ key: "PUT /fiscal/yards/y-1/charge-service-links", body: { kind: "REMOVAL", serviceCatalogId: null, classificationId: "c-pub" } }]);
  assert.deepEqual(screen.fiscal().slice(before + 1).map((call) => call.key).sort(), ["GET /fiscal/configuration", "GET /fiscal/yards/y-1/charge-service-links"]);
  assert.match(text(view), /Serviço fiscal salvo para esta cobrança/);
  await click(row(view, "Lavagem"));
  await click(button(view, "Retirar serviço fiscal"));
  assert.deepEqual(screen.writes()[1]!.body, { kind: "ADDITIONAL", serviceCatalogId: "s-1", classificationId: null });
  await screen.unmount();
});

test("T-4A5 trocar de pátio tira da tela o anterior e descarta a resposta atrasada dele", async () => {
  let release: (response: Response) => void = () => undefined;
  let first = true;
  const body = (yardId: string) => ({ data: { yard: YARDS.find((yard) => yard.id === yardId), configurableYards: YARDS, entries: entries(yardId === "y-1" ? "c-pub" : null) } });
  const screen = await open(["fiscal_config:manage"], {
    links: (yardId) => {
      if (yardId === "y-1" && first) {
        first = false;
        return new Promise<Response>((resolve) => (release = resolve));
      }
      return json(200, body(yardId));
    },
  });
  const view = main(screen.node);
  assert.equal(row(view, "Diária"), undefined, "a leitura do primeiro pátio ainda não voltou");
  await choose(view, "Pátio", "y-2");
  assert.match(text(row(view, "Diária")!), /Falta escolher/);
  await act(async () => release(json(200, body("y-1"))));
  await settle();
  assert.match(text(row(view, "Diária")!), /Falta escolher/, "a resposta atrasada do outro pátio não entra");
  await screen.unmount();
});

test("T-4A6 fonte oficial e publicação aparecem só com a capacidade que o servidor deu", async () => {
  const screen = await open(["fiscal_config:manage"]);
  const view = main(screen.node);
  await click(button(view, "Classificações de serviço"));
  await click(row(view, "De outra filial"));
  assert.equal(button(view, "Publicar"), undefined);
  assert.equal(button(view, "Registrar fonte oficial") ?? button(view, "Alterar fonte oficial"), undefined, "sem capacidade, sem ação");
  await click(row(view, "Vistoria"));
  assert.equal(button(view, "Publicar"), undefined, "sem fonte oficial não se publica");
  await click(button(view, "Registrar fonte oficial"));
  await submit(screen.node);
  assert.equal(screen.writes().length, 0);
  assert.match(text(screen.node), /Informe o código municipal.*Informe o endereço completo/s);
  await choose(screen.node, "Município", "1100205");
  await choose(screen.node, "Código municipal do serviço", "170101");
  await choose(screen.node, "Endereço da fonte oficial", "https://prefeitura.example/lei");
  await submit(screen.node);
  assert.deepEqual(screen.writes(), [{ key: "PUT /fiscal/service-classifications/c-sem-fonte/municipal-evidence", body: { serviceMunicipalityCode: "1100205", municipalServiceCode: "170101", municipalSourceRef: "https://prefeitura.example/lei" } }]);
  await click(row(view, "Remoção de veículos"));
  await click(button(view, "Publicar"));
  assert.equal(screen.writes().length, 1, "abrir a janela não publica");
  const dialog = elements(screen.node, (el) => el.getAttribute("role") === "dialog")[0]!;
  assert.match(text(dialog), /14\.05 · Remoção de veículos.*140501.*prefeitura\.example/s);
  await click(button(dialog, "Publicar"));
  assert.deepEqual(screen.writes()[1], { key: "POST /fiscal/service-classifications/c-draft/activate", body: null });
  await screen.unmount();
});

test("T-4A7 falha, resposta fora do contrato e recusa são estados próprios, nunca lista vazia", async () => {
  for (const response of [() => json(500, {}), () => json(200, { data: {} , meta: {} }), () => json(200, { data: { municipalConfiguration: {} } })]) {
    const screen = await open(["fiscal_config:manage"], { configuration: response });
    const content = text(main(screen.node));
    assert.match(content, /Não foi possível carregar a configuração fiscal|Acesso não permitido/);
    assert.doesNotMatch(content, /Nenhum/);
    await screen.unmount();
  }
  const denied = await open(["fiscal_config:manage"], { configuration: () => json(403, { error: { code: "FORBIDDEN" } }) });
  assert.match(text(main(denied.node)), /Acesso não permitido/);
  await denied.unmount();
  const links = await open(["fiscal_config:manage"], { links: () => json(500, {}) });
  assert.match(text(main(links.node)), /Não foi possível carregar as cobranças deste pátio/);
  await links.unmount();
});

test("T-4A8 cadastro incompleto não sai; a recusa do servidor aparece no campo, sem código interno", async () => {
  const screen = await open(["fiscal_config:manage"], { write: () => json(409, { error: { code: "X", reason: "fiscal_service_code_exists", message: "refused" } }) });
  const view = main(screen.node);
  await click(button(view, "Classificações de serviço"));
  await click(button(view, "Nova classificação"));
  await submit(screen.node);
  assert.equal(screen.writes().length, 0);
  for (const message of [/Escolha onde vale/, /Informe o início da vigência/, /Informe o código do serviço/, /Informe a descrição/]) assert.match(text(screen.node), message);
  await choose(screen.node, "Onde vale", "organization");
  await choose(screen.node, "Código do serviço", "16.02");
  await choose(screen.node, "Descrição", "Remoção");
  await choose(screen.node, "Início da vigência", "2026-12-01");
  await submit(screen.node);
  assert.deepEqual(screen.writes(), [{ key: "POST /fiscal/service-classifications", body: { effective_from: "2026-12-01", all_branches: true, service_code: "16.02", description: "Remoção", is_withheld: false, is_cte: false } }]);
  assert.match(text(screen.node), /Já existe uma classificação em uso com este código/);
  assert.doesNotMatch(text(screen.node), /fiscal_|refused/);
  await screen.unmount();
});
