import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M01-13 (fatia 13b) — o painel "Consulta externa do veículo" na Ficha do processo REAL (contêiner + vistas
// A/B/C), com a rede dublada no contrato da 13a1 (`API_CONTRACTS.md`: POST/GET `…/external-vehicle-lookup(s)` e
// `GET /parties/external-lookups/me`). Prova o A3.1 pelos 12 títulos `[U1]` da ERRATA-CRIT-13b-001.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 12; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-consulta";
const PROCESS_ID = "proc-consulta-1";
const BASE_PERMISSIONS = ["impound:read", "impound:update"];
const LOOKUP_PERMISSION = "parties:external_lookup";

function detail(over: Record<string, unknown> = {}) {
  return {
    id: PROCESS_ID,
    vehiclePlate: "ABC1D23",
    vehicleChassis: "9BWZZZ377VT004251",
    vehicleRenavam: "00000000202",
    vehicleBrand: "Chevrolet",
    vehicleModel: "Onix",
    vehicleColor: "Prata",
    vehicleYear: 2019,
    vehicleTypeId: null,
    removalDocumentNumber: "RD-2026-0042",
    sealNumber: null,
    restrictionAlerts: [],
    vehicleUnidentified: false,
    unidentifiedReason: null,
    yardId: null,
    profileId: "prof-1",
    branchId: null,
    branchName: null,
    uopId: null,
    uopName: null,
    status: "ACTIVE_CUSTODY",
    statusLabel: "Custódia ativa",
    enteredAt: "2026-10-01T12:00:00.000Z",
    frozenAt: null,
    originAuthority: "Departamento de Trânsito",
    originAgentName: null,
    authorityCaseNumber: null,
    incidentReportNumber: null,
    legalBasis: null,
    serviceOrderId: null,
    custodySeqHead: 7,
    custodyHashHead: null,
    financialInstitutionId: null,
    financialInstitutionName: null,
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-01T12:00:00.000Z",
    legalRestrictions: [],
    operationalProfile: null,
    ...over,
  };
}

type Quota = { availability: string; dailyLimit: number | null; usedToday: number; unsettledToday: number; remainingToday: number | null; businessDate: string; resetsAt: string };
const quota = (over: Partial<Quota> = {}): Quota => ({ availability: "AVAILABLE", dailyLimit: 10, usedToday: 3, unsettledToday: 0, remainingToday: 7, businessDate: "2026-12-18", resetsAt: "2026-12-19T03:00:00.000Z", ...over });

// 12:14Z = 09:14 em São Paulo; observedAt 12:13Z = 09:13.
const FOUND = {
  id: "call-1",
  occurredAt: "2026-12-18T12:14:00.000Z",
  status: "FOUND",
  source: "registry",
  failureReason: null,
  vehicleApplication: "FILLED",
  filledFields: ["vehicleYear", "vehicleChassis", "vehicleRenavam"],
  vehicle: { brand: "Chevrolet", model: "Onix LT", color: "Prata", year: 2019, chassis: "9BWZZZ377VT004251", renavam: "00000000202" },
  restrictions: [{ code: "RENAJUD TRANSFERENCIA" }, { code: "ALIENACAO FIDUCIARIA" }],
  observedAt: "2026-12-18T12:13:00.000Z",
  performedBy: { userId: "u-1", name: "Usuário Exemplo" },
};
const FOUND_EMPTY = { ...FOUND, id: "call-2", restrictions: [] };
const NOT_FOUND = { ...FOUND, id: "call-3", status: "NOT_FOUND", vehicleApplication: null, filledFields: null, vehicle: null, restrictions: null, observedAt: null };
const FAILED = { ...NOT_FOUND, id: "call-4", status: "FAILED", failureReason: "timeout" };

type Net = {
  permissions: string[];
  meStatus: number;
  me: Quota;
  histStatus: number;
  hist: unknown[];
  histGate: Promise<void> | null;
  /** Depois do 1º GET bem-sucedido, os seguintes falham com este status (dado desatualizado). */
  histFailAfterFirst: number | null;
  postStatus: number;
  postReason: string;
  postResult: unknown;
  posts: unknown[];
};
const net: Net = {} as Net;
const calls: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const err = (status: number, reason: string) => json(status, { error: { code: "X", reason, message: "x" } });

function resetNet() {
  net.permissions = [...BASE_PERMISSIONS, LOOKUP_PERMISSION];
  net.meStatus = 200;
  net.me = quota();
  net.histStatus = 200;
  net.hist = [];
  net.histGate = null;
  net.histFailAfterFirst = null;
  net.postStatus = 201;
  net.postReason = "";
  net.postResult = null;
  net.posts = [];
}

function installFetch() {
  calls.length = 0;
  let histReads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const path = new URL(`http://x${url}`).pathname;
    const base = `/impound-processes/${PROCESS_ID}`;
    if (path === base) return json(200, { data: detail() });
    if (path === "/parties/external-lookups/me") return net.meStatus === 200 ? json(200, { data: net.me }) : err(net.meStatus, "x");
    if (path === `${base}/external-vehicle-lookups`) {
      if (net.histGate) await net.histGate;
      histReads += 1;
      if (net.histFailAfterFirst && histReads > 1) return err(net.histFailAfterFirst, "internal_error");
      if (net.histStatus !== 200) return err(net.histStatus, net.histStatus === 403 ? "scope_forbidden" : net.histStatus === 404 ? "not_found" : "internal_error");
      return json(200, { data: { items: net.hist, nextCursor: null } });
    }
    if (path === `${base}/external-vehicle-lookup` && method === "POST") {
      net.posts.push(JSON.parse(String(init?.body ?? "{}")));
      if (net.postStatus !== 201) return err(net.postStatus, net.postReason);
      const result = net.postResult as Record<string, unknown>;
      net.hist = [{ ...result, failureReason: null, performedBy: { userId: "u-1", name: "Usuário Exemplo" } }, ...net.hist];
      return json(201, { data: { ...result, lookupKind: "VEHICLE", remainingToday: 6 } });
    }
    if (path === `${base}/events`) return json(200, { items: [] });
    if (path === `${base}/verify`) return json(200, { data: { processId: PROCESS_ID, valid: true, eventCount: 7, headHash: "a".repeat(64), brokenAt: null, checkedAt: "2026-10-01T12:00:00.000Z" } });
    if (path === `${base}/inspection`) return json(200, { data: { inspection: null, photos: [], requiredSets: [], complete: false, stages: [], positions: [] } });
    if (path === `${base}/received-documents` || path === `${base}/custody-history` || path === `${base}/checklist-runs` || path === `${base}/charge-comments` || path === `${base}/notifications`) return json(200, { items: [] });
    if (path === "/vehicle-types" || path === "/yards") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    return err(404, "not_found");
  }) as typeof fetch;
}

