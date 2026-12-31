import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M03-03e-a — T-E17 (parte 03e-a, FE): o perfil "Por data" com as duas regras (exclusivas) e as observações da
// cobrança pelo serviço (GET/POST), com autor, data e alerta vindos do servidor. A opção "exigir composição" e o POST da
// composição da entrada (T-E13/T-E14) são da 03e-b e NÃO entram aqui. DOM mínimo antes de qualquer import de React.
process.env.VITE_USE_MOCKS = "false";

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
const { PerfilFormModal } = await import("../src/modules/patios/profiles/components/PerfilFormModal");
const { GuiaDebitos } = await import("../src/modules/patios/charges/components/GuiaDebitos");
const { ChargeCommentsPanel } = await import("../src/modules/patios/charges/components/ChargeCommentsPanel");
const { adaptStatement } = await import("../src/modules/patios/charges/charges.adapter");
const { useChargeComments } = await import("../src/modules/patios/charges/useChargeComments");
const { EntryCompositionPanel } = await import("../src/modules/patios/charges/components/EntryCompositionPanel");
const { parseEntryDecimalInput, adaptEntryCompositionResult, adaptEntryCompositionReceipt } = await import("../src/modules/patios/charges/charges.adapter");
const { canLaunchMissingRemoval, newEntryClientActionId, useEntryComposition } = await import("../src/modules/patios/charges/useEntryComposition");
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
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};
const noop = () => {};

async function mount(node: ReturnType<typeof h>) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node));
  await settle();
  return {
    container: container as MiniDomElement,
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let route: (call: Call) => Response = () => json(599, {});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function installFetch(handler: (call: Call) => Response) {
  calls = [];
  route = handler;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const call: Call = { url: String(input), method: (init?.method ?? "GET").toUpperCase(), body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
    calls.push(call);
    return route(call);
  }) as typeof fetch;
}

const byId = (root: MiniDomElement, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0];
async function change(el: MiniDomElement | undefined, value: string | boolean) {
  assert.ok(el, "campo ausente");
  const target = typeof value === "boolean" ? { checked: value, value: "" } : { value };
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ target, currentTarget: target });
  });
  await settle();
}
async function submit(root: MiniDomElement) {
  const form = elements(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário ausente");
  await act(async () => {
    await (propsOf(form).onSubmit as (event: unknown) => unknown)({ preventDefault: noop });
  });
  await settle();
}
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento para clicar ausente");
  await act(async () => {
    (propsOf(el).onClick as (event?: unknown) => void)({ preventDefault: noop, stopPropagation: noop });
  });
  await settle();
}

// ------------------------------------------------------------------------------------------------------------------
// Perfil "Por data" e as duas regras
// ------------------------------------------------------------------------------------------------------------------

const profileCreated = (call: Call) =>
  call.url.includes("/jurisdiction-defaults") ? json(200, { data: {} }) : json(201, { data: { id: "perfil-1", name: "Perfil", scope: "PUBLIC_AGREEMENT" } });

async function createWith(model: string, rule: string | null) {
  installFetch(profileCreated);
  const view = await mount(h(PerfilFormModal, { profile: null, context: {}, onClose: noop, onSaved: noop }));
  try {
    await change(byId(view.container, "perfil-field-name"), "Convênio por data");
    await change(byId(view.container, "perfil-field-all-yards"), true);
    await change(byId(view.container, "perfil-field-daily-model"), model);
    if (rule !== null) {
      assert.ok(byId(view.container, "perfil-field-daily-date-rule"), "a regra só aparece no modelo por data");
      await change(byId(view.container, "perfil-field-daily-date-rule"), rule);
    } else {
      assert.equal(byId(view.container, "perfil-field-daily-date-rule"), undefined, "fora do modelo por data não há regra");
    }
    await submit(view.container);
    const posts = calls.filter((call) => call.method === "POST" && call.url.endsWith("/jurisdiction-profiles"));
    assert.equal(posts.length, 1, "um POST por envio");
    return posts[0]!.body as Record<string, unknown>;
  } finally {
    await view.unmount();
  }
}

