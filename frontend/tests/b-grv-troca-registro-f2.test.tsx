import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-TELA-TROCA-DE-REGISTRO · F2, primeira parte (CA-09) — trocar do registro A para o B com a janela do A aberta. As
// páginas REAIS com os provedores reais; só a rede é dublada. O teste confere o que aparece e o PEDIDO que sai. A presença
// da chave em cada janela é da guarda (`b-grv-troca-registro-janelas.guard.test.ts`), que a exige por propriedade.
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
const { DanosPage } = await import("../src/modules/fleet/damages/pages/DanosPage");
const { PessoasPage } = await import("../src/modules/registry/parties/pages/PessoasPage");
const { RemuneracoesPage } = await import("../src/modules/finance/commissions/pages/RemuneracoesPage");
const { NfseProcessPanel } = await import("../src/modules/finance/fiscal-documents/components/NfseProcessPanel");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

// =============================== Rede dublada ===============================

type Call = { readonly method: string; readonly path: string; readonly query: URLSearchParams; readonly body: Record<string, unknown> | null };
type Reply = (call: Call) => Response | undefined | Promise<Response | undefined>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let calls: Call[] = [];

function stubApi(reply: Reply) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://localhost");
    const call: Call = { method: init?.method ?? "GET", path: url.pathname, query: url.searchParams, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
    calls.push(call);
    return (await reply(call)) ?? json(404, { error: { code: "NOT_FOUND", message: "x" } });
  }) as typeof fetch;
}

/** Segura as chamadas que casarem até `release`: a resposta delas chega depois de todas as outras. */
function hold(match: (call: Call) => boolean) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  return {
    wait: async (call: Call) => {
      if (!match(call)) return;
      held += 1;
      await gate;
    },
    release: () => release(),
    held: () => held,
  };
}

// =============================== Tela ===============================

const label = (el: MiniDomElement) => `${text(el)} ${el.getAttribute("aria-label") ?? ""}`;

async function onScreen(page: React.ReactElement, permissions: readonly string[], reply: Reply, run: (screen: ReturnType<typeof screenOf>) => Promise<void>) {
  dom.storage.clear();
  dom.intervals.length = 0;
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Administrador", permissions, enabledModules: [], scope: "tenant" }),
  );
  stubApi(reply);
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, page))))));
    await settle();
    await run(screenOf());
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

/** A janela do dano abre no `body`: a busca é no documento inteiro. */
function screenOf() {
  const body = dom.doc.body;
  const one = (found: MiniDomElement[], what: string) => {
    assert.equal(found.length, 1, `esperava um só ${what}, achei ${found.length}`);
    return found[0]!;
  };
  const dialog = (name: string) => elements(body, (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-label") === name)[0];
  const click = async (el: MiniDomElement) => {
    assert.notEqual(propsOf(el).disabled, true, `botão desligado: ${label(el)}`);
    await act(async () => el.click());
    await settle();
  };
  return {
    text: () => text(body),
    loading: () => elements(body, (el) => hasClass(el, "ui-skeleton")).length > 0,
    dialog,
    click,
    row: (name: string) => one(elements(body, (el) => el.localName === "tr" && el.hasAttribute("aria-expanded") && text(el).includes(name)), `linha ${name}`),
    button: (name: string, scope: MiniDomElement = body) => one(elements(scope, (el) => el.localName === "button" && label(el).trim().startsWith(name)), `botão ${name}`),
    field: (tag: "input" | "textarea", scope: MiniDomElement) => one(elements(scope, (el) => el.localName === tag), `campo da janela`),
    labelled: (name: string) => elements(body, (el) => el.localName === "input" && el.getAttribute("aria-label") === name),
    type: async (el: MiniDomElement, value: string) => {
      await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } }));
      await settle();
    },
  };
}

// =============================== Danos: decisão do desconto ===============================

const damage = (id: string, descricao: string, custoEstimado: number) => ({
  id, descricao, vehicleId: "veh-1", responsibleOperatorProfileId: "op-1", disposition: "none", discountStatus: "pending",
  discountProposedAmount: 1500, discountProposedInstallments: 5, discountProposedFirstDueDate: "2027-01-10T00:00:00.000Z",
  data: "2026-12-16T00:00:00.000Z", gravidade: "grave", status: "registrado", custoEstimado, custoReal: null,
  isActive: true, attachments: [], createdBy: "outra-pessoa", createdAt: "2026-12-16T10:00:00.000Z", updatedAt: "2026-12-16T10:00:00.000Z",
});
const DAMAGES = [damage("dano-a", "Porta amassada A", 6500), damage("dano-b", "Farol quebrado B", 4300)];

