// B-LEG-M03-CONFERENCIA-PERIODO (F5) — T-32: a janela do lote só grava com a confirmação da pessoa, o botão diz a
// quantidade e o que o servidor recusou aparece na resposta. React de verdade + mini-DOM; a rede (fetch) é o único
// dublê, no contrato da F4. Todos os dados são fictícios (repositório público).

import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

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
const { ConferenciaLoteModal } = await import("../src/modules/patios/legacy-billing/ConferenciaLoteModal");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let round = 0; round < 10; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

type Json = Record<string, unknown>;
type Call = { readonly method: string; readonly url: string; readonly body: Json | null };
let calls: Call[] = [];
let onBatch: (call: Call) => Response;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function resetNetwork() {
  calls = [];
  onBatch = () => json(200, batchResponse([]));
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const call: Call = { method: init?.method ?? "GET", url: String(input), body: init?.body ? (JSON.parse(String(init.body)) as Json) : null };
  calls.push(call);
  if (call.url.includes("/legacy-billed-periods/batch")) return onBatch(call);
  return json(404, {});
}) as typeof fetch;

const P1 = "00000000-0000-4000-8000-000000001001";
const P2 = "00000000-0000-4000-8000-000000001002";
const P3 = "00000000-0000-4000-8000-000000001003";
const HASH_1 = "a".repeat(64);
const HASH_2 = "b".repeat(64);
const HASH_3 = "c".repeat(64);

const candidate = (processId: string, plate: string, hash: string, verdict: "nothing_billed" | "billed_and_received", billedThrough: string | null = null): Json => ({
  processId,
  evidenceHash: hash,
  plate,
  vehicle: "Marca Modelo",
  yardName: "Pátio Norte",
  enteredAt: "2026-06-10T17:30:00.000Z",
  verdict,
  billedThrough,
});
const CANDIDATES = [
  candidate(P1, "TST1A11", HASH_1, "nothing_billed"),
  candidate(P2, "TST2B22", HASH_2, "billed_and_received", "2026-06-15"),
  candidate(P3, "TST3C33", HASH_3, "nothing_billed"),
] as const;

function batchResponse(results: Json[]): Json {
  return { data: { results, acceptedCount: results.filter((r) => r.accepted === true).length, refusedCount: results.filter((r) => r.accepted === false).length, acknowledgedCount: results.length } };
}

const CONTEXT = { tenantId: "org-teste" };
const BOTH = ["impound:read", "charging:settle", "release:process"];

async function mount(node: React.ReactElement) {
  dom.storage.clear();
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, BOTH);
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-teste", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz", role: "Gestor", permissions: BOTH, enabledModules: ["patios"], scope: "tenant" }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/patios/liberacoes?aba=conferencia"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))) as never) as never);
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

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const button = (root: MiniDomNode, label: string) => all(root, (el) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label))[0];
const isDisabled = (el: MiniDomElement | undefined) => Boolean(el && propsOf(el).disabled);
const submitButton = (root: MiniDomNode) => all(root, (el) => el.localName === "button" && propsOf(el).type === "submit")[0];

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `não achei: ${what}`);
  assert.equal(isDisabled(el), false, `${what} está desabilitado`);
  await act(async () => {
    (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}
async function check(el: MiniDomElement | undefined, checked: boolean, what: string) {
  assert.ok(el, `não achei: ${what}`);
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ target: { checked } });
  });
  await settle();
}

const checkboxByName = (root: MiniDomNode, name: string) => all(root, (el) => el.localName === "input" && propsOf(el).name === name)[0];
const includedCheckbox = (root: MiniDomNode, plate: string) => all(root, (el) => el.localName === "input" && (el.getAttribute("aria-label") ?? "").includes(plate))[0];

async function openLote(extra: Json = {}) {
  resetNetwork();
  const page = await mount(h(ConferenciaLoteModal, { items: CANDIDATES as never, context: CONTEXT, onSaved: () => undefined, onClose: () => undefined, ...extra } as never));
  return page;
}

function submit(root: MiniDomNode) {
  const form = all(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário na janela");
  return form;
}

// ================================================ Testes ================================================

test("lote: pessoa confirma a lista", async () => {
  const page = await openLote();
  const confirm = submitButton(page.container);
  assert.ok(confirm, "botão de confirmar");
  // A lista vem toda marcada, mas sem o "Conferi a lista" nada é enviado.
  assert.equal(isDisabled(confirm), true, "desabilitado antes de conferir a lista");
  assert.match(text(confirm).trim(), /Confirmar 3 veículos/, "o botão diz a quantidade");

  await check(checkboxByName(page.container, "conferi-a-lista"), true, "Conferi a lista");
  assert.equal(isDisabled(confirm), false, "liberado depois de conferir a lista");

  // Desmarcar um item reduz a quantidade do botão.
  await check(includedCheckbox(page.container, "TST2B22"), false, "desmarcar TST2B22");
  assert.match(text(confirm).trim(), /Confirmar 2 veículos/, "quantidade acompanha a desmarcação");
  assert.equal(isDisabled(confirm), false, "continua liberado");

  await page.unmount();
});

test("T-32: o que o servidor recusou aparece na resposta, com o motivo", async () => {
  const page = await openLote();
  onBatch = () =>
    json(200, batchResponse([
      { processId: P1, accepted: true, verdict: "nothing_billed", checkId: "c1", status: "confirmed", legacyBilledThrough: null },
      { processId: P2, accepted: false, reason: "legacy_billed_period_evidence_changed", message: "A evidência deste processo mudou; atualize a lista." },
      { processId: P3, accepted: true, verdict: "nothing_billed", checkId: "c3", status: "confirmed", legacyBilledThrough: null },
    ]));
  await check(checkboxByName(page.container, "conferi-a-lista"), true, "Conferi a lista");

  const form = submit(page.container);
  await act(async () => {
    (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} });
  });
  await settle();

  const refused = all(page.container, (el) => (el.localName === "div" || el.localName === "DIV") && el.getAttribute("data-recusados") !== null)[0];
  assert.ok(refused, "mostra a lista de recusados");
  assert.match(text(refused), /TST2B22/, "identifica o recusado");
  assert.match(text(refused), /mudou/, "mostra o motivo do recusado");

  const summary = all(page.container, (el) => el.getAttribute("data-lote-resultado") !== null)[0];
  assert.ok(summary, "mostra o resumo");
  assert.match(text(summary), /2 veículos conferidos/, "conta os aceitos");

  // O corpo enviado carrega apenas o que a pessoa marcou, com hash e quantidade conferida.
  const posted = calls.filter((call) => call.method === "POST" && call.url.includes("/legacy-billed-periods/batch"));
  assert.equal(posted.length, 1, "um envio só");
  assert.equal(posted[0]!.body!.acknowledged_count, 3, "quantidade confirmada igual aos itens");
  assert.equal((posted[0]!.body!.items as Json[]).length, 3, "três itens no corpo");

  await page.unmount();
});

test("T-32: desmarcar tudo mantém o botão desabilitado mesmo depois de 'Conferi a lista'", async () => {
  const page = await openLote();
  for (const plate of ["TST1A11", "TST2B22", "TST3C33"]) {
    await check(includedCheckbox(page.container, plate), false, `desmarcar ${plate}`);
  }
  await check(checkboxByName(page.container, "conferi-a-lista"), true, "Conferi a lista");
  assert.equal(isDisabled(submitButton(page.container)), true, "sem item selecionado não envia");
  await page.unmount();
});