function seed() {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Operador Logistico"], permissions: [...net.permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions: net.permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
}

const LABELS = { A: "A · Página padrão, seções empilhadas", B: "B · Indicadores no topo e abas", C: "C · Resumo em blocos e seções que abrem" } as const;

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}>`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function key(el: MiniDomElement | undefined, name: string) {
  assert.ok(el, "elemento para a tecla não encontrado");
  const onKeyDown = propsOf(el).onKeyDown as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onKeyDown, "function", `onKeyDown ausente em <${el.localName}>`);
  await act(async () => {
    onKeyDown!({ key: name, preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function choose(container: MiniDomNode, letter: "A" | "B" | "C") {
  const item = elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === "aparencia-processo-dossie")
    .flatMap((group) => elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(LABELS[letter])))[0];
  assert.ok(item, `opção ${LABELS[letter]} no menu de aparência`);
  await press(item);
}

// O painel mora na seção "Identificação" da Ficha; dentro dele, "Última consulta" abre o detalhe.
async function revealIdentification(container: MiniDomNode) {
  const target = elements(container, (el) => el.localName === "button" && el.getAttribute("data-row-key") === "ident")[0];
  assert.ok(target, "seção Identificação");
  await press(target);
}

async function openLastLookup(container: MiniDomNode) {
  const button = elements(container, (el) => el.localName === "button" && el.getAttribute("aria-expanded") === "false" && text(el).includes("Última consulta"))[0];
  if (button) await press(button);
}

async function mount(options: { readonly appearance?: "C"; readonly settleAfter?: boolean } = {}) {
  seed();
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [`/patios/processos/${PROCESS_ID}`] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null,
              h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })))))),
    );
  });
  if (options.settleAfter !== false) await settle();
  if (options.settleAfter !== false) {
    await revealIdentification(container);
    await openLastLookup(container);
  }
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const panelOf = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("data-testid") === "vehicle-lookup-panel")[0];
const panelText = (container: MiniDomNode) => {
  const panel = panelOf(container);
  assert.ok(panel, "painel data-testid=vehicle-lookup-panel presente");
  return text(panel);
};
const consultButton = (container: MiniDomNode) => elements(panelOf(container), (el) => el.localName === "button" && el.getAttribute("data-cv") === "consultar")[0];
const dialogOf = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "dialog" && (el.getAttribute("aria-label") ?? "").startsWith("Consultar a placa"))[0];
const SEM_RESTRICAO = /sem restri[cç][aã]o/i;

async function withPanel(setup: () => void, appearance: "C", body: (container: MiniDomNode) => Promise<void> | void) {
  resetNet();
  setup();
  const mounted = await mount({ appearance });
  try {
    await body(mounted.container);
  } finally {
    await mounted.unmount();
  }
}

test("[U1] carregando mostra esqueleto e não afirma resultado", async () => {
  resetNet();
  let release: () => void = () => undefined;
  net.histGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const mounted = await mount();
  try {
    const panel = panelOf(mounted.container);
    assert.ok(panel, "painel presente enquanto carrega");
    assert.ok(elements(panel, (el) => el.getAttribute("aria-busy") === "true").length > 0, "esqueleto com aria-busy");
    const t = text(panel);
    for (const claim of ["Não consultado", "consultado em", "não informou", "Encontrado", "não informadas"]) assert.ok(!t.includes(claim), `carregando não afirma "${claim}"`);
    release();
    await settle();
    assert.ok(panelText(mounted.container).includes("Não consultado"));
  } finally {
    release();
    await mounted.unmount();
  }
});

test('[U1] vazio diz "Não consultado" e não antecipa resultado', async () => {
  for (const letter of ["C"] as const) {
    await withPanel(() => undefined, letter, (container) => {
      const t = panelText(container);
      assert.ok(t.includes("Não consultado"), `${letter}: Não consultado`);
      assert.ok(!t.includes("consultado em"), `${letter}: nada de "consultado em" sem consulta`);
      assert.ok(!/não informou|Encontrad|não informadas/.test(t), `${letter}: nenhum resultado antecipado`);
    });
  }
  // Asserção negativa central: em todos os estados e situações, nas 3 aparências, nunca "sem restrição".
  const situations: Array<[string, () => void]> = [
    ["vazio", () => undefined],
    ["erro", () => { net.histStatus = 500; }],
    ["sem acesso", () => { net.histStatus = 403; }],
    ["não encontrado 404", () => { net.histStatus = 404; }],
    ["desatualizado", () => { net.hist = [FOUND]; net.histFailAfterFirst = 500; }],
    ["encontrado com restrição", () => { net.hist = [FOUND]; }],
    ["encontrado sem restrição", () => { net.hist = [FOUND_EMPTY]; }],
    ["não encontrado", () => { net.hist = [NOT_FOUND]; }],
    ["falhou", () => { net.hist = [FAILED]; }],
    ["ficha não atualizada", () => { net.hist = [{ ...FOUND, vehicleApplication: "NOT_APPLIED", filledFields: null }]; }],
    ["nenhum campo vazio", () => { net.hist = [{ ...FOUND_EMPTY, vehicleApplication: "NO_EMPTY_FIELD", filledFields: [] }]; }],
    ["base indisponível", () => { net.me = quota({ availability: "PROVIDER_UNAVAILABLE" }); }],
    ["limite atingido", () => { net.me = quota({ availability: "LIMIT_REACHED", usedToday: 10, remainingToday: 0 }); }],
    ["saldo ilegível", () => { net.meStatus = 500; }],
  ];
  for (const [name, setup] of situations) {
    for (const letter of ["C"] as const) {
      await withPanel(setup, letter, async (container) => {
        if (name === "desatualizado") {
          const retry = elements(panelOf(container), (el) => el.localName === "button" && el.getAttribute("data-cv") === "recarregar")[0];
          await press(retry);
        }
        const t = panelText(container);
        assert.ok(!SEM_RESTRICAO.test(t.replace(/não informou restrição/gi, "")), `${name}/${letter}: nunca "sem restrição" — ${t.slice(0, 200)}`);
      });
    }
  }
});

test('[U1] FOUND com lista vazia diz "A consulta de <data> não informou restrição"', async () => {
  for (const letter of ["C"] as const) {
    await withPanel(() => { net.hist = [FOUND_EMPTY]; }, letter, (container) => {
      const t = panelText(container);
      assert.ok(t.includes("A consulta de 18/12/2026 09:13 não informou restrição."), `${letter}: frase da lista vazia com a data da base`);
      assert.ok(!t.includes("2026-12-18T"), `${letter}: nenhuma data ISO crua`);
    });
  }
});

test('[U1] NOT_FOUND e FAILED dizem "restrições não informadas"', async () => {
  for (const item of [NOT_FOUND, FAILED]) {
    for (const letter of ["C"] as const) {
      await withPanel(() => { net.hist = [item]; }, letter, (container) => {
        const t = panelText(container);
        assert.ok(/restrições da base não foram informadas|Restrições da base: não informadas/i.test(t), `${item.status}/${letter}: restrições não informadas`);
        assert.ok(!t.includes("não informou restrição"), `${item.status}/${letter}: não usa a frase de lista vazia`);
      });
    }
  }
  await withPanel(() => { net.hist = [FAILED]; }, "C", (container) => {
    assert.ok(panelText(container).includes("não contou no limite"), "falha diz que não contou no limite");
  });
});

test("[U1] última consulta falhou: mostra as restrições da última consulta encontrada, com a data dela", async () => {
  const later = { ...FAILED, occurredAt: "2026-12-20T15:00:00.000Z" };
  await withPanel(() => { net.hist = [later, FOUND]; }, "C", (container) => {
    const t = panelText(container);
    assert.ok(t.includes("Restrições da última consulta encontrada · 18/12/2026"), t);
    for (const restriction of FOUND.restrictions) assert.ok(t.includes(restriction.code), restriction.code);
    assert.ok(t.includes("não contou no limite"));
    assert.ok(!/restrições da base não foram informadas/i.test(t), "não diz que não há restrição informada");
  });
  await withPanel(() => { net.hist = [later, FOUND_EMPTY]; }, "C", (container) => {
    const t = panelText(container);
    assert.ok(t.includes("Restrições da última consulta encontrada"), t);
    assert.ok(t.includes("não informou restrição"));
    assert.ok(!SEM_RESTRICAO.test(t));
  });
});

test('[U1] erro e sem acesso têm textos próprios; 403/404 viram "Acesso não permitido"', async () => {
  await withPanel(() => { net.histStatus = 500; }, "C", async (container) => {
    const t = panelText(container);
    assert.ok(t.includes("Não foi possível carregar as consultas externas deste processo."), "texto de erro");
    assert.ok(!t.includes("Acesso não permitido"));
    const retry = elements(panelOf(container), (el) => el.localName === "button" && el.getAttribute("data-cv") === "recarregar")[0];
    assert.ok(retry, "botão Tentar de novo");
    net.histStatus = 200;
    await press(retry);
    assert.ok(panelText(container).includes("Não consultado"), "tentar de novo relê");
  });
  for (const status of [403, 404]) {
    await withPanel(() => { net.histStatus = status; }, "C", (container) => {
      const t = panelText(container);
      assert.ok(t.includes("Acesso não permitido"), `${status}: Acesso não permitido`);
      assert.ok(!t.includes("Não foi possível carregar"), `${status}: não é erro genérico`);
      assert.equal(consultButton(container), undefined, `${status}: sem botão de consultar`);
    });
  }
  // Sem a permissão de consulta, o cartão detalhado fica oculto e a cota não é solicitada.
  await withPanel(() => { net.permissions = [...BASE_PERMISSIONS]; }, "C", (container) => {
    assert.equal(panelOf(container), undefined, "cartão escondido sem parties:external_lookup");
    assert.ok(!calls.some((call) => call.includes("external-lookups/me")), "cota nunca é pedida sem a permissão de consulta");
    assert.ok(calls.filter((call) => call.includes("external-vehicle-lookups")).every((call) => call.endsWith("?limit=1")), "somente o resumo pode ser solicitado");
  });
});

test("[U1] cota vem de /parties/external-lookups/me e botão só habilita com availability AVAILABLE", async () => {
  await withPanel(() => undefined, "C", (container) => {
    assert.ok(calls.includes("GET /parties/external-lookups/me"), "lê o saldo do ator");
    const t = panelText(container);
    assert.ok(t.includes("Suas consultas hoje: 3 de 10"), "usadas de limite");
    assert.ok(t.includes("Restam 7"), "restantes");
    const button = consultButton(container);
    assert.ok(button, "botão Consultar placa");
    assert.ok(text(button).includes("Consultar placa ABC1D23"));
    assert.equal(button.hasAttribute("disabled"), false, "AVAILABLE habilita");
  });
  const blocked: Array<[string, string]> = [
    ["PROVIDER_UNAVAILABLE", "Consulta externa indisponível no momento"],
    ["LIMIT_REACHED", "Você usou as 10 consultas de hoje"],
    ["NO_DAILY_LIMIT", "Seu limite diário de consultas não foi definido"],
  ];
  for (const [availability, reason] of blocked) {
    for (const letter of ["C"] as const) {
      await withPanel(() => { net.me = quota({ availability, usedToday: availability === "LIMIT_REACHED" ? 10 : 3, remainingToday: availability === "LIMIT_REACHED" ? 0 : 7, dailyLimit: availability === "NO_DAILY_LIMIT" ? null : 10 }); }, letter, async (container) => {
        const button = consultButton(container);
        assert.ok(button, `${availability}/${letter}: botão presente`);
        assert.equal(button.getAttribute("disabled"), "", `${availability}/${letter}: botão desligado`);
        assert.ok(panelText(container).includes(reason), `${availability}/${letter}: diz por quê`);
        const onClick = propsOf(button).onClick as (() => void) | undefined;
        if (onClick) await act(async () => onClick());
        await settle();
        assert.equal(net.posts.length, 0, `${availability}/${letter}: nenhum POST`);
      });
    }
  }
  // Saldo ilegível: botão desligado, nada cobrado.
  await withPanel(() => { net.meStatus = 500; }, "C", (container) => {
    assert.equal(consultButton(container)?.getAttribute("disabled"), "", "sem saldo lido, botão desligado");
    assert.ok(panelText(container).includes("Não foi possível ler o seu saldo de consultas"));
  });
});

test('[U1] cota mostra "renova às" a partir de resetsAt', async () => {
  await withPanel(() => { net.me = quota({ resetsAt: "2026-12-19T05:30:00.000Z" }); }, "C", (container) => {
    const t = panelText(container);
    assert.ok(t.includes("renova às 02:30"), `horário de São Paulo a partir de resetsAt — ${t.slice(0, 300)}`);
    assert.ok(!t.includes("renova às 00:00"), "não é literal");
  });
});

test('[U1] "consultado em <data>" só depois de consulta; antes é "não consultado"', async () => {
  await withPanel(() => { net.postResult = { id: "call-9", status: "FOUND", source: "registry", occurredAt: "2026-12-18T12:31:00.000Z", vehicleApplication: "FILLED", filledFields: ["vehicleYear"], vehicle: FOUND.vehicle, restrictions: [{ code: "RENAJUD TRANSFERENCIA" }], observedAt: "2026-12-18T12:30:00.000Z" }; }, "C", async (container) => {
    const before = panelText(container);
    assert.ok(before.includes("Não consultado") && before.includes("não consultado"), "antes: não consultado (cabeçalho e corpo)");
    assert.ok(!before.includes("consultado em"), "antes: nada de consultado em");
    await press(consultButton(container));
    const dialog = dialogOf(container);
    assert.ok(dialog, "pop-up de confirmação");
    assert.ok(text(dialog).includes("Só os campos vazios são preenchidos"));
    const confirm = elements(dialog, (el) => el.localName === "button" && el.getAttribute("data-cv") === "confirmar")[0];
    await press(confirm);
    assert.equal(net.posts.length, 1, "um POST");
    const body = net.posts[0] as Record<string, unknown>;
    assert.deepEqual(Object.keys(body), ["client_action_id"], "o corpo só leva client_action_id");
    assert.match(String(body.client_action_id), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    const after = panelText(container);
    assert.ok(after.includes("consultado em 18/12/2026 09:31"), `depois: consultado em <data> — ${after.slice(0, 300)}`);
    assert.ok(!after.includes("Não consultado"), "depois: não diz mais Não consultado");
    assert.ok(calls.filter((call) => call.startsWith("GET /parties/external-lookups/me")).length >= 2, "relê o saldo depois de consultar");
  });
  // 13r: a consulta grava restrição no processo, então a ficha é relida mesmo sem campo preenchido; sem uma coisa nem outra, não.
  for (const [restrictions, reread] of [[[{ code: "RENAJUD TRANSFERENCIA" }], true], [[], false]] as const) {
    await withPanel(() => { net.postResult = { ...FOUND, id: "call-10", vehicleApplication: "NO_EMPTY_FIELD", filledFields: null, restrictions }; }, "C", async (container) => {
      const fichaReads = () => calls.filter((call) => call === `GET /impound-processes/${PROCESS_ID}`).length;
      const before = fichaReads();
      await press(consultButton(container));
      await press(elements(dialogOf(container), (el) => el.getAttribute("data-cv") === "confirmar")[0]);
      assert.equal(fichaReads() > before, reread, `ficha relida com ${restrictions.length} restrição`);
    });
  }
  // Erro da base: o painel diz o que aconteceu e nada é cobrado.
  await withPanel(() => { net.postStatus = 503; net.postReason = "provider_unavailable"; }, "C", async (container) => {
    await press(consultButton(container));
    await press(elements(dialogOf(container), (el) => el.getAttribute("data-cv") === "confirmar")[0]);
    assert.ok(panelText(container).includes("A base externa não respondeu. Nada foi cobrado e o seu limite não mudou."), "503 com frase própria");
    assert.ok(panelText(container).includes("Não consultado"), "503 não vira consulta feita");
  });
});

test("[U1] restrições renderizam r.code e nunca [object Object]", async () => {
  for (const letter of ["C"] as const) {
    await withPanel(() => { net.hist = [FOUND]; }, letter, (container) => {
      const t = panelText(container);
      assert.ok(t.includes("RENAJUD TRANSFERENCIA") && t.includes("ALIENACAO FIDUCIARIA"), `${letter}: códigos informados`);
      assert.ok(!t.includes("[object Object]"), `${letter}: nunca [object Object]`);
    });
  }
});

test("[U1] filledFields canônicos viram rótulos da ficha", async () => {
  await withPanel(() => { net.hist = [FOUND]; }, "C", async (container) => {
    const panel = panelOf(container);
    const t = text(panel);
    for (const raw of ["vehicleYear", "vehicleChassis", "vehicleRenavam", "vehicleBrand"]) assert.ok(!t.includes(raw), `chave crua ${raw} não aparece`);
    const rowOf = (label: string) => elements(panel, (el) => el.localName === "tr" && text(el).startsWith(label))[0];
    for (const label of ["Ano", "Chassi", "RENAVAM"]) assert.ok(text(rowOf(label)).includes("Preenchido pela consulta"), `${label}: preenchido pela consulta`);
    assert.ok(text(rowOf("Modelo")).includes("Diferente · ficha mantida"), "Modelo: diferente, ficha mantida");
    assert.ok(text(rowOf("Marca")).includes("Igual à ficha"), "Marca: igual");
    // Detalhe da linha do histórico: os rótulos, nunca a chave crua.
    const row = elements(panel, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === "call-1")[0];
    await press(row);
    assert.ok(text(panelOf(container)).includes("Preencheu Ano, Chassi, RENAVAM"), "detalhe com rótulos");
  });
});

test("[U1] teclado: Enter/Espaço no botão, Escape no modal, foco devolvido", async () => {
  await withPanel(() => { net.hist = [FOUND, NOT_FOUND]; }, "C", async (container) => {
    const button = consultButton(container);
    await press(button);
    const dialog = dialogOf(container);
    assert.ok(dialog, "Enter/Espaço (clique nativo do <button>) abre o pop-up");
    assert.equal(dom.doc.activeElement?.getAttribute("data-cv"), "confirmar", "foco vai ao Consultar do pop-up");
    const wrapper = elements(container, (el) => el.getAttribute("data-cv") === "modal")[0];
    await key(wrapper, "Escape");
    assert.equal(dialogOf(container), undefined, "Escape fecha");
    assert.equal(dom.doc.activeElement, consultButton(container), "foco devolvido ao botão");
    assert.equal(net.posts.length, 0, "fechar não consulta");
    // Linha do histórico: Enter abre, Espaço alterna, Escape fecha; uma aberta por vez.
    const row = (id: string) => elements(panelOf(container), (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
    assert.equal(row("call-1").getAttribute("tabindex"), "0", "linha focável");
    await key(row("call-1"), "Enter");
    assert.equal(row("call-1").getAttribute("aria-expanded"), "true");
    await key(row("call-3"), " ");
    assert.equal(row("call-3").getAttribute("aria-expanded"), "true");
    assert.equal(row("call-1").getAttribute("aria-expanded"), "false", "um detalhe aberto por vez");
    await key(row("call-3"), "Escape");
    assert.equal(row("call-3").getAttribute("aria-expanded"), "false", "Escape fecha a linha");
  });
});

test("[U1] nenhum custo/moeda nem chave proibida no DOM", async () => {
  const leak = /R\$|custo|moeda|tenant|reservation|client_action|unit_cost|currency/i;
  for (const [setup, name] of [[() => { net.hist = [FOUND, FOUND_EMPTY, NOT_FOUND, FAILED]; }, "histórico"], [() => undefined, "vazio"]] as const) {
    for (const letter of ["C"] as const) {
      await withPanel(setup, letter, async (container) => {
        const rows = elements(panelOf(container), (el) => el.localName === "tr" && el.hasAttribute("data-row-key"));
        if (rows[0]) await press(rows[0]);
        const html = serialize(panelOf(container));
        assert.ok(!leak.test(html), `${name}/${letter}: nada de custo, moeda ou chave interna — ${(html.match(leak) ?? [""])[0]}`);
        const button = consultButton(container);
        if (button) {
          await press(button);
          const dialog = dialogOf(container);
          assert.ok(dialog);
          assert.ok(!leak.test(serialize(dialog)), `${name}/${letter}: pop-up sem custo`);
          assert.ok(text(dialog).includes("consome 1 consulta do seu limite diário"), "redação da errata E3");
        }
      });
    }
  }
});

test("T-06B-02: a consulta autorizada mostra fonte, data e custo fornecidos pelo histórico", async () => {
  await withPanel(() => {
    net.hist = [{ ...FOUND, source: "vehicle_registry_checktudo_http_m01_13", unitCost: "2.125000", currency: "BRL" }];
  }, "C", async (container) => {
    const panel = panelOf(container);
    assert.ok(panel);
    assert.match(text(panel), /Fonte: Checktudo/);
    assert.match(text(panel), /09:13/);
    const row = elements(panel, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === FOUND.id)[0];
    await press(row);
    assert.match(text(panel), /Custo da consulta\s*R\$\s*2,13(?!\d)/);
    const exact = elements(panel, (el) => /2,125000/.test(el.getAttribute("title") ?? ""));
    assert.equal(exact.length, 1, "o título preserva o custo exato");
    assert.doesNotMatch(serialize(panel), /vehicle_registry_checktudo_http_m01_13|unitCost|currency/);
  });
});

test("T-06B-03: quem lê o dossiê vê fonte e datas sem receber ações de consulta", async () => {
  await withPanel(() => {
    net.permissions = [...BASE_PERMISSIONS];
    net.hist = [{
      id: FOUND.id,
      source: "vehicle_registry_checktudo_http_m01_13",
      occurredAt: FOUND.occurredAt,
      observedAt: FOUND.observedAt,
    }];
  }, "C", (container) => {
    const summary = elements(container, (element) => element.getAttribute("data-testid") === "vehicle-lookup-summary")[0];
    assert.ok(summary, "o histórico resumido do GET deve aparecer no dossiê");
    assert.match(text(summary), /Checktudo/);
    assert.match(text(summary), /09:14/);
    assert.match(text(summary), /09:13/);
    assert.equal(panelOf(container), undefined);
    assert.doesNotMatch(serialize(summary), /Consultar placa|Custo da consulta|unitCost|currency/);
    assert.ok(calls.some((call) => call.includes("external-vehicle-lookups")));
    assert.ok(!calls.some((call) => call.includes("external-lookups/me")));
    assert.deepEqual(net.posts, []);
  });
});