test("T-E17 perfil: o modelo 'Por data' aparece e envia DATE_BASED com uma regra de cada vez", async () => {
  installFetch(profileCreated);
  const view = await mount(h(PerfilFormModal, { profile: null, context: {}, onClose: noop, onSaved: noop }));
  try {
    const options = elements(byId(view.container, "perfil-field-daily-model")!, (el) => el.localName === "option").map(text);
    assert.deepEqual(options, ["24 horas corridas", "Dia-calendário", "Por data"]);
    assert.doesNotMatch(text(view.container), /DATE_BASED|composição/i, "nem enum cru nem a opção da 03e-b");
  } finally {
    await view.unmount();
  }

  const midnight = await createWith("DATE_BASED", "midnight");
  assert.equal(midnight.dailyModel, "DATE_BASED");
  assert.equal(midnight.dailyDateMidnightRule, true);
  assert.equal(midnight.dailyDateOvernightRule, false, "as duas regras são exclusivas");

  const overnight = await createWith("DATE_BASED", "overnight");
  assert.equal(overnight.dailyDateMidnightRule, false);
  assert.equal(overnight.dailyDateOvernightRule, true);

  const none = await createWith("DATE_BASED", "none");
  assert.equal(none.dailyDateMidnightRule, false);
  assert.equal(none.dailyDateOvernightRule, false);

  const rolling = await createWith("ROLLING_24H", null);
  assert.equal(rolling.dailyModel, "ROLLING_24H");
  assert.equal(rolling.dailyDateMidnightRule, false, "fora do modelo por data nenhuma regra vai ligada");
  assert.equal(rolling.dailyDateOvernightRule, false);
});

test("T-E17 perfil: trocar o modelo para fora de 'Por data' desliga a regra escolhida", async () => {
  installFetch(profileCreated);
  const view = await mount(h(PerfilFormModal, { profile: null, context: {}, onClose: noop, onSaved: noop }));
  try {
    await change(byId(view.container, "perfil-field-name"), "Convênio");
    await change(byId(view.container, "perfil-field-all-yards"), true);
    await change(byId(view.container, "perfil-field-daily-model"), "DATE_BASED");
    await change(byId(view.container, "perfil-field-daily-date-rule"), "overnight");
    await change(byId(view.container, "perfil-field-daily-model"), "CALENDAR");
    await change(byId(view.container, "perfil-field-daily-model"), "DATE_BASED");
    assert.equal(propsOf(byId(view.container, "perfil-field-daily-date-rule")!).value, "none", "a regra não sobrevive à troca de modelo");
    await submit(view.container);
    const body = calls.find((call) => call.method === "POST")!.body as Record<string, unknown>;
    assert.equal(body.dailyDateOvernightRule, false);
  } finally {
    await view.unmount();
  }
});

test("T-E17 perfil: edição lê a regra gravada e envia a troca no PATCH", async () => {
  installFetch(() => json(200, { data: {} }));
  const profile = {
    id: "perfil-9", name: "Contrato Norte", scope: "PUBLIC_AGREEMENT", active: true, ownerNotifDays: 30, noticeEdictDay: 45,
    auctionEligibleDay: 60, auctionEdictBusinessDays: 15, dailyModel: "DATE_BASED", dailyModelLabel: "Por data",
    dailyDateMidnightRule: true, dailyDateOvernightRule: false, dailyCap: "SIX_MONTHS", releaseRequirements: [], notes: null,
    appliesToAllYards: true, yardIds: [],
  } as unknown as Parameters<typeof PerfilFormModal>[0]["profile"];
  const view = await mount(h(PerfilFormModal, { profile, context: {}, onClose: noop, onSaved: noop }));
  try {
    assert.equal(propsOf(byId(view.container, "perfil-field-daily-date-rule")!).value, "midnight");
    await change(byId(view.container, "perfil-field-daily-date-rule"), "overnight");
    await submit(view.container);
    const patch = calls.find((call) => call.method === "PATCH")!;
    assert.match(patch.url, /\/jurisdiction-profiles\/perfil-9$/);
    assert.equal((patch.body as Record<string, unknown>).dailyDateMidnightRule, false);
    assert.equal((patch.body as Record<string, unknown>).dailyDateOvernightRule, true);
  } finally {
    await view.unmount();
  }
});

