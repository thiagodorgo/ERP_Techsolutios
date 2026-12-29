import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";
import { abrirTodas } from "./helpers/abrir-todas";

// B-LEG-M10-03 (03c) — pré-entrada simples e vínculo posterior com a OS, com as telas MONTADAS e um servidor de mentira que
// responde pelo contrato. O corpo da criação passa pelo normalizador real do servidor. Dados sintéticos.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { normalizeSimplePreentry } = await import("../../src/modules/impound/impound.preentry");
const { ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { PreEntradaModal, preentryDraftKey } = await import("../src/modules/patios/processes/components/PreEntradaModal");
const { VincularOsModal } = await import("../src/modules/patios/processes/components/VincularOsModal");
const { EMPTY_PROCESS_DRAFT, readProcessDraft, writeProcessDraft } = await import("../src/modules/patios/processes/processes.draft");
const { describeEventPayload } = await import("../src/modules/patios/processes/processes.adapter");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

type Json = Record<string, any>;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async (ms = 0) => {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, i === 0 ? ms : 0)); });
};

const ORG = "org-sintetica";
const PID = "77777777-7777-4777-8777-777777777777";
const YARD = "22222222-2222-4222-8222-222222222222";
const PROFILE = "11111111-1111-4111-8111-111111111111";
const TYPE = "55555555-5555-4555-8555-555555555555";
const osId = (n: number) => `99999999-9999-4999-8999-${String(n).padStart(12, "0")}`;
const OS = Array.from({ length: 23 }, (_, i) => ({ id: osId(i + 1), code: `OS-${String(i + 1).padStart(4, "0")}`, vehicleLabel: i === 1 ? null : `TST${i + 10}AB`, completedAt: "2026-12-20T15:00:00.000Z" }));

type Answer = "queda" | readonly [number, Json];
const refusal = (status: number, reason: string, extra: Json = {}): Answer => [status, { error: { code: "IMPOUND", reason, message: "x", ...extra } }];
let puts: Answer[] = [];
let posts: Answer[] = [];
let optionsAnswer: Answer | null = null;
let used = new Set<string>();
let linkedTo: string | null = null;
let status = "IN_REMOVAL";
let workOrdersModule = true;
let patiosModule = true;
let calls: { method: string; path: string; query: URLSearchParams; body: Json | null }[] = [];

const answer = (value: Answer) => {
  if (value === "queda") throw new TypeError("Failed to fetch");
  return new Response(JSON.stringify(value[1]), { status: value[0], headers: { "Content-Type": "application/json" } });
};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  const path = url.pathname.replace("/api/v1", "");
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : null;
  calls.push({ method, path, query: url.searchParams, body });
  if (path === "/navigation/menu") return answer([200, { data: [...(workOrdersModule ? [{ id: "operations.workOrders", label: "Ordens de Serviço", path: "/work-orders", icon: "Wrench", group: "operations", order: 220, status: "implemented", requiredPermissions: ["work_orders:read"], requiredModules: ["work_orders"] }] : []), ...(patiosModule ? [{ id: "patios.processes", label: "Processos", path: "/patios/processos", icon: "FileStack", group: "patios", order: 1, status: "implemented", requiredPermissions: ["impound:read"], requiredModules: ["patios"] }] : [])], metadata: { governedPaths: ["/work-orders"] } }]);
  if (path === "/impound-processes" && method === "POST") return answer(posts.shift() ?? [201, { data: { id: PID, status: "IN_REMOVAL", serviceOrderId: null, preentrySource: "RECEPTION_WEB" }, replayed: false, warnings: [] }]);
  if (path === "/impound-processes/entry-options") return answer([200, { data: { yards: [{ id: YARD, name: "Pátio Sintético" }], profiles: [{ id: PROFILE, name: "Convênio Sintético" }], vehicleTypes: [{ id: TYPE, name: "Automóvel" }] } }]);
  if (path === `/impound-processes/${PID}/service-order-link/options`) {
    if (optionsAnswer) return answer(optionsAnswer);
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    const rows = OS.filter((item) => !used.has(item.id) && `${item.code} ${item.vehicleLabel ?? ""}`.toLowerCase().includes(search));
    const [limit, offset] = [Number(url.searchParams.get("limit")), Number(url.searchParams.get("offset"))];
    return answer([200, { data: rows.slice(offset, offset + limit), pagination: { limit, offset, total: rows.length } }]);
  }
  if (path === `/impound-processes/${PID}/service-order-link` && method === "PUT") {
    const next = puts.shift();
    if (next) return answer(next);
    linkedTo = body!.service_order_id as string;
    return answer([200, { data: { processId: PID, serviceOrderId: linkedTo, linkedAt: "2026-12-27T12:00:00.000Z", linkedBy: null } }]);
  }
  if (path === `/impound-processes/${PID}`) {
    return answer([200, { data: { id: PID, vehiclePlate: "TST0A00", vehicleUnidentified: false, status, statusLabel: "Em remoção", profileId: PROFILE, originAuthority: "Departamento de Trânsito", serviceOrderId: linkedTo, custodySeqHead: 1, legalRestrictions: [], operationalProfile: null, restrictionAlerts: [] } }]);
  }
  if (path === "/impound-processes" || path.startsWith("/yards") || path.startsWith("/vehicle-types")) return answer([200, { items: [], pagination: { limit: 20, offset: 0, total: 0 } }]);
  return answer([404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto" } }]);
}) as typeof fetch;

