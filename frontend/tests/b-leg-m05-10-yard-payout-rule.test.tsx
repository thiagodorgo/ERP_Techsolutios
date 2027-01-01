import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { beforeEach } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M05-10 (F3) — "Repasse do pátio" na ficha do pátio. O `fetch` é o único dublê: cada chamada fica
// registrada com método, caminho e corpo, e as respostas têm a forma de `payout.dto.ts`.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { PayoutRulePanel } = await import("../src/modules/patios/yards/components/PayoutRulePanel");
const service = await import("../src/modules/patios/yards/payout-rules.service");
const { payoutRuleAccess } = await import("../src/modules/patios/yards/usePayoutRules");

type Call = { readonly method: string; readonly path: string; readonly body: unknown };
type Reply = { readonly status?: number; readonly data?: unknown; readonly reason?: string } | "sem-rede";

const act = React.act;
const YARD = "11111111-1111-4111-8111-111111111111";
const R1 = "22222222-2222-4222-8222-222222222222";
const R2 = "33333333-3333-4333-8333-333333333333";
const RULE = "44444444-4444-4444-8444-444444444444";
// A regra em vigor nasce com identificador próprio: nunca é a linha do rascunho.
const DRAFT = "66666666-6666-4666-8666-666666666666";
const OTHER = "77777777-7777-4777-8777-777777777777";
const BASE = `/api/v1/payouts/yards/${YARD}`;
const CONTEXT = { token: "t", tenantId: "org" };
const TECHNICAL = /tenant|payout|[a-z]+_[a-z]+|http|undefined|null|NaN/i;

const confirmed = { id: R1, yardId: YARD, displayName: "Recebedor Um", status: "ACTIVE", accountConfirmed: true, effectiveFrom: "2026-12-01T03:00:00.000Z" };
const pending = { id: R2, yardId: YARD, displayName: "Recebedor Dois", status: "PENDING_ACCOUNT", accountConfirmed: false, effectiveFrom: "2026-12-10T03:00:00.000Z" };
const activeRule = { id: RULE, yardId: YARD, scope: "YARD", recipientId: R1, percentage: "12.500000", status: "ACTIVE", version: 3, effectiveFrom: "2026-12-01T03:00:00.000Z" };
const draftRule = { ...activeRule, id: DRAFT, status: "DRAFT", version: 0 };

let calls: Call[] = [];
let recipients: unknown[] = [];
let rule: unknown = null;
let legacy: unknown[] = [];
let write: (call: Call) => Reply = () => ({ status: 599 });
let read: ((call: Call) => Reply | undefined) | null = null;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: init?.method ?? "GET", path: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined };
  calls.push(call);
  const answer: Reply = call.method !== "GET" ? write(call)
    : read?.(call) ?? (call.path === `${BASE}/recipients` ? { data: { items: recipients } } : call.path === `${BASE}/rules?scope=YARD` ? { data: rule } : call.path === `${BASE}/rules?missingVigency=true` ? { data: { items: legacy } } : { status: 599 });
  if (answer === "sem-rede") throw new TypeError("sem rede");
  const status = answer.status ?? 200;
  return new Response(JSON.stringify(status >= 400 ? { error: { code: "ERRO", reason: answer.reason, message: "falha" } } : answer.data), { status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

beforeEach(() => {
  calls = [];
  recipients = [confirmed, pending];
  rule = null;
  legacy = [];
  read = null;
  write = () => ({ status: 599 });
});

const writes = () => calls.filter((call) => call.method !== "GET").map((call) => [call.method, call.path.replace(BASE, ""), call.body]);
const settle = async () => {
  for (let step = 0; step < 6; step += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
async function mount(access: { read?: boolean; manage?: boolean } = {}) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(React.createElement(PayoutRulePanel, { yardId: YARD, timezone: "America/Sao_Paulo", context: CONTEXT, canReadRules: access.read ?? true, canManageRules: access.manage ?? true }));
  });
  await settle();
  return { container, close: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}
const buttons = (root: MiniDomElement) => elements(root, (el) => el.localName === "button");
const button = (root: MiniDomElement, label: string) => buttons(root).find((el) => text(el).trim() === label);
const card = (root: MiniDomElement, label: string) => elements(root, (el) => (el.getAttribute("class") ?? "").split(" ").includes("pat-kpi") && text(el).includes(label))[0];
const field = (root: MiniDomElement, name: string) => elements(root, (el) => el.getAttribute("data-campo") === name)[0];
const dialog = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];
const rows = (root: MiniDomElement) => elements(root, (el) => el.hasAttribute("data-row-key"));
const alerts = (root: MiniDomElement) => elements(root, (el) => el.getAttribute("role") === "alert").map((el) => text(el)).join(" ");
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento clicável ausente");
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await settle();
}
async function type(root: MiniDomElement, name: string, value: string) {
  const el = field(root, name);
  assert.ok(el, `campo ausente: ${name}`);
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } }));
}
async function submit(root: MiniDomElement) {
  const form = elements(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário ausente");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
async function escape() {
  await act(async () => { dom.win.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {} } as never); });
  await settle();
}
const valueOf = (root: MiniDomElement, name: string) => propsOf(field(root, name)!).value;
async function fillRule(root: MiniDomElement, percentage = "12,5") {
  await type(root, "recebedor", R1);
  await type(root, "percentual", percentage);
  await type(root, "motivo", "Acordo do pátio");
  await type(root, "vigencia", "2026-12-01");
}
const RULE_BODY = { scope: "YARD", recipientId: R1, percentage: "12.5", reason: "Acordo do pátio", effectiveFrom: "2026-12-01T03:00:00.000Z" };

// ---- T-F3-01 --------------------------------------------------------------------------------------------------------
test("T-F3-01 seção do pátio mostra regra, recebedor e conta pública sem segredo", async () => {
  rule = { ...activeRule, reason: "motivo interno", paymentAccountRef: "conta-secreta-1", tenant_id: "org-secreta" };
  recipients = [{ ...confirmed, paymentAccountRef: "conta-secreta-2", tenantId: "org-secreta" }, pending];
  const view = await mount();
  try {
    const page = text(view.container);
    assert.match(page, /Repasse do pátio/);
    assert.match(text(card(view.container, "Regra em vigor")), /12,5%/);
    assert.match(text(card(view.container, "Regra em vigor")), /Recebedor Um/);
    assert.match(text(card(view.container, "Recebedores")), /^2/);
    assert.match(text(card(view.container, "Contas a conferir")), /^1/);
    assert.equal(rows(view.container).length, 2);
    assert.match(text(rows(view.container)[0]), /Recebedor Um.*Conferida.*01\/12\/2026/);
    assert.match(text(rows(view.container)[1]), /Recebedor Dois.*A conferir.*10\/12\/2026/);
    await click(rows(view.container)[0]);
    assert.doesNotMatch(text(view.container), /secreta|motivo interno/);
    assert.doesNotMatch(text(view.container), TECHNICAL);
  } finally {
    await view.close();
  }
});

