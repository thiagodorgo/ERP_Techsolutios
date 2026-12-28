import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M04-05 (05b) — aceite da janela de quitação: o que faltava provar. O corpo enviado, as recusas e o reenvio (T-B-01,
// T-B-05 e T-B-06) já têm prova em `b-fecha-balcao-quitacao.test.tsx`; o adaptador e as aparências (T-B-02 e T-B-08), em
// `leg-quitacao-recebimento.test.tsx`. Aqui: a moldura e o foco, o valor que envelheceu e a chave de cada abertura.
// Monta a janela REAL no DOM mínimo; o `fetch` é o único dublê. Dados fictícios (repositório público).

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const tab = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: unknown) => void tab.set(key, String(value)),
  removeItem: (key: string) => void tab.delete(key),
};
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));

// O prazo de validade do valor é o único relógio de 5 minutos da janela: o teste o guarda e o dispara quando quer.
const FIVE_MINUTES = 5 * 60_000;
const realSetTimeout = globalThis.setTimeout;
const expiries = new Map<object, () => void>();
globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
  if (ms !== FIVE_MINUTES) return realSetTimeout(fn, ms, ...(rest as []));
  const handle = realSetTimeout(() => undefined, 0);
  expiries.set(handle, fn);
  return handle;
}) as typeof setTimeout;
const realClearTimeout = globalThis.clearTimeout;
globalThis.clearTimeout = ((handle: object) => {
  expiries.delete(handle);
  realClearTimeout(handle as never);
}) as typeof clearTimeout;
const realNow = Date.now;
after(() => {
  console.error = originalConsoleError;
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  Date.now = realNow;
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
const { QuitacaoModal } = await import("../src/modules/patios/release/components/QuitacaoModal");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => realSetTimeout(resolve, 0))));
};

const PID = "550e8400-e29b-41d4-a716-446655440000";
const PROCESS = { id: PID, vehiclePlate: "TST0A00", vehicleBrand: "Marca", vehicleModel: "Modelo", yardId: "yard-1" };
const PERMISSIONS = ["impound:read", "charging:read", "charging:settle", "screen:impound_settlement"];
const PREVIEW = {
  kind: "payment", amount: "300.00", currency: "BRL", chargeCount: 3, reversedDailyCount: 0, account: { id: "acc-1", name: "Conta do pátio" },
  accountProblem: null, today: "2026-12-22", earliestPaidOn: "2026-12-20", cashSessionOpen: null,
};
const SETTLED = {
  data: {
    settledTotal: "300.00", settledCount: 3, estornoCount: 0, chargeIds: ["c-1"], replayed: false,
    settlement: { id: "s-1", titleId: "t-1", entryId: "e-1", accountId: "acc-1", paymentMethod: "pix", amount: "300.00", currency: "BRL", paidAt: "2026-12-22T13:05:00.000Z" },
  },
};

type Reply = { readonly status: number; readonly body: unknown } | "offline" | Promise<Reply>;
const ok = (body: unknown): Reply => ({ status: 200, body });
const preview = (over: Record<string, unknown> = {}): Reply => ok({ data: { ...PREVIEW, ...over } });
const refusal = (status: number, reason: string): Reply => ({ status, body: { error: { code: "CHARGE_CONFLICT", reason } } });
let previews: Reply[] = [];
let settles: Reply[] = [];
let sent: Record<string, unknown>[] = [];
let reads = 0;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
  let queue: Reply[] = [];
  if (path.endsWith("/charges/settlement-preview")) {
    reads++;
    queue = previews;
  } else if (path.endsWith("/charges/settle")) {
    sent.push(JSON.parse(String(init?.body)));
    queue = settles;
  }
  const reply = await (queue.length > 1 ? queue.shift() : queue[0]);
  if (!reply) throw new Error(`sem resposta prevista: ${path}`);
  if (reply === "offline") throw new TypeError("Failed to fetch");
  const { status, body } = reply as { status: number; body: unknown };
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

/** Uma página com o botão que abre a janela, como no cartão Quitação. */
function Page() {
  const [open, setOpen] = React.useState(false);
  return h(React.Fragment, null,
    h("button", { type: "button", "data-abre": "", onClick: () => setOpen(true) }, "Registrar quitação"),
    open ? h(QuitacaoModal, { process: PROCESS as never, context: {}, canViewReceipt: false, canSeeOnlinePayment: false, onChanged: () => undefined, onClose: () => setOpen(false) }) : null);
}

async function mount(options: { previews: Reply[]; settles?: Reply[] }) {
  previews = options.previews;
  settles = options.settles ?? [];
  sent = [];
  reads = 0;
  tab.clear();
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...PERMISSIONS] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions: PERMISSIONS, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Page)))))));
  await openWindow(container);
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
      dom.doc.activeElement = dom.doc.body;
    },
  };
}