function reset(): void {
  [puts, posts, optionsAnswer, used, linkedTo, status, calls] = [[], [], null, new Set(), null, "IN_REMOVAL", []];
  workOrdersModule = true;
  patiosModule = true;
  dom.storage.clear();
}
type Mounted = { readonly container: MiniDomElement; unmount(): Promise<void> };
async function mount(node: React.ReactNode): Promise<Mounted> {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(<MemoryRouter>{node}</MemoryRouter>));
  await settle();
  return { container, unmount: () => act(async () => root.unmount()) };
}
async function mountPage(path: string, permissions: readonly string[], backendRoles?: string[]): Promise<Mounted> {
  const context = { tenantId: ORG, tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" };
  setStoredAuthSession({ ...mockSession, tenant: { id: ORG, name: context.tenantName }, user: { ...mockSession.user, roles: ["manager"], backendRoles, permissions: [...permissions] }, contexts: [context] } as never);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(context));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}><AuthProvider><TenantProvider><PermissionProvider><Routes>
        <Route path="/patios/processos" element={<ProcessosPage />} />
        <Route path="/patios/processos/:processId" element={<ProcessoDossiePage />} />
      </Routes></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>,
    ),
  );
  await settle();
  if (await abrirTodas(container, act)) await settle();
  return { container, unmount: () => act(async () => root.unmount()) };
}