test("T-F3-01 sem regra não é 0%; 0% é regra; divisão entre sócios não inventa percentual", async () => {
  const cardFor = async (value: unknown) => {
    rule = value;
    const view = await mount();
    const found = text(card(view.container, "Regra em vigor"));
    const define = Boolean(button(view.container, "Definir a regra do pátio"));
    const page = text(view.container);
    await view.close();
    return { found, define, page };
  };
  const none = await cardFor(null);
  assert.match(none.page, /Este pátio ainda não tem regra de repasse/);
  assert.doesNotMatch(none.page, /\d%/);
  assert.equal(none.define, true);
  const zero = await cardFor({ ...activeRule, percentage: "0.000000" });
  assert.match(zero.found, /^0%/);
  assert.doesNotMatch(zero.page, /ainda não tem regra/);
  assert.equal(zero.define, false);
  const { recipientId: _recipient, percentage: _percentage, ...shared } = activeRule;
  const split = await cardFor({ ...shared, profileId: "55555555-5555-4555-8555-555555555555" });
  assert.match(split.found, /Dividida entre os recebedores do pátio/);
  assert.doesNotMatch(split.page, /\d%/);
  assert.equal(split.define, false);
});

test("T-F3-01 cartões filtram, a linha abre por clique, Enter e Espaço, um detalhe por vez", async () => {
  const view = await mount();
  try {
    await click(card(view.container, "Contas a conferir"));
    assert.equal(card(view.container, "Contas a conferir").getAttribute("aria-pressed"), "true");
    assert.deepEqual(rows(view.container).map((row) => row.getAttribute("data-row-key")), [R2]);
    await click(card(view.container, "Recebedores"));
    assert.equal(rows(view.container).length, 2);
    const expanded = () => rows(view.container).map((row) => row.getAttribute("aria-expanded"));
    const key = async (index: number, name: string) => {
      await act(async () => (propsOf(rows(view.container)[index]).onKeyDown as (event: unknown) => void)({ key: name, preventDefault() {} }));
      await settle();
    };
    await key(0, "Enter");
    assert.deepEqual(expanded(), ["true", "false"]);
    await key(1, " ");
    assert.deepEqual(expanded(), ["false", "true"]);
    assert.equal(elements(view.container, (el) => el.getAttribute("class") === "pat-ab-detail-row").length, 1);
    assert.equal(rows(view.container).flatMap(buttons).length, 0, "nenhum botão na linha");
  } finally {
    await view.close();
  }
});

test("T-F3-01 falha de leitura é erro com nova tentativa, nunca pátio sem regra; 403 é acesso não permitido", async () => {
  read = () => ({ status: 500 });
  let view = await mount();
  assert.match(text(view.container), /Não foi possível carregar o repasse/);
  assert.doesNotMatch(text(view.container), /ainda não tem regra/);
  assert.equal(button(view.container, "Definir a regra do pátio"), undefined);
  read = null;
  await click(button(view.container, "Tentar de novo"));
  assert.match(text(view.container), /ainda não tem regra/);
  await view.close();
  for (const broken of [{}, { ...activeRule, percentage: "abc" }, { ...activeRule, recipientId: undefined }]) {
    rule = broken;
    view = await mount();
    assert.match(text(view.container), /Não foi possível carregar o repasse/);
    await view.close();
  }
  read = () => ({ status: 403, reason: "permission_required" });
  view = await mount();
  assert.match(text(view.container), /Acesso não permitido/);
  assert.equal(buttons(view.container).length, 0);
  await view.close();
});

// ---- T-F3-02 --------------------------------------------------------------------------------------------------------
test("T-F3-02 só manage rules abre e envia percentual, recebedor e motivo", async () => {
  let view = await mount({ manage: false });
  await click(rows(view.container)[1]);
  for (const label of ["Definir a regra do pátio", "Novo recebedor", "Conferir a conta"]) assert.equal(button(view.container, label), undefined, label);
  await view.close();

  view = await mount({ read: false, manage: false });
  assert.equal(text(view.container), "");
  await view.close();

  calls = [];
  write = (call) => {
    if (call.path.endsWith("/activate")) rule = activeRule;
    return { data: call.path.endsWith("/activate") ? activeRule : draftRule };
  };
  view = await mount();
  try {
    await click(button(view.container, "Definir a regra do pátio"));
    const options = elements(field(view.container, "recebedor"), (el) => el.localName === "option").map((el) => text(el));
    assert.ok(options.includes("Recebedor Um"));
    assert.ok(!options.includes("Recebedor Dois"), "conta por conferir não recebe repasse");
    await fillRule(view.container);
    await submit(view.container);
    assert.deepEqual(writes(), [["POST", "/rules", RULE_BODY], ["POST", `/rules/${DRAFT}/activate`, { reason: "Acordo do pátio", expectedActiveRuleId: null }]]);
    assert.equal(dialog(view.container), undefined);
    assert.match(text(card(view.container, "Regra em vigor")), /12,5%/);
  } finally {
    await view.close();
  }
});

test("T-F3-02 a seção pede as duas chaves de leitura, e cadastrar pede também a de gestão", () => {
  const screen = "screen:patios.yardPayoutRules";
  assert.deepEqual(payoutRuleAccess(["payouts:read", screen]), { canReadRules: true, canManageRules: false });
  assert.deepEqual(payoutRuleAccess(["payouts:read", "payouts:manage_rules", screen]), { canReadRules: true, canManageRules: true });
  for (const permissions of [[], ["payouts:read", "payouts:manage_rules"], [screen, "payouts:manage_rules"], ["platform:tenants:read"]]) {
    assert.deepEqual(payoutRuleAccess(permissions), { canReadRules: false, canManageRules: false });
  }
  const page = readFileSync(new URL("../src/modules/patios/yards/pages/PatioDetailPage.tsx", import.meta.url), "utf8");
  assert.match(page, /<YardPriceSheetPanel[^>]*\/>\s*\{payoutAccess\.canReadRules \? \(\s*<PayoutRulePanel\s+key=\{yard\.id\}[^>]*\/>\s*\) : null\}\s*<Card\s+title="Áreas"/);
});

test("T-F3-02 percentual: só texto decimal de 0 a 100, com vírgula ou ponto, sem conta com número quebrado", () => {
  const ok: readonly (readonly [string, string])[] = [["0", "0"], ["100", "100"], ["100,00", "100.00"], [" 12,5 ", "12.5"], ["33.333333", "33.333333"], ["07,5", "7.5"]];
  for (const [typed, sent] of ok) assert.equal(service.parsePayoutPercentage(typed), sent, typed);
  for (const typed of ["", "abc", "-1", "100,01", "101", "1,2345678", "1.000,5", "10%", "1e2", ","]) assert.equal(service.parsePayoutPercentage(typed), null, typed);
  assert.equal(service.formatPayoutPercentage("12.500000"), "12,5%");
  assert.equal(service.formatPayoutPercentage("100.000000"), "100%");
  assert.equal(service.formatPayoutPercentage("0.000000"), "0%");
});

