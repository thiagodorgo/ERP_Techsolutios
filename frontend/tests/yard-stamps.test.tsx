import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-SEG-FINANCEIRO-CARIMBO (F2, T-CB-10) — a tela "Sem pátio" montada pelo Financeiro (`/finance?aba=sem-patio`) com os
// provedores e os serviços reais. A rede é o único dublê: um servidor pequeno que guarda lotes e responde no contrato de
// `/financial-yard-stamps`. O teste lê o CORPO que a tela mandou.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { YardStampsEntryLink, YardStampsEntryProvider } = await import("../src/modules/finance/yard-stamps/YardStampsAccess");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-sem-patio";
const FULL = ["financial_titles:read", "financial_titles:update", "financial_entries:read", "financial_entries:update", "financial_accounts:read", "impound:read"];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NORTE = uuid(1);
const SUL = uuid(2);
const T_CERTO = uuid(11);
const E_ANTIGA = uuid(12);
const T_DUVIDA = uuid(13);
const E_LIGADO = uuid(14);
const E_AVULSO = uuid(15);
const CONTA = uuid(21);
const PROCESSO = uuid(31);

const title = (id: string, partyName: string, yardId: string | null = null) => ({ id, direction: "receivable", partyType: "customer", partyName, document: "DOC-1", amount: 300, currency: "BRL", dueDate: "2024-03-10T12:00:00.000Z", paidAmount: 0, status: "open", competencia: "2024-03", accountId: CONTA, active: true, createdAt: "2024-03-01T12:00:00.000Z", yardId });
const entry = (id: string, description: string, titleId: string | null = null) => ({ id, accountId: CONTA, titleId, direction: "in", amount: 120, currency: "BRL", paymentMethod: "pix", occurredAt: "2024-03-10T12:00:00.000Z", competencia: "2024-03", description, reconciled: false, active: true, yardId: null });
const TITLES = [title(T_CERTO, "Cliente Alfa"), title(T_DUVIDA, "Cliente Beta"), title(uuid(16), "Já tem pátio", NORTE)];
const ENTRIES = [entry(E_ANTIGA, "Quitação antiga"), entry(E_LIGADO, "Pagamento do Beta", T_DUVIDA), entry(E_AVULSO, "Aluguel da sede")];

type Call = { readonly method: string; readonly path: string; readonly query: URLSearchParams; readonly body: any };
type Override = (call: Call) => Response | null;
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "FINANCIAL_YARD_STAMP_ERROR", reason, message: "corpo cru" } });

type Batch = { id: string; mode: string; status: string; appliedAt: string | null; items: any[] };
const batches = new Map<string, Batch>();

const family = (familyId: string, type: string, origin: string, former: boolean) => ({
  familyId, yardId: NORTE, unlinkedAccountId: former ? CONTA : null, origin, proof: origin === "work_order_title" ? { processId: PROCESSO } : {}, items: [{ type, recordId: familyId }], certain: true, reason: former ? "account_not_linked" : null, amountCents: former ? 0 : 30000, personId: null, accountId: CONTA, occurredAt: "2024-03-10T12:00:00.000Z",
});