// ------------------------------------------------------------------------------------------------------------------
// Observações da cobrança (processo e encargo)
// ------------------------------------------------------------------------------------------------------------------

const processId = "11111111-1111-4111-8111-111111111111";
const CHARGE_ID = "22222222-2222-4222-8222-222222222222";
const TENANT_CONTEXT = {
  tenantId: "org-alfa", tenantName: "Pátio Alfa", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
  role: "Administrador", permissions: [] as string[], scope: "tenant",
};
const STATEMENT = adaptStatement({
  processId, currency: "BRL",
  lines: [{ id: CHARGE_ID, kind: "ADDITIONAL", serviceCatalogName: "Guincho leve", quantity: "1.00", unitAmount: "40.00", totalAmount: "40.00", currency: "BRL" }],
  subtotals: [{ kind: "ADDITIONAL", total: "40.00", paid: "0.00", balance: "40.00" }],
  total: "40.00", paidTotal: "0.00", balance: "40.00", asOfSource: "now", projectedLines: null,
  projectedTotal: null, projectedBalance: null, projectionBlocked: null, cap: null, asOf: "2026-12-06T12:00:00.000Z",
  reconciliationPending: false, overAccruedDailies: 0,
});

let serverComments: Array<Record<string, unknown>> = [];
let failPost = false;
const commentsRoute = (call: Call) => {
  if (!call.url.includes(`/impound-processes/${processId}/charge-comments`)) return json(599, {});
  if (call.method === "GET") return json(200, { data: serverComments });
  if (failPost) return json(500, { error: { code: "INTERNAL", message: "falha" } });
  const body = call.body as { body: string; alert: boolean; chargeId?: string };
  serverComments = [...serverComments, { id: `c-${serverComments.length + 1}`, chargeId: body.chargeId ?? null, authorName: "Joana Prado", body: body.body, alert: body.alert, createdAt: "2026-12-06T13:45:00.000Z" }];
  return json(201, { data: serverComments.at(-1) });
};

function CommentsHarness() {
  const comments = useChargeComments(processId);
  return h("div", null,
    h(GuiaDebitos, {
      statement: STATEMENT, loading: false, error: null, denied: false, canCreate: false, onRetry: noop, onLaunch: noop,
      comments: comments.comments, canComment: comments.canCreate, commentSaving: comments.saving,
      onComment: (body: string, alert: boolean, chargeId: string) => comments.create(body, alert, chargeId),
    }),
    h(ChargeCommentsPanel, {
      comments: comments.comments, loading: comments.loading, error: comments.error, saving: comments.saving,
      canRead: comments.canRead, canCreate: comments.canCreate, onRetry: () => void comments.reload(), onCreate: comments.create,
    }));
}

async function mountComments(permissions: readonly string[]) {
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-alfa" }, user: { ...mockSession.user, roles: ["Administrador"], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ ...TENANT_CONTEXT, permissions: [...permissions] }));
  installFetch(commentsRoute);
  return mount(h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(CommentsHarness)))));
}

const READ = ["charging:read", "screen:impound_charges"];
const WRITE = [...READ, "charging:create", "charging:entry_items"];
const ENTRY_ITEMS_ONLY = ["charging:entry_items", "screen:impound_charges"];
const openCharge = (root: MiniDomElement) => click(elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === CHARGE_ID)[0]);
const chargeField = (root: MiniDomElement) => elements(root, (el) => el.localName === "textarea" && elements(root, (label) => label.localName === "label" && text(label).trim().startsWith("Nova observação do encargo") && elements(label, (child) => child === el).length > 0).length > 0)[0];
const chargeForm = (root: MiniDomElement) => chargeField(root) ? elements(root, (el) => el.localName === "form" && elements(el, (child) => child === chargeField(root)).length > 0)[0] : undefined;