test("[CA-09] desconto do dano: aberto e digitado no A, no B o campo vem vazio e o pedido leva só o B", async () => {
  const reply: Reply = (call) => {
    if (call.path === "/damages") return json(200, { items: DAMAGES, pagination: { limit: 200, offset: 0, total: 2 } });
    const found = DAMAGES.find((item) => call.path.startsWith(`/damages/${item.id}`));
    return found ? json(200, { data: found }) : json(200, { items: [], pagination: { limit: 200, offset: 0, total: 0 } });
  };
  await onScreen(h(DanosPage), ["damages:read", "damages:approve_discount"], reply, async (screen) => {
    const NAME = "Não cobrar do motorista";
    await screen.click(screen.row("6.500,00"));
    await screen.click(screen.button("Não cobrar"));
    await screen.type(screen.field("textarea", screen.dialog(NAME)!), "motivo do A");

    await screen.click(screen.row("4.300,00"));
    assert.equal(screen.dialog(NAME), undefined, "a janela do A não continua aberta no B");
    await screen.click(screen.button("Não cobrar"));
    const modal = screen.dialog(NAME)!;
    assert.match(text(modal), /Farol quebrado B/);
    assert.equal(propsOf(screen.field("textarea", modal)).value, "", "o motivo do A não aparece no B");
    await screen.type(screen.field("textarea", modal), "motivo do B");
    await screen.click(screen.button("Não cobrar", modal));

    const sent = calls.filter((call) => call.method === "POST");
    assert.deepEqual(sent.map((call) => [call.path, call.body?.decision, call.body?.reason]), [["/damages/dano-b/discount-decision", "waive", "motivo do B"]]);
  });
});

// =============================== Pessoas: finalidade ===============================

const party = (id: string, displayName: string) => ({
  id, kind: "PERSON", displayName, documentType: "CPF", document: "***", identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: ["CLIENT"],
  createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
});
const PARTIES = [party("pessoa-a", "Pessoa Alfa"), party("pessoa-b", "Pessoa Beta")];

test("[CA-09] finalidade em Pessoas: aberta e digitada no A, no B o campo vem vazio e o pedido leva só o B", async () => {
  const reply: Reply = (call) => {
    if (call.path === "/parties/registry") {
      return json(200, { data: { rows: PARTIES.map((item) => ({ party: item, processCount: 0, activeProcessCount: 0 })), total: 2, page: 1, pageSize: 25, summary: {}, byKind: {}, registrationsByMonth: [] } });
    }
    if (call.path === "/parties/registry/preferences") return json(200, { data: {} });
    const found = PARTIES.find((item) => call.path === `/parties/${item.id}/personal-data`);
    return found ? json(200, { data: found }) : undefined;
  };
  await onScreen(h(PessoasPage), ["parties:read", "parties:read_personal"], reply, async (screen) => {
    const NAME = "Ver dados completos";
    await screen.click(screen.row("Pessoa Alfa"));
    await screen.click(screen.button(NAME));
    await screen.type(screen.field("input", screen.dialog(NAME)!), "finalidade do A");

    await screen.click(screen.row("Pessoa Beta"));
    await screen.click(screen.button(NAME));
    const modal = screen.dialog(NAME)!;
    assert.match(text(modal), /Pessoa Beta/);
    assert.equal(propsOf(screen.field("input", modal)).value, "", "a finalidade do A não aparece no B");
    await screen.type(screen.field("input", modal), "finalidade do B");
    await screen.click(screen.button("Abrir dados", modal));

    const sent = calls.filter((call) => call.path.endsWith("/personal-data"));
    assert.deepEqual(sent.map((call) => [call.path, call.query.get("purpose")]), [["/parties/pessoa-b/personal-data", "finalidade do B"]]);
  });
});

// =============================== Remunerações: resumo por operador ===============================

const summaryOf = (call: Call) => {
  const to = call.query.get("to");
  const total = to === "2026-11-30" ? 111 : 222;
  // Sem período, nada: é o que deixa ver o "carregando" da leitura seguinte.
  return json(200, { data: to ? { items: [{ payee_id: "u-1", total, count: 1 }], total } : { items: [], total: 0 } });
};