const buttons = (m: Mounted, label: string) => elements(m.container, (el) => el.localName === "button" && text(el).trim() === label);
const says = (m: Mounted, phrase: string) => assert.ok(text(m.container).includes(phrase), `esperava "${phrase}" em: ${text(m.container)}`);
const silent = (m: Mounted, phrase: string) => assert.ok(!text(m.container).includes(phrase), `não esperava "${phrase}"`);
async function click(m: Mounted, label: string): Promise<void> {
  const target = buttons(m, label)[0];
  assert.ok(target, `botão "${label}" em: ${text(m.container)}`);
  assert.notEqual(propsOf(target).disabled, true, `botão "${label}" habilitado`);
  await act(async () => (propsOf(target).onClick as () => void)());
  await settle();
}
async function save(m: Mounted): Promise<void> {
  const form = elements(m.container, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
async function pick(m: Mounted, code: string): Promise<void> {
  const row = elements(m.container, (el) => el.localName === "tr" && text(el).includes(code))[0];
  assert.ok(row, `linha ${code}`);
  await act(async () => (propsOf(row).onClick as (event: unknown) => void)({ target: row, currentTarget: row, preventDefault() {}, stopPropagation() {} }));
  await settle();
}
const sentPuts = () => calls.filter((call) => call.method === "PUT").map((call) => call.body);
const sentPosts = () => calls.filter((call) => call.method === "POST" && call.path === "/impound-processes").map((call) => call.body!);
const reads = () => calls.filter((call) => call.path.endsWith("/service-order-link/options"));

const linkEvents: string[] = [];
const linkModal = (open = true) => (
  <VincularOsModal processId={PID} vehicleLabel="TST0A00" context={{ tenantId: ORG }} canOpenServiceOrder={open} onClose={() => void linkEvents.push("fechou")} onProcessChanged={() => void linkEvents.push("processo-mudou")} onLinked={(option) => void linkEvents.push(option.code)} />
);

const filled = { ...EMPTY_PROCESS_DRAFT, plate: "TST0A00", vehicleTypeId: TYPE, brand: "Fabricante", model: "Modelo", color: "Cor", ownerName: "Proprietário Sintético", yardId: YARD, profileId: PROFILE, originAuthority: "Autoridade Sintética", removalDocumentNumber: "REM-1" };
const preentryEvents: string[] = [];
const preentryModal = () => (
  <PreEntradaModal context={{ tenantId: ORG }} userId="ana" canOpenProcess={true} onClose={() => void preentryEvents.push("fechou")} onCreated={(id) => void preentryEvents.push(`criou:${id}`)} onOpenProcess={(id) => void preentryEvents.push(`abriu:${id}`)} />
);

test("pré-entrada: sem os dados mínimos nada é enviado e cada campo diz o que falta", async () => {
  reset();
  const m = await mount(preentryModal());
  await save(m);
  assert.equal(sentPosts().length, 0);
  for (const phrase of ["Informe a placa.", "Informe o tipo de veículo.", "Informe o fabricante.", "Informe o modelo.", "Informe a cor.", "Informe o nome do proprietário.", "Perfil normativo é obrigatório.", "Autoridade solicitante é obrigatória.", "Informe o documento de remoção."]) says(m, phrase);
  silent(m, "Escolha o pátio.");
  await m.unmount();
});

test("pré-entrada: o corpo é aceito pelo servidor, a queda não troca a chave e o sucesso abre a ficha", async () => {
  reset();
  preentryEvents.length = 0;
  writeProcessDraft(preentryDraftKey(ORG, "ana"), filled);
  posts = ["queda"];
  const m = await mount(preentryModal());
  await save(m);
  says(m, "Não deu para confirmar se o processo foi aberto.");
  await save(m);
  const [first, second] = sentPosts();
  assert.deepEqual(first, second, "a repetição manda o mesmo envio, com a mesma chave");
  assert.equal(first!.entry_mode, "simple_preentry");
  assert.equal(first!.vehicle_unidentified, false);
  assert.doesNotThrow(() => normalizeSimplePreentry(first!));
  assert.deepEqual(preentryEvents, [`criou:${PID}`]);
  assert.equal(readProcessDraft(preentryDraftKey(ORG, "ana")), null, "gravado: o rascunho sai");
  await m.unmount();
});

test("pré-entrada: a recusa marca o campo sem falar em passo, e o conflito oferece o processo já aberto", async () => {
  reset();
  preentryEvents.length = 0;
  writeProcessDraft(preentryDraftKey(ORG, "ana"), { ...filled, unidentified: true, unidentifiedReason: "Placa ilegível" });
  posts = [refusal(422, "creation_requirement_missing", { field: "vehicle_plate" }), refusal(404, "not_found"), refusal(409, "client_action_conflict", { details: { processId: PID } })];
  const m = await mount(preentryModal());
  await save(m);
  says(m, "Falta a identificação do veículo. Nada foi gravado.");
  silent(m, "passo");
  assert.doesNotThrow(() => normalizeSimplePreentry(sentPosts()[0]!));
  await save(m);
  says(m, "O pátio ou o perfil escolhido não está no seu acesso.");
  await save(m);
  says(m, "Este envio já abriu um processo, com outros dados.");
  await click(m, "Abrir o processo");
  assert.deepEqual(preentryEvents, [`abriu:${PID}`]);
  await m.unmount();
});

test("vínculo: páginas e total do servidor, e a busca volta para a primeira página", async () => {
  reset();
  const m = await mount(linkModal());
  says(m, "1–10 de 23");
  says(m, "Não informado");
  await click(m, "Próxima");
  says(m, "11–20 de 23");
  says(m, "OS-0011");
  const input = elements(m.container, (el) => el.localName === "input")[0]!;
  await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value: " OS-0003 " } }));
  await settle(340);
  says(m, "1–1 de 1");
  const last = reads().at(-1)!.query;
  assert.deepEqual([last.get("search"), last.get("offset"), last.get("limit")], ["OS-0003", "0", "10"]);
  assert.equal(reads().length, 3, "uma leitura por página ou busca");
  await m.unmount();
});

