import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// F19 (marco B) — o aviso antes de emitir, no painel REAL da ficha e no gatilho REAL da liberação. O "servidor" do teste
// guarda, por cobrança, se há serviço fiscal no pátio e, por chave de tentativa, a nota que ela criou. O que se prova pela
// porta da interface: cobrança pendente nunca gera POST, a pronta segue; a tentativa repetida recupera a nota da MESMA
// chave; a resposta atrasada do pátio anterior não vale; o atalho exige a chave fiscal E a resposta do servidor.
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
const { NfseProcessPanel, NfseReleaseTrigger } = await import("../src/modules/finance/fiscal-documents/components/NfseProcessPanel");
const { FISCAL_DOCUMENT_STATUSES } = await import("../src/modules/finance/fiscal-documents/fiscal-documents.types");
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
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-fiscal";
const READ = ["fiscal_documents:read", "screen:finance.fiscalDocuments"];
const ISSUE = [...READ, "fiscal_documents:issue", "screen:patios:processo:nfse"];
const WARNING = /Escolha o serviço fiscal desta cobrança antes de emitir\./;
const APPEARANCES = ["A", "B", "C"] as const;
type Appearance = (typeof APPEARANCES)[number];

// ---------------------------------------------------------------------------------------------------------------------
// O servidor do teste.

type Doc = { id: string; chargeId: string; status: (typeof FISCAL_DOCUMENT_STATUSES)[number] };
type Call = { readonly method: string; readonly path: string; readonly params: URLSearchParams; readonly body: Record<string, unknown> | null };
const calls: Call[] = [];
let docs: Doc[] = [];
let pending = new Set<string>();
let manages = false;
let byKey = new Map<string, Doc>();
let override: ((call: Call) => Response | Promise<Response> | null) | undefined;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string, data?: unknown) => json(status, { error: { code: "FISCAL", reason, message: "x" }, ...(data ? { data } : {}) });
const pendingAnswer = () => refusal(422, "fiscal_charge_service_required", { status: "pending", canManageSelectedYard: manages });
const readyAnswer = () => json(200, { data: { status: "ready", canManageSelectedYard: manages } });
const reservedAnswer = (doc: Doc) => json(200, { data: { status: "reserved", canManageSelectedYard: manages, document: { id: doc.id, status: doc.status } } });

function reset(options: { docs?: Doc[]; pending?: string[]; manages?: boolean } = {}) {
  docs = options.docs ?? [];
  pending = new Set(options.pending ?? []);
  manages = options.manages ?? false;
  byKey = new Map();
  override = undefined;
  calls.length = 0;
}

function create(chargeId: string, key: string): Doc {
  const doc: Doc = { id: `nota-${byKey.size + 1}`, chargeId, status: "PROCESSING" };
  docs = [doc, ...docs];
  byKey.set(key, doc);
  return doc;
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
  const call: Call = { method: init?.method ?? "GET", path: url.pathname, params: url.searchParams, body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null };
  calls.push(call);
  const custom = await override?.(call);
  if (custom) return custom;
  if (call.path === "/fiscal/documents") {
    return json(200, {
      data: {
        items: docs.map((d) => ({ ...d, processId: "proc-1", yardId: "yard-1", documentType: "NFSE", isStuck: false, totalAmount: "100.00", currency: "BRL", recipientRole: "OWNER", number: d.status === "CONFIRMED" ? "2026/77" : null, issuedAt: "2026-12-19T12:00:00.000Z" })),
        summary: { total: docs.length, byStatus: Object.fromEntries(FISCAL_DOCUMENT_STATUSES.map((s) => [s, docs.filter((d) => d.status === s).length])), stuck: 0, totalAmount: `${docs.length * 100}.00` },
        pagination: { page: 1, pageSize: 100, totalItems: docs.length, totalPages: 1 },
      },
    });
  }
  // O fechamento do processo: o servidor marca como "a emitir na liberação" a cobrança quitada que ainda não tem nota.
  if (call.path === "/impound-processes/proc-1/nfse" && call.method === "GET") {
    const lines = LINES.map(({ id }) => {
      const issued = docs.some((d) => d.chargeId === id && d.status !== "CANCELLED");
      return { chargeId: id, situation: issued ? "issued" : "to_issue", releasePending: !issued };
    });
    return json(200, { data: { lines, recipients: [{ role: "OWNER", present: true }], withNoteTotal: "0.00", settledTotal: "200.00", reconciled: true } });
  }
  const route = /^\/impound-processes\/proc-1\/charges\/([^/]+)\/nfse(\/eligibility)?$/.exec(call.path);
  if (route && route[2] && call.method === "GET") {
    const known = byKey.get(call.params.get("clientActionId") ?? "");
    return known ? reservedAnswer(known) : pending.has(route[1]!) ? pendingAnswer() : readyAnswer();
  }
  if (route && !route[2] && call.method === "POST") {
    const key = String(call.body?.client_action_id);
    const doc = byKey.get(key) ?? (pending.has(route[1]!) ? null : create(route[1]!, key));
    return doc ? json(202, { data: { id: doc.id, status: doc.status, totalAmount: "100.00", currency: "BRL", recipientRole: "OWNER" } }) : refusal(422, "fiscal_charge_service_required");
  }
  return refusal(404, "not_found");
}) as typeof fetch;

