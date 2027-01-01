import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";
import { pagedList } from "./helpers/paged-list";

// F3 — completar (só as OS antigas, sem pátio) e trocar o pátio da OS, MONTADOS, com um servidor de mentira que segue o
// contrato. Dados sintéticos.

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
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { GeneralInfoTab } = await import("../src/modules/work-orders/components/tabs/GeneralInfoTab");
const { WorkOrdersPage } = await import("../src/modules/work-orders/pages/WorkOrdersPage");
const { adaptWorkOrderResponse } = await import("../src/modules/work-orders/work-orders.adapter");

type Json = Record<string, unknown>;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const ORG = "org-a";
const NORTE = { id: "22222222-2222-4222-8222-222222222221", name: "Pátio Norte" };
const SUL = { id: "22222222-2222-4222-8222-222222222222", name: "Pátio Sul" };
const EDITA = ["work_orders:read", "work_orders:create", "work_orders:update"];

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const order = (extra: Json = {}) => ({ id: "os-9", code: "OS-000009", title: "Remoção", status: "open", priority: "medium", mayChangeYard: true, createdAt: "2026-12-23T12:00:00.000Z", ...extra });
const antiga = order({ yardId: null, yardName: null, yardPending: true, suggestedYard: SUL });

let opcoes = [NORTE, SUL];
/** `null` = a pessoa não vê a empresa inteira (403). */
let antigas: number | null = 3;
let patchAnswers: (() => Response)[] = [];
let sent: Json[] = [];
let reads: string[] = [];
function serve(options: { antigas?: number | null; opcoes?: typeof opcoes; patch?: (() => Response)[] } = {}) {
  antigas = options.antigas === undefined ? 3 : options.antigas;
  opcoes = options.opcoes ?? [NORTE, SUL];
  patchAnswers = [...(options.patch ?? [])];
  sent = [];
  reads = [];
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  const path = url.pathname.replace("/api/v1", "");
  if (init?.method === "PATCH") {
    sent.push(JSON.parse(String(init.body)) as Json);
    return (patchAnswers.shift() ?? (() => reply(200, { data: order() })))();
  }
  if (path === "/work-orders/options/yards") return reply(200, { data: { yards: opcoes } });
  if (path === "/work-orders") {
    reads.push(url.search);
    const pending = url.searchParams.get("yard") === "none";
    if (pending && antigas === null) return reply(403, { error: { code: "FORBIDDEN", reason: "yard_filter_requires_whole_company", message: "x" } });
    const items = pending ? Array.from({ length: antigas ?? 0 }, (_, index) => (index ? { ...antiga, id: `${antiga.id}-${index}` } : antiga)) : [];
    return reply(200, pagedList(url, items));
  }
  return reply(200, { data: [], items: [], pagination: { limit: 20, offset: 0, total: 0 } });
}) as typeof fetch;

type Mounted = { readonly container: MiniDomElement; unmount(): Promise<void> };
async function mount(node: React.ReactNode, permissions = EDITA, at = "/inicio"): Promise<Mounted> {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: ORG, tenantName: "Organização Sintética", tenantStatus: "active", branchId: "", branchName: "", role: "Operação", permissions, enabledModules: ["work-orders"], scope: "tenant" }),
  );
  const container = dom.doc.body.appendChild(dom.doc.createElement("div")) as MiniDomElement;
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[at]}>
        <AuthProvider><TenantProvider><PermissionProvider>{node}</PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const buttons = (m: Mounted, label: string) => elements(m.container, (el) => el.localName === "button" && text(el).trim() === label);
const button = (m: Mounted, label: string) => {
  const found = buttons(m, label)[0];
  assert.ok(found, `botão "${label}" na tela: ${text(m.container)}`);
  return found;
};
const one = (m: Mounted, match: (el: MiniDomElement) => boolean, what: string) => {
  const found = elements(m.container, match)[0];
  assert.ok(found, `${what} na tela: ${text(m.container)}`);
  return found;
};
const click = async (el: MiniDomElement) => {
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
};
const change = async (el: MiniDomElement, value: string) => {
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
};
const submit = async (m: Mounted) => {
  const form = one(m, (el) => el.localName === "form", "formulário");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
};
const select = (m: Mounted) => one(m, (el) => el.getAttribute("id") === "change-work-order-yard", "campo do pátio");

let relidas = 0;
const detail = (raw: Json, permissions = EDITA) => (
  <GeneralInfoTab
    workOrder={adaptWorkOrderResponse({ data: raw })!}
    timeline={[]}
    context={{ tenantId: ORG, permissions } as never}
    permissions={permissions}
    canDecide={false}
    onChecklistsChanged={() => void (relidas += 1)}
  />
);

test("T-9 tela: Completar pátio só para a OS antiga e só a quem vê a empresa inteira", async () => {
  serve();
  let m = await mount(detail(antiga));
  button(m, "Completar pátio");
  await m.unmount();

  serve({ antigas: null });
  m = await mount(detail(antiga));
  assert.equal(buttons(m, "Completar pátio").length, 0, "tem work_orders:update, mas não vê a empresa inteira");
  await m.unmount();

  serve();
  m = await mount(detail(order({ yardId: NORTE.id, yardName: NORTE.name })));
  assert.equal(buttons(m, "Completar pátio").length, 0, "OS com pátio não tem o que completar");
  await m.unmount();
});