test("T-F3-02 vigência é o começo do dia no fuso do pátio, e volta o mesmo dia na tela", () => {
  assert.equal(service.payoutDayToIso("2026-12-01", "America/Sao_Paulo"), "2026-12-01T03:00:00.000Z");
  assert.equal(service.payoutDayToIso("2026-12-01", "America/Manaus"), "2026-12-01T04:00:00.000Z");
  assert.equal(service.payoutDayToIso("2026-02-31", "America/Sao_Paulo"), null);
  assert.equal(service.payoutDayToIso("", "America/Sao_Paulo"), null);
  assert.equal(service.formatPayoutDay("2026-12-01T04:00:00.000Z", "America/Manaus"), "01/12/2026");
  assert.equal(service.formatPayoutDay(null, "America/Sao_Paulo"), "Não informada");
});

// ---- T-F3-03 --------------------------------------------------------------------------------------------------------
test("T-F3-03 janela de regra é paisagem acessível e preserva estado no erro", async () => {
  write = () => ({ status: 422, reason: "recipient_not_eligible" });
  const view = await mount();
  try {
    const opener = button(view.container, "Definir a regra do pátio")!;
    opener.focus();
    await click(opener);
    const window = dialog(view.container);
    assert.match(window.getAttribute("class") ?? "", /ui-modal--lg/);
    assert.equal(window.getAttribute("aria-modal"), "true");
    assert.equal(dom.doc.activeElement.getAttribute("data-campo"), "recebedor");
    assert.equal(elements(window, (el) => el.getAttribute("class") === "rp-janela__rodape").length, 1);

    await submit(view.container);
    assert.equal(writes().length, 0, "campos vazios não gravam");
    for (const name of ["recebedor", "percentual", "motivo"]) assert.equal(field(view.container, name).getAttribute("aria-invalid"), "true", name);

    await fillRule(view.container);
    await submit(view.container);
    assert.match(alerts(view.container), /conta conferida/);
    assert.doesNotMatch(alerts(view.container), TECHNICAL);
    assert.deepEqual(["recebedor", "percentual", "motivo", "vigencia"].map((name) => valueOf(view.container, name)), [R1, "12,5", "Acordo do pátio", "2026-12-01"]);
    await escape();
    assert.equal(dialog(view.container), undefined);
    assert.equal(text(dom.doc.activeElement).trim(), "Definir a regra do pátio", "o foco volta a quem abriu");
  } finally {
    await view.close();
  }
});

test("T-F3-03 falha na ativação mantém a janela e a nova tentativa ativa o mesmo rascunho", async () => {
  let failures = 2;
  write = (call) => {
    if (!call.path.endsWith("/activate")) return { status: 201, data: draftRule };
    failures -= 1;
    if (failures >= 0) return failures === 1 ? { status: 422, reason: "recipient_not_eligible" } : "sem-rede";
    rule = activeRule;
    return { data: activeRule };
  };
  const view = await mount();
  try {
    await click(button(view.container, "Definir a regra do pátio"));
    await fillRule(view.container);
    await submit(view.container);
    assert.ok(dialog(view.container));
    assert.match(alerts(view.container), /ainda não está em vigor/);
    // O rascunho já existe com estes valores: a tela não deixa trocar o que não seria ativado.
    for (const name of ["recebedor", "percentual", "motivo", "vigencia"]) assert.equal(propsOf(field(view.container, name)).disabled, true, name);
    await submit(view.container);
    assert.ok(dialog(view.container));
    await submit(view.container);
    assert.equal(dialog(view.container), undefined);
    assert.deepEqual(writes().map(([, path]) => path), ["/rules", `/rules/${DRAFT}/activate`, `/rules/${DRAFT}/activate`, `/rules/${DRAFT}/activate`]);
  } finally {
    await view.close();
  }
});

test("T-F3-03 ativação que valeu mas a resposta se perdeu: o reenvio reconhece a própria regra", async () => {
  let sent = 0;
  write = (call) => {
    if (!call.path.endsWith("/activate")) return { status: 201, data: draftRule };
    rule = activeRule;
    sent += 1;
    return sent === 1 ? "sem-rede" : { data: activeRule };
  };
  const view = await mount();
  try {
    await click(button(view.container, "Definir a regra do pátio"));
    await fillRule(view.container);
    await submit(view.container);
    assert.match(alerts(view.container), /Não deu para confirmar se a regra entrou em vigor/);
    assert.doesNotMatch(alerts(view.container), /não está em vigor|não entrou em vigor/, "sem resposta, a tela não afirma o que não sabe");
    await submit(view.container);
    assert.equal(dialog(view.container), undefined);
    assert.match(text(view.container), /A regra de repasse está em vigor/);
    const activation = ["POST", `/rules/${DRAFT}/activate`, { reason: "Acordo do pátio", expectedActiveRuleId: null }];
    assert.deepEqual(writes().slice(1), [activation, activation], "o mesmo pedido, sem rascunho novo");
  } finally {
    await view.close();
  }
});

test("T-F3-03 regra que valeu e já foi trocada por outra: a janela diz isso e não insiste", async () => {
  write = (call) => (call.path.endsWith("/activate") ? { status: 409, reason: "payout_rule_superseded" } : { status: 201, data: draftRule });
  const view = await mount();
  try {
    await click(button(view.container, "Definir a regra do pátio"));
    await fillRule(view.container);
    await submit(view.container);
    assert.match(alerts(view.container), /entrou em vigor e depois foi trocada/);
    assert.equal(propsOf(button(view.container, "Colocar em vigor")!).disabled, true);
  } finally {
    await view.close();
  }
});

test("T-F3-03 regra surgida no meio impede a gravação, e releitura que falha também", async () => {
  const view = await mount();
  try {
    await click(button(view.container, "Definir a regra do pátio"));
    await fillRule(view.container);
    read = () => ({ status: 500 });
    await submit(view.container);
    assert.equal(writes().length, 0);
    assert.match(alerts(view.container), /Nada foi gravado/);
    read = null;
    rule = { ...activeRule, percentage: "30.000000" };
    await submit(view.container);
    assert.equal(writes().length, 0);
    assert.match(alerts(view.container), /já tem uma regra em vigor.*Hoje 30% vai para Recebedor Um/);
    assert.equal(valueOf(view.container, "percentual"), "12,5");
    assert.equal(propsOf(button(view.container, "Trocar a regra em vigor")!).disabled, true, "sem confirmar, não troca");
    await submit(view.container);
    assert.equal(writes().length, 0);
    await escape();
    assert.match(text(card(view.container, "Regra em vigor")), /30%/, "ao fechar, a tela mostra a regra que nasceu");
  } finally {
    await view.close();
  }
});