test("[CA-09] resumo de remunerações: a resposta do filtro anterior chega por último e não substitui a do atual", async () => {
  const late = hold((call) => call.path === "/commissions/statements/summary" && call.query.get("to") === "2026-11-30");
  const current = hold((call) => call.path === "/commissions/statements/summary" && call.query.get("to") === "2026-12-31");
  const reply: Reply = async (call) => {
    if (call.path !== "/commissions/statements/summary") return undefined;
    await late.wait(call);
    await current.wait(call);
    return summaryOf(call);
  };
  await onScreen(h(RemuneracoesPage), ["commissions:read"], reply, async (screen) => {
    const until = () => screen.labelled("Fim do período")[0]!;
    await screen.click(screen.button("Voltar"));
    await screen.type(until(), "2026-11-30");
    await screen.type(until(), "2026-12-31");
    assert.deepEqual([late.held(), current.held()], [1, 1], "as duas leituras estão no ar");

    late.release();
    await settle();
    assert.doesNotMatch(screen.text(), /111,00/, "a resposta antiga não aparece");
    assert.ok(screen.loading(), "o carregando só termina com a resposta atual");

    current.release();
    await settle();
    assert.match(screen.text(), /222,00/);
    assert.ok(!screen.loading());
  });

  // A ordem inversa: a atual responde primeiro, a antiga chega por último.
  const last = hold((call) => call.query.get("to") === "2026-11-30");
  await onScreen(
    h(RemuneracoesPage),
    ["commissions:read"],
    async (call) => {
      if (call.path !== "/commissions/statements/summary") return undefined;
      await last.wait(call);
      return summaryOf(call);
    },
    async (screen) => {
      await screen.click(screen.button("Voltar"));
      await screen.type(screen.labelled("Fim do período")[0]!, "2026-11-30");
      await screen.type(screen.labelled("Fim do período")[0]!, "2026-12-31");
      assert.match(screen.text(), /222,00/);
      last.release();
      await settle();
      assert.match(screen.text(), /222,00/, "fica a do filtro atual");
      assert.doesNotMatch(screen.text(), /111,00/);
    },
  );
});

// =============================== NFS-e: o resultado fica à vista ===============================

test("[CA-09] nota fiscal: a janela não recomeça no meio do envio e o resultado continua à vista", async () => {
  const line = { id: "chg-1", kindLabel: "Remoção", description: null, serviceCatalogName: "Remoção", periodSeq: null, totalAmount: "120.00", settledAt: "2026-12-19T10:00:00.000Z" };
  const issued = { id: "doc-1", processId: "proc-1", chargeId: "chg-1", yardId: "yard-1", documentType: "NFSE", status: "PROCESSING", isStuck: false, totalAmount: "120.00", currency: "BRL", recipientRole: "OWNER", number: null, issuedAt: "2026-12-19T12:00:00.000Z" };
  const posting = hold((call) => call.method === "POST");
  let sent = false;
  const reply: Reply = async (call) => {
    if (call.path === "/fiscal/documents") {
      return json(200, { data: { items: sent ? [issued] : [], summary: { total: sent ? 1 : 0, byStatus: {}, stuck: 0, totalAmount: "0.00" }, pagination: { page: 1, pageSize: 100, totalItems: sent ? 1 : 0, totalPages: 1 } } });
    }
    if (call.path.endsWith("/nfse/eligibility")) return json(200, { data: { status: "ready", canManageSelectedYard: false } });
    if (call.method !== "POST") return undefined;
    await posting.wait(call);
    sent = true;
    return json(201, { data: issued });
  };
  const lines = [line];
  await onScreen(h(NfseProcessPanel, { processId: "proc-1", released: true, lines, appearance: "A" }), ["fiscal_documents:read", "screen:finance.fiscalDocuments", "fiscal_documents:issue", "screen:patios:processo:nfse"], reply, async (screen) => {
    const NAME = "Emitir nota fiscal de serviço";
    await screen.click(screen.row("Remoção"));
    await screen.click(screen.button("Emitir esta nota"));
    const form = () => elements(screen.dialog(NAME)!, (el) => el.localName === "div")[0]!;
    const before = form();
    const owner = elements(screen.dialog(NAME)!, (el) => el.localName === "input" && propsOf(el).value === "OWNER")[0]!;
    await act(async () => (propsOf(owner).onChange as (event: unknown) => void)({ target: owner, currentTarget: owner }));
    await settle();
    const issue = elements(screen.dialog(NAME)!, (el) => el.localName === "button" && /^Emitir/.test(text(el).trim())).at(-1)!;
    await screen.click(issue);
    assert.equal(posting.held(), 1, "o envio está no ar");
    assert.equal(form(), before, "a janela é a mesma durante o envio");

    posting.release();
    await settle(12);
    assert.equal(form(), before, "a janela é a mesma depois da resposta");
    assert.equal(elements(screen.dialog(NAME)!, (el) => el.hasAttribute("data-emissao-resultado")).length, 1, "o resultado está na janela");
    assert.equal(calls.filter((call) => call.method === "POST").length, 1);
  });
});