test("vínculo: OS usada por outro processo relê a lista, explica e deixa escolher outra", async () => {
  reset();
  linkEvents.length = 0;
  puts = [refusal(409, "service_order_already_linked")];
  const m = await mount(linkModal());
  assert.equal(propsOf(buttons(m, "Vincular OS")[0]!).disabled, true, "sem escolha não há envio");
  await pick(m, "OS-0001");
  says(m, "OS escolhida: OS-0001");
  used.add(osId(1));
  await click(m, "Vincular OS");
  says(m, "Outro processo já usou esta OS.");
  silent(m, "OS-0001");
  says(m, "1–10 de 22");
  assert.deepEqual(linkEvents, []);
  await pick(m, "OS-0002");
  silent(m, "Outro processo já usou esta OS.");
  await click(m, "Vincular OS");
  assert.deepEqual(sentPuts(), [{ service_order_id: osId(1) }, { service_order_id: osId(2) }]);
  assert.deepEqual(linkEvents, ["OS-0002"]);
  await m.unmount();
});

test("vínculo: processo já ligado por outra pessoa encerra a escolha; queda permite repetir a mesma OS", async () => {
  reset();
  linkEvents.length = 0;
  puts = ["queda", refusal(409, "process_already_linked")];
  const m = await mount(linkModal());
  await pick(m, "OS-0004");
  await click(m, "Vincular OS");
  says(m, "Não deu para confirmar o vínculo.");
  says(m, "OS escolhida: OS-0004");
  await click(m, "Vincular OS");
  says(m, "Outra pessoa já vinculou uma OS a este processo.");
  assert.equal(buttons(m, "Vincular OS").length, 0);
  assert.deepEqual(linkEvents, ["processo-mudou"]);
  await m.unmount();
});

test("vínculo: erro nunca vira lista vazia; vazio e sem acesso têm o próprio texto", async () => {
  reset();
  optionsAnswer = [503, { error: { code: "X", reason: "fora", message: "x" } }];
  let m = await mount(linkModal());
  says(m, "Não foi possível carregar as OS");
  silent(m, "Nenhuma OS");
  optionsAnswer = [200, { data: [], pagination: { limit: 10, offset: 0, total: 0 } }];
  await click(m, "Tentar novamente");
  says(m, "Nenhuma OS para vincular");
  await m.unmount();
  optionsAnswer = refusal(403, "permission_required");
  m = await mount(linkModal());
  says(m, "Acesso não permitido");
  assert.equal(buttons(m, "Vincular OS").length, 0);
  await m.unmount();
});

const PATH = `/patios/processos/${PID}`;
test("ficha: mostra que não há OS, só quem pode alterar vincula, e depois a ficha é relida", async () => {
  reset();
  let m = await mountPage(PATH, ["impound:read"]);
  says(m, "Sem OS vinculada");
  assert.equal(buttons(m, "Vincular OS").length, 0, "sem impound:update não há ação");
  await m.unmount();

  m = await mountPage(PATH, ["impound:read", "impound:update"]);
  await click(m, "Vincular OS");
  await pick(m, "OS-0005");
  assert.equal(elements(m.container, (el) => el.localName === "a" && text(el).includes("Abrir a OS")).length, 0, "sem ler OS não há atalho");
  const submit = buttons(m, "Vincular OS").at(-1)!;
  await act(async () => (propsOf(submit).onClick as () => void)());
  await settle();
  says(m, "Vínculo gravado: OS-0005.");
  silent(m, "Sem OS vinculada");
  assert.equal(buttons(m, "Vincular OS").length, 0);
  assert.equal(elements(m.container, (el) => el.getAttribute("role") === "dialog").length, 0);
  await m.unmount();
});