test("T-F3-03 regra ativada por outra pessoa depois da releitura: o servidor recusa, a tela mostra e só troca com confirmação", async () => {
  const theirs = { ...activeRule, id: OTHER, percentage: "30.000000" };
  const newest = { ...theirs, id: RULE, percentage: "40.000000" };
  const bodies: unknown[] = [];
  write = (call) => {
    if (!call.path.endsWith("/activate")) return { status: 201, data: draftRule };
    bodies.push(call.body);
    if (bodies.length < 3) {
      rule = bodies.length === 1 ? theirs : newest;
      return { status: 409, reason: "payout_active_rule_changed" };
    }
    return { data: activeRule };
  };
  const view = await mount();
  const agree = () => act(async () => (propsOf(field(view.container, "confirmo")!).onChange as (event: unknown) => void)({ target: { checked: true } }));
  try {
    await click(button(view.container, "Definir a regra do pátio"));
    await fillRule(view.container);
    await submit(view.container);
    assert.match(alerts(view.container), /Hoje 30% vai para Recebedor Um/);
    assert.doesNotMatch(alerts(view.container), TECHNICAL);
    await submit(view.container);
    assert.equal(bodies.length, 1, "sem a confirmação, nada é enviado");

    await agree();
    await submit(view.container);
    assert.match(alerts(view.container), /Hoje 40%/, "mudou de novo: mostra a mais nova");
    await submit(view.container);
    assert.equal(bodies.length, 2, "a confirmação anterior não vale para outra regra");

    await agree();
    await submit(view.container);
    assert.equal(dialog(view.container), undefined);
    assert.deepEqual(bodies.map((body) => (body as { expectedActiveRuleId: unknown }).expectedActiveRuleId), [null, OTHER, RULE]);
    assert.equal(writes().filter(([, path]) => path === "/rules").length, 1, "um rascunho só");
  } finally {
    await view.close();
  }
});

test("T-F3-03 vigência futura não vira rascunho que nunca ativa", async () => {
  const view = await mount();
  try {
    await click(button(view.container, "Definir a regra do pátio"));
    await fillRule(view.container);
    await type(view.container, "vigencia", "2999-01-01");
    await submit(view.container);
    assert.equal(calls.filter((call) => call.method !== "GET").length, 0);
    assert.match(text(dialog(view.container)), /hoje ou uma data anterior/);
  } finally {
    await view.close();
  }
});

// ---- recebedor e conta ------------------------------------------------------------------------------------------------
test("novo recebedor: os três campos são obrigatórios, o corpo é exato e a recusa não apaga o que foi digitado", async () => {
  const view = await mount();
  try {
    await click(button(view.container, "Novo recebedor"));
    await type(view.container, "vigencia", "");
    await submit(view.container);
    assert.equal(writes().length, 0);
    for (const name of ["nome", "conta", "vigencia"]) assert.equal(field(view.container, name).getAttribute("aria-invalid"), "true", name);
    await type(view.container, "nome", " Recebedor Três ");
    await type(view.container, "conta", "conta-3");
    await type(view.container, "vigencia", "2026-12-15");
    const refusals: readonly (readonly [Reply, RegExp])[] = [
      [{ status: 409, reason: "payout_recipient_name_exists" }, /Já existe um recebedor com este nome/],
      [{ status: 422, reason: "payment_account_required" }, /Informe a conta de repasse/],
      [{ status: 422, reason: "payout_recipient_vigency_required" }, /Informe o início da vigência/],
      [{ status: 403, reason: "permission_required" }, /não permite/],
      [{ status: 404, reason: "not_found" }, /não foi encontrado/],
      ["sem-rede", /tente de novo/],
    ];
    for (const [reply, message] of refusals) {
      write = () => reply;
      await submit(view.container);
      assert.match(alerts(view.container), message);
      assert.doesNotMatch(alerts(view.container), TECHNICAL);
      assert.deepEqual(["nome", "conta", "vigencia"].map((name) => valueOf(view.container, name)), [" Recebedor Três ", "conta-3", "2026-12-15"]);
    }
    calls = [];
    write = () => ({ status: 201, data: { ...pending, displayName: "Recebedor Três" } });
    await submit(view.container);
    assert.deepEqual(writes(), [["POST", "/recipients", { displayName: "Recebedor Três", paymentAccountRef: "conta-3", effectiveFrom: "2026-12-15T03:00:00.000Z" }]]);
    assert.equal(dialog(view.container), undefined);
  } finally {
    await view.close();
  }
});

test("conferir a conta: pede a vigência só quando ela falta, e a conta só quando o servidor diz que não há", async () => {
  write = () => ({ data: { ...pending, status: "ACTIVE", accountConfirmed: true } });
  let view = await mount();
  await click(rows(view.container)[1]);
  await click(button(view.container, "Conferir a conta"));
  assert.equal(field(view.container, "vigencia"), undefined);
  assert.equal(field(view.container, "conta"), undefined);
  await submit(view.container);
  assert.deepEqual(writes(), [["POST", `/recipients/${R2}/confirm-account`, {}]]);
  await view.close();

  calls = [];
  recipients = [{ ...pending, effectiveFrom: null }];
  write = (call) => ((call.body as { paymentAccountRef?: string }).paymentAccountRef ? { data: { ...pending, status: "ACTIVE", accountConfirmed: true } } : { status: 422, reason: "payment_account_required" });
  view = await mount();
  try {
    await click(rows(view.container)[0]);
    await click(button(view.container, "Conferir a conta"));
    await type(view.container, "vigencia", "");
    await submit(view.container);
    assert.equal(writes().length, 0);
    await type(view.container, "vigencia", "2026-12-15");
    await submit(view.container);
    assert.match(alerts(view.container), /Informe a conta de repasse/);
    await type(view.container, "conta", "conta-2");
    await submit(view.container);
    assert.deepEqual(writes().at(-1), ["POST", `/recipients/${R2}/confirm-account`, { paymentAccountRef: "conta-2", effectiveFrom: "2026-12-15T03:00:00.000Z" }]);
    assert.equal(dialog(view.container), undefined);
  } finally {
    await view.close();
  }
});

// ---- GR-03 ----------------------------------------------------------------------------------------------------------
test("T-F3-03 mudar o motivo com a criação pendente não muda o reenvio; falha antes do rascunho destrava", async () => {
  const view = await mount();
  const respond = globalThis.fetch;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = (async (url, init) => {
    if (init?.method === "POST" && String(url) === `${BASE}/rules`) await held;
    return respond(url, init);
  }) as typeof fetch;
  const locked = () => ["recebedor", "percentual", "vigencia", "motivo"].map((name) => propsOf(field(view.container, name)!).disabled === true);
  let failCreation = true;
  let activations = 0;
  write = (call) => {
    if (call.path === `${BASE}/rules`) return failCreation ? "sem-rede" : { status: 201, data: draftRule };
    activations += 1;
    return activations === 1 ? "sem-rede" : { data: activeRule };
  };
  try {
    await click(button(view.container, "Definir a regra do pátio"));
    await fillRule(view.container);
    await submit(view.container);
    assert.deepEqual(locked(), [true, true, true, true], "travados com a criação em voo");
    await act(async () => { release(); });
    await settle();
    assert.deepEqual(locked(), [false, false, false, false], "sem rascunho, os campos destravam");

    failCreation = false;
    calls = [];
    const gate = new Promise<void>((resolve) => { release = resolve; });
    globalThis.fetch = (async (url, init) => {
      if (init?.method === "POST" && String(url) === `${BASE}/rules`) await gate;
      return respond(url, init);
    }) as typeof fetch;
    await submit(view.container);
    // O dublê chama o onChange mesmo com o campo travado: o reenvio não pode depender só da trava.
    await type(view.container, "motivo", "Justificativa corrigida");
    await act(async () => { release(); });
    await settle();
    assert.match(alerts(view.container), /Não deu para confirmar/);
    await submit(view.container);
    const sent = { reason: "Acordo do pátio", expectedActiveRuleId: null };
    assert.deepEqual(writes(), [["POST", "/rules", RULE_BODY], ["POST", `/rules/${DRAFT}/activate`, sent], ["POST", `/rules/${DRAFT}/activate`, sent]]);
  } finally {
    globalThis.fetch = respond;
    await view.close();
  }
});