test("T-9b tela: Trocar pátio só para quem alcança o atual, tem permissão e a OS está aberta", async () => {
  const noNorte = order({ yardId: NORTE.id, yardName: NORTE.name });
  const casos: ReadonlyArray<readonly [string, Json, number | null, (typeof NORTE)[], string[], number]> = [
    ["alcança o atual", noNorte, null, [NORTE, SUL], EDITA, 1],
    ["vê a OS só por ser o técnico dela", noNorte, null, [SUL], EDITA, 0],
    ["sem work_orders:update", noNorte, 3, [NORTE], ["work_orders:read", "work_orders:create"], 0],
    ["OS encerrada", order({ yardId: NORTE.id, yardName: NORTE.name, status: "completed" }), 3, [NORTE], EDITA, 0],
  ];
  for (const [nome, raw, total, lista, permissions, esperado] of casos) {
    serve({ antigas: total, opcoes: lista });
    const m = await mount(detail(raw, permissions), permissions);
    assert.equal(buttons(m, "Trocar pátio").length, esperado, nome);
    await m.unmount();
  }
});

test("campo com empresa inteira não recebe ações; gestor recebe ambas", async () => {
  const casos: ReadonlyArray<readonly [string, Json, number | null, number]> = [
    ["campo antiga", { ...antiga, mayChangeYard: false }, null, 0],
    ["campo com pátio alcançado", order({ yardId: NORTE.id, yardName: NORTE.name, mayChangeYard: false }), null, 0],
    ["gestor antiga", antiga, 3, 1],
    ["gestor com pátio", order({ yardId: NORTE.id, yardName: NORTE.name }), null, 1],
  ];
  for (const [nome, raw, total, esperado] of casos) {
    serve({ antigas: total, opcoes: [NORTE, SUL] });
    const m = await mount(detail(raw));
    const label = raw.yardPending ? "Completar pátio" : "Trocar pátio";
    assert.equal(buttons(m, label).length, esperado, nome);
    await m.unmount();
  }
});

test("T-9c tela: a sugestão é texto e não vem marcada; o pedido leva o esperado nulo", async () => {
  serve();
  const m = await mount(detail(antiga));
  await click(button(m, "Completar pátio"));
  assert.ok(text(m.container).includes(`Sugestão pela unidade do órgão: ${SUL.name}`));
  assert.ok(text(m.container).includes("O veículo não muda de lugar"));
  assert.equal(propsOf(select(m)).value, "", "a sugestão nunca vem marcada");
  await change(select(m), SUL.id);
  await submit(m);
  assert.deepEqual(sent, [{ yard_id: SUL.id, expected_yard_id: null }]);
  await m.unmount();
});

test("T-9d tela: no conflito, relê a OS e mantém o que foi digitado", async () => {
  serve({
    patch: [() => reply(409, { error: { code: "WORK_ORDER_CONFLICT", reason: "yard_changed", message: "x" } })],
  });
  const m = await mount(detail(order({ yardId: NORTE.id, yardName: NORTE.name })));
  await click(button(m, "Trocar pátio"));
  await change(select(m), SUL.id);
  const reason = one(m, (el) => el.localName === "textarea", "motivo");
  await change(reason, "Motivo sintético");
  relidas = 0;
  await submit(m);
  assert.deepEqual(sent, [{ yard_id: SUL.id, expected_yard_id: NORTE.id, reason: "Motivo sintético" }]);
  assert.ok(relidas > 0, "a OS é relida");
  assert.ok(text(m.container).includes("O pátio desta ordem de serviço mudou"));
  assert.deepEqual([propsOf(select(m)).value, propsOf(one(m, (el) => el.localName === "textarea", "motivo")).value], [SUL.id, "Motivo sintético"]);
  await m.unmount();
});

const BLOCO = "OS antigas sem pátio";
const limitOf = (search: string) => new URLSearchParams(search).get("limit");

test("T-9e tela: o bloco mostra o total do servidor e filtra; com zero antigas, ou sem a empresa inteira, não aparece", async () => {
  for (const [nome, total] of [["zero antigas", 0], ["sem a empresa inteira", null]] as const) {
    serve({ antigas: total });
    const m = await mount(<WorkOrdersPage />);
    assert.ok(!text(m.container).includes(BLOCO), nome);
    await m.unmount();
  }

  serve({ antigas: 3 });
  const m = await mount(<WorkOrdersPage />);
  const bloco = one(m, (el) => el.localName === "button" && String(el.getAttribute("aria-label")).startsWith(BLOCO), "bloco");
  assert.ok(String(bloco.getAttribute("aria-label")).startsWith(`${BLOCO}: 3 `), "o total, não o tamanho da página");
  assert.ok(reads.some((search) => search.includes("yard=none") && limitOf(search) === "1"));
  reads = [];
  await click(bloco);
  assert.ok(reads.some((search) => search.includes("yard=none") && limitOf(search) !== "1"), `lista filtrada: ${reads.join(" ")}`);
  await m.unmount();
});