const isPreview = (call: Call) => call.path.endsWith("/nfse/eligibility");
const attempts = () => calls.filter((c) => isPreview(c) && c.params.has("clientActionId"));
const posts = () => calls.filter((c) => c.method === "POST");
const chargeOf = (call: Call) => /charges\/([^/]+)\//.exec(`${call.path}/`)![1]!;

// ---------------------------------------------------------------------------------------------------------------------
// A tela.

const line = (id: string, service: string) => ({ id, kindLabel: "Remoção", description: null, serviceCatalogName: service, periodSeq: null, totalAmount: "100.00", settledAt: "2026-12-19T10:00:00.000Z" });
const LINES = [line("chg-ok", "Remoção pronta"), line("chg-falta", "Lavagem sem serviço")];

async function mount(child: React.ReactElement, permissions: readonly string[] = ISSUE) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions, enabledModules: ["dashboard", "finance", "patios"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const render = (node: React.ReactElement) => act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
  await render(child);
  await settle();
  return {
    container,
    render,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
const panel = (appearance: Appearance, yardId = "yard-1", lines = LINES) => h(NfseProcessPanel, { processId: "proc-1", yardId, released: true, lines, appearance });

const buttons = (root: MiniDomNode, pattern: RegExp) => elements(root, (el) => el.localName === "button" && pattern.test(text(el).trim()));
const one = (root: MiniDomNode, pattern: RegExp) => {
  const found = buttons(root, pattern);
  assert.equal(found.length, 1, `esperava 1 botão ${pattern}, achei ${found.length}`);
  return found[0]!;
};
const shortcuts = (root: MiniDomNode) => elements(root, (el) => el.localName === "a" && /Configurar serviço fiscal/.test(text(el)));
const dialogOf = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];
const row = (root: MiniDomNode, id: string) => elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const resultOf = (root: MiniDomNode) => elements(root, (el) => el.hasAttribute("data-emissao-resultado")).map((el) => text(el)).join(" | ");
async function press(el: MiniDomElement | undefined, wait = true) {
  assert.ok(el, "elemento a acionar não encontrado");
  assert.notEqual(propsOf(el).disabled, true, `"${text(el)}" está desabilitado`);
  await act(async () => void (propsOf(el).onClick as (ev: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  if (wait) await settle();
}
async function pickRole(root: MiniDomNode) {
  const radio = elements(root, (el) => el.localName === "input" && propsOf(el).type === "radio" && propsOf(el).value === "OWNER")[0]!;
  await act(async () => void (propsOf(radio).onChange as (ev: unknown) => void)({ currentTarget: { checked: true }, target: { checked: true } }));
}

/** Abre a janela de emissão da linha na aparência A. */
async function openRow(container: MiniDomNode, id: string, action = /^Emitir esta nota$/) {
  if (!row(container, id)?.getAttribute("aria-expanded")?.includes("true")) await press(row(container, id));
  await press(one(container, action));
  await pickRole(dialogOf(container)!);
  return dialogOf(container)!;
}

// ---------------------------------------------------------------------------------------------------------------------

test("T-4B1 lote misto: só a cobrança pronta gera pedido; a pendente fica com o aviso (passos e formulário da ficha)", async () => {
  for (const appearance of ["B", "C"] as const) {
    reset({ pending: ["chg-falta"] });
    const { container, unmount } = await mount(panel(appearance));
    try {
      assert.match(text(row(container, "chg-falta")!), /Falta serviço fiscal/, `${appearance}: a linha já avisa`);
      assert.doesNotMatch(text(row(container, "chg-ok")!), /Falta serviço fiscal/);
      assert.equal(posts().length, 0);
      if (appearance === "B") {
        await press(one(container, /^Emitir notas$/));
        await pickRole(container);
        await press(one(container, /^Continuar$/));
        assert.match(text(dialogOf(container)!), WARNING, "B: o passo dos serviços avisa antes de enviar");
        await press(one(container, /^Continuar$/));
        assert.match(text(dialogOf(container)!), /1 cobrança fica de fora: falta escolher o serviço fiscal \(Lavagem sem serviço\)/);
      } else {
        await pickRole(container);
        assert.match(text(container), WARNING, "C: o formulário da ficha avisa antes de enviar");
      }
      await press(one(container, /^Emitir nota$/));
      assert.deepEqual(posts().map(chargeOf), ["chg-ok"], `${appearance}: nenhum pedido da pendente`);
      assert.match(resultOf(container), /Remoção pronta: pedido aceito/);
      assert.match(resultOf(container), new RegExp(`Lavagem sem serviço: ${WARNING.source}`));
      for (const post of posts()) {
        const before = calls.slice(0, calls.indexOf(post));
        assert.ok(before.some((c) => isPreview(c) && chargeOf(c) === chargeOf(post) && c.params.get("clientActionId") === post.body?.client_action_id), "a prévia desta tentativa veio antes do pedido");
      }
    } finally {
      await unmount();
    }
  }
});

test("T-4B2 janela de uma cobrança pendente: aviso e nenhum pedido; depois de configurar, 'Verificar de novo' libera", async () => {
  reset({ pending: ["chg-falta"] });
  const { container, unmount } = await mount(panel("A"));
  try {
    const dialog = await openRow(container, "chg-falta");
    assert.match(text(dialog), WARNING);
    assert.equal(propsOf(one(dialog, /^Emitir nota$/)).disabled, true);
    assert.equal(posts().length, 0);
    pending.clear();
    await press(one(dialog, /^Verificar de novo$/));
    assert.doesNotMatch(text(dialog), WARNING);
    await press(one(dialog, /^Emitir nota$/));
    assert.deepEqual(posts().map(chargeOf), ["chg-falta"]);
  } finally {
    await unmount();
  }
});

test("T-4B3 a configuração mudou: pendente na hora de enviar = zero pedido; recusada no próprio pedido = o mesmo aviso", async () => {
  for (const reason of [null, "fiscal_charge_service_required", "fiscal_classification_missing", "cte_document_not_supported"]) {
    const moment = reason ?? "antes do pedido";
    reset({ manages: true });
    const { container, unmount } = await mount(panel("A"), [...ISSUE, "fiscal_config:manage"]);
    try {
      const dialog = await openRow(container, "chg-ok");
      assert.doesNotMatch(text(dialog), WARNING, "a prévia da lista ainda dizia pronta");
      if (reason === null) pending.add("chg-ok");
      else
        override = (call) => {
          if (call.method !== "POST") return null;
          pending.add("chg-ok");
          return refusal(422, reason);
        };
      await press(one(dialog, /^Emitir nota$/));
      assert.equal(posts().length, reason === null ? 0 : 1, moment);
      assert.equal(docs.length, 0, "nenhuma nota criada");
      assert.match(resultOf(container), WARNING, moment);
      assert.equal(shortcuts(dialogOf(container)!).length > 0, true, `${moment}: o atalho que o servidor autorizou`);
    } finally {
      await unmount();
    }
  }
});

test("T-4B4 o atalho exige a chave fiscal E o servidor dizer que a pessoa configura este pátio", async () => {
  for (const [key, server] of [[true, true], [true, false], [false, true], [false, false]] as const) {
    reset({ pending: ["chg-falta"], manages: server });
    const permissions = key ? [...ISSUE, "fiscal_config:manage"] : ISSUE;
    const label = `chave=${key} servidor=${server}`;
    const { container, unmount } = await mount(h("div", null, h(NfseReleaseTrigger, { processId: "proc-1", yardId: "yard-1", lines: LINES }), panel("A")), permissions);
    try {
      await press(row(container, "chg-falta"));
      const found = shortcuts(container);
      assert.equal(found.length, key && server ? 2 : 0, `${label}: atalho na linha e no gatilho`);
      for (const link of found) assert.equal(link.getAttribute("href"), "/administrator/settings/finance/fiscal?patio=yard-1");
      if (!(key && server)) assert.match(text(container), /Peça ao responsável fiscal para escolher\./, label);
      assert.match(text(container), WARNING, `${label}: o aviso fica para quem emite`);
    } finally {
      await unmount();
    }
  }
});

test("T-4B5 repetir recupera a nota da MESMA chave, sem pedido novo, até se o serviço fiscal foi retirado depois", async () => {
  reset();
  const { container, unmount } = await mount(panel("A"));
  try {
    const dialog = await openRow(container, "chg-ok");
    // O servidor grava, a resposta se perde e a releitura ainda não mostra a nota.
    let hidden: Doc[] = [];
    override = (call) => {
      if (call.method !== "POST") return null;
      create(chargeOf(call), String(call.body?.client_action_id));
      hidden = docs;
      docs = [];
      return refusal(504, "timeout");
    };
    await press(one(dialog, /^Emitir nota$/));
    assert.equal(posts().length, 1);
    override = undefined;
    pending.add("chg-ok");
    docs = hidden;
    const before = calls.length;
    await press(one(dialogOf(container)!, /^Tentar de novo$/));
    assert.equal(posts().length, 1, "nenhum pedido novo");
    const again = calls.slice(before).filter((c) => isPreview(c) && c.params.has("clientActionId"));
    assert.deepEqual(again.map((c) => c.params.get("clientActionId")), [posts()[0]!.body?.client_action_id], "a mesma chave");
    assert.match(resultOf(container), /pedido aceito/);
    assert.doesNotMatch(resultOf(container), WARNING);
  } finally {
    await unmount();
  }
});

test("T-4B6 pedido antigo sem intenção gravada: recupera pela consulta com a mesma chave; sem achar, não manda outro", async () => {
  for (const found of [true, false]) {
    reset();
    const { container, unmount } = await mount(panel("A"));
    try {
      const dialog = await openRow(container, "chg-ok");
      let known: Doc | null = null;
      override = (call) => {
        if (call.method === "POST") {
          if (found) known = create(chargeOf(call), String(call.body?.client_action_id));
          return refusal(409, "legacy_issue_intent_unknown");
        }
        return isPreview(call) && call.params.has("clientActionId") && known ? reservedAnswer(known) : null;
      };
      await press(one(dialog, /^Emitir nota$/));
      assert.equal(posts().length, 1);
      assert.equal(new Set([...attempts().map((c) => c.params.get("clientActionId")), posts()[0]!.body?.client_action_id]).size, 1, "uma chave só");
      if (found) assert.match(resultOf(container), /pedido aceito/);
      else {
        assert.match(resultOf(container), /Um pedido anterior deste serviço ainda não foi confirmado, por isso nenhum pedido novo saiu/);
        assert.doesNotMatch(resultOf(container), /legacy|intent/i);
        await press(one(dialogOf(container)!, /^Tentar de novo$/));
        assert.equal(new Set(attempts().map((c) => c.params.get("clientActionId"))).size, 1, "a nova tentativa não troca a chave");
      }
    } finally {
      await unmount();
    }
  }
});

test("T-4B7 trocar o pátio descarta a prévia atrasada do anterior, e o envio em conferência não sai", async () => {
  reset({ pending: ["chg-ok", "chg-falta"] });
  const late: Array<() => void> = [];
  override = (call) => (isPreview(call) ? new Promise<Response>((resolve) => late.push(() => resolve(pendingAnswer()))) : null);
  let mounted = await mount(panel("A", "yard-1"));
  try {
    assert.ok(late.length > 0, "a prévia do pátio anterior está no ar");
    override = undefined;
    pending.clear();
    await mounted.render(panel("A", "yard-2"));
    await settle();
    late.forEach((release) => release());
    await settle();
    assert.doesNotMatch(text(mounted.container), /Falta serviço fiscal/, "a resposta velha não vira aviso no pátio novo");
  } finally {
    await mounted.unmount();
  }

  reset();
  mounted = await mount(panel("A", "yard-1"));
  try {
    const dialog = await openRow(mounted.container, "chg-ok");
    let release: (() => void) | null = null;
    override = (call) => (isPreview(call) && call.params.has("clientActionId") ? new Promise<Response>((resolve) => (release = () => resolve(readyAnswer()))) : null);
    await press(one(dialog, /^Emitir nota$/), false);
    await settle();
    await mounted.render(panel("A", "yard-2"));
    release!();
    await settle();
    assert.equal(posts().length, 0, "a conferência era do outro pátio");
    assert.match(resultOf(mounted.container), /O pátio deste processo mudou durante a conferência, e nenhum pedido saiu/);
  } finally {
    await mounted.unmount();
  }
});

test("T-4B8 a prévia não respondeu: nada sai; tentar de novo usa a mesma chave", async () => {
  reset();
  const { container, unmount } = await mount(panel("A"));
  try {
    const dialog = await openRow(container, "chg-ok");
    override = (call) => (isPreview(call) ? Promise.reject(new TypeError("rede")) : null);
    await press(one(dialog, /^Emitir nota$/));
    assert.equal(posts().length, 0);
    assert.match(resultOf(container), /Não deu para conferir este serviço antes de emitir\. Nenhum pedido novo saiu/);
    override = undefined;
    await press(one(dialogOf(container)!, /^Tentar de novo$/));
    assert.equal(posts().length, 1);
    assert.equal(posts()[0]!.body?.client_action_id, attempts()[0]!.params.get("clientActionId"));
  } finally {
    await unmount();
  }
});

test("T-4B9 emitir de novo a cancelada passa pela prévia de reemissão, nas 3 aparências", async () => {
  for (const appearance of APPEARANCES) {
    for (const missing of [true, false]) {
      reset({ docs: [{ id: "nota-canc", chargeId: "chg-ok", status: "CANCELLED" }], pending: missing ? ["chg-ok"] : [] });
      const { container, unmount } = await mount(panel(appearance, "yard-1", [LINES[0]!]));
      try {
        const dialog = await openRow(container, "chg-ok", /^Emitir de novo$/);
        const previews = calls.filter((c) => isPreview(c) && chargeOf(c) === "chg-ok");
        assert.ok(previews.length > 0 && previews.every((c) => c.params.get("reissue") === "true"), `${appearance}: a prévia diz que é reemissão`);
        if (missing) {
          assert.match(text(dialog), WARNING, appearance);
          assert.equal(propsOf(one(dialog, /^Emitir nota$/)).disabled, true);
          assert.equal(posts().length, 0);
        } else {
          await press(one(dialog, /^Emitir nota$/));
          assert.equal(posts().length, 1, appearance);
          assert.equal(posts()[0]!.body?.reissue, true);
        }
      } finally {
        await unmount();
      }
    }
  }
});

test("T-4B10 o gatilho da liberação conta as cobranças sem serviço fiscal, sem emitir nada", async () => {
  reset({ pending: ["chg-falta"] });
  const { container, unmount } = await mount(h(NfseReleaseTrigger, { processId: "proc-1", yardId: "yard-1", lines: LINES }));
  try {
    assert.match(text(container), /2 notas de serviço a emitir · 1 sem serviço fiscal definido/);
    assert.equal(posts().length, 0);
  } finally {
    await unmount();
  }
});

test("T-4B11 quem só lê continua vendo as notas antigas, sem prévia, sem aviso e sem botão de emitir", async () => {
  reset({ docs: [{ id: "nota-velha", chargeId: "chg-ok", status: "CONFIRMED" }], pending: ["chg-ok", "chg-falta"] });
  const { container, unmount } = await mount(panel("A"), READ);
  try {
    assert.match(text(row(container, "chg-ok")!), /nº 2026\/77/);
    await press(row(container, "chg-ok"));
    assert.equal(calls.filter(isPreview).length, 0);
    assert.doesNotMatch(text(container), /Falta serviço fiscal/);
    assert.equal(buttons(container, /^Emitir/).length, 0);
  } finally {
    await unmount();
  }
});