// ---- troca da regra em vigor -------------------------------------------------------------------------------------------
const agreeTo = (root: MiniDomElement) => act(async () => (propsOf(field(root, "confirmo")!).onChange as (event: unknown) => void)({ target: { checked: true } }));

test("T-F3-02 trocar a regra em vigor: mostra a que sai, exige confirmar e envia a regra que a pessoa viu", async () => {
  rule = { ...activeRule, id: OTHER, percentage: "30.000000" };
  let view = await mount({ manage: false });
  assert.equal(button(view.container, "Trocar a regra"), undefined, "só leitura não troca");
  await view.close();

  calls = [];
  write = (call) => {
    if (!call.path.endsWith("/activate")) return { status: 201, data: draftRule };
    rule = activeRule;
    return { data: activeRule };
  };
  view = await mount();
  try {
    assert.equal(button(view.container, "Definir a regra do pátio"), undefined);
    await click(button(view.container, "Trocar a regra"));
    assert.match(alerts(view.container), /A regra que sai de vigor.*Hoje 30% vai para Recebedor Um.*só para as cobranças novas/);
    assert.equal(field(view.container, "vigencia"), undefined, "a troca vale na confirmação: nenhuma data que o servidor não usaria");
    await type(view.container, "recebedor", R1);
    await type(view.container, "percentual", "12,5");
    await type(view.container, "motivo", "Novo acordo");
    await submit(view.container);
    assert.equal(writes().length, 0, "sem confirmar, nada é enviado");
    await agreeTo(view.container);
    await type(view.container, "percentual", "13");
    await submit(view.container);
    assert.equal(writes().length, 0, "mudar o percentual desfaz a confirmação");
    await type(view.container, "percentual", "12,5");
    await agreeTo(view.container);
    const midnight = service.payoutDayToIso(service.payoutToday("America/Sao_Paulo"), "America/Sao_Paulo");
    await submit(view.container);
    assert.deepEqual(writes(), [
      ["POST", "/rules", { scope: "YARD", recipientId: R1, percentage: "12.5", reason: "Novo acordo", effectiveFrom: midnight }],
      ["POST", `/rules/${DRAFT}/activate`, { reason: "Novo acordo", expectedActiveRuleId: OTHER }],
    ]);
    assert.equal(dialog(view.container), undefined);
    assert.match(text(card(view.container, "Regra em vigor")), /12,5%/);
  } finally {
    await view.close();
  }
});

test("T-F3-03 trocar: se outra pessoa trocou antes, a janela mostra a nova e pede outra confirmação", async () => {
  rule = { ...activeRule, id: OTHER, percentage: "30.000000" };
  const view = await mount();
  try {
    await click(button(view.container, "Trocar a regra"));
    await type(view.container, "recebedor", R1);
    await type(view.container, "percentual", "12,5");
    await type(view.container, "motivo", "Novo acordo");
    await agreeTo(view.container);
    rule = { ...activeRule, percentage: "40.000000" };
    await submit(view.container);
    assert.equal(writes().length, 0);
    assert.match(alerts(view.container), /já tem uma regra em vigor.*Hoje 40%.*enquanto esta janela estava aberta/);
    assert.equal(propsOf(button(view.container, "Trocar a regra em vigor")!).disabled, true);
  } finally {
    await view.close();
  }
});

// ---- regra trazida do sistema antigo -------------------------------------------------------------------------------------
const LEGACY = "88888888-8888-4888-8888-888888888888";
const SHEET = "99999999-9999-4999-8999-999999999999";
const ITEM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const legacyRule = { id: LEGACY, yardId: YARD, scope: "YARD", recipientId: R1, percentage: "7.250000", status: "DRAFT", version: 0, effectiveFrom: null, pendingReason: "awaiting_confirmation", confirmable: true };
const legacyCard = (root: MiniDomElement) => card(root, "Regras antigas a confirmar");
async function openLegacy(root: MiniDomElement, index = 0) {
  await click(legacyCard(root));
  await click(rows(root)[index]);
}

test("T-F3-01 regra do sistema antigo: o cartão conta, filtra e sai com um clique; sem nenhuma, não aparece", async () => {
  let view = await mount();
  assert.equal(legacyCard(view.container), undefined);
  await view.close();
  legacy = [legacyRule];
  view = await mount();
  try {
    assert.match(text(legacyCard(view.container)), /^1/);
    assert.match(text(card(view.container, "Regra em vigor")), /Sem regra/, "rascunho não é regra em vigor");
    assert.match(text(view.container), /Há regra do sistema antigo a confirmar/);
    await click(legacyCard(view.container));
    assert.equal(legacyCard(view.container).getAttribute("aria-pressed"), "true");
    assert.deepEqual(rows(view.container).map((row) => row.getAttribute("data-row-key")), [LEGACY]);
    assert.match(text(rows(view.container)[0]), /Recebedor Um.*7,25%.*O pátio todo.*A confirmar/);
    assert.equal(rows(view.container).flatMap(buttons).length, 0, "nenhum botão na linha");
    assert.doesNotMatch(text(view.container), TECHNICAL);
    await click(card(view.container, "Recebedores"));
    assert.equal(rows(view.container).length, 2);
  } finally {
    await view.close();
  }
});

test("T-F3-02 confirmar a regra antiga: data e motivo obrigatórios, corpo exato, e só com permissão", async () => {
  legacy = [legacyRule];
  let view = await mount({ manage: false });
  await openLegacy(view.container);
  assert.equal(button(view.container, "Confirmar a regra"), undefined);
  await view.close();

  calls = [];
  write = () => {
    rule = { ...activeRule, percentage: "7.250000" };
    legacy = [];
    return { data: rule };
  };
  view = await mount();
  try {
    await openLegacy(view.container);
    await click(button(view.container, "Confirmar a regra"));
    assert.match(text(dialog(view.container)), /Recebedor Um.*7,25%/);
    await submit(view.container);
    assert.equal(writes().length, 0);
    for (const name of ["vigencia", "motivo"]) assert.equal(field(view.container, name).getAttribute("aria-invalid"), "true", name);
    await type(view.container, "motivo", " Conferido ");
    await type(view.container, "vigencia", "2999-01-01");
    await submit(view.container);
    assert.equal(writes().length, 0, "data futura não vale");
    await type(view.container, "vigencia", "2026-12-01");
    await submit(view.container);
    assert.deepEqual(writes(), [["POST", `/rules/${LEGACY}/activate`, { reason: "Conferido", expectedActiveRuleId: null, effectiveFrom: "2026-12-01T03:00:00.000Z" }]]);
    assert.equal(dialog(view.container), undefined);
    assert.match(text(card(view.container, "Regra em vigor")), /7,25%/);
    assert.equal(rows(view.container).length, 2, "sem regra antiga, a lista volta aos recebedores");
  } finally {
    await view.close();
  }
});