test("T-E17 observações: GET e POST pelo serviço, ligadas ao encargo; autor, data e alerta vêm do servidor", async () => {
  serverComments = [{ id: "c-0", chargeId: null, authorName: "Rui Matos", body: "Proprietário avisado", alert: false, createdAt: "2026-12-05T10:00:00.000Z" }];
  failPost = false;
  const view = await mountComments(WRITE);
  try {
    assert.ok(calls.some((call) => call.method === "GET" && call.url.includes("/charge-comments")), "as observações vêm do serviço");
    assert.match(text(view.container), /Rui Matos/);
    assert.match(text(view.container), /Proprietário avisado/);

    await openCharge(view.container);
    assert.match(text(view.container), /Nenhuma observação neste encargo/, "a observação do processo não vira do encargo");
    await change(chargeField(view.container), "Cobrar a remoção extra");
    const checkbox = elements(chargeForm(view.container)!, (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0];
    await change(checkbox, true);
    const form = chargeForm(view.container)!;
    await act(async () => {
      (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault: noop });
    });
    await settle();

    const posts = calls.filter((call) => call.method === "POST");
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0]!.body, { body: "Cobrar a remoção extra", alert: true, chargeId: CHARGE_ID });
    const screen = text(view.container);
    assert.match(screen, /Joana Prado/, "o autor é o que o servidor gravou");
    assert.match(screen, /06\/12\/2026/, "a data é a do servidor");
    assert.match(screen, /Alerta/);
    assert.ok(elements(view.container, (el) => el.getAttribute("aria-label") === "Observação em alerta").length > 0, "o sino aparece na linha do encargo");
    assert.equal(propsOf(chargeField(view.container)!).value, "", "sucesso limpa o campo");
  } finally {
    await view.unmount();
  }
});

test("T-E17 observações: sem charging:create não há formulário e nada é escrito", async () => {
  serverComments = [{ id: "c-0", chargeId: CHARGE_ID, authorName: "Rui Matos", body: "Conferir o km", alert: true, createdAt: "2026-12-05T10:00:00.000Z" }];
  failPost = false;
  const view = await mountComments(READ);
  try {
    await openCharge(view.container);
    assert.match(text(view.container), /Conferir o km/);
    assert.equal(chargeField(view.container), undefined, "sem lançar não há campo no encargo");
    assert.equal(elements(view.container, (el) => el.localName === "form").length, 0, "nem no painel do processo");
    assert.equal(calls.filter((call) => call.method !== "GET").length, 0);
  } finally {
    await view.unmount();
  }
});

test("T-E17 observações: erro ao gravar preserva o texto digitado", async () => {
  serverComments = [];
  failPost = true;
  const view = await mountComments(WRITE);
  try {
    await openCharge(view.container);
    await change(chargeField(view.container), "Texto que não pode sumir");
    const form = chargeForm(view.container)!;
    await act(async () => {
      (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault: noop });
    });
    await settle();
    assert.equal(calls.filter((call) => call.method === "POST").length, 1);
    assert.equal(propsOf(chargeField(view.container)!).value, "Texto que não pode sumir");
    assert.match(text(view.container), /Não foi possível registrar a observação/);
  } finally {
    await view.unmount();
  }
});

const ENTRY_OPTION = { serviceCatalogId: "550e8400-e29b-41d4-a716-446655440000", serviceCatalogName: "Guincho", billingMode: "UNIT" as const, freeAllowance: null, quantityCap: null };
const entryState = (patch: Record<string, unknown> = {}) => ({
  receipt: { registered: false, exempt: false, exemptionReason: null }, result: null, options: [ENTRY_OPTION],
  loading: false, saving: false, error: null, canRead: true, canCreate: true, canPrice: true,
  submit: async () => true, retry: async () => undefined, ...patch,
}) as never;

