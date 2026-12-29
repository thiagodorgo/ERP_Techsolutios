import { fixtureMenuResponse } from "./helpers/fixture-menu";
// B-LEG-M03-06b (tela) — aba "Pagamentos pela internet" de Liberações e o gesto de aplicar o valor retido. Página REAL com os
// provedores; só o fetch é dublê, no contrato de impound-payment.controller.ts e de charge.controller.ts. Dados fictícios.
import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const tab = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: string) => void tab.set(key, value),
  removeItem: (key: string) => void tab.delete(key),
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { LiberacoesPage } = await import("../src/modules/patios/release/pages/LiberacoesPage");
const { applyHeldRefusalMessage, heldPaymentGroup } = await import("../src/modules/patios/payments/held-payments.adapter");
const { impoundPaymentHeldReasonLabel } = await import("../src/modules/patios/payments/impound-payments.adapter");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const h = React.createElement;
const settle = async () => {
  for (let step = 0; step < 8; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

const PID = "550e8400-e29b-41d4-a716-446655440000";
const IID = "00000000-0000-4000-8000-00000000b001";
const held = (id: string, reason: string | null, heldCents: number, plate: string | null) => ({
  id, processId: PID, plate, heldCents, reason, paidAt: "2027-01-31T14:00:00.000Z",
  facts: [{
    id: `f-${id}`, heldCents, reason, pendingCode: null, occurredAt: "2027-01-31T14:00:00.000Z",
    movements: [
      { id: `m1-${id}`, kind: "capture", occurred_at: "2027-01-31T14:00:00.000Z", posting_date: "2027-02-01", serviceCents: 100000, balanceCents: heldCents, reason, pendingCode: null },
      { id: `m2-${id}`, kind: "refund", occurred_at: "2027-02-03T14:00:00.000Z", posting_date: null, serviceCents: null, balanceCents: 0, reason, pendingCode: null },
    ],
  }],
});
const ROWS = [held(IID, "paid_after_expire", 60000, "TST0A01"), held("i2", "amount_short", 5000, "TST0A02"), held("i3", "duplicate_payment", 7000, "TST0A03"), held("i4", "motivo_novo", 8000, null)];
const PREVIEW = { kind: "payment", amount: "512.34", currency: "BRL", chargeCount: 3, reversedDailyCount: 0, account: null, accountProblem: "yard_account_missing", today: "2027-02-10", earliestPaidOn: "2027-02-10", cashSessionOpen: null };
const RECEIPT = { version: 2, settlementId: "s-1", processId: PID, amount: "512.34", currency: "BRL", postingDate: "2027-02-01" };

type Answer = () => Response | Promise<Response>;
type Server = { list: Answer; preview: Answer; apply: Answer; balance: Answer; calls: string[]; bodies: Record<string, unknown>[] };
function serve(options: Partial<Server> = {}): Server {
  const server: Server = {
    calls: [], bodies: [],
    list: () => json(200, { data: ROWS, pagination: { page: 1, pageSize: 100, total: ROWS.length } }),
    preview: () => json(200, { data: PREVIEW }),
    apply: () => json(200, { data: { receipt: RECEIPT } }),
    balance: () => json(200, { data: [{ id: IID, heldCents: 8766 }] }),
    ...options,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const path = String(input).replace(/^.*\/api\/v1/, "");
    server.calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path.startsWith("/impound-payments/held")) return server.list();
    if (path.endsWith("/settlement-preview")) return server.preview();
    if (path.endsWith("/apply-held")) {
      server.bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return server.apply();
    }
    if (path.endsWith("/online-payments")) return server.balance();
    return json(200, { data: [], items: [], pagination: { total: 0 } });
  }) as typeof fetch;
  return server;
}

const READ = ["impound_payments:read", "screen:impound_online_payment"];
const APPLY = ["charging:settle", "screen:impound_settlement"];
async function open(options: { readonly permissions?: readonly string[]; readonly role?: string; readonly keep?: boolean } = {}) {
  if (!options.keep) tab.clear();
  const permissions = options.permissions ?? ["impound:read", ...READ, ...APPLY];
  const role = options.role ?? "operator";
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: [role as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Org", tenantStatus: "active", role, permissions, enabledModules: [], scope: "tenant" }));
  const host = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(host as never);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/liberacoes?aba=pagamentos"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(LiberacoesPage)))))));
  await settle();
  return { host, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(host); } };
}
const page = () => text(dom.doc.body).replace(/\s/g, " ");
const click = async (el: MiniDomElement | undefined) => {
  assert.ok(el, "elemento não encontrado");
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el }));
  await settle();
};
const button = (label: string, root: MiniDomNode = dom.doc.body) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const block = (label: string) => elements(dom.doc.body, (el) => el.localName === "button" && el.hasAttribute("aria-pressed") && text(el).includes(label))[0];
const row = (plate: string) => elements(dom.doc.body, (el) => el.localName === "tr" && text(el).includes(plate) && Boolean(propsOf(el).onClick))[0];
const form = () => elements(dom.doc.body, (el) => el.localName === "form" && el.getAttribute("aria-label") === "Aplicar no processo")[0];
const submit = () => (propsOf(form()!).onSubmit as (event: unknown) => void)({ preventDefault() {} });
const send = async () => { await act(async () => submit()); await settle(); };
const openDialog = async () => { await click(row("TST0A01")); await click(button("Aplicar no processo")); };
const applyCalls = (server: Server) => server.calls.filter((call) => call.startsWith("POST ")).length;