test("T-F3-01 regra antiga obsoleta, dividida, de um item ou de conta por conferir não oferece confirmação", async () => {
  const { recipientId: _recipient, percentage: _percentage, ...withoutShare } = legacyRule;
  const cases: readonly (readonly [string, unknown, unknown, RegExp])[] = [
    ["obsoleta", legacyRule, activeRule, /Obsoleta.*não pode mais ser confirmada/],
    ["dividida", { ...withoutShare, profileId: OTHER }, null, /A parte de cada recebedor ainda não aparece aqui/],
    ["conta por conferir", { ...legacyRule, recipientId: R2 }, null, /Falta conferir a conta/],
    ["um item", { ...legacyRule, scope: "YARD_ITEM", yardPriceSheetId: SHEET, priceSheetItemId: ITEM }, null, /O nome do item da tabela de preço ainda não aparece/],
  ];
  for (const [name, item, active, message] of cases) {
    legacy = [item];
    rule = active;
    read = (call) => (call.path.includes("scope=YARD_ITEM") ? { data: null } : undefined);
    const view = await mount();
    await openLegacy(view.container);
    assert.match(text(view.container), message, name);
    assert.equal(button(view.container, "Confirmar a regra"), undefined, name);
    assert.doesNotMatch(text(view.container), TECHNICAL, name);
    await view.close();
  }
});

test("T-F3-02 confirmar a divisão: as partes aparecem com nome, só com todas as contas conferidas, e pede confirmação consciente", async () => {
  const { recipientId: _recipient, percentage: _percentage, ...withoutShare } = legacyRule;
  const shares = [{ recipientId: R1, recipientName: "Recebedor Um", percentage: "62.500000" }, { recipientId: R2, recipientName: "Recebedor Dois", percentage: "37.500000" }];
  legacy = [{ ...withoutShare, profileId: OTHER, shares }];
  let view = await mount();
  await openLegacy(view.container);
  assert.match(text(view.container), /Recebedor Um62,5%.*Recebedor Dois37,5%/);
  assert.match(text(view.container), /Falta conferir a conta de um dos recebedores/);
  assert.equal(button(view.container, "Confirmar a regra"), undefined, "uma conta por conferir trava a divisão inteira");
  await view.close();

  recipients = [confirmed, { ...pending, status: "ACTIVE", accountConfirmed: true }];
  calls = [];
  write = () => ({ data: activeRule });
  view = await mount();
  try {
    await openLegacy(view.container);
    await click(button(view.container, "Confirmar a regra"));
    const windowText = text(dialog(view.container));
    assert.match(windowText, /Recebedor Um recebe 62,5%.*Recebedor Dois recebe 37,5%/);
    assert.doesNotMatch(windowText, TECHNICAL);
    await type(view.container, "motivo", "Conferido");
    await type(view.container, "vigencia", "2026-12-01");
    const send = () => elements(dialog(view.container), (el) => el.localName === "button" && el.getAttribute("type") === "submit")[0];
    assert.equal(propsOf(send()).disabled, true, "sem a confirmação consciente não envia");
    await type(view.container, "percentual-patio", "80,125");
    await submit(view.container);
    assert.deepEqual(writes(), [], "enviar o formulário também exige a confirmação da divisão");
    await type(view.container, "percentual-patio", "");
    await act(async () => (propsOf(field(view.container, "confirmo")).onChange as (event: unknown) => void)({ target: { checked: true } }));
    assert.equal(propsOf(send()).disabled, false);
    await submit(view.container);
    assert.deepEqual(writes(), [], "a parte do pátio é obrigatória; as partes dos sócios não a substituem");
    assert.match(text(dialog(view.container)), /Informe o percentual do pátio/);
    await type(view.container, "percentual-patio", "80,125");
    await submit(view.container);
    assert.deepEqual(writes(), [["POST", `/rules/${LEGACY}/activate`, { reason: "Conferido", expectedActiveRuleId: null, effectiveFrom: "2026-12-01T03:00:00.000Z", yardPercentage: "80.125" }]]);
  } finally {
    await view.close();
  }
});

test("T-F3-02 confirmar a regra de um item: a linha, o detalhe e a janela dizem de qual item ela é", async () => {
  legacy = [{ ...legacyRule, scope: "YARD_ITEM", yardPriceSheetId: SHEET, priceSheetItemId: ITEM, priceSheetItemName: "Diária", vehicleCategory: "Moto" }];
  read = (call) => (call.path.includes("scope=YARD_ITEM") ? { data: null } : undefined);
  const view = await mount();
  try {
    await openLegacy(view.container);
    assert.match(text(rows(view.container)[0]), /Diária \(Moto\)/);
    await click(button(view.container, "Confirmar a regra"));
    assert.match(text(dialog(view.container)), /Recebedor Um passa a receber 7,25% do repasse do item Diária \(Moto\)/);
  } finally {
    await view.close();
  }
});

test("T-F3-01 a regra antiga de um item compara com a regra do mesmo item, não com a do pátio", async () => {
  legacy = [{ ...legacyRule, scope: "YARD_ITEM", yardPriceSheetId: SHEET, priceSheetItemId: ITEM }];
  rule = activeRule;
  const item = `${BASE}/rules?scope=YARD_ITEM&yardPriceSheetId=${SHEET}&priceSheetItemId=${ITEM}`;
  for (const [active, count] of [[null, /^1/], [{ ...activeRule, scope: "YARD_ITEM" }, /^0/]] as const) {
    read = (call) => (call.path === item ? { data: active } : undefined);
    const view = await mount();
    assert.match(text(legacyCard(view.container)), count);
    await view.close();
  }
});

