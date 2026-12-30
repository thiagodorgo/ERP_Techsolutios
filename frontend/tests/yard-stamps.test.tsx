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
const FULL = ["yard:read", "customers:read", "financial_titles:read", "financial_titles:update", "financial_entries:read", "financial_entries:update", "financial_accounts:read", "cheques:read", "impound:read"];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NORTE = uuid(1);
const SUL = uuid(2);
const T_CERTO = uuid(11);
const E_ANTIGA = uuid(12);
const T_DUVIDA = uuid(13);
const E_LIGADO = uuid(14);
const E_AVULSO = uuid(15);
const C_AVULSO = uuid(17);
const CONTA = uuid(21);
const CONTA_2 = uuid(22);
const PROCESSO = uuid(31);
const PESSOA = uuid(41);

const title = (id: string, partyName: string, yardId: string | null = null) => ({ id, direction: "receivable", partyType: "customer", partyId: id === T_DUVIDA ? PESSOA : null, partyName, document: "DOC-1", amount: 300, currency: "BRL", dueDate: "2024-03-10T12:00:00.000Z", paidAmount: 0, status: "open", competencia: "2024-03", accountId: CONTA, active: true, createdAt: "2024-03-01T12:00:00.000Z", yardId });
const entry = (id: string, description: string, titleId: string | null = null, accountId = CONTA) => ({ id, accountId, titleId, direction: "in", amount: 120, currency: "BRL", paymentMethod: "pix", occurredAt: "2024-03-10T12:00:00.000Z", competencia: "2024-03", description, reconciled: false, active: true, yardId: null });
const TITLES = [title(T_CERTO, "Cliente Alfa"), title(T_DUVIDA, "Cliente Beta"), title(uuid(16), "Já tem pátio", NORTE)];
const ENTRIES = [entry(E_ANTIGA, "Quitação antiga"), entry(E_LIGADO, "Pagamento do Beta", T_DUVIDA), entry(E_AVULSO, "Aluguel da sede", null, CONTA_2)];
const CHEQUES = [{ id: C_AVULSO, accountId: CONTA, titleId: null, direction: "received", chequeNumber: "000123", bank: "Banco do Cheque", amount: 80, currency: "BRL", issueDate: "2024-03-01T12:00:00.000Z", dueDate: "2024-03-20T12:00:00.000Z", status: "registered", active: true, createdAt: "2024-03-01T12:00:00.000Z", updatedAt: "2024-03-01T12:00:00.000Z" }];

type Call = { readonly method: string; readonly path: string; readonly query: URLSearchParams; readonly body: any };
type Override = (call: Call) => Response | Promise<Response> | null;
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "FINANCIAL_YARD_STAMP_ERROR", reason, message: "corpo cru" } });

type Batch = { id: string; mode: string; status: string; appliedAt: string | null; manualReason: string | null; actionId?: string; items: any[]; families: ReturnType<typeof closeFamilies> };

/** As somas por tipo como o servidor devolve. */
function amountsOf(items: readonly any[]) {
  const of = (type: string) => {
    const found = items.filter((item) => item.type === type).map((item) => [...TITLES, ...ENTRIES, ...CHEQUES].find((row) => row.id === item.recordId));
    return { amountCents: found.reduce((sum, row) => sum + (row ? row.amount * 100 : 0), 0), unavailableCount: found.filter((row) => !row).length };
  };
  return { title: of("title"), entry: of("entry"), cheque: of("cheque") };
}
const batches = new Map<string, Batch>();
let pageCap = 100;

/** A fila do servidor: sem pátio e ainda sem decisão aplicada, na ordem de tipo e id. */
function queue(type: string | null, filters: URLSearchParams) {
  const decided = new Set([...batches.values()].flatMap((batch) => batch.items.filter((item) => item.status === "applied" || item.status === "kept").map((item) => item.recordId)));
  const rowsOf = (kind: string, items: readonly any[]) => items.filter((item) => !item.yardId && !decided.has(item.id)).map((item) => ({ type: kind, recordId: item.id, accountId: item.accountId, amount: item.amount }));
  const account = filters.get("account_id");
  const party = filters.get("party_id");
  const from = filters.get("from");
  const to = filters.get("to");
  return [...rowsOf("cheque", CHEQUES), ...rowsOf("entry", ENTRIES), ...rowsOf("title", TITLES)].filter((item) => {
    const row: any = [...TITLES, ...ENTRIES, ...CHEQUES].find((found) => found.id === item.recordId);
    const titleRow: any = item.type === "title" ? row : TITLES.find((found) => found.id === row.titleId);
    const day = String(row.occurredAt ?? row.createdAt).slice(0, 10);
    return (type === null || item.type === type) && (account === null || item.accountId === account) && (party === null || titleRow?.partyId === party) && (from === null || day >= from) && (to === null || day <= to);
  });
}

/** À mão, o servidor junta título, pagamentos e cheques ligados, mesmo que a tela só mande um deles. */
function closeFamilies(records: readonly any[]) {
  const families = new Map<string, any>();
  for (const record of records) {
    const root = ENTRIES.find((item) => item.id === record.record_id)?.titleId ?? record.record_id;
    const linked = ENTRIES.filter((item) => item.titleId === root).map((item) => ({ type: "entry", recordId: item.id }));
    const items = TITLES.some((item) => item.id === root) ? [{ type: "title", recordId: root }, ...linked] : [{ type: record.type, recordId: root }];
    const main = [...TITLES, ...ENTRIES, ...CHEQUES].find((item) => item.id === root);
    families.set(root, { familyId: root, yardId: record.yard_id, unlinkedAccountId: null, origin: "title_propagation", proof: {}, items, certain: false, reason: "manual", amountCents: main ? main.amount * 100 : null, personId: null, accountId: null, occurredAt: null });
  }
  return [...families.values()];
}

const family = (familyId: string, type: string, origin: string, former: boolean) => ({
  familyId, yardId: NORTE, unlinkedAccountId: former ? CONTA : null, origin, proof: origin === "work_order_title" ? { processId: PROCESSO } : {}, items: [{ type, recordId: familyId }], certain: true, reason: former ? "account_not_linked" : null, amountCents: former ? 12000 : 30000, personId: null, accountId: CONTA, occurredAt: "2024-03-10T12:00:00.000Z",
});