const opener = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("data-abre") !== null)[0]!;
const dialog = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];
const said = (root: MiniDomNode) => text(dialog(root)!).replace(/\u00a0/g, " ");
const button = (root: MiniDomNode, label: RegExp) => elements(dialog(root)!, (el) => el.localName === "button" && label.test(el.getAttribute("aria-label") ?? text(el)))[0];
const field = (root: MiniDomNode, name: string) => elements(dialog(root)!, (el) => ["input", "textarea"].includes(el.localName) && propsOf(el).name === name);
const form = (root: MiniDomNode) => elements(dialog(root)!, (el) => el.localName === "form")[0];
const focused = () => dom.doc.activeElement;

async function openWindow(root: MiniDomNode) {
  opener(root).focus();
  await press(opener(root));
}
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "o botão existe");
  await act(async () => el.click());
  await idle();
}
async function key(name: string, shiftKey = false) {
  let stopped = false;
  await act(async () => void (dom.win.dispatchEvent as (event: unknown) => void)({ type: "keydown", key: name, shiftKey, preventDefault: () => (stopped = true) }));
  await idle();
  return stopped;
}
async function submit(root: MiniDomNode, times = 1) {
  const send = propsOf(form(root)!).onSubmit as (event: unknown) => void;
  await act(async () => {
    for (let i = 0; i < times; i++) send({ preventDefault() {} });
  });
  await idle();
}
async function choosePix(root: MiniDomNode) {
  await act(async () => (propsOf(field(root, "meio")[0]!).onChange as () => void)());
}
async function expire() {
  assert.equal(expiries.size, 1, "há um prazo de validade correndo, e só um");
  await act(async () => [...expiries.values()].forEach((fn) => fn()));
  await idle();
}

const CSS = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const start = CSS.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, `a regra ${selector} existe`);
  return CSS.slice(start, CSS.indexOf("}", start));
};

test("T-B-04: pop-up paisagem mostra valor somente leitura, conta, meio, data e ações acessíveis", async (t) => {
  await t.test("três colunas na janela grande, valor fora de campo, tudo com rótulo e rodapé preso ao pé", async () => {
    const view = await mount({ previews: [preview()] });
    const window_ = dialog(view.container)!;
    assert.ok(hasClass(window_, "ui-modal--lg"), "a janela grande da biblioteca");
    assert.equal(window_.getAttribute("aria-modal"), "true");
    const columns = elements(window_, (el) => hasClass(el, "quitacao__colunas"))[0]!;
    assert.equal(columns.childNodes.length, 3);
    assert.match(said(view.container), /Total a receberR\$ 300,00/);
    assert.match(said(view.container), /Conta do pátioConta do pátio/);
    const fields = elements(window_, (el) => ["input", "textarea", "select"].includes(el.localName));
    assert.deepEqual([...new Set(fields.map((el) => propsOf(el).name))], ["meio", "data", "observacao"], "nem valor nem conta se digitam");
    for (const el of fields) assert.ok(el.closest("label") && text(el.closest("label")!).trim() !== "", `${String(propsOf(el).name)} tem rótulo`);
    const footer = form(view.container)!.lastChild as MiniDomElement;
    assert.ok(hasClass(footer, "quitacao__rodape"));
    assert.deepEqual(elements(footer, (el) => el.localName === "button").map(text), ["Cancelar", "Registrar R$\u00a0300,00"]);
    await view.unmount();

    assert.match(rule(".quitacao__rodape"), /position: sticky; bottom: 0;/, "o rodapé não rola");
    assert.match(rule(".ui-modal--lg > .ui-modal__body"), /overflow-y: auto;/, "quem rola é o miolo");
    assert.match(rule(".quitacao__colunas"), /grid-template-columns: minmax\(0, 4fr\) minmax\(0, 6fr\) minmax\(0, 4fr\)/);
  });

  await t.test("o foco entra na janela, dá a volta nas duas pontas e volta para quem abriu", async () => {
    const view = await mount({ previews: [preview()] });
    const root = view.container;
    const first = button(root, /^Fechar$/)!;
    const last = button(root, /^Registrar R\$/)!;
    assert.equal(focused(), field(root, "meio")[0], "entra na primeira escolha");

    first.focus();
    assert.equal(await key("Tab", true), true, "Shift+Tab no X não sai da janela");
    assert.equal(focused(), last);
    assert.equal(await key("Tab"), true, "Tab no último botão não sai da janela");
    assert.equal(focused(), first);
    assert.equal(await key("Tab"), false, "no meio do caminho, quem anda é o navegador");

    opener(root).focus();
    assert.equal(await key("Tab"), true, "foco que escapou volta");
    assert.ok(dialog(root)!.contains(focused()));

    await key("Escape");
    assert.equal(dialog(root), undefined);
    assert.equal(focused(), opener(root), "volta para o botão que abriu");
    await view.unmount();
  });

  await t.test("enviando, com os campos travados, o foco continua na janela", async () => {
    let answer: (reply: Reply) => void = () => undefined;
    const view = await mount({ previews: [preview()], settles: [new Promise<Reply>((resolve) => (answer = resolve))] });
    await choosePix(view.container);
    await submit(view.container);
    assert.match(said(view.container), /Registrando…/);
    assert.equal(focused(), dialog(view.container)!.querySelector("[data-quitacao]"));
    answer(ok(SETTLED));
    await idle();
    assert.match(said(view.container), /Quitação registrada/);
    assert.equal(text(focused()), "Fechar");
    await view.unmount();
  });
});