test("T-F3-04 versões da regra: o cartão abre a lista do servidor, com quem confirmou, o motivo e a vigência", async () => {
  rule = activeRule;
  const part = (recipientName: string, percentage: string) => ({ recipientId: recipientName, recipientName, percentage });
  let versions: Reply = { data: { items: [
    { id: "v3", scope: "YARD", version: 3, status: "ACTIVE", shares: [part("Recebedor Um", "12.500000")], effectiveFrom: "2026-12-01T03:00:00.000Z", effectiveTo: null, reason: "Novo acordo", confirmedAt: "2026-12-01T03:00:00.000Z", confirmedByName: "Pessoa Exemplo", confirmedBy: "id-secreto" },
    { id: "v2", scope: "YARD", version: 2, status: "ARCHIVED", shares: [part("Recebedor Um", "10.000000"), part("Recebedor Dois", "90.000000")], effectiveFrom: "2026-10-05T03:00:00.000Z", effectiveTo: "2026-12-01T03:00:00.000Z", reason: "Primeiro acordo", confirmedAt: null, confirmedByName: null },
  ] } };
  read = (call) => (call.path === `${BASE}/rules/history` ? versions : undefined);
  let view = await mount();
  try {
    assert.equal(calls.some((call) => call.path.endsWith("/history")), false, "só lê quando a pessoa pede");
    await click(card(view.container, "Regra em vigor"));
    assert.deepEqual(rows(view.container).map((row) => row.getAttribute("data-row-key")), ["v3", "v2"]);
    assert.match(text(rows(view.container)[0]), /01\/12\/2026.*Hoje.*Recebedor Um 12,5%.*O pátio todo.*Em vigor/);
    assert.match(text(rows(view.container)[1]), /05\/10\/2026.*01\/12\/2026.*Recebedor Um 10% · Recebedor Dois 90%.*Encerrada/);
    await click(rows(view.container)[0]);
    assert.match(text(view.container), /Pessoa Exemplo.*Novo acordo/);
    await click(rows(view.container)[1]);
    assert.match(text(view.container), /Confirmada porNão informado.*Primeiro acordo/);
    assert.doesNotMatch(text(view.container), /Novo acordo|secreto/, "um detalhe por vez, sem identificador");
    await click(card(view.container, "Regra em vigor"));
    assert.equal(rows(view.container).length, 2, "o segundo clique devolve os recebedores");
  } finally {
    await view.close();
  }
  for (const [reply, message] of [[{ data: { items: [] } }, /Nenhuma versão ainda/], [{ status: 500 }, /Não foi possível carregar o histórico/], [{ status: 403 }, /Acesso não permitido/], [{ data: { items: [{ id: "x" }] } }, /Não foi possível carregar o histórico/]] as [Reply, RegExp][]) {
    versions = reply;
    view = await mount();
    await click(card(view.container, "Regra em vigor"));
    assert.match(text(view.container), message);
    await view.close();
  }
});

test("T-F3-01 falha ao ler as regras antigas é erro, nunca 'nenhuma a confirmar'", async () => {
  for (const reply of [{ status: 500 }, { data: {} }, { data: { items: [{ ...legacyRule, percentage: "x" }] } }] as Reply[]) {
    read = (call) => (call.path.endsWith("missingVigency=true") ? reply : undefined);
    const view = await mount();
    assert.match(text(view.container), /Não foi possível carregar o repasse/);
    await view.close();
  }
});

test("T-F3-03 confirmar a regra antiga: outra já em vigor bloqueia, e sem resposta o reenvio é o mesmo pedido", async () => {
  const fill = async (root: MiniDomElement) => {
    await openLegacy(root);
    await click(button(root, "Confirmar a regra"));
    await type(root, "motivo", "Conferido");
    await type(root, "vigencia", "2026-12-01");
  };
  legacy = [legacyRule];
  write = () => {
    rule = activeRule;
    return { status: 409, reason: "payout_active_rule_changed" };
  };
  let view = await mount();
  await fill(view.container);
  await submit(view.container);
  assert.match(alerts(view.container), /ficou obsoleta/);
  assert.equal(propsOf(button(dialog(view.container), "Confirmar a regra")!).disabled, true);
  await submit(view.container);
  assert.equal(writes().length, 1, "bloqueada, a janela não insiste");
  await view.close();

  rule = null;
  calls = [];
  let sent = 0;
  write = () => {
    sent += 1;
    return sent === 1 ? "sem-rede" : { data: activeRule };
  };
  view = await mount();
  try {
    await fill(view.container);
    await submit(view.container);
    assert.match(alerts(view.container), /Não deu para confirmar se a regra entrou em vigor/);
    await type(view.container, "motivo", "Outro motivo");
    await submit(view.container);
    const [first, second] = writes();
    assert.deepEqual(second, first);
    assert.equal(dialog(view.container), undefined);
  } finally {
    await view.close();
  }
});