function respond(call: Call, whole: boolean): Response {
  const { method, path, body } = call;
  if (path === "/me") return json(200, { data: { accessScope: { organizationWide: whole } } });
  if (path === "/yards") return json(200, { items: [NORTE, SUL].map((id, i) => ({ id, name: i === 0 ? "Pátio Norte" : "Pátio Sul", address: "Rua A", timezone: "America/Sao_Paulo", active: true, createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-01T00:00:00.000Z" })), pagination: { limit: 100, offset: 0, total: 2 } });
  if (path === "/financial-accounts") return json(200, { items: [{ id: CONTA, name: "Banco Um", kind: "bank", currency: "BRL", active: true }], pagination: { limit: 100, offset: 0, total: 1 } });
  if (path === "/financial-titles") return json(200, { items: call.query.get("direction") === "receivable" ? TITLES : [], pagination: {} });
  if (path === "/financial-entries") return json(200, { items: ENTRIES, pagination: {} });
  const one = [...TITLES, ...ENTRIES].find((item) => path === `/financial-titles/${item.id}` || path === `/financial-entries/${item.id}`);
  if (one) return json(200, { data: one });
  if (path === `/impound-processes/${PROCESSO}`) return json(404, { error: { reason: "not_found" } });
  if (path === "/financial-yard-stamps/pending") return json(200, { data: [{ origin: "title", count: 2, amountCents: 60000 }, { origin: "entry", count: 3, amountCents: 36000 }, { origin: "cheque", count: 0, amountCents: 0 }] });
  if (method === "POST" && path === "/financial-yard-stamps/batches") {
    const id = uuid(900 + batches.size);
    const families = body.mode === "manual"
      ? body.records.map((r: any) => ({ familyId: r.family_id, yardId: r.yard_id, unlinkedAccountId: null, origin: "title_propagation", proof: {}, items: [{ type: r.type, recordId: r.record_id }], certain: false, reason: "manual", amountCents: 0, personId: null, accountId: null, occurredAt: null }))
      : [family(T_CERTO, "title", "work_order_title", false), family(E_ANTIGA, "entry", "manual_settlement", true)];
    batches.set(id, { id, mode: body.mode, status: "draft", appliedAt: null, items: families.flatMap((f: any) => f.items.map((item: any) => ({ ...item, familyId: f.familyId, proposedYardId: f.yardId, former: f.unlinkedAccountId !== null, status: "proposed" }))) });
    return json(201, { data: { batchId: id, mode: body.mode, families } });
  }
  const match = /^\/financial-yard-stamps\/batches\/([^/]+)(?:\/(\w+))?$/.exec(path);
  const batch = match ? batches.get(match[1]) : undefined;
  if (!batch) return json(404, { error: { reason: "batch_not_found" } });
  if (!match![2]) return json(200, { data: batch });
  if (match![2] === "exclude") {
    for (const item of batch.items) if (body.family_ids.includes(item.familyId)) item.status = "excluded";
    return json(200, { data: { excluded: body.family_ids } });
  }
  const live = batch.items.filter((item) => item.status === "proposed" || item.status === "applied");
  if (match![2] === "apply") {
    if (live.some((item) => item.former) && body.confirm_former_account !== true) return refuse(422, "account_not_linked_to_yard");
    batch.status = "applied";
    batch.appliedAt = "2026-12-28T12:00:00.000Z";
    for (const item of live) item.status = "applied";
    return json(200, { data: { batchId: batch.id, applied: [...new Set(live.map((item) => item.familyId))], changed: [], kept: [], replayed: false } });
  }
  batch.status = "undone";
  live.forEach((item, i) => (item.status = i === 0 ? "kept" : "undone"));
  return json(200, { data: { batchId: batch.id, undone: live.slice(1).map((item) => item.familyId), kept: [live[0].familyId], keptReasons: [{ familyId: live[0].familyId, reason: "reconciled_after" }] } });
}

async function mount(options: { readonly permissions?: readonly string[]; readonly whole?: boolean; readonly override?: Override; readonly node?: "page" | "link"; readonly keep?: boolean } = {}) {
  const permissions = options.permissions ?? FULL;
  if (!options.keep) {
    dom.storage.clear();
    batches.clear();
  }
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions, enabledModules: ["dashboard", "finance"], scope: "tenant" }));
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
    const call: Call = { method: init?.method ?? "GET", path: url.pathname, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    return options.override?.(call) ?? respond(call, options.whole ?? true);
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/finance?aba=sem-patio"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, options.node === "link" ? h(YardStampsEntryProvider, null, h(YardStampsEntryLink)) : h(FinanceiroPage))))));
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const all = (root: MiniDomNode, tag: string) => elements(root, (el) => el.localName === tag);
const button = (root: MiniDomNode, label: string | RegExp) => all(root, "button").find((el) => (typeof label === "string" ? text(el).trim() === label : label.test(el.getAttribute("aria-label") ?? "")));
const row = (root: MiniDomNode, key: string) => all(root, "tr").find((el) => el.getAttribute("data-row-key") === key);
const rows = (root: MiniDomNode) => all(root, "tr").filter((el) => el.hasAttribute("data-row-key")).map((el) => el.getAttribute("data-row-key"));
const dialog = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];
const writes = () => calls.filter((call) => call.method !== "GET");

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  assert.equal(el.hasAttribute("disabled"), false, `"${text(el)}" está desabilitado`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  await settle();
}
async function change(el: MiniDomElement | undefined, target: { readonly value?: string; readonly checked?: boolean }) {
  assert.ok(el, "campo não encontrado");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target, currentTarget: target }));
  await settle();
}