test("T-B-05: contas loading, empty, error, stale e sem acesso não permitem confirmar", async (t) => {
  const cannotConfirm = (root: MiniDomNode, state: string) => {
    assert.equal(form(root), undefined, `${state}: não há formulário para enviar`);
    assert.equal(button(root, /^Registrar/), undefined, `${state}: não há botão de registrar`);
  };

  await t.test("carregando, vazio, erro e sem acesso", async () => {
    const cases: readonly (readonly [string, Reply, RegExp])[] = [
      ["carregando", new Promise<Reply>(() => undefined), /Registrar quitação/],
      ["vazio", preview({ kind: "nothing_due", amount: "0.00", chargeCount: 0 }), /Nada em aberto/],
      ["erro", "offline", /Não foi possível carregar o valor a receber/],
      ["sem acesso", refusal(403, "permission_required"), /Valor não disponível para o seu perfil/],
    ];
    for (const [state, reply, phrase] of cases) {
      const view = await mount({ previews: [reply] });
      assert.match(said(view.container), phrase, state);
      cannotConfirm(view.container, state);
      assert.ok(dialog(view.container)!.contains(focused()), `${state}: o foco está na janela`);
      await view.unmount();
    }
  });

  await t.test("valor lido há 5 minutos: avisa, não envia, e só volta a registrar depois de atualizar", async () => {
    const view = await mount({ previews: [preview()], settles: [ok(SETTLED)] });
    const root = view.container;
    await choosePix(root);
    assert.doesNotMatch(said(root), /desatualizado/i);
    await expire();
    assert.match(said(root), /Valor desatualizado/);
    assert.equal(button(root, /^Registrar/), undefined);
    await submit(root, 2);
    assert.equal(sent.length, 0, "o botão que sobrou só relê");
    assert.equal(reads, 2, "dois cliques, uma leitura");
    assert.match(said(root), /Valor atualizado.*continua em R\$ 300,00/);
    assert.equal(propsOf(field(root, "meio")[0]!).checked, true, "o que já estava preenchido fica");
    await submit(root);
    assert.equal(sent.length, 1);
    assert.match(said(root), /Quitação registrada/);
    await view.unmount();
  });

  await t.test("o valor mudou nesse tempo: mostra os dois e envia o novo", async () => {
    const view = await mount({ previews: [preview(), preview({ amount: "350.00", chargeCount: 4 })], settles: [ok(SETTLED)] });
    await choosePix(view.container);
    await expire();
    await submit(view.container);
    assert.match(said(view.container), /O valor mudou de R\$ 300,00 para R\$ 350,00/);
    await submit(view.container);
    assert.equal(sent[0]!.amount, "350.00");
    await view.unmount();
  });

  await t.test("não deu para atualizar: segue sem confirmar", async () => {
    const view = await mount({ previews: [preview(), "offline", preview()] });
    await expire();
    await submit(view.container);
    cannotConfirm(view.container, "falha ao atualizar");
    await press(button(view.container, /^Tentar de novo$/));
    assert.ok(button(view.container, /^Registrar R\$/));
    await view.unmount();
  });

  await t.test("computador que dormiu com a janela aberta: o relógio decide, mesmo sem o prazo ter disparado", async () => {
    const view = await mount({ previews: [preview()] });
    await choosePix(view.container);
    const opened = realNow();
    Date.now = () => opened + FIVE_MINUTES + 1_000;
    await submit(view.container);
    Date.now = realNow;
    assert.equal(sent.length, 0);
    assert.match(said(view.container), /Valor desatualizado/);
    await view.unmount();
  });
});

test("T-B-06: mesma abertura reutiliza client_action_id no erro/reenvio e nova abertura gera outra chave", async () => {
  const view = await mount({ previews: [preview()], settles: ["offline", refusal(422, "period_closed"), ok(SETTLED)] });
  const root = view.container;
  await choosePix(root);
  await submit(root, 2);
  assert.equal(sent.length, 1, "clique duplo, um envio");
  await expire();
  await press(button(root, /^Enviar de novo$/));
  assert.deepEqual(sent[1], sent[0], "o reenvio repete o mesmo pedido, ainda que o valor na tela já tenha 5 minutos");
  await view.unmount();

  const again = await mount({ previews: [preview()], settles: [refusal(422, "account_inactive")] });
  const keys: unknown[] = [];
  for (let i = 0; i < 2; i++) {
    await choosePix(again.container);
    await submit(again.container);
    keys.push(sent.at(-1)!.client_action_id);
    await key("Escape");
    if (i === 0) await openWindow(again.container);
  }
  assert.match(String(keys[0]), /^[0-9a-f-]{36}$/);
  assert.notEqual(keys[0], keys[1], "nova abertura, outra chave");
  await again.unmount();
});