test("ficha: em custódia sem OS não oferece vínculo que o servidor recusaria", async () => {
  reset();
  status = "ACTIVE_CUSTODY";
  const m = await mountPage(PATH, ["impound:read", "impound:update"]);
  says(m, "Sem OS vinculada");
  assert.equal(buttons(m, "Vincular OS").length, 0);
  await m.unmount();
});

for (const enabled of [false, true]) {
  test(`lista: módulo patios ${enabled ? "ligado" : "desligado"} controla pré-entrada`, async () => {
    reset();
    patiosModule = enabled;
    const m = await mountPage("/patios/processos", ["impound:read", "impound:create"]);
    try {
      assert.equal(buttons(m, "Pré-entrada").length, enabled ? 1 : 0);
      if (enabled) await click(m, "Pré-entrada");
      assert.equal(text(m.container).includes("Salvar pré-entrada"), enabled);
      assert.equal(calls.filter((call) => call.path === "/impound-processes/entry-options").length, enabled ? 1 : 0);
    } finally { await m.unmount(); }
  });
}
test("lista: a pré-entrada só aparece para quem pode abrir processo", async () => {
  reset();
  let m = await mountPage("/patios/processos", ["impound:read"]);
  assert.equal(buttons(m, "Pré-entrada").length, 0);
  await m.unmount();
  const operator = (ROLE_PERMISSIONS as Record<string, readonly string[]>).legacy_yard_operator!;
  assert.ok(operator.includes("impound:create"));
  m = await mountPage("/patios/processos", operator);
  await click(m, "Pré-entrada");
  says(m, "Salvar pré-entrada");
  await m.unmount();
});

test("linha do tempo: a pré-entrada e o vínculo saem em português, sem código nem identificador", () => {
  assert.deepEqual(describeEventPayload({ kind: "service_order_linked", serviceOrderId: osId(1) }), [{ label: "Registro", value: "OS vinculada" }]);
  assert.deepEqual(describeEventPayload({ from: null, to: "IN_REMOVAL", reason: "simple_preentry_created", source: "RECEPTION_WEB" }).map((entry) => entry.value), ["Em remoção", "Pré-entrada registrada", "Recepção"]);
});


for (const scenario of [
  { name: "pré-entrada", path: "/patios/processos", permission: "impound:create", label: "Pré-entrada" },
  { name: "vínulo", path: PATH, permission: "impound:update", label: "Vincular OS" },
]) {
  test(`permissão: plataforma sem ${scenario.permission} não vê ${scenario.name}`, async () => {
    reset();
    const m = await mountPage(scenario.path, ["impound:read", "platform:tenants:read"]);
    try { assert.equal(buttons(m, scenario.label).length, 0); } finally { await m.unmount(); }
  });

  test(`permissão: revogar ${scenario.permission} fecha ${scenario.name}`, async () => {
    reset();
    const permissions = ["impound:read", "platform:tenants:read", scenario.permission];
    const m = await mountPage(scenario.path, permissions);
    try {
      await click(m, scenario.label);
      assert.equal(elements(m.container, (el) => el.getAttribute("role") === "dialog").length, 1);
      await act(async () => setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["manager"], permissions: ["impound:read", "platform:tenants:read"] } } as never));
      await settle();
      assert.equal(elements(m.container, (el) => el.getAttribute("role") === "dialog").length, 0);
      assert.equal(buttons(m, scenario.label).length, 0);
    } finally { await m.unmount(); }
  });
}