test("T-CB-10 a tela confere, aplica, desfaz e não sugere pátio marcado", async () => {
  const { container, unmount } = await mount();
  try {
    // Abrir a tela não cria lote nenhum; a soma por tipo é a do servidor.
    assert.deepEqual(writes(), []);
    assert.match(text(button(container, /^Títulos sem pátio/)!), /2.*R\$\s?600,00/);

    // Simular mostra a origem certa; nada é gravado ainda.
    await press(button(container, "Simular lote"));
    assert.deepEqual(writes().map((call) => [call.path, call.body]), [["/financial-yard-stamps/batches", { mode: "certain" }]]);
    assert.deepEqual(rows(container), [T_CERTO, E_ANTIGA]);
    assert.match(text(row(container, T_CERTO)!), /Cliente Alfa.*Pátio Norte.*R\$\s?300,00/);
    assert.doesNotMatch(text(row(container, E_ANTIGA)!), /R\$\s?0,00/, "valor que o servidor não informa nunca vira zero");
    assert.match(text(row(container, E_ANTIGA)!), /R\$\s?120,00.*Conta antiga/);

    // Os blocos filtram, e o filtro sai com um clique.
    await press(button(container, /^Lançamentos sem pátio/));
    assert.deepEqual(rows(container), [E_ANTIGA]);
    await press(button(container, "Limpar filtro") ?? button(container, /^Limpar filtro$/));
    assert.equal(rows(container).length, 2);

    // A linha abre a prova.
    await press(row(container, T_CERTO));
    assert.match(text(container), /O título nasceu de um chamado cujo veículo deu entrada neste pátio\./);

    // O resumo vem antes de aplicar, e a conta antiga pede confirmação com justificativa.
    await press(button(container, "Conferir e aplicar"));
    assert.match(text(dialog(container)!), /2 registros para 1 pátio\..*Pátio Norte.*2 registros/);
    const applyButton = () => button(dialog(container)!, "Aplicar lote")!;
    assert.equal(applyButton().hasAttribute("disabled"), true, "conta antiga sem confirmação");
    await change(elements(dialog(container)!, (el) => el.localName === "input")[0], { checked: true });
    await change(all(dialog(container)!, "textarea")[0], { value: "curta" });
    assert.equal(applyButton().hasAttribute("disabled"), true, "justificativa curta");
    await change(all(dialog(container)!, "textarea")[0], { value: "  A conta era do Norte até 2024  " });
    await press(applyButton());
    assert.deepEqual(writes().at(-1)?.body, { confirm_former_account: true, justification: "A conta era do Norte até 2024" });
    assert.equal(dialog(container), undefined);
    assert.match(text(container), /Lote aplicado: 2 registros em 1 pátio\./);

    // Desfazer pede motivo e diz o que ficou.
    const batchId = [...batches.keys()][0];
    await press(row(container, batchId));
    await press(button(container, "Desfazer lote"));
    const undoButton = () => button(dialog(container)!, "Desfazer lote")!;
    assert.equal(undoButton().hasAttribute("disabled"), true, "sem motivo");
    await change(all(dialog(container)!, "textarea")[0], { value: "Lote conferido errado" });
    await press(undoButton());
    assert.equal(writes().at(-1)?.path, `/financial-yard-stamps/batches/${batchId}/undo`);
    assert.deepEqual(writes().at(-1)?.body, { reason: "Lote conferido errado" });
    assert.match(text(container), /1 conjunto continuou marcado \(foi conciliado com o banco depois de marcado\)/);

    // À mão: o indício aparece escrito e o pátio começa vazio.
    await press(button(container, /^Para decidir/));
    assert.equal(rows(container).includes(`title:${uuid(16)}`), false, "quem já tem pátio não entra na lista");
    await press(row(container, `title:${T_DUVIDA}`));
    assert.match(text(container), /Sem prova: decida\./);
    await press(button(container, "Decidir este registro"));
    assert.match(text(dialog(container)!), /Indício: Sem indício do pátio/);
    assert.equal(propsOf(all(dialog(container)!, "select")[0]).value, "", "nenhum pátio vem marcado");
    assert.equal(button(dialog(container)!, "Conferir")!.hasAttribute("disabled"), true);
    await change(all(dialog(container)!, "select")[0], { value: SUL });
    assert.equal(button(dialog(container)!, "Conferir")!.hasAttribute("disabled"), true, "falta o motivo");
    await change(all(dialog(container)!, "textarea")[0], { value: "Recibo achado na pasta do Sul" });
    await press(button(dialog(container)!, "Conferir"));
    assert.deepEqual(writes().at(-1)?.body, { mode: "manual", records: [{ type: "title", record_id: T_DUVIDA, yard_id: SUL, family_id: T_DUVIDA }, { type: "entry", record_id: E_LIGADO, yard_id: SUL, family_id: T_DUVIDA }] }, "o pagamento vai junto do título");
    assert.match(text(dialog(container)!), /Vai ficar em.*Pátio Sul.*2 registros/);
    await press(button(dialog(container)!, "Marcar"));
    assert.match(text(container), /Lote aplicado: 2 registros em 1 pátio\./);
    await press(row(container, [...batches.keys()][1]));
    assert.match(text(container), /Recibo achado na pasta do Sul \(guardado só neste navegador\)/);
  } finally {
    await unmount();
  }
});