test("troca de pátio com a leitura no ar: a resposta atrasada do pátio anterior é descartada", async () => {
  const SECOND = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const respond = globalThis.fetch;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const answer = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.includes(SECOND)) return answer(path.endsWith("/recipients") ? { items: [pending] } : path.endsWith("scope=YARD") ? null : { items: [] });
    // As regras antigas são a última leitura: é nela que o pátio anterior fica pendurado.
    if (path.endsWith("missingVigency=true")) await held;
    return respond(input);
  }) as typeof fetch;
  legacy = [legacyRule];
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const show = (yardId: string) => act(async () => root.render(React.createElement(PayoutRulePanel, { yardId, timezone: "America/Sao_Paulo", context: CONTEXT, canReadRules: true, canManageRules: true })));
  try {
    await show(YARD);
    await settle();
    await show(SECOND);
    await settle();
    await act(async () => { release(); });
    await settle();
    assert.equal(legacyCard(container), undefined);
    assert.deepEqual(rows(container).map((row) => row.getAttribute("data-row-key")), [R2]);
  } finally {
    globalThis.fetch = respond;
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("T-F3-08 (A-20): confirmable = false esconde o botão, mostra o motivo e não há POST", async () => {
  for (const [name, item, message] of [
    ["regra em vigor", { ...legacyRule, pendingReason: "active_rule_exists", confirmable: false }, /Pendência.*Já há regra em vigor.*não pode mais ser confirmada/s],
    ["servidor não deixa", { ...legacyRule, confirmable: false }, /não permite confirmar esta regra agora/],
    ["resposta sem a permissão", { ...legacyRule, confirmable: undefined }, /não permite confirmar esta regra agora/],
  ] as const) {
    calls = [];
    legacy = [item];
    rule = null;
    const view = await mount();
    await openLegacy(view.container);
    assert.match(text(view.container), message, name);
    assert.equal(button(view.container, "Confirmar a regra"), undefined, name);
    assert.equal(writes().length, 0, name);
    await view.close();
  }
});

test("T-F3-05: o exemplo em Pix exibe tarifa, impostos, base, margem e parte devolvidos pelo servidor", async () => {
  rule = { ...activeRule, example: {
    paymentMethod: "pix", serviceDue: "100.00", gatewayFee: "3.55", invoiceTax: "5.03",
    municipalTax: "2.17", distributableBase: "92.80", platformMargin: "0.00", gross: "103.55",
    yardPercentage: "12.500000", yardAmount: "11.60",
  } };
  const view = await mount({ manage: false });
  try {
    const page = text(view.container).replace(/\u00a0/g, " ");
    assert.match(page, /De cada R\$ 100,00 em serviços pagos por Pix/);
    for (const value of ["3,55", "5,03", "2,17", "92,80", "103,55", "11,60"]) {
      assert.ok(page.includes("R$ " + value), value);
    }
    assert.match(page, /Margem da plataformaR\$ 0,00/);
    assert.deepEqual(writes(), []);
  } finally {
    await view.close();
  }
});

test("T-F3-05 item vigente abre seu próprio exemplo Pix sem repetir a regra geral", async () => {
  rule = { ...activeRule, percentage: "30.000000" };
  const item = {
    ...activeRule, id: OTHER, scope: "YARD_ITEM", yardPriceSheetId: SHEET, priceSheetItemId: ITEM,
    priceSheetItemName: "Diária", vehicleCategory: "Moto", percentage: "40.000000", reason: "Regra da diária",
    shares: [{ recipientId: R1, recipientName: "Recebedor Um", percentage: "40.000000" }],
  };
  const path = BASE + "/rules?scope=YARD_ITEM&yardPriceSheetId=" + SHEET + "&priceSheetItemId=" + ITEM;
  let responseRuleId = item.id;
  read = (call) => call.path.endsWith("/history") ? { data: { items: [item] } }
    : call.path === path ? { data: { ...item, id: responseRuleId, example: {
      paymentMethod: "pix", serviceDue: "100.00", gatewayFee: "2.00", invoiceTax: "5.00",
      municipalTax: "3.00", distributableBase: "90.00", platformMargin: "3.12", gross: "103.12",
      yardPercentage: "40.000000", yardAmount: "36.00",
    } } } : undefined;
  const view = await mount({ manage: false });
  try {
    assert.match(text(card(view.container, "Regra em vigor")), /30%/);
    await click(card(view.container, "Regra em vigor"));
    assert.match(text(rows(view.container)[0]), /40%.*Diária.*Moto/);
    assert.equal(calls.some((call) => call.path === path), false);
    await click(rows(view.container)[0]);
    assert.ok(calls.some((call) => call.path === path), "a abertura consulta o exemplo do item no servidor");
    assert.match(text(view.container).replace(/\u00a0/g, " "), /Parte do pátio \(40%\)R\$ 36,00/);
    await click(rows(view.container)[0]);
    assert.doesNotMatch(text(view.container), /Parte do pátio \(40%\)/);
    responseRuleId = RULE;
    await click(rows(view.container)[0]);
    assert.match(text(view.container), /O exemplo em Pix só aparece quando este pátio tem conexão de pagamento, tarifa do Pix e percentual da plataforma configurados/);
    assert.doesNotMatch(text(view.container), /Parte do pátio \(40%\)/);
    assert.deepEqual(writes(), []);
  } finally {
    await view.close();
  }
});


test("T-F3-09 percentual geral de perfil aparece separado da divisão dos sócios, inclusive zero", async () => {
  for (const yardPercentage of ["80.125000", "0.000000"]) {
    const { toPayoutRuleViewDto } = await import("../../src/modules/payouts/payout.dto");
    const timestamp = new Date("2026-12-01T03:00:00.000Z");
    const domain: import("../../src/modules/payouts/payout.types").PayoutRuleView = {
      id: RULE, tenantId: "organizacao-sintetica", yardId: YARD, scope: "YARD", profileId: OTHER, yardPercentage,
      status: "ACTIVE", version: 3, reason: "Regra confirmada", effectiveFrom: timestamp,
      createdBy: R1, updatedBy: R1, createdAt: timestamp, updatedAt: timestamp,
      shares: [{ recipientId: R1, recipientName: "Recebedor Um", percentage: "100.000000" }],
    };
    rule = toPayoutRuleViewDto(domain);
    assert.equal(JSON.stringify(rule).includes("organizacao-sintetica"), false);
    const view = await mount({ manage: false });
    try {
      assert.match(text(card(view.container, "Regra em vigor")), yardPercentage.startsWith("0") ? /0%/ : /80,125%/);
      assert.match(text(card(view.container, "Regra em vigor")), /Dividida entre/);
      assert.deepEqual(writes(), []);
    } finally { await view.close(); }
  }
});

test("T-F3-10 percentual de perfil inválido não envia; resposta perdida reenvia exatamente o percentual confirmado", async () => {
  legacy = [{ ...legacyRule, recipientId: null, percentage: null, profileId: OTHER,
    shares: [{ recipientId: R1, recipientName: "Recebedor Um", percentage: "100.000000" }] }];
  const view = await mount();
  try {
    await openLegacy(view.container);
    await click(button(view.container, "Confirmar a regra"));
    await type(view.container, "motivo", "Percentual conferido");
    await type(view.container, "vigencia", "2026-12-01");
    await act(async () => (propsOf(field(view.container, "confirmo")).onChange as (event: unknown) => void)({ target: { checked: true } }));
    for (const value of ["", "100,000001", "-1", "12,1234567", "1e2"]) {
      await type(view.container, "percentual-patio", value);
      await submit(view.container);
      assert.deepEqual(writes(), [], value);
    }
    await type(view.container, "percentual-patio", "0");
    write = () => "sem-rede";
    await submit(view.container);
    const first = writes()[0];
    assert.deepEqual(first, ["POST", `/rules/${LEGACY}/activate`, { reason: "Percentual conferido", expectedActiveRuleId: null, effectiveFrom: "2026-12-01T03:00:00.000Z", yardPercentage: "0" }]);
    assert.equal(propsOf(field(view.container, "percentual-patio")).disabled, true);
    // Mesmo um evento atrasado não pode mudar o pedido que está sem resposta.
    await type(view.container, "percentual-patio", "50");
    await type(view.container, "motivo", "Outro motivo");
    write = () => ({ data: activeRule });
    await submit(view.container);
    assert.deepEqual(writes(), [first, first]);
  } finally { await view.close(); }
});

test("T-F3-11 trocar organização ou pátio descarta dados carregados, detalhe e formulário", async () => {
  const respond = globalThis.fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const show = (context = CONTEXT, yardId = YARD, canReadRules = true, canManageRules = true) => act(async () => root.render(
    React.createElement(PayoutRulePanel, { yardId, context, timezone: "America/Sao_Paulo", canReadRules, canManageRules })));
  let release!: () => void;
  try {
    await show(); await settle();
    await click(button(container, "Novo recebedor"));
    await type(container, "nome", "Dado da organização anterior");
    const held = new Promise<Response>((resolve) => { release = () => resolve(new Response(JSON.stringify({ items: [] }), { status: 200 })); });
    globalThis.fetch = (() => held) as typeof fetch;
    await show({ token: "outra-sessao", tenantId: "outra-org" });
    assert.equal(dialog(container), undefined, "formulário não cruza organização");
    assert.doesNotMatch(text(container), /Recebedor Um|Dado da organização anterior/);
    await act(async () => { release(); }); await settle();
    globalThis.fetch = respond;
    await show(); await settle();
    await click(button(container, "Novo recebedor"));
    await show(CONTEXT, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    assert.equal(dialog(container), undefined, "formulário não cruza pátio");
    await show(); await settle();
    await click(button(container, "Novo recebedor"));
    await show(CONTEXT, YARD, true, false); await settle();
    assert.equal(dialog(container), undefined, "revogar gestão fecha formulário");
    assert.equal(button(container, "Novo recebedor"), undefined);
    await show(CONTEXT, YARD, false, false); await settle();
    assert.equal(text(container), "");
  } finally {
    release?.(); globalThis.fetch = respond;
    await act(async () => root.unmount()); dom.doc.body.removeChild(container);
  }
});


test("T-F3-12 percentual do pátio fora do contrato é erro, nunca zero ou divisão sem percentual", async () => {
  for (const yardPercentage of ["100.000001", "999", "-1", 80, "1e2"]) {
    rule = { ...activeRule, recipientId: null, percentage: null, profileId: OTHER, yardPercentage,
      shares: [{ recipientId: R1, recipientName: "Recebedor Um", percentage: "100.000000" }] };
    await assert.rejects(service.getYardPayoutRule(CONTEXT, YARD), /Resposta inesperada/);
  }
});