/** A classificação do servidor: certa é o que a custódia prova (a conta antiga fica para decidir); geral da empresa é decisão. */
function categorized(category: string, type: string | null, filters: URLSearchParams) {
  if (category === "company") {
    const decided = [...batches.values()].flatMap((batch) => batch.items.filter((item) => (item.status === "applied" || item.status === "kept") && item.proposedYardId === null));
    return decided.filter((item) => type === null || item.type === type).map((item) => ({ type: item.type, recordId: item.recordId, amount: [...TITLES, ...ENTRIES, ...CHEQUES].find((row) => row.id === item.recordId)!.amount }));
  }
  return queue(type, filters).filter((item) => (item.recordId === T_CERTO) === (category === "certain"));
}

function respond(call: Call, whole: boolean): Response {
  const { method, path, body } = call;
  if (path === "/me") return json(200, { data: { accessScope: { organizationWide: whole } } });
  if (path === "/yards") return json(200, { items: [NORTE, SUL].map((id, i) => ({ id, name: i === 0 ? "Pátio Norte" : "Pátio Sul", address: "Rua A", timezone: "America/Sao_Paulo", active: true, createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-01T00:00:00.000Z" })), pagination: { limit: 100, offset: 0, total: 2 } });
  if (path === "/financial-accounts") return json(200, { items: [{ id: CONTA, name: "Banco Um", kind: "bank", currency: "BRL", active: true }, { id: CONTA_2, name: "Banco Dois", kind: "bank", currency: "BRL", active: true }], pagination: { limit: 100, offset: 0, total: 2 } });
  const one = [...TITLES, ...ENTRIES, ...CHEQUES].find((item) => [`/financial-titles/${item.id}`, `/financial-entries/${item.id}`, `/cheques/${item.id}`].includes(path));
  if (one) return json(200, { data: one });
  if (path === `/impound-processes/${PROCESSO}`) return json(404, { error: { reason: "not_found" } });
  if (path === "/customers") return json(200, { items: call.query.get("search") === "Beta" ? [{ id: PESSOA, name: "Cliente Beta", document: "123", isActive: true, createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-01T00:00:00.000Z" }] : [], pagination: { limit: 20, offset: 0, total: 1 } });
  if (path === "/suppliers") return json(200, { items: [], pagination: { limit: 20, offset: 0, total: 0 } });
  if (path === "/financial-yard-stamps/pending") {
    const { query } = call;
    if (query.get("view") === "categories") {
      return json(200, { data: { categories: ["certain", "to_decide", "company"].map((category) => { const found = categorized(category, query.get("type"), query); return { category, count: found.length, amountCents: found.reduce((sum, item) => sum + item.amount * 100, 0) }; }) } });
    }
    const found = categorized(query.get("category")!, query.get("type"), query);
    const offset = Number(query.get("offset") ?? 0);
    const size = Math.min(pageCap, Number(query.get("limit") ?? 50));
    return json(200, { data: { records: found.slice(offset, offset + size).map(({ type, recordId }) => ({ type, recordId })), nextOffset: found.length > offset + size ? offset + size : null } });
  }
  if (method === "GET" && path === "/financial-yard-stamps/batches") {
    const done = [...batches.values()].filter((batch) => batch.status !== "draft").reverse();
    const offset = Number(call.query.get("offset") ?? 0);
    const items = done.slice(offset, offset + Math.min(pageCap, Number(call.query.get("limit") ?? 50))).map((batch) => {
      const counted = batch.items.filter((item) => ["applied", "undone", "kept"].includes(item.status));
      return { id: batch.id, mode: batch.mode, status: batch.status, appliedAt: batch.appliedAt, appliedBy: mockSession.user.id, manualReason: batch.manualReason, countsByYard: [...new Set(counted.map((item) => item.proposedYardId))].map((yardId) => ({ yardId, count: counted.filter((item) => item.proposedYardId === yardId).length })) };
    });
    return json(200, { data: { items, total: done.length } });
  }
  if (method === "POST" && path === "/financial-yard-stamps/batches") {
    if (body.mode === "manual" && (typeof body.manual_reason !== "string" || /\p{Cc}/u.test(body.manual_reason) || body.manual_reason.trim().length < 10)) return refuse(422, "manual_reason_required");
    const replay = [...batches.values()].find((batch) => batch.actionId === body.client_action_id);
    if (replay) return json(201, { data: { batchId: replay.id, mode: replay.mode, families: replay.families, amountsByType: amountsOf(replay.items) } });
    const id = uuid(900 + batches.size);
    const families = body.mode === "manual"
      ? closeFamilies(body.records)
      : [family(T_CERTO, "title", "work_order_title", false), family(E_ANTIGA, "entry", "manual_settlement", true)];
    const reviewedFamilies = families.map((group) => ({
      ...group,
      items: group.items.map((item: { type: string; recordId: string }) => {
        const record = [...TITLES, ...ENTRIES, ...CHEQUES].find(({ id: recordId }) => recordId === item.recordId);
        return { ...item, amountCents: record ? Math.round(record.amount * 100) : null };
      }),
    }));
    batches.set(id, { id, mode: body.mode, status: "draft", appliedAt: null, manualReason: body.mode === "manual" ? body.manual_reason.trim() : null, actionId: body.client_action_id, families: reviewedFamilies, items: reviewedFamilies.flatMap((f) => f.items.map((item: { type: string; recordId: string; amountCents: number | null }) => ({ ...item, familyId: f.familyId, proposedYardId: f.yardId, former: f.unlinkedAccountId !== null, status: "proposed" }))) });
    return json(201, { data: { batchId: id, mode: body.mode, families: reviewedFamilies, amountsByType: amountsOf(batches.get(id)!.items) } });
  }
  const match = /^\/financial-yard-stamps\/batches\/([^/]+)(?:\/(\w+))?$/.exec(path);
  const batch = match ? batches.get(match[1]) : undefined;
  if (!batch) return json(404, { error: { reason: "batch_not_found" } });
  if (!match![2]) return json(200, { data: { ...batch, amountsByType: amountsOf(batch.items) } });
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
    pageCap = 100;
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
    // Abrir a tela não cria lote nenhum; antes da simulação os três cartões já mostram quantidade e soma do servidor.
    assert.deepEqual(writes(), []);
    assert.ok(button(container, /^Origem certa: 1 registro, R\$\s?300,00 /));
    assert.ok(button(container, /^Para decidir: 5 registros, R\$\s?740,00 /));
    assert.ok(button(container, /^Geral da empresa: 0 registros, R\$\s?0,00 /));
    assert.match(text(button(container, /^Títulos sem pátio/)!), /Títulos1R\$\s?300,00/);
    // A lista é a da mesma categoria do cartão: cada um filtra, e a conta antiga está em "Para decidir".
    assert.deepEqual(rows(container), [`title:${T_CERTO}`]);
    await press(button(container, /^Para decidir: /));
    assert.deepEqual(rows(container), [`cheque:${C_AVULSO}`, `entry:${E_ANTIGA}`, `entry:${E_LIGADO}`, `entry:${E_AVULSO}`, `title:${T_DUVIDA}`]);
    await press(button(container, /^Geral da empresa: /));
    assert.deepEqual(rows(container), []);
    assert.match(text(container), /Nenhum registro marcado como geral da empresa\./);
    await press(button(container, /^Origem certa: /));
    assert.deepEqual(rows(container), [`title:${T_CERTO}`]);

    // Simular mostra a origem certa; nada é gravado ainda.
    await press(button(container, "Simular lote"));
    assert.deepEqual(writes().map((call) => [call.path, call.body.mode]), [["/financial-yard-stamps/batches", "certain"]]);
    assert.match(writes()[0].body.client_action_id, /^[\w-]{1,128}$/);
    assert.deepEqual(rows(container), [T_CERTO, E_ANTIGA]);
    assert.match(text(row(container, T_CERTO)!), /Cliente Alfa.*Pátio Norte.*R\$\s?300,00/);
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
    assert.match(text(dialog(container)!), /2 registros para 1 pátio\..*Pátio Norte.*2 registros.*Títulos.*R\$\s?300,00.*Lançamentos.*R\$\s?120,00/);
    const values = elements(dialog(container)!, (element) => element.getAttribute("aria-label") === "Valores por tipo")[0];
    assert.ok(values);
    assert.deepEqual(all(values, "b").map(text), ["Títulos", "Lançamentos"]);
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
    const { client_action_id: key, ...sent } = writes().at(-1)!.body;
    assert.deepEqual(sent, { mode: "manual", manual_reason: "Recibo achado na pasta do Sul", records: [{ type: "title", record_id: T_DUVIDA, yard_id: SUL }] });
    assert.match(key, /^[\w-]{1,128}$/);
    assert.match(text(dialog(container)!), /Cliente Beta.*Pagamento do Beta/, "o pagamento que o servidor juntou aparece na conferência");
    assert.match(text(dialog(container)!), /1 registro ligado entrou junto/);
    assert.match(text(dialog(container)!), /Vai ficar em.*Pátio Sul.*2 registros/);
    await press(button(dialog(container)!, "Marcar"));
    assert.match(text(container), /Lote aplicado: 2 registros em 1 pátio\./);
    const manualRow = [...batches.keys()][1];
    assert.match(text(row(container, manualRow)!), /À mão.*Recibo achado na pasta do Sul/, "o motivo gravado aparece no histórico");
    await press(row(container, manualRow));
    assert.match(text(container), /Motivo da escolha\s*Recibo achado na pasta do Sul/);
  } finally {
    await unmount();
  }
});

test("geral da empresa: sai de Para decidir, aparece no bloco próprio e pode ser desfeito em outro navegador", async () => {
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
  dom.storage.clear(); // outro computador
  const again = await mount({ keep: true });
  try {
    await press(button(again.container, /^Geral da empresa/));
    assert.deepEqual(rows(again.container), [`entry:${E_AVULSO}`]);
    assert.match(text(button(again.container, /^Títulos da empresa: 0 registros/)!), /^Títulos0R\$\s?0,00$/, "o cartão conta a lista aberta, não o que falta decidir");
    assert.match(text(button(again.container, /^Lançamentos da empresa: 1 registro, /)!), /^Lançamentos1R\$\s?120,00$/);
    assert.ok(button(again.container, /^Geral da empresa: 1 registro, R\$\s?120,00 /), "quantidade e soma do servidor");
    await press(button(again.container, /^Para decidir/));
    assert.equal(rows(again.container).includes(`entry:${E_AVULSO}`), false);
    await press(button(again.container, /^Lotes aplicados: 1 /));
    await press(row(again.container, [...batches.keys()][0]));
    assert.match(text(again.container), /Despesa da sede/, "o motivo vem do servidor, em qualquer navegador");
    assert.ok(button(again.container, "Desfazer lote"));
  } finally {
    await again.unmount();
  }
});

test("J1-01 tirar do lote atualiza a soma; se o servidor recusar, nada é dado como gravado", async () => {
  const { container, unmount } = await mount({ override: (call) => (call.path.endsWith("/apply") ? refuse(409, "batch_outdated") : null) });
  try {
    await press(button(container, "Simular lote"));
    await press(row(container, E_ANTIGA));
    await press(button(container, "Tirar do lote"));
    assert.deepEqual(writes().at(-1)?.body, { family_ids: [E_ANTIGA] });
    assert.deepEqual(rows(container), [T_CERTO]);
    await press(button(container, "Conferir e aplicar"));
    const review = text(dialog(container)!);
    assert.match(review, /1 registro para 1 pátio\..*Títulos.*R\$\s?300,00/);
    assert.doesNotMatch(review, /R\$\s?120,00/);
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

test("J1-03 exclusão aceita com resposta perdida atualiza lista, soma e contagem", async () => {
  const { container, unmount } = await mount({ override: (call) => {
    if (!call.path.endsWith("/exclude")) return null;
    assert.equal(respond(call, true).status, 200);
    return json(502, {});
  } });
  try {
    await press(button(container, "Simular lote"));
    await press(row(container, E_ANTIGA));
    await press(button(container, "Tirar do lote"));
    const batch = [...batches.values()][0];
    assert.equal(batch.items.find((item) => item.recordId === E_ANTIGA)?.status, "excluded");
    const remaining = rows(container);
    await press(button(container, "Conferir e aplicar"));
    const modal = dialog(container)!;
    const review = text(modal);
    if (all(modal, "input").length) {
      await change(all(modal, "input")[0], { checked: true });
      await change(all(modal, "textarea")[0], { value: "Conta conferida no extrato" });
    }
    await press(button(modal, "Aplicar lote"));
    assert.deepEqual(batch.items.filter((item) => item.status === "applied").map((item) => item.recordId), [T_CERTO]);
    assert.doesNotMatch(review, /R\$\s?120,00/, "conferência mostra R$ 120 de registro já excluído");
    assert.match(review, /1 registro para 1 pátio.*R\$\s?300,00/);
    assert.deepEqual(remaining, [T_CERTO]);
    assert.match(text(container), /Lote aplicado: 1 registro em 1 pátio\./);
  } finally {
    await unmount();
  }
});

test("J1-03 aplicação efetivada sem resposta é confirmada pela leitura do lote", async () => {
  const { container, unmount } = await mount({ override: (call) => {
    if (!call.path.endsWith("/apply")) return null;
    const batch = [...batches.values()][0];
    batch.items.find((item) => item.recordId === E_ANTIGA).status = "excluded";
    assert.equal(respond(call, true).status, 200);
    throw new TypeError("Resposta perdida");
  } });
  try {
    await press(button(container, "Simular lote"));
    await press(button(container, "Conferir e aplicar"));
    await change(all(dialog(container)!, "input")[0], { checked: true });
    await change(all(dialog(container)!, "textarea")[0], { value: "Conta conferida no extrato" });
    await press(button(dialog(container)!, "Aplicar lote"));
    assert.equal([...batches.values()][0].status, "applied");
    assert.match(text(container), /Lote aplicado: 1 registro em 1 pátio\./);
    assert.equal(dialog(container), undefined);
    assert.equal(writes().filter((call) => call.path.endsWith("/apply")).length, 1);
  } finally {
    await unmount();
  }
});

test("J1-03 desfazimento efetivado com 502 usa quantos conjuntos ficaram no lote relido", async () => {
  const { container, unmount } = await mount({ override: (call) => {
    if (!call.path.endsWith("/undo")) return null;
    assert.equal(respond(call, true).status, 200);
    return json(502, {});
  } });
  try {
    await press(button(container, "Simular lote"));
    await press(button(container, "Conferir e aplicar"));
    await change(all(dialog(container)!, "input")[0], { checked: true });
    await change(all(dialog(container)!, "textarea")[0], { value: "Conta conferida no extrato" });
    await press(button(dialog(container)!, "Aplicar lote"));
    const batch = [...batches.values()][0];
    await press(row(container, batch.id));
    await press(button(container, "Desfazer lote"));
    await change(all(dialog(container)!, "textarea")[0], { value: "Lote conferido errado" });
    await press(button(dialog(container)!, "Desfazer lote"));
    assert.deepEqual(batch.items.map((item) => item.status), ["kept", "undone"]);
    assert.match(text(container), /Lote desfeito em parte: 1 conjunto continuou marcado/);
    assert.equal(dialog(container), undefined);
  } finally {
    await unmount();
  }
});

test("J1-03 decisão efetivada sem resposta usa os registros ligados do lote relido", async () => {
  const { container, unmount } = await mount({ override: (call) => {
    if (!call.path.endsWith("/apply")) return null;
    assert.equal(respond(call, true).status, 200);
    return json(503, {});
  } });
  try {
    await press(button(container, /^Para decidir/));
    await press(row(container, `title:${T_DUVIDA}`));
    await press(button(container, "Decidir este registro"));
    await change(all(dialog(container)!, "select")[0], { value: SUL });
    await change(all(dialog(container)!, "textarea")[0], { value: "Conferido no recibo" });
    await press(button(dialog(container)!, "Conferir"));
    await press(button(dialog(container)!, "Marcar"));
    assert.deepEqual([...batches.values()][0].items.map((item) => item.status), ["applied", "applied"]);
    assert.match(text(container), /Lote aplicado: 2 registros em 1 pátio\./);
    assert.equal(dialog(container), undefined);
  } finally {
    await unmount();
  }
});

test("J1-03 releitura indisponível bloqueia novas escritas até confirmar o lote", async () => {
  let unavailable = false;
  const { container, unmount } = await mount({ override: (call) => {
    if (call.path.endsWith("/exclude")) {
      assert.equal(respond(call, true).status, 200);
      unavailable = true;
      return json(502, {});
    }
    if (unavailable && call.method === "GET" && /\/batches\/[^/]+$/.test(call.path)) return json(503, {});
    return null;
  } });
  try {
    await press(button(container, "Simular lote"));
    await press(row(container, E_ANTIGA));
    await press(button(container, "Tirar do lote"));
    assert.match(text(container), /O resultado ainda não foi confirmado/);
    assert.equal(button(container, "Conferir e aplicar"), undefined);
    assert.equal(button(container, "Simular lote")?.hasAttribute("disabled"), true);
    await press(button(container, /^Para decidir/));
    await press(row(container, `title:${T_DUVIDA}`));
    assert.equal(button(container, "Decidir este registro")?.hasAttribute("disabled"), true);
    unavailable = false;
    await press(button(container, "Reler lote"));
    assert.equal(writes().length, 2, "a recuperação faz apenas leitura");
    assert.deepEqual(rows(container), [T_CERTO]);
    assert.doesNotMatch(text(container), /O resultado ainda não foi confirmado/);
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

test("J1-05 · permissões de pátio e carimbo e recusas das rotas", async () => {
  for (const yardRead of [false, true]) for (const stampAccess of [false, true]) for (const deniedRoute of ["none", "yards", "stamp"]) {
    const permissions = FULL.filter((p) => (yardRead || p !== "yard:read") && (stampAccess || p !== "financial_entries:update"));
    const { container, unmount } = await mount({ permissions, override: (call) =>
      (deniedRoute === "yards" && call.path === "/yards") || (deniedRoute === "stamp" && call.path.endsWith("/pending"))
        ? refuse(403, "forbidden") : null });
    try {
      const denied = !stampAccess || deniedRoute === "stamp";
      assert.equal(text(container).includes("Acesso não permitido"), denied, `${yardRead}/${stampAccess}/${deniedRoute}`);
      assert.equal(calls.some((call) => call.path === "/yards"), yardRead && stampAccess, `pedido de pátios ${yardRead}/${stampAccess}/${deniedRoute}`);
      assert.equal(Boolean(button(container, "Simular lote")), !denied, `simulação ${yardRead}/${stampAccess}/${deniedRoute}`);
    } finally { await unmount(); }
  }
});

test("a lista vem em páginas do servidor e o tipo filtra lá", async () => {
  const { container, unmount } = await mount({ override: () => ((pageCap = 2), null) });
  try {
    await press(button(container, /^Para decidir: 5 registros, /));
    assert.deepEqual(rows(container), [`cheque:${C_AVULSO}`, `entry:${E_ANTIGA}`]);
    assert.match(text(row(container, `cheque:${C_AVULSO}`)!), /Banco do Cheque.*Cheque.*Banco Um.*20\/03\/2024.*R\$\s?80,00/);
    await press(button(container, "Ler mais registros"));
    await press(button(container, "Ler mais registros"));
    assert.equal(rows(container).length, 5);
    assert.equal(button(container, "Ler mais registros"), undefined);
    await press(button(container, /^Títulos sem pátio/));
    const listed = calls.filter((call) => call.query.get("view") === "records").at(-1)!;
    assert.deepEqual([listed.query.get("category"), listed.query.get("type"), listed.query.get("offset")], ["to_decide", "title", "0"]);
    assert.deepEqual(rows(container), [`title:${T_DUVIDA}`]);
  } finally {
    await unmount();
  }
});

test("a conta filtra a lista e a soma dos cartões, as duas pelo servidor", async () => {
  const { container, unmount } = await mount();
  try {
    await press(button(container, /^Para decidir/));
    await change(elements(container, (el) => el.localName === "select" && el.getAttribute("aria-label") === "Conta")[0], { value: CONTA_2 });
    assert.ok(calls.some((call) => call.path.endsWith("/pending") && call.query.get("account_id") === CONTA_2 && call.query.get("view") === "categories"));
    assert.ok(calls.some((call) => call.query.get("account_id") === CONTA_2 && call.query.get("view") === "records"));
    assert.deepEqual(rows(container), [`entry:${E_AVULSO}`]);
    assert.match(text(button(container, /^Lançamentos sem pátio/)!), /1.*R\$\s?120,00/);
    assert.match(text(button(container, /^Títulos sem pátio/)!), /0/);
    await press(button(container, /^Limpar filtro$/) ?? button(container, "Limpar filtro"));
    assert.equal(rows(container).length, 5);
  } finally {
    await unmount();
  }
});

test("a resposta atrasada de um cartão não troca a lista do cartão aberto", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { container, unmount } = await mount({ override: (call) => (call.query.get("view") === "records" && call.query.get("category") === "to_decide" ? gate.then(() => respond(call, true)) : null) });
  try {
    await press(button(container, /^Para decidir: /));
    assert.deepEqual(rows(container), [], "a lista do cartão anterior não fica no lugar da nova");
    await press(button(container, /^Origem certa: /));
    release();
    await settle();
    assert.deepEqual(rows(container), [`title:${T_CERTO}`]);
  } finally {
    await unmount();
  }
});

test("registro da simulação pode ser decidido à mão pelo detalhe", async () => {
  const { container, unmount } = await mount();
  try {
    await press(button(container, "Simular lote"));
    await press(row(container, T_CERTO));
    await press(button(container, "Decidir à mão"));
    await change(all(dialog(container)!, "select")[0], { value: SUL });
    await change(all(dialog(container)!, "textarea")[0], { value: "Conferido no recibo" });
    await press(button(dialog(container)!, "Conferir"));
    assert.deepEqual(writes().at(-1)?.body.records, [{ type: "title", record_id: T_CERTO, yard_id: SUL }]);
  } finally {
    await unmount();
  }
});

test("a resposta que se perde ao aplicar repete o MESMO lote, e o conflito relê a lista", async () => {
  let mode: "lost" | "conflict" | null = "lost";
  const { container, unmount } = await mount({ override: (call) => {
    if (!call.path.endsWith("/apply") || mode === null) return null;
    const lost = mode === "lost";
    mode = null;
    return lost ? json(500, {}) : refuse(409, "manual_family_incomplete");
  } });
  const decide = async (key: string) => {
    await press(button(container, /^Para decidir/));
    await press(row(container, key));
    await press(button(container, "Decidir este registro"));
    await change(all(dialog(container)!, "select")[0], { value: SUL });
    await change(all(dialog(container)!, "textarea")[0], { value: "Conferido no recibo" });
    await press(button(dialog(container)!, "Conferir"));
    await press(button(dialog(container)!, "Marcar"));
  };
  try {
    await decide(`cheque:${C_AVULSO}`);
    assert.match(text(dialog(container)!), /Não foi possível confirmar com o servidor/);
    await press(button(dialog(container)!, "Marcar"));
    const applies = writes().filter((call) => call.path.endsWith("/apply")).map((call) => call.path);
    assert.equal(applies.length, 2);
    assert.equal(applies[0], applies[1], "a nova tentativa usa o mesmo lote");
    assert.equal(batches.size, 1);

    mode = "conflict";
    const before = () => calls.filter((call) => call.query.get("view") === "records").length;
    await decide(`entry:${E_AVULSO}`);
    const reads = before();
    assert.ok(reads >= 3, "o conflito relê a fila");
    assert.equal(dialog(container), undefined);
    assert.match(text(container), /apareceu um registro ligado.*Nada foi gravado/i);
  } finally {
    await unmount();
  }
});

test("mais de 100 conjuntos: a recusa do servidor vira aviso claro e nada é gravado", async () => {
  const { container, unmount } = await mount({ override: (call) => (call.method === "POST" && call.path.endsWith("/batches") ? refuse(422, "too_many_families") : null) });
  try {
    await press(button(container, "Simular lote"));
    assert.match(text(container), /mais de 100 conjuntos.*Nada foi gravado/);
    assert.equal(batches.size, 0);
    assert.deepEqual(rows(container), [`title:${T_CERTO}`], "sem rascunho, a lista segue a do servidor");
  } finally {
    await unmount();
  }
});

test("a leitura que falha é erro com nova tentativa, nunca lista vazia", async () => {
  let fail = true;
  const { container, unmount } = await mount({ override: (call) => (fail && call.query.get("view") === "records" ? json(500, {}) : null) });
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

const input = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "input" && el.getAttribute("aria-label") === label)[0];
const lastRead = (view: string | null) => calls.filter((call) => call.path.endsWith("/pending") && call.query.get("view") === view).at(-1)!.query;

test("período e pessoa vão ao servidor; período invertido avisa e não vai", async () => {
  const { container, unmount } = await mount();
  try {
    await press(button(container, /^Para decidir/));
    await change(input(container, "Início do período"), { value: "2024-03-05" });
    assert.equal(lastRead("records").get("from"), "2024-03-05");
    assert.equal(lastRead("categories").get("from"), "2024-03-05");
    assert.equal(rows(container).includes(`cheque:${C_AVULSO}`), false);
    const reads = calls.length;
    await change(input(container, "Fim do período"), { value: "2024-03-01" });
    assert.match(text(container), /A data inicial vem depois da final/);
    assert.equal(calls.length, reads);

    await press(button(container, /^Limpar filtro$/) ?? button(container, "Limpar filtro"));
    assert.equal(rows(container).length, 5);
    await press(button(container, "Filtrar por pessoa"));
    await change(input(dialog(container)!, "Nome ou documento da pessoa"), { value: "Beta" });
    await act(async () => (propsOf(all(dialog(container)!, "form")[0]).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
    await press(all(dialog(container)!, "button").find((el) => text(el).startsWith("Cliente Beta")));
    assert.equal(lastRead("records").get("party_id"), PESSOA);
    assert.equal(lastRead("categories").get("party_id"), PESSOA);
    assert.deepEqual(rows(container), [`entry:${E_LIGADO}`, `title:${T_DUVIDA}`]);
    assert.match(text(container), /pessoa Cliente Beta/);
  } finally {
    await unmount();
  }
});

test("a chave de repetição fica até a resposta definitiva; o motivo segue a regra do servidor", async () => {
  let lost = true;
  const { container, unmount } = await mount({ override: (call) => {
    if (!lost || call.method !== "POST" || !call.path.endsWith("/batches")) return null;
    lost = false;
    assert.equal(respond(call, true).status, 201);
    return json(500, {});
  } });
  try {
    await press(button(container, /^Para decidir/));
    await press(row(container, `cheque:${C_AVULSO}`));
    await press(button(container, "Decidir este registro"));
    await change(all(dialog(container)!, "select")[0], { value: SUL });
    await change(all(dialog(container)!, "textarea")[0], { value: "curto" });
    assert.equal(button(dialog(container)!, "Conferir")!.hasAttribute("disabled"), true);
    await change(all(dialog(container)!, "textarea")[0], { value: "Conferido\nno recibo" });
    await press(button(dialog(container)!, "Conferir"));
    const sent = writes().filter((call) => call.path.endsWith("/batches")).map((call) => call.body);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].client_action_id, sent[1].client_action_id);
    assert.equal(sent[1].manual_reason, "Conferido no recibo", "a quebra de linha vira espaço, como o servidor exige");
    assert.equal(batches.size, 1);
    assert.ok(calls.some((call) => call.method === "GET" && call.path.endsWith(`/batches/${[...batches.keys()][0]}`)));
    assert.match(text(dialog(container)!), /Confira antes de marcar.*R\$\s?80,00/);
  } finally {
    await unmount();
  }
});

test("J1-02 revogar a leitura do cadastro fecha a busca e descarta seus dados", async () => {
  const { container, unmount } = await mount({ permissions: [...FULL, "suppliers:read"] });
  try {
    await press(button(container, /^Para decidir/));
    await press(button(container, "Filtrar por pessoa"));
    const searchLabel = "Nome ou documento da pessoa";
    await change(input(dialog(container)!, searchLabel), { value: "Beta" });
    await act(async () => (propsOf(all(dialog(container)!, "form")[0]).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
    assert.match(text(dialog(container)!), /Cliente Beta.*123/);

    const changePermissions = async (permissions: string[]) => {
      await act(async () => setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions } }));
      await settle();
    };
    const withoutCustomers = FULL.filter((permission) => permission !== "customers:read");
    await changePermissions([...withoutCustomers, "suppliers:read"]);
    assert.equal(dialog(container), undefined, "a busca com o cliente e seu documento deve fechar");
    await press(button(container, "Filtrar por pessoa"));
    assert.equal(propsOf(input(dialog(container)!, searchLabel)).value, "");
    assert.doesNotMatch(text(dialog(container)!), /Cliente Beta|123/);

    await changePermissions(withoutCustomers);
    assert.equal(dialog(container), undefined);
    assert.equal(button(container, "Filtrar por pessoa"), undefined);
  } finally {
    await unmount();
  }
});

test("403 do detalhe do lote mostra acesso não permitido", async () => {
  let accessRevoked = false;
  const { container, unmount } = await mount({
    override: (call) => accessRevoked && call.method === "GET" && call.path === `/financial-yard-stamps/batches/${uuid(900)}` ? refuse(403, "forbidden") : null,
  });
  try {
    await press(button(container, "Simular lote"));
    await press(row(container, E_ANTIGA));
    await press(button(container, "Tirar do lote"));
    await press(button(container, "Conferir e aplicar"));
    await press(button(dialog(container)!, "Aplicar lote"));
    accessRevoked = true;
    await press(row(container, uuid(900)));
    assert.match(text(container), /Acesso não permitido/);
  } finally {
    await unmount();
  }
});

test("uma nova escolha espera a confirmação da simulação e usa sua própria chave", async () => {
  let failCertain = true;
  const { container, unmount } = await mount({
    override: (call) => failCertain && call.method === "POST" && call.path.endsWith("/batches") && call.body.mode === "certain" ? json(500, {}) : null,
  });
  try {
    await press(button(container, "Simular lote"));
    await press(button(container, /^Para decidir/));
    await press(row(container, `cheque:${C_AVULSO}`));
    assert.equal(button(container, "Decidir este registro")?.hasAttribute("disabled"), true);
    failCertain = false;
    await press(button(container, "Reler lote"));
    await press(button(container, /^Para decidir/));
    await press(row(container, `cheque:${C_AVULSO}`));
    await press(button(container, "Decidir este registro"));
    await change(all(dialog(container)!, "select")[0], { value: SUL });
    await change(all(dialog(container)!, "textarea")[0], { value: "Conferido no recibo" });
    await press(button(dialog(container)!, "Conferir"));
    await press(button(dialog(container)!, "Marcar"));

    const sent = writes().filter((call) => call.path.endsWith("/batches")).map((call) => call.body);
    assert.deepEqual(sent.map(({ mode }) => mode), ["certain", "certain", "certain", "manual"]);
    assert.equal(sent[0].client_action_id, sent[1].client_action_id);
    assert.equal(sent[0].client_action_id, sent[2].client_action_id);
    assert.notEqual(sent[0].client_action_id, sent[3].client_action_id);
  } finally {
    await unmount();
  }
});

test("perder a permissão com a janela aberta esconde a janela e as ações", async () => {
  const { container, unmount } = await mount({ override: (call) => (call.path.endsWith("/apply") ? refuse(403, "forbidden") : null) });
  try {
    await press(button(container, "Simular lote"));
    await press(row(container, E_ANTIGA));
    await press(button(container, "Tirar do lote"));
    await press(button(container, "Conferir e aplicar"));
    await press(button(dialog(container)!, "Aplicar lote"));
    assert.equal(dialog(container), undefined);
    assert.equal(button(container, "Simular de novo"), undefined);
    assert.match(text(container), /Acesso não permitido/);
  } finally {
    await unmount();
  }
});


async function openApplyDialog(container: MiniDomNode) {
  await press(button(container, "Simular lote"));
  await press(button(container, "Conferir e aplicar"));
}

async function openManualDialog(container: MiniDomNode) {
  await press(button(container, /^Para decidir/));
  await press(row(container, `title:${T_DUVIDA}`));
  await press(button(container, "Decidir este registro"));
  await change(all(dialog(container)!, "select")[0], { value: SUL });
  await change(all(dialog(container)!, "textarea")[0], { value: "Conferido no recibo" });
}

async function confirmFormerAccount(container: MiniDomNode) {
  await change(all(dialog(container)!, "input")[0], { checked: true });
  await change(all(dialog(container)!, "textarea")[0], { value: "Conta conferida no extrato" });
}

async function submitApply(container: MiniDomNode) {
  await confirmFormerAccount(container);
  await press(button(dialog(container)!, "Aplicar lote"));
}

async function searchForPerson(container: MiniDomNode) {
  await press(button(container, /^Para decidir/));
  await press(button(container, "Filtrar por pessoa"));
  await change(input(dialog(container)!, "Nome ou documento da pessoa"), { value: "Beta" });
  await act(async () => (propsOf(all(dialog(container)!, "form")[0]).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}

const stampBatchPath = `/financial-yard-stamps/batches/${uuid(900)}`;
const pendingPath = "/financial-yard-stamps/pending";
const pendingRecords = (call: Call) => call.query.get("view") === "records";

const auxiliaryPaths = ["/yards", "/financial-accounts", `/financial-accounts/${CONTA}/balance`, `/financial-titles/${T_CERTO}`, `/financial-entries/${E_ANTIGA}`, `/cheques/${C_AVULSO}`, `/impound-processes/${PROCESSO}`, "/customers", "/suppliers"] as const;

const forbiddenCases: readonly {
  name: string;
  path: string;
  method?: "POST";
  match?: (call: Call) => boolean;
  actOnPage?: (container: MiniDomNode) => Promise<void>;
  dialogBefore403?: string;
}[] = [
  { name: "alcance da organização", path: "/me", actOnPage: async (container) => assert.equal(button(container, "Simular lote"), undefined) },
  {
    name: "histórico de lotes", path: "/financial-yard-stamps/batches",
    actOnPage: async (container) => {
      await openApplyDialog(container);
      await confirmFormerAccount(container);
      assert.equal(button(dialog(container)!, "Aplicar lote")?.hasAttribute("disabled"), false);
    },
    dialogBefore403: "Aplicar lote",
  },
  { name: "totais gerais", path: pendingPath, match: (call) => !pendingRecords(call) },
  {
    name: "totais filtrados", path: pendingPath,
    match: (call) => !pendingRecords(call) && call.query.has("from"),
    actOnPage: async (container) => {
      await press(button(container, /^Para decidir/));
      await change(input(container, "Início do período"), { value: "2024-03-05" });
    },
  },
  { name: "fila", path: pendingPath, match: pendingRecords },
  { name: "pátios", path: "/yards" },
  { name: "contas", path: "/financial-accounts" },
  { name: "saldo da conta", path: `/financial-accounts/${CONTA}/balance` },
  { name: "título", path: `/financial-titles/${T_CERTO}`, dialogBefore403: "Aplicar lote" },
  { name: "lançamento", path: `/financial-entries/${E_ANTIGA}`, dialogBefore403: "Aplicar lote" },
  { name: "cheque", path: `/cheques/${C_AVULSO}`, actOnPage: (container) => press(button(container, /^Para decidir/)) },
  {
    name: "processo", path: `/impound-processes/${PROCESSO}`,
    actOnPage: async (container) => {
      await press(button(container, "Simular lote"));
      await press(row(container, T_CERTO));
      await press(button(container, "Conferir e aplicar"));
    },
    dialogBefore403: "Aplicar lote",
  },
  { name: "clientes", path: "/customers", actOnPage: searchForPerson, dialogBefore403: "Buscando…" },
  { name: "fornecedores", path: "/suppliers", actOnPage: searchForPerson, dialogBefore403: "Buscando…" },
  {
    name: "releitura do lote após aplicar", path: stampBatchPath,
    actOnPage: async (container) => {
      await openApplyDialog(container);
      await submitApply(container);
    },
    dialogBefore403: "Aplicando…",
  },
  {
    name: "detalhe do lote no histórico", path: stampBatchPath,
    match: () => calls.filter((call) => call.method === "GET" && call.path === stampBatchPath).length > 1,
    actOnPage: async (container) => {
      await openApplyDialog(container);
      await submitApply(container);
      await press(row(container, uuid(900)));
    },
  },
  {
    name: "simulação certa", method: "POST", path: "/financial-yard-stamps/batches", match: (call) => call.body.mode === "certain",
    actOnPage: (container) => press(button(container, "Simular lote")),
  },
  {
    name: "simulação manual", method: "POST", path: "/financial-yard-stamps/batches", match: (call) => call.body.mode === "manual",
    actOnPage: async (container) => {
      await openManualDialog(container);
      await press(button(dialog(container)!, "Conferir"));
    },
    dialogBefore403: "Conferindo…",
  },
  {
    name: "exclusão do lote", method: "POST", path: `${stampBatchPath}/exclude`,
    actOnPage: async (container) => {
      await press(button(container, "Simular lote"));
      await press(row(container, E_ANTIGA));
      await press(button(container, "Tirar do lote"));
    },
  },
  {
    name: "aplicação do lote", method: "POST", path: `${stampBatchPath}/apply`,
    actOnPage: async (container) => {
      await openApplyDialog(container);
      await submitApply(container);
    },
    dialogBefore403: "Aplicando…",
  },
  {
    name: "aplicação manual", method: "POST", path: `${stampBatchPath}/apply`,
    actOnPage: async (container) => {
      await openManualDialog(container);
      await press(button(dialog(container)!, "Conferir"));
      await press(button(dialog(container)!, "Marcar"));
    },
    dialogBefore403: "Marcando…",
  },
  {
    name: "desfazimento do lote", method: "POST", path: `${stampBatchPath}/undo`,
    actOnPage: async (container) => {
      await openApplyDialog(container);
      await submitApply(container);
      await press(row(container, uuid(900)));
      await press(button(container, "Desfazer lote"));
      await change(all(dialog(container)!, "textarea")[0], { value: "Lote conferido errado" });
      await press(button(dialog(container)!, "Desfazer lote"));
    },
    dialogBefore403: "Desfazendo…",
  },
];

for (const { name, path, method = "GET", match, actOnPage = openApplyDialog, dialogBefore403 } of forbiddenCases) {
  test(`J1-06 · 403 em ${name} respeita a classe da rota`, async () => {
    let release!: (response: Response) => void;
    const denied = new Promise<Response>((resolve) => { release = resolve; });
    let requested = false;
    const { container, unmount } = await mount({
      permissions: [...FULL, "suppliers:read"],
      override: (call) => {
        if (call.method !== method || call.path !== path || (match && !match(call))) return null;
        requested = true;
        return denied;
      },
    });
    try {
      await actOnPage(container);
      assert.equal(requested, true, `${method} ${path} foi chamado`);
      if (dialogBefore403) {
        const opened = dialog(container);
        assert.ok(opened, "janela aberta antes do 403");
        assert.ok(button(opened, dialogBefore403), "ação visível antes do 403");
      }
      assert.doesNotMatch(text(container), /Acesso não permitido/);
      await act(async () => release(refuse(403, "organization_scope_required")));
      await settle();
      const auxiliary = (auxiliaryPaths as readonly string[]).includes(path);
      if (auxiliary) {
        assert.doesNotMatch(text(container), /Acesso não permitido/);
        assert.ok(button(container, "Simular lote") ?? button(container, "Simular de novo"));
        // Depois da falha auxiliar, a ação do carimbo continua operável.
        if (dialog(container)) await press(button(dialog(container)!, "Voltar") ?? button(dialog(container)!, "Cancelar"));
        if (!button(container, "Conferir e aplicar")) await press(button(container, "Simular lote") ?? button(container, "Simular de novo"));
        await press(button(container, "Conferir e aplicar"));
        await submitApply(container);
        assert.ok(calls.some((call) => call.method === "POST" && call.path.endsWith("/apply")));

      } else assert.deepEqual({
        acessoNegado: text(container).includes("Acesso não permitido"),
        janelaAberta: Boolean(dialog(container)),
        aplicarLote: Boolean(button(container, "Aplicar lote")),
        iniciarLote: Boolean(button(container, "Simular lote") ?? button(container, "Simular de novo")),
      }, { acessoNegado: true, janelaAberta: false, aplicarLote: false, iniciarLote: false });
    } finally {
      release(refuse(403, "organization_scope_required"));
      await unmount();
    }
  });
}

for (const [permission, path] of [
  ["yard:read", "/yards"],
  ["financial_accounts:read", "/financial-accounts"],
  ["financial_titles:read", "/financial-titles/"],
  ["financial_entries:read", "/financial-entries/"],
  ["cheques:read", "/cheques/"],
  ["impound:read", "/impound-processes/"],
  ["customers:read", "/customers"],
  ["suppliers:read", "/suppliers"],
] as const) {
  test(`J1-06 · sem ${permission} não pede consulta auxiliar`, async () => {
    const permissions = [...FULL, "suppliers:read"].filter((item) => item !== permission);
    const { container, unmount } = await mount({ permissions });
    try {
      await press(button(container, "Simular lote"));
      await press(row(container, T_CERTO));
      await press(button(container, /^Para decidir/));
      if (permission === "customers:read" || permission === "suppliers:read") await searchForPerson(container);
      assert.equal(calls.some((call) => call.path.startsWith(path)), false, path);
      assert.doesNotMatch(text(container), /Acesso não permitido/);
    } finally { await unmount(); }
  });
}

// J1-06: uma fonte indisponível não pode apagar os resultados da outra.
test("J1-06 · busca preserva fornecedores quando clientes recusam", async () => {
  const { searchPeople } = await import("../src/modules/finance/yard-stamps/yard-stamps.service");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/customers")) return refuse(403, "forbidden");
    return json(200, { items: [{ id: PESSOA, name: "Fornecedor Beta", document: "123", isActive: true, createdAt: "2024-01-01T00:00:00.000Z", updatedAt: "2024-01-01T00:00:00.000Z" }], pagination: { limit: 20, offset: 0, total: 1 } });
  }) as typeof fetch;
  const result = await searchPeople({ tenantId: TENANT_ID }, "Beta", { customers: true, suppliers: true });
  assert.equal(result.people[0]?.name, "Fornecedor Beta");
});