for (const enabled of [false, true]) {
  test(`atalhos OS: módulo ${enabled ? "ligado" : "desligado"} na janela e ficha`, async () => {
    reset();
    workOrdersModule = enabled;
    const m = await mountPage(PATH, ["impound:read", "impound:update", "work_orders:read"]);
    const links = () => elements(m.container, (el) => el.localName === "a" && text(el).includes("Abrir a OS"));
    try {
      await click(m, "Vincular OS");
      await pick(m, "OS-0005");
      const modal = links().length;
      const submit = buttons(m, "Vincular OS").at(-1)!;
      await act(async () => (propsOf(submit).onClick as () => void)());
      await settle();
      assert.deepEqual({ modal, ficha: links().length }, { modal: enabled ? 1 : 0, ficha: enabled ? 1 : 0 });
    } finally { await m.unmount(); }
  });
}

for (const literal of [false, true]) for (const target of ["modal", "ficha"]) {
  test(`atalhos OS: plataforma ${literal ? "com" : "sem"} work_orders:read no ${target}`, async () => {
    reset();
    const permissions = ["impound:read", "impound:update", "platform:tenants:read", ...(literal ? ["work_orders:read"] : [])];
    const m = await mountPage(PATH, permissions);
    try {
      await click(m, "Vincular OS");
      await pick(m, "OS-0005");
      const links = () => elements(m.container, (el) => el.localName === "a" && text(el).includes("Abrir a OS"));
      if (target === "modal") {
        assert.equal(links().length, literal ? 1 : 0, "atalho da escolha");
        return;
      }
      const submit = buttons(m, "Vincular OS").at(-1)!;
      await act(async () => (propsOf(submit).onClick as () => void)());
      await settle();
      assert.equal(links().length, literal ? 1 : 0, "atalho da ficha vinculada");
    } finally { await m.unmount(); }
  });
}

// Cobertura de permissão do atalho de conflito da pré-entrada.

for (const allowed of [false, true]) {
  test(`conflito pré-entrada: leitura ${allowed}`, async () => {
    reset();
    writeProcessDraft(preentryDraftKey(ORG, "ana"), filled);
    posts = [refusal(409, "client_action_conflict", { details: { processId: PID } })];
    const m = await mount(<PreEntradaModal context={{ tenantId: ORG }} userId="ana" canOpenProcess={allowed} onClose={() => {}} onCreated={() => {}} onOpenProcess={() => {}} />);
    try {
      await save(m);
      says(m, "Este envio já abriu um processo, com outros dados.");
      assert.equal(buttons(m, "Abrir o processo").length, allowed ? 1 : 0);
    } finally { await m.unmount(); }
  });
}
// Integração da permissão de leitura no fluxo de pré-entrada.

for (const allowed of [false, true]) {
  test(`página pré-entrada: conflito respeita impound:read ${allowed}`, async () => {
    reset();
    writeProcessDraft(preentryDraftKey(ORG, mockSession.user.id), filled);
    posts = [refusal(409, "client_action_conflict", { details: { processId: PID } })];
    const m = await mountPage("/patios/processos", ["platform:tenants:read", "impound:create", ...(allowed ? ["impound:read"] : [])]);
    try {
      await click(m, "Pré-entrada");
      await save(m);
      says(m, "Este envio já abriu um processo, com outros dados.");
      assert.equal(buttons(m, "Abrir o processo").length, allowed ? 1 : 0);
    } finally { await m.unmount(); }
  });
}
for (const allowed of [false, true]) {
  test(`página pré-entrada: sucesso respeita leitura ${allowed}`, async () => {
    reset();
    writeProcessDraft(preentryDraftKey(ORG, mockSession.user.id), filled);
    const m = await mountPage("/patios/processos", ["platform:tenants:read", "impound:create", ...(allowed ? ["impound:read"] : [])]);
    try {
      await click(m, "Pré-entrada");
      await save(m);
      assert.equal(calls.some((call) => call.path === `/impound-processes/${PID}`), allowed);
    } finally { await m.unmount(); }
  });
}
test("ficha: plataforma sem impound:read não consulta processo", async () => {
  reset();
  const m = await mountPage(PATH, ["platform:tenants:read", "impound:update"]);
  try {
    assert.deepEqual(calls.filter((call) => call.path.startsWith(`/impound-processes/${PID}`)), [], "nenhuma leitura da ficha, eventos ou vínculo sem permissão");
  } finally { await m.unmount(); }
});