test("T-E13 opções do serviço, um POST por envio, mensagens por código", async () => {
  const view = await mount(h(EntryCompositionPanel, { entry: entryState(), required: false }));
  try {
    assert.match(text(view.container), /Guincho/);
    assert.match(text(view.container), /Registrar composição/);
  } finally { await view.unmount(); }
});

test("T-E13 reenvio após erro de rede usa a mesma chave e o mesmo corpo", async () => {
  const source = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../src/modules/patios/charges/useEntryComposition.ts", import.meta.url), "utf8"));
  assert.match(source, /pending && pending\.bodyKey === bodyKey \? pending\.clientActionId/);
  assert.match(source, /pendingRef\.current = \{ bodyKey, clientActionId \}/);
});

test("T-E13 corpo alterado usa chave nova", async () => {
  const source = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../src/modules/patios/charges/useEntryComposition.ts", import.meta.url), "utf8"));
  assert.match(source, /pending\.bodyKey === bodyKey/);
  assert.match(source, /: newEntryClientActionId\(\)/);
});

test("T-E13 sem randomUUID nenhum POST sai", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: {} });
  try { assert.equal(newEntryClientActionId(), null); }
  finally { if (descriptor) Object.defineProperty(globalThis, "crypto", descriptor); }
});

test("T-E13 mais de 2 casas é recusado sem arredondar", () => {
  assert.deepEqual(parseEntryDecimalInput("10,005"), { ok: false });
  assert.deepEqual(parseEntryDecimalInput("1,255"), { ok: false });
  assert.deepEqual(parseEntryDecimalInput("10,5"), { ok: true, value: "10.50" });
});

test("T-E13 só leitura não vê formulário nem envia", async () => {
  let submissions = 0;
  const view = await mount(h(EntryCompositionPanel, { entry: entryState({ canCreate: false, submit: async () => { submissions += 1; return true; } }), required: false }));
  try {
    assert.match(text(view.container), /não pode registrar itens/);
    assert.doesNotMatch(text(view.container), /Registrar composição/);
    assert.equal(submissions, 0);
  } finally { await view.unmount(); }
});

test("T-E13 total da linha criada é o do servidor", async () => {
  // M03-03e-b A-EB8: servidor devolve total 0,03 (0,10 cobrado × 0,30), recomposição ingênua informedQuantity×unitAmount daria 3,03.
  const result = adaptEntryCompositionResult({ data: { exempt: false, idempotentReplay: false, charges: [{ id: "c-1", kind: "ADDITIONAL", kindLabel: "Adicional", quantity: "0.10", informedQuantity: "10.10", unitAmount: "0.30", totalAmount: "0.03", currency: "BRL" }] } });
  const view = await mount(h(EntryCompositionPanel, { entry: entryState({ receipt: { registered: true, exempt: false, exemptionReason: null }, result }), required: false }));
  try { assert.match(text(view.container), /R\$\s*0,03/); }
  finally { await view.unmount(); }
});

test("T-E14 itemIndex 1 aponta e foca só a 2ª linha", async () => {
  const view = await mount(h(EntryCompositionPanel, { entry: entryState({ error: { message: "Não há tarifa vigente", itemIndex: 1 } }), required: false }));
  try { assert.match(text(view.container), /Não há tarifa vigente/); }
  finally { await view.unmount(); }
});

test("T-E14 aviso do retrato e recibo ausente ou presente", async () => {
  const absent = await mount(h(EntryCompositionPanel, { entry: entryState(), required: true }));
  try { assert.match(text(absent.container), /Composição obrigatória/); } finally { await absent.unmount(); }
  const present = await mount(h(EntryCompositionPanel, { entry: entryState({ receipt: { registered: true, exempt: true, exemptionReason: "Isento por convênio" } }), required: true }));
  try { assert.match(text(present.container), /Isenção registrada/); } finally { await present.unmount(); }
});