test("lista: motivo em portugues, placa, valor e data; blocos filtram; motivo desconhecido nao da botao", async () => {
  const server = serve();
  const view = await open();
  assert.ok(server.calls.includes("GET /impound-payments/held?page=1&page_size=100"));
  for (const expected of ["TST0A01", "Pagamento recebido após o vencimento", "R$ 600,00", "31/01/2027", "Pagamento em duplicidade", "Sem placa"]) assert.ok(page().includes(expected), expected);
  assert.doesNotMatch(page(), /paid_after_expire|motivo_novo|undefined|NaN/);
  assert.match(text(block("Todos os retidos")!), /4/);
  await click(block("Pagos a menos"));
  assert.ok(row("TST0A02"));
  assert.equal(row("TST0A01"), undefined);
  await click(block("Pagos a menos"));
  await click(row("TST0A01"));
  assert.ok(page().includes("Lançado no Financeiro em 01/02/2027"));
  assert.ok(page().includes("Ainda não lançado no Financeiro"));
  assert.ok(button("Aplicar no processo"));
  for (const plate of ["TST0A02", "TST0A03", "Sem placa"]) {
    await click(row(plate));
    assert.equal(button("Aplicar no processo"), undefined, plate);
  }
  await view.unmount();
});

test("motivos: so os que o servidor aplica ganham o gesto, e todos tem rotulo proprio", () => {
  const applicable = ["paid_after_cancel", "paid_after_expire", "paid_after_manual_settlement", "paid_after_reversal", "reversal_remainder", "yard_account_unavailable", "period_closed", "settlement_blocked"];
  const others = ["amount_short", "overpayment", "duplicate_payment", "refund_requested", "refund_unclassified", "chargeback_disputed"];
  for (const reason of applicable) assert.equal(heldPaymentGroup(reason), "applicable", reason);
  for (const reason of others) assert.notEqual(heldPaymentGroup(reason), "applicable", reason);
  for (const reason of [null, "novo", "toString", "constructor"]) assert.equal(heldPaymentGroup(reason), "unknown", String(reason));
  assert.equal(new Set([...applicable, ...others].map(impoundPaymentHeldReasonLabel)).size, 14);
});

test("acesso: sem uma das chaves de leitura nao ha aba nem consulta; sem uma das de quitar nao ha botao", async () => {
  for (const role of ["operator", "Super Admin"]) {
    for (const missing of READ) {
      const server = serve();
      const view = await open({ role, permissions: ["impound:read", ...READ, ...APPLY].filter((key) => key !== missing) });
      assert.equal(button("Pagamentos pela internet"), undefined, `${role} sem ${missing}`);
      assert.equal(server.calls.some((call) => call.includes("/held")), false);
      await view.unmount();
    }
    for (const missing of APPLY) {
      serve();
      const view = await open({ role, permissions: ["impound:read", ...READ, ...APPLY].filter((key) => key !== missing) });
      await click(row("TST0A01"));
      assert.equal(button("Aplicar no processo"), undefined, `${role} sem ${missing}`);
      assert.match(page(), /Seu perfil não aplica valores retidos/);
      await view.unmount();
    }
  }
});

test("estados: vazio, erro com nova tentativa, acesso recusado e valor fora do contrato", async () => {
  serve({ list: () => json(200, { data: [], pagination: { total: 0 } }) });
  let view = await open();
  assert.match(page(), /Nenhum pagamento retido/);
  await view.unmount();
  serve({ list: () => refuse(403, "permission_required") });
  view = await open();
  assert.match(page(), /Acesso não permitido/);
  await view.unmount();
  const server = serve({ list: () => json(200, { data: [{ ...ROWS[0], heldCents: "600" }], pagination: { total: 1 } }) });
  view = await open();
  assert.match(page(), /Não foi possível carregar os pagamentos/);
  assert.doesNotMatch(page(), /R\$ 0,00/);
  server.list = () => json(200, { data: ROWS, pagination: { total: 4 } });
  await click(button("Tentar novamente"));
  assert.ok(row("TST0A01"));
  await view.unmount();
});

