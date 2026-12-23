import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-TELA-TROCA-DE-REGISTRO (F1b) — o que a pessoa digitou no registro A nunca é gravado no B. `App` real, casca real e
// um servidor dublado que aceita tudo e anota: a prova é o PEDIDO enviado. Depois da troca, o teste faz o que a pessoa faria
// com o que ficou na tela (se o texto do A ainda está lá, ele salva); com o defeito, o texto do A chega ao B.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
const raf = (callback: (time: number) => void) => setTimeout(() => callback(0), 0) as unknown as number;
Object.assign(dom.win, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });
Object.assign(globalThis, { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => clearTimeout(id) });

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation, useNavigate } = await import("react-router-dom");
const { App } = await import("../src/App");
const { mockSession } = await import("../src/mocks/auth/context");

type Json = Record<string, any>;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const h = React.createElement;
const settle = async (rounds = 10) => {
  for (let round = 0; round < rounds; round += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const MARK = "DIGITADO NO REGISTRO A";

// ── o servidor: responde por registro, segura quem o teste mandar, aceita e anota toda gravação ─────────────────
type Call = { readonly method: string; readonly path: string; readonly body: Json };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let writes: Call[] = [];
let answer: (call: Call) => Response | undefined = () => undefined;
const held = new Map<string, (() => void)[]>();
/** Segura toda leitura cujo endereço contém o trecho, até `release`. */
const hold = (id: string) => void held.set(id, []);
async function release(id: string) {
  const waiting = held.get(id) ?? [];
  held.delete(id);
  for (const resolve of waiting) resolve();
  await settle();
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const form = init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : undefined;
  const call: Call = { method: init?.method ?? "GET", path: String(input).replace(/^.*\/api\/v1/, ""), body: form ?? (typeof init?.body === "string" ? JSON.parse(init.body) : {}) };
  if (call.method !== "GET") writes.push(call);
  else for (const [id, waiting] of held) if (call.path.includes(id)) await new Promise<void>((resolve) => void waiting.push(resolve));
  return answer(call) ?? json(200, { data: [], items: [] });
}) as typeof fetch;

const processOf = (id: string, status: string): Json => ({
  id,
  vehiclePlate: id === A ? "AAA1A11" : "BBB2B22",
  vehicleUnidentified: false,
  vehicleBrand: "Marca",
  vehicleModel: "Modelo",
  originAuthority: "Autoridade",
  status,
  statusLabel: status,
  enteredAt: "2026-12-10T11:00:00.000Z",
  yardId: null,
});
const custody = (call: Call) => {
  const id = /^\/impound-processes\/([^/?]+)$/.exec(call.path)?.[1];
  if (call.method === "GET" && id) return json(200, { data: processOf(id, "ACTIVE_CUSTODY") });
  return undefined;
};
const ledger = (id: string) => {
  const name = id === A ? "ANA" : "BRUNO";
  const entry = { id: `e-${name}`, group_id: `grupo-${name}`, operator_profile_id: id, entry_type: "adjustment", direction: "debit", description: `LANÇAMENTO DE ${name}`, amount: 77, installment_number: 1, installment_total: 1, due_date: "2026-12-01", running_balance: 10, status: "pending" };
  return json(200, { data: { operator_profile_id: id, professional_name: name, summary: { current_balance: 10, count: 1 }, items: [entry], pagination: { total: 1, limit: 100, offset: 0 } } });
};
const statement = (call: Call) => {
  if (call.method !== "GET") return undefined;
  if (call.path.startsWith("/professional-statements?")) return ledger(call.path.includes(A) ? A : B);
  if (call.path.startsWith("/operator-profiles")) return json(200, { data: [{ id: A, displayName: "ANA", isActive: true }, { id: B, displayName: "BRUNO", isActive: true }], pagination: { total: 2 } });
  return undefined;
};

// ── a tela ──────────────────────────────────────────────────────────────────────────────────────────────────────
const permissions = [
  ...new Set([...fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8").matchAll(/"([a-z_]+[:.][a-zA-Z_:.]+)"/g)].map((match) => match[1]!)),
  "impound:read", "impound:update", "impound:inspect", "impound:transition", "impound:void", "impound:hold", "charging:read", "charging:create", "screen:impound_charges", "screen:patios:processo:fotos",
  "work_orders:read", "work_orders:cancel", "professional_statements:read", "professional_statements:create", "professional_statements:update", "platform:tenants:read", "platform:modules:manage",
];

let location = "";
let go: (to: string) => void = () => undefined;
function Probe() {
  location = useLocation().pathname;
  go = useNavigate();
  return null;
}
async function withApp(address: string, run: (page: MiniDomElement) => Promise<void>) {
  const platform = address.startsWith("/platform/");
  writes = [];
  held.clear();
  dom.storage.clear();
  dom.doc.activeElement = dom.doc.body;
  dom.storage.set("erp-techsolutions.auth-session", JSON.stringify({ ...mockSession, provider: "local-jwt", accessToken: "tok", refreshToken: "ref", tenant: { id: "org-1", name: "Org 1" }, mustChangePassword: false, user: { ...mockSession.user, roles: [platform ? "Super Admin" : "Gestor"], backendRoles: [platform ? "platform_admin" : "manager"], permissions } }));
  if (!platform) dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Org 1", tenantStatus: "active", branchId: "org-1", branchName: "Org 1", role: "Gestor", permissions, enabledModules: [], scope: "tenant" }));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [address] }, h(App), h(Probe)) as never));
    await run(container);
  } finally {
    for (const id of [...held.keys()]) await release(id);
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    answer = () => undefined;
  }
}
const seen = (root: MiniDomElement) => text(root).replace(/\s+/g, " ");
async function until(root: MiniDomElement, what: string | RegExp, limitMs = 60_000) {
  const shown = () => (typeof what === "string" ? seen(root).includes(what) : what.test(seen(root)));
  for (const limit = Date.now() + limitMs; !shown() && Date.now() < limit; ) await settle(1);
  assert.ok(shown(), `não apareceu ${what} em ${location}: ${seen(root).slice(0, 500)}`);
}
const move = async (to: string) => {
  await act(async () => go(to));
  await settle();
};
const byTag = (root: MiniDomElement, tag: string) => elements(root, (el) => el.localName === tag);
const buttons = (root: MiniDomElement, label: RegExp) => byTag(root, "button").filter((el) => label.test(`${text(el).trim()}|${el.getAttribute("aria-label") ?? ""}`));
async function press(root: MiniDomElement, label: RegExp) {
  const el = buttons(root, label)[0];
  assert.ok(el, `botão ${label} ausente: ${seen(root).slice(0, 700)}`);
  assert.equal(Boolean(propsOf(el).disabled), false, `botão ${label} desabilitado`);
  await act(async () => el.click());
  await settle();
}
const dialog = (root: MiniDomElement, title: string) => elements(root, (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-label") === title)[0];
/** O campo pelo texto do rótulo que o envolve. */
function field(root: MiniDomElement, label: RegExp): MiniDomElement {
  const found = byTag(root, "label").filter((el) => label.test(text(el).trim())).flatMap((el) => elements(el, (item) => item.localName === "input" || item.localName === "textarea"))[0];
  assert.ok(found, `campo ${label} ausente`);
  return found;
}
const type = (el: MiniDomElement, value: string) => act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }));
const typedOnScreen = (root: MiniDomElement) => elements(root, (el) => (el.localName === "input" || el.localName === "textarea") && propsOf(el).value === MARK);
async function submit(root: MiniDomElement) {
  await act(async () => (propsOf(byTag(root, "form")[0]!).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}
const sentTo = (id: string) => writes.filter((call) => call.path.includes(id) || JSON.stringify(call.body).includes(id));

// ── T-04 e T-09: o extrato do profissional ──────────────────────────────────────────────────────────────────────
const professional = (root: MiniDomElement) => elements(root, (el) => el.localName === "select" && el.getAttribute("aria-label") === "Selecionar profissional")[0]!;
const choose = async (root: MiniDomElement, id: string) => {
  await type(professional(root), id);
  await settle();
};

test("T-04 trocar o profissional não deixa lançamento nem ajuste do anterior", async (t) => {
  await t.test("com o novo carregando, o lançamento e o Retirar do anterior já sumiram", async () => {
    answer = statement;
    await withApp(`/fleet/statement/${A}`, async (page) => {
      await until(page, "LANÇAMENTO DE ANA");
      hold(B);
      await choose(page, B);
      assert.equal(location, `/fleet/statement/${B}`);
      for (const leftover of buttons(page, /Retirar/)) await act(async () => leftover.click());
      await settle();
      assert.deepEqual(writes, [], "retirou um lançamento do profissional anterior");
      assert.doesNotMatch(seen(page), /LANÇAMENTO DE ANA/);
      await release(B);
      await until(page, "LANÇAMENTO DE BRUNO");
      assert.equal(buttons(page, /Retirar/).length, 1, "o do novo pode ser retirado");
    });
  });

  await t.test("resposta do anterior chegando por último não aparece", async () => {
    answer = statement;
    await withApp(`/fleet/statement/${B}`, async (page) => {
      await until(page, "LANÇAMENTO DE BRUNO");
      hold(A);
      await move(`/fleet/statement/${A}`);
      await move(`/fleet/statement/${B}`);
      await until(page, "LANÇAMENTO DE BRUNO");
      await release(A);
      assert.doesNotMatch(seen(page), /LANÇAMENTO DE ANA/);
      assert.match(seen(page), /LANÇAMENTO DE BRUNO/);
    });
  });

  await t.test("o ajuste aberto fecha e não é gravado no novo", async () => {
    answer = statement;
    await withApp(`/fleet/statement/${A}`, async (page) => {
      await until(page, "LANÇAMENTO DE ANA");
      await press(page, /Novo ajuste/);
      const window = dialog(page, "Novo ajuste no extrato")!;
      await type(field(window, /^Valor total/), "250,00");
      await type(field(window, /^Descrição/), MARK);
      await move(`/fleet/statement/${B}`);
      const leftover = dialog(page, "Novo ajuste no extrato");
      if (leftover) await submit(leftover);
      assert.deepEqual(writes, [], "o ajuste digitado para o anterior foi gravado no novo");
      assert.equal(Boolean(leftover), false, "a janela do anterior continuou aberta");
    });
  });
});

test("T-09 trocado o profissional pelo seletor, o foco fica no seletor; pelo endereço, não", async () => {
  answer = statement;
  await withApp(`/fleet/statement/${A}`, async (page) => {
    await until(page, "LANÇAMENTO DE ANA");
    assert.equal(dom.doc.activeElement === professional(page), false, "abrir a tela não rouba o foco");
    const before = professional(page);
    before.focus();
    await choose(page, B);
    assert.equal(professional(page) === before, false, "a tela recomeçou");
    assert.equal(dom.doc.activeElement === professional(page), true, "quem usa as setas do teclado perdeu o seletor");
    dom.doc.activeElement = dom.doc.body;
    await move(`/fleet/statement/${A}`);
    assert.equal(dom.doc.activeElement === professional(page), false, "pelo endereço, o foco não vai para o seletor");
  });
});

// ── T-05: cada ação que grava ───────────────────────────────────────────────────────────────────────────────────
type Action = {
  readonly name: string;
  readonly address: (id: string) => string;
  readonly answer: (call: Call) => Response | undefined;
  readonly shown: (id: string) => string | RegExp;
  readonly fill: (page: MiniDomElement) => Promise<void>;
  /** Salva o que ficou na tela, onde ele estiver. */
  readonly save: (page: MiniDomElement) => Promise<void>;
};
const plateOf = (id: string) => (id === A ? "AAA1A11" : "BBB2B22");
const dossier = { address: (id: string) => `/patios/processos/${id}`, answer: custody, shown: plateOf } as const;
const inDialog = (title: string, fill: (window: MiniDomElement) => Promise<void>, button?: RegExp) => ({
  fill: async (page: MiniDomElement) => fill(dialog(page, title)!),
  save: async (page: MiniDomElement) => (button ? press(dialog(page, title)!, button) : submit(dialog(page, title)!)),
});
const EDIT = inDialog("Corrigir dados do processo", (window) => type(field(window, /^Nome do proprietário/), MARK));
const PERSON = inDialog("Registrar pessoa", async (window) => {
  await type(field(window, /^Nome/), MARK);
  await type(field(window, /^Documento/), "12345678909");
}, /^Salvar pessoa/);
const CHARGE = inDialog("Lançar encargo manual", async (window) => {
  await type(field(window, /^Descrição/), MARK);
  await type(field(window, /^Valor unitário/), "150,00");
});
const EXIT = inDialog("Registrar saída do pátio", (window) => type(field(window, /^Motivo/), MARK));
const CANCEL = inDialog("Cancelar ordem de serviço", async (window) => {
  await act(async () => (propsOf(byTag(window, "input")[0]!).onChange as () => void)());
  await type(field(window, /^Motivo/), MARK);
});
const opened = (label: RegExp, action: { fill: Action["fill"]; save: Action["save"] }) => ({
  fill: async (page: MiniDomElement) => {
    await press(page, label);
    await action.fill(page);
  },
  save: action.save,
});
const ACTIONS: readonly Action[] = [
  { name: "corrigir dados", ...dossier, ...opened(/^Corrigir dados/, EDIT) },
  { name: "registrar pessoa", ...dossier, ...opened(/^Registrar proprietário/, PERSON) },
  { name: "lançar valor", ...dossier, ...opened(/Lançar encargo manual/, CHARGE) },
  { name: "registrar saída", ...dossier, ...opened(/^Registrar saída/, EXIT) },
  {
    name: "anular",
    ...dossier,
    fill: (page) => type(elements(page, (el) => el.getAttribute("id") === "ato-anular-motivo")[0]!, MARK),
    save: (page) => press(page, /\|Anular processo$/),
  },
  {
    name: "cancelar ordem de serviço",
    address: (id) => `/work-orders/${id}`,
    answer: (call) => {
      const id = /^\/work-orders\/([^/?]+)$/.exec(call.path)?.[1];
      return call.method === "GET" && id ? json(200, { data: { id, code: `OS-${plateOf(id)}`, title: "Reboque", status: "open", priority: "high", createdAt: "2026-12-10T11:00:00.000Z" } }) : undefined;
    },
    shown: (id) => `OS-${plateOf(id)}`,
    fill: async (page) => {
      await press(page, /\|Mais ações$/);
      await press(page, /^Cancelar/);
      await CANCEL.fill(page);
    },
    save: CANCEL.save,
  },
];

test("T-05 texto digitado no A não é gravado no B: corrigir dados, registrar pessoa, lançar valor, registrar saída, anular, cancelar ordem de serviço, módulos", async (t) => {
  for (const action of ACTIONS) {
    await t.test(action.name, async () => {
      answer = action.answer;
      // Controle: no próprio A, o mesmo gesto grava no A o que foi digitado (senão o teste não provaria nada).
      await withApp(action.address(A), async (page) => {
        await until(page, action.shown(A));
        await settle();
        await action.fill(page);
        await action.save(page);
        assert.equal(sentTo(A).filter((call) => JSON.stringify(call.body).includes(MARK)).length, 1, `o gesto não gravou no A: ${JSON.stringify(writes)}`);
      });
      answer = action.answer;
      await withApp(action.address(A), async (page) => {
        await until(page, action.shown(A));
        await settle();
        await action.fill(page);
        assert.equal(typedOnScreen(page).length, 1);
        await move(action.address(B));
        await until(page, action.shown(B));
        await settle();
        const leftover = typedOnScreen(page).length;
        if (leftover > 0) await action.save(page);
        assert.deepEqual(writes.filter((call) => JSON.stringify(call.body).includes(MARK)), [], "o texto digitado no A foi gravado no B");
        assert.equal(leftover, 0, "o texto do A continuou na tela do B");
        assert.equal(elements(page, (el) => el.getAttribute("role") === "dialog").length, 0, "a janela do A continuou aberta");
      });
    });
  }

  await t.test("módulos da organização", async () => {
    const catalog = (enabled: string) => ["dashboard", "work_orders", "patios"].map((key) => ({ key, name: `Módulo ${key}`, description: "x", category: "MVP", availableInPlan: true, status: key === enabled ? "enabled" : "disabled" }));
    answer = (call) => {
      const [, id, rest] = /^\/platform\/tenants\/([^/?]+)(?:\/(\w+))?$/.exec(call.path) ?? [];
      if (!id) return undefined;
      const organization = { id, name: id === A ? "Empresa A" : "Empresa B", slug: "x", status: "active", createdAt: "2026-11-27T12:00:00.000Z", system: false, group: null, setup: { complete: true, missing: [] } };
      if (rest === "modules") return json(200, { data: catalog(id === A ? "dashboard" : "patios") });
      if (rest === "detail") return json(200, { data: { ...organization, moduleCount: 1, modules: [], users: [], subscription: null } });
      return json(200, { data: organization });
    };
    await withApp(`/platform/tenants/${A}/modules`, async (page) => {
      await until(page, "Empresa A");
      // Só a lista de módulos do B atrasa; o resto dele já respondeu.
      hold(`${B}/modules`);
      await move(`/platform/tenants/${B}/modules`);
      // Se a tela do A ficou, a pessoa consegue salvar.
      if (buttons(page, /Salvar alterações/).length > 0) await press(page, /Salvar alterações/);
      assert.deepEqual(sentTo(B), [], "a lista de módulos do A foi gravada no B");
      assert.doesNotMatch(seen(page), /Empresa A/, "a organização anterior continuou na tela");
      await release(`${B}/modules`);
      await until(page, "Empresa B");
      await press(page, /Salvar alterações/);
      assert.equal(sentTo(B).length, 1);
      assert.match(JSON.stringify(sentTo(B)[0]!.body), /patios/);
      assert.doesNotMatch(JSON.stringify(sentTo(B)[0]!.body), /dashboard/);
    });
  });
});

// ── T-21: a recepção aberta na página da ficha ──────────────────────────────────────────────────────────────────
// O T-REC-04g prova a peça sozinha: fora da casca, a janela aberta para o A continua do A. No sistema montado a página
// recomeça; o que ainda não tinha sido salvo se perde, o que já estava salvo fica no A, e nada vai para o B.
test("T-21 na página da ficha, trocar de veículo com a recepção aberta não grava no novo e guarda o que já estava salvo", async () => {
  const drafts: Record<string, Json> = Object.fromEntries([A, B].map((id) => [id, { id: `insp-${id}`, processId: id, inspectedAt: "2026-12-20T12:00:00.000Z", signatureStatus: "ABSENT", bodyworkState: `Lataria de ${plateOf(id)}` }]));
  answer = (call) => {
    const [, id, rest] = /^\/impound-processes\/([^/?]+)(\/.*)?$/.exec(call.path) ?? [];
    if (!id || !drafts[id]) return undefined;
    if (!rest) return json(200, { data: processOf(id, "RECEPTION") });
    if (rest === "/inspection/photos") return json(503, { error: { code: "IMPOUND", reason: "unavailable" } });
    if (rest === "/inspection" && call.method === "PUT") {
      if ("paint_state" in call.body) drafts[id] = { ...drafts[id], paintState: call.body.paint_state };
      if ("observations" in call.body) drafts[id] = { ...drafts[id], observations: call.body.observations };
      return json(200, { data: { ...drafts[id], draftRevision: "rev-2" } });
    }
    if (rest === "/inspection") return json(200, { inspection: drafts[id], photos: [], requiredSets: ["ROOF"], complete: false, draftRevision: "rev-1", stages: [{ code: "ENTRY", label: "Entrada" }], positions: [{ stage: "ENTRY", code: "ROOF", label: "Teto", howTo: "Enquadre o teto.", recommended: false, compareKey: "ROOF" }] });
    if (rest === "/inspection/versions") return json(200, { data: { currentVersion: 1, items: [] } });
    return undefined;
  };
  const target = (root: MiniDomElement, name: string) => elements(root, (el) => el.getAttribute("data-recepcao-alvo") === name)[0]!;
  const reception = (root: MiniDomElement) => dialog(root, "Recepção do veículo");
  await withApp(`/patios/processos/${A}#vistoria-fotos`, async (page) => {
    await until(page, "Continuar vistoria");
    await press(page, /^Continuar vistoria/);
    const window = reception(page)!;
    await type(target(window, "field:paintState"), "PINTURA SALVA NO A");
    await act(async () => (propsOf(target(window, "field:paintState")).onBlur as () => void)());
    await settle();
    const file = new File([new Uint8Array([1, 2, 3])], "foto.jpg", { type: "image/jpeg" });
    await act(async () => (propsOf(byTag(target(window, "photo:ROOF"), "input")[0]!).onChange as (event: unknown) => void)({ target: { files: [file], value: "x" } }));
    await settle();
    assert.equal(buttons(window, /Tentar de novo: Teto/).length, 1, "a foto falhou e ficou oferecida no A");
    await type(target(window, "field:observations"), MARK);
    const before = writes.length;

    await move(`/patios/processos/${B}#vistoria-fotos`);
    await until(page, "BBB2B22");
    assert.equal(Boolean(reception(page)), false, "a janela do A ficou aberta no endereço do B");
    assert.deepEqual(writes.slice(before), [], "a troca não grava nada");
    assert.deepEqual(sentTo(B), [], "nada do A foi para o B");
    await press(page, /^Continuar vistoria/);
    assert.equal(propsOf(target(reception(page)!, "field:bodyworkState")).value, "Lataria de BBB2B22");
    assert.equal(typedOnScreen(page).length, 0);
    assert.equal(buttons(page, /Tentar de novo: Teto/).length, 0, "a foto que falhou no A não é oferecida no B");

    await move(`/patios/processos/${A}#vistoria-fotos`);
    await until(page, "AAA1A11");
    await press(page, /^Continuar vistoria/);
    assert.equal(propsOf(target(reception(page)!, "field:paintState")).value, "PINTURA SALVA NO A", "o que já estava salvo reaparece no A");
    assert.equal(typedOnScreen(page).length, 0, "o que não tinha sido salvo se perde, como ao sair para a lista");
    assert.deepEqual(sentTo(B), []);
  });
});