test("geral da empresa: vai sem pátio, sai de Para decidir e aparece no bloco próprio, inclusive ao reabrir", async () => {
  const first = await mount();
  try {
    await press(button(first.container, /^Para decidir/));
    await change(elements(row(first.container, `entry:${E_AVULSO}`)!, (el) => el.localName === "input")[0], {});
    await press(button(first.container, "Decidir 1 registro"));
    await change(all(dialog(first.container)!, "select")[0], { value: "company" });
    await change(all(dialog(first.container)!, "textarea")[0], { value: "Despesa da sede" });
    await press(button(dialog(first.container)!, "Conferir"));
    assert.equal(writes().at(-1)?.body.records[0].yard_id, null);
    await press(button(dialog(first.container)!, "Marcar"));
  } finally {
    await first.unmount();
  }
  const again = await mount({ keep: true });
  try {
    await press(button(again.container, /^Geral da empresa/));
    assert.deepEqual(rows(again.container), [`entry:${E_AVULSO}`]);
    await press(button(again.container, /^Para decidir/));
    assert.equal(rows(again.container).includes(`entry:${E_AVULSO}`), false);
  } finally {
    await again.unmount();
  }
});

test("tirar do lote e recusa do servidor: a linha sai, o erro vem em português e nada é dado como gravado", async () => {
  const { container, unmount } = await mount({ override: (call) => (call.path.endsWith("/apply") ? refuse(409, "batch_outdated") : null) });
  try {
    await press(button(container, "Simular lote"));
    await press(row(container, E_ANTIGA));
    await press(button(container, "Tirar do lote"));
    assert.deepEqual(writes().at(-1)?.body, { family_ids: [E_ANTIGA] });
    assert.deepEqual(rows(container), [T_CERTO]);
    await press(button(container, "Conferir e aplicar"));
    await press(button(dialog(container)!, "Aplicar lote"));
    assert.deepEqual(writes().at(-1)?.body, {}, "sem conta antiga, nenhuma confirmação é enviada");
    assert.match(text(container), /Os registros mudaram depois da simulação\. Nada foi gravado; simule de novo\./);
    assert.doesNotMatch(text(container), /Lote aplicado:|corpo cru|batch_outdated/);
    await press(button(container, /^Lotes aplicados/));
    assert.deepEqual(rows(container), [], "o lote recusado não aparece como aplicado");
  } finally {
    await unmount();
  }
});

test("sem permissão, sem alcance da organização ou com o servidor recusando: nem entrada nem tela", async () => {
  const one = FULL.filter((permission) => permission !== "financial_entries:update");
  const whole403: Override = (call) => (call.path.endsWith("/pending") ? refuse(403, "organization_scope_required") : null);
  for (const options of [{ permissions: one }, { whole: false }, { override: whole403 }]) {
    const { container, unmount } = await mount(options);
    try {
      assert.match(text(container), /Acesso não permitido/);
      assert.equal(button(container, "Simular lote"), undefined);
      if (!("override" in options)) assert.equal(calls.some((call) => call.path.startsWith("/financial-yard-stamps")), false);
    } finally {
      await unmount();
    }
  }
  for (const [options, seen] of [[{ permissions: one }, false], [{ whole: false }, false], [{}, true]] as const) {
    const { container, unmount } = await mount({ ...options, node: "link" });
    try {
      assert.equal(/Sem pátio/.test(text(container)), seen);
    } finally {
      await unmount();
    }
  }
});

test("a leitura que falha é erro com nova tentativa, nunca lista vazia", async () => {
  let fail = true;
  const { container, unmount } = await mount({ override: (call) => (fail && call.path === "/financial-entries" ? json(500, {}) : null) });
  try {
    await press(button(container, /^Para decidir/));
    assert.match(text(container), /Não foi possível carregar os registros sem pátio/);
    fail = false;
    await press(button(container, "Tentar novamente"));
    assert.equal(rows(container).length, 5);
  } finally {
    await unmount();
  }
});