test("aplicar: mostra os valores do servidor, envia uma vez sem valor no corpo e le do servidor o que sobrou", async () => {
  let release: (response: Response) => void = () => undefined;
  const server = serve({ apply: () => new Promise<Response>((resolve) => { release = resolve; }) });
  const view = await open();
  await openDialog();
  const shown = text(form()!).replace(/\s/g, " ");
  for (const expected of ["R$ 600,00", "R$ 512,34", "3", "O que sobrar continua retido", "Todas as cobranças em aberto deste veículo serão quitadas"]) assert.ok(shown.includes(expected), expected);
  assert.doesNotMatch(shown, /87,66/, "a sobra não é calculada na tela");
  await act(async () => { submit(); submit(); });
  assert.equal(applyCalls(server), 1);
  assert.deepEqual(Object.keys(server.bodies[0]!), ["client_action_id"]);
  await act(async () => release(json(200, { data: { receipt: RECEIPT } })));
  await settle();
  assert.match(page(), /Débito quitado/);
  assert.match(page(), /Continua retidoR\$ 87,66/);
  assert.equal(tab.size, 0);
  assert.equal(server.calls.filter((call) => call.includes("/held?")).length, 2, "a lista é relida");
  await view.unmount();
});

test("previa: sem debito, ou retido menor que o debito, nao ha envio; igual pode", async () => {
  for (const [preview, message] of [
    [{ ...PREVIEW, amount: "600.01" }, /não cobre o débito/],
    [{ ...PREVIEW, kind: "nothing_due", amount: "0.00", chargeCount: 0 }, /não tem débito em aberto/],
  ] as const) {
    const server = serve({ preview: () => json(200, { data: preview }) });
    const view = await open();
    await openDialog();
    assert.match(page(), message);
    assert.equal(button("Aplicar no processo", form()!), undefined);
    assert.doesNotMatch(text(form()!), /Observação/);
    await send();
    assert.equal(applyCalls(server), 0);
    await view.unmount();
  }
  serve({ preview: () => json(200, { data: { ...PREVIEW, amount: "600.00" } }) });
  const view = await open();
  await openDialog();
  assert.match(page(), /Nenhuma: o valor retido é igual ao débito/);
  assert.ok(button("Aplicar no processo", form()!));
  await view.unmount();
});

test("resposta incerta: repete a mesma chave e a mesma observacao, inclusive depois de recarregar", async () => {
  const server = serve({ apply: () => { throw new TypeError("rede"); } });
  let view = await open();
  await openDialog();
  const field = elements(form()!, (el) => el.localName === "textarea")[0]!;
  await act(async () => (propsOf(field).onChange as (event: unknown) => void)({ target: { value: " Conferido " } }));
  await send();
  assert.match(page(), /Ainda sem confirmação/);
  assert.doesNotMatch(page(), /não foi aplicado|Débito quitado/);
  // Recusa de acesso depois de um envio perdido não prova que o primeiro não entrou.
  for (const answer of [() => refuse(500, "unknown_error"), () => refuse(403, "permission_required"), () => refuse(404, "process_not_found"), () => json(200, { data: {} })]) {
    server.apply = answer;
    await send();
    assert.match(page(), /Ainda sem confirmação/);
  }
  await view.unmount();
  view = await open({ keep: true });
  await click(row("TST0A01"));
  assert.match(page(), /Envio sem resposta/);
  await click(button("Conferir o envio"));
  server.apply = () => json(200, { data: { receipt: RECEIPT } });
  await send();
  assert.match(page(), /Débito quitado/);
  assert.ok(server.bodies.length >= 6);
  assert.equal(new Set(server.bodies.map((body) => JSON.stringify(body))).size, 1);
  assert.equal(server.bodies[0]!.note, "Conferido");
  assert.equal(tab.size, 0);
  await view.unmount();
});

test("recusas: cada uma com frase propria, nada dito como aplicado, e o debito e relido", async () => {
  const refusals: readonly (readonly [number, string, RegExp])[] = [
    [409, "nothing_due", /não tem mais débito em aberto/],
    [409, "held_amount_short", /não cobre o débito de hoje/],
    [409, "online_ingress_pending", /ainda não terminou de ser lançado/],
    [409, "amount_mismatch", /diferente do débito do dia/],
    [409, "client_action_id_reused", /já foi usado com outros dados/],
    [422, "period_closed", /Não há mês aberto/],
    [404, "process_not_found", /pátio fora do seu acesso/],
    [403, "permission_required", /Seu perfil não aplica/],
  ];
  assert.equal(new Set(refusals.map(([status, reason]) => applyHeldRefusalMessage(reason, status))).size, refusals.length);
  for (const [status, reason, phrase] of refusals) {
    const server = serve({ apply: () => refuse(status, reason) });
    const view = await open();
    await openDialog();
    await send();
    assert.match(page(), phrase, reason);
    assert.match(page(), /O valor não foi aplicado/, reason);
    assert.doesNotMatch(page(), /Débito quitado|Ainda sem confirmação/, reason);
    assert.equal(server.calls.filter((call) => call.endsWith("/settlement-preview")).length, 2, reason);
    assert.equal(tab.size, 0, reason);
    await view.unmount();
  }
});