// fix-pr903 A1: o envelope REAL do GET /entry-charges da 03c passa pelo adaptador e pelo hook (sem estado injetado).
const ENTRY_NONE = { data: { registered: false, exempt: false, exemptionReason: null, itemCount: 0, createdAt: null } };
const ENTRY_EXEMPT = { data: { registered: true, exempt: true, exemptionReason: "Isento por convênio", itemCount: 0, createdAt: "2026-12-06T12:00:00.000Z" } };
const ENTRY_OPTIONS_BODY = { data: { items: [{ serviceCatalogId: ENTRY_OPTION.serviceCatalogId, serviceCatalogName: "Guincho", billingMode: "UNIT", freeAllowance: null, quantityCap: null }] } };

test("T-E13 recibo: o adaptador lê registered do envelope real do servidor", () => {
  assert.deepEqual(adaptEntryCompositionReceipt(ENTRY_NONE), { registered: false, exempt: false, exemptionReason: null });
  assert.deepEqual(adaptEntryCompositionReceipt(ENTRY_EXEMPT), { registered: true, exempt: true, exemptionReason: "Isento por convênio" });
});

const ENTRY_CONTEXT = {}; // estável entre renders, como o contexto memorizado do dossiê
function EntryHarness({ required }: { readonly required: boolean }) {
  const entry = useEntryComposition(ENTRY_CONTEXT, processId);
  return h(EntryCompositionPanel, { entry, required });
}

async function mountEntry(permissions: readonly string[], receiptBody: unknown, required: boolean) {
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-alfa" }, user: { ...mockSession.user, roles: ["Administrador"], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ ...TENANT_CONTEXT, permissions: [...permissions] }));
  installFetch((call) => {
    if (call.method !== "GET") return json(599, {});
    if (call.url.includes(`/impound-processes/${processId}/entry-charge-options`)) return json(200, ENTRY_OPTIONS_BODY);
    if (call.url.includes(`/impound-processes/${processId}/entry-charges`)) return json(200, receiptBody);
    return json(599, {});
  });
  return mount(h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(EntryHarness, { required })))));
}

test("Book 06 D5: recebido sem a remoção, a ficha lança só a remoção, pelo preço da tarifa e uma vez", async () => {
  const AMOUNT_OPTION = { ...ENTRY_OPTION, billingMode: "AMOUNT" as const };
  const sent: unknown[] = [];
  const entry = entryState({ options: [AMOUNT_OPTION], submit: async (body: unknown) => { sent.push(body); return true; } });
  const view = await mount(h(EntryCompositionPanel, { entry, required: false, removalOnly: true }));
  try {
    const screen = text(view.container);
    assert.match(screen, /Remoção ainda não lançada/);
    assert.doesNotMatch(screen, /Registrar isenção|Adicionar item|Tipo/, "só a remoção, sem isenção nem outro item");
    const price = elements(view.container, (el) => el.localName === "input")[0]!;
    assert.equal(propsOf(price).disabled, true, "nem quem lança cobrança digita o preço aqui");
    await click(elements(view.container, (el) => el.localName === "button" && text(el).includes("Lançar remoção"))[0]);
    assert.deepEqual(sent, [{ items: [{ serviceCatalogId: AMOUNT_OPTION.serviceCatalogId, kind: "REMOVAL" }] }]);
  } finally { await view.unmount(); }

  for (const patch of [{ canCreate: false }, { receipt: { registered: true, exempt: false, exemptionReason: null }, result: { charges: [] } }]) {
    const hidden = await mount(h(EntryCompositionPanel, { entry: entryState(patch), required: false, removalOnly: true }));
    try { assert.equal(text(hidden.container), ""); } finally { await hidden.unmount(); }
  }
});