const LEGACY_ROLES = ["legacy_yard_supervisor"];
const PROCESS_LIST_SCREEN = "screen:patios.processes";
const PROCESS_DETAIL_SCREEN = "screen:patios.processDetail";

for (const screen of [null, "screen:operations.workOrders", "screen:operations.map", "screen:operations.workOrderDetail"]) {
  test(`legado: atalhos de OS com ${screen ?? "nenhuma tela de OS"}`, async () => {
    reset();
    const permissions = ["impound:read", "impound:update", "work_orders:read", PROCESS_DETAIL_SCREEN, ...(screen ? [screen] : [])];
    const m = await mountPage(PATH, permissions, LEGACY_ROLES);
    const links = () => elements(m.container, (el) => el.localName === "a" && text(el).includes("Abrir a OS"));
    try {
      await click(m, "Vincular OS");
      await pick(m, "OS-0005");
      const modalLinks = links().length;
      const submit = buttons(m, "Vincular OS").at(-1)!;
      await act(async () => (propsOf(submit).onClick as () => void)());
      await settle();
      const expected = screen ? 1 : 0;
      assert.deepEqual({ modal: modalLinks, ficha: links().length }, { modal: expected, ficha: expected });
    } finally { await m.unmount(); }
  });
}

for (const screen of [null, PROCESS_LIST_SCREEN, PROCESS_DETAIL_SCREEN]) {
  test(`legado: leitura direta da ficha com ${screen ?? "nenhuma tela de processo"}`, async () => {
    reset();
    const m = await mountPage(PATH, ["impound:read", ...(screen ? [screen] : [])], LEGACY_ROLES);
    try {
      if (screen) {
        assert.ok(calls.some((call) => call.path === `/impound-processes/${PID}`));
        assert.ok(calls.some((call) => call.path === `/impound-processes/${PID}/events`));
      } else {
        assert.deepEqual(calls.filter((call) => call.path.startsWith(`/impound-processes/${PID}`)), []);
        says(m, "Acesso não permitido.");
      }
    } finally { await m.unmount(); }
  });
}

for (const screen of [PROCESS_DETAIL_SCREEN, PROCESS_LIST_SCREEN]) {
  test(`legado: abertura da pré-entrada com ${screen}`, async () => {
    reset();
    const allowed = screen === PROCESS_LIST_SCREEN;
    const m = await mountPage("/patios/processos", ["impound:create", "impound:read", screen], LEGACY_ROLES);
    try {
      assert.equal(buttons(m, "Pré-entrada").length, allowed ? 1 : 0);
      if (allowed) await click(m, "Pré-entrada");
      assert.equal(calls.some((call) => call.path === "/impound-processes/entry-options"), allowed);
    } finally { await m.unmount(); }
  });
}

for (const canRead of [false, true]) {
  test(`legado: pré-entrada oferece a ficha no conflito e no sucesso com leitura ${canRead}`, async () => {
    reset();
    writeProcessDraft(preentryDraftKey(ORG, mockSession.user.id), filled);
    posts = [refusal(409, "client_action_conflict", { details: { processId: PID } })];
    const permissions = ["impound:create", PROCESS_LIST_SCREEN, ...(canRead ? ["impound:read"] : [])];
    const m = await mountPage("/patios/processos", permissions, LEGACY_ROLES);
    try {
      await click(m, "Pré-entrada");
      await save(m);
      says(m, "Este envio já abriu um processo, com outros dados.");
      assert.equal(buttons(m, "Abrir o processo").length, canRead ? 1 : 0);
      await click(m, "É outro veículo: abrir novo");
      assert.equal(sentPosts().length, 2);
      assert.equal(buttons(m, "Pré-entrada").length, canRead ? 0 : 1);
      assert.equal(calls.some((call) => call.path === `/impound-processes/${PID}`), canRead);
    } finally { await m.unmount(); }
  });
}