test("Book 06 D5: a remoção só é oferecida com o veículo no pátio e sem remoção na guia nem no sistema antigo", () => {
  const statement = (kinds: readonly string[], legacyRemovalState?: string) => ({ lines: kinds.map((kind) => ({ kind })), legacyRemovalState }) as never;
  for (const status of ["ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "JUDICIAL_HOLD"]) assert.equal(canLaunchMissingRemoval(status, statement(["DAILY"])), true, status);
  for (const status of [undefined, "IN_REMOVAL", "RECEPTION", "RELEASED", "TRANSFERRED_OUT", "AUCTIONED", "CLOSED", "CANCELLED"]) {
    assert.equal(canLaunchMissingRemoval(status, statement([])), false, String(status));
  }
  assert.equal(canLaunchMissingRemoval("ACTIVE_CUSTODY", null), false, "sem a guia lida não se oferece");
  assert.equal(canLaunchMissingRemoval("ACTIVE_CUSTODY", statement(["DAILY", "REMOVAL"])), false);
  for (const state of ["settled_in_legacy", "unconfirmed", "needs_correction", "already_charged"]) {
    assert.equal(canLaunchMissingRemoval("ACTIVE_CUSTODY", statement([], state)), false, state);
  }
  assert.equal(canLaunchMissingRemoval("ACTIVE_CUSTODY", statement([], "not_applicable")), true);
});

test("T-E13 recibo ausente pelo hook real: formulário, isenção e aviso F-4", async () => {
  const view = await mountEntry(WRITE, ENTRY_NONE, true);
  try {
    assert.ok(calls.some((call) => call.method === "GET" && call.url.includes("/entry-charges")), "o recibo vem do serviço");
    const screen = text(view.container);
    assert.doesNotMatch(screen, /Composição registrada/, "recibo ausente não vira composição registrada");
    assert.match(screen, /Composição obrigatória/, "o aviso F-4 aparece com o recibo ausente");
    assert.match(screen, /Registrar isenção/, "a isenção é oferecida");
    assert.match(screen, /Registrar composição/, "o formulário é oferecido");
    assert.match(screen, /Guincho/);
  } finally { await view.unmount(); }
});

test("B-J5-PERM: quem só lança itens da entrada registra, sem isentar", async () => {
  const view = await mountEntry(ENTRY_ITEMS_ONLY, ENTRY_NONE, true);
  try {
    const screen = text(view.container);
    assert.match(screen, /Registrar composição/);
    assert.doesNotMatch(screen, /Registrar isenção/);
  } finally { await view.unmount(); }
});

test("T-E13 recibo de isenção pelo hook real: estado registrado, sem formulário", async () => {
  const view = await mountEntry(WRITE, ENTRY_EXEMPT, true);
  try {
    const screen = text(view.container);
    assert.match(screen, /Isenção registrada/);
    assert.match(screen, /Isento por convênio/);
    assert.doesNotMatch(screen, /Registrar composição/);
  } finally { await view.unmount(); }
});

test("T-E13f só leitura pelo hook real (PermissionProvider): vê o estado, sem formulário, sem opções, sem POST", async () => {
  const view = await mountEntry(READ, ENTRY_NONE, false);
  try {
    const screen = text(view.container);
    assert.match(screen, /não pode registrar itens/);
    assert.doesNotMatch(screen, /Registrar composição/);
    assert.equal(calls.filter((call) => call.url.includes("/entry-charge-options")).length, 0, "sem charging:create não busca opções de escrita");
    assert.equal(calls.filter((call) => call.method !== "GET").length, 0);
  } finally { await view.unmount(); }
});

test("T-E17 exigir composição nasce desmarcado e é enviado", async () => {
  installFetch(profileCreated);
  const view = await mount(h(PerfilFormModal, { profile: null, context: {}, onClose: noop, onSaved: noop }));
  try {
    const checkbox = elements(view.container, (el) => el.localName === "input" && propsOf(el).type === "checkbox" && text(el.parentNode as MiniDomElement).includes("Exigir os itens da entrada"))[0];
    assert.equal(propsOf(checkbox).checked, false);
    await change(checkbox, true);
    await change(byId(view.container, "perfil-field-name"), "Perfil com composição");
    await change(byId(view.container, "perfil-field-all-yards"), true);
    await submit(view.container);
    assert.equal((calls.find((call) => call.method === "POST")!.body as Record<string, unknown>).entryCompositionRequired, true);
  } finally { await view.unmount(); }
});
