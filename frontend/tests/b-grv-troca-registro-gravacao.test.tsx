import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-GRV-TELA-TROCA-DE-REGISTRO (F1b e F1c) — o que a pessoa digitou no registro A nunca é gravado no B. `App` real, casca real e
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
const { fixtureNavigationMenu: getMockNavigationMenu } = await import("./helpers/fixture-menu");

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
  // A tela só abre o que o servidor concede: o menu declara as mesmas telas da pessoa.
  if (call.path.startsWith("/navigation/menu")) return json(200, { data: getMockNavigationMenu().data, metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")) } });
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
  "impound:read", "release:approve", "release:process", "impound:update", "impound:inspect", "impound:transition", "impound:void", "impound:hold", "charging:read", "charging:create", "screen:impound_charges", "screen:patios:processo:fotos",
  "work_orders:read", "work_orders:cancel", "professional_statements:read", "professional_statements:create", "professional_statements:update", "platform:tenants:read", "platform:modules:manage", "checklist_runs:read", "checklist_runs:reopen",
];

let location = "";
let query = "";
let go: (to: string) => void = () => undefined;
function Probe() {
  const place = useLocation();
  location = place.pathname;
  query = place.search;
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

/** O Retirar mora no detalhe da linha: abre a linha do lançamento para vê-lo. */
const openEntry = async (root: MiniDomElement, entry: string) => {
  const row = byTag(root, "tr").filter((el) => el.getAttribute("aria-expanded") === "false" && seen(el).includes(entry));
  assert.equal(row.length, 1, `linha ${entry} fechada na lista`);
  await act(async () => row[0]!.click());
  await settle();
};

test("T-04 trocar o profissional não deixa lançamento nem ajuste do anterior", async (t) => {
  await t.test("com o novo carregando, o lançamento e o Retirar do anterior já sumiram", async () => {
    answer = statement;
    await withApp(`/fleet/statement/${A}`, async (page) => {
      await until(page, "LANÇAMENTO DE ANA");
      await openEntry(page, "LANÇAMENTO DE ANA");
      assert.equal(buttons(page, /Retirar/).length, 1, "o do anterior estava à vista antes da troca");
      hold(B);
      await choose(page, B);
      assert.equal(location, `/fleet/statement/${B}`);
      for (const leftover of buttons(page, /Retirar/)) await act(async () => leftover.click());
      await settle();
      assert.deepEqual(writes, [], "retirou um lançamento do profissional anterior");
      assert.doesNotMatch(seen(page), /LANÇAMENTO DE ANA/);
      await release(B);
      await until(page, "LANÇAMENTO DE BRUNO");
      await openEntry(page, "LANÇAMENTO DE BRUNO");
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
  // A pessoa nova só nasce com contato; o condutor não pede endereço, que é só do proprietário.
  await type(byTag(window, "select").find((el) => /^Papel/.test(text(el.parentNode as MiniDomElement).trim()))!, "DRIVER");
  await type(field(window, /^Telefone/), "11987654321");
}, /^Salvar pessoa/);
const CHARGE = inDialog("Lançar encargo manual", async (window) => {
  await type(field(window, /^Descrição/), MARK);
  await type(field(window, /^Valor unitário/), "150,00");
});
// B-SAIDA-JUDICIAL-MANDADO — a saída por ordem judicial passou a exigir um mandado guardado do veículo. Um por processo,
// para que a troca A→B possa provar que o mandado escolhido no A não atravessa nem vai na gravação do B.
const mandadoOf = (id: string): Json => ({
  id: `mandado-${id}`,
  entityType: "custody_document",
  entityId: id,
  fileName: `mandado-${id}.pdf`,
  contentType: "application/pdf",
  sizeBytes: 100,
  status: "stored",
  documentType: "mandado",
  uploadedAt: "2026-12-18T11:00:00.000Z",
});
/** GET da ficha devolve o mandado guardado do veículo como `exitDocuments` (a lista não vem mais de /attachments). */
const custodyWithMandado = (call: Call): Response | undefined => {
  const id = /^\/impound-processes\/([^/?]+)$/.exec(call.path)?.[1];
  if (call.method === "GET" && id) return json(200, { data: { ...processOf(id, "ACTIVE_CUSTODY"), exitDocuments: [mandadoOf(id)] } });
  return undefined;
};

// "Registrar saída" tem duas escolhas: a ordem judicial (o que se digita e grava aqui) e o outro destino (B-SAIDA-SEM-
// AUTORIZACAO, 3ª entrega), que exige documento guardado e o que ele é. O documento e o texto escolhidos no A não podem
// ser gravados no B (ED-6).
const EXIT = inDialog("Registrar saída do pátio", async (window) => {
  if (buttons(window, /Ordem judicial/).length > 0) await press(window, /Ordem judicial/);
  await type(field(window, /^Vara/), MARK);
  for (const label of [/^Nº do processo judicial/, /^Nome do oficial/, /^Identificação do oficial/, /^Documento da ordem/]) await type(field(window, label), "123");
  // Sem escolher o mandado (agora obrigatório) a validação trava e nada é gravado; cada mandado é um
  // rádio com `data-documento-id`, e a lista precisa carregar antes de escolher (B-SAIDA-JUDICIAL-MANDADO).
  await chooseMandado(window, mandadoOf(A).id);
});
const DOC_A = { id: "doc-a", entityType: "custody_document", entityId: A, status: "stored", documentType: "oficio", fileName: "oficio.pdf", uploadedAt: "2026-12-18T10:00:00.000Z", uploadedByName: null };
const chooseDocument = async (root: MiniDomElement, id: string) => {
  const el = elements(root, (node) => node.localName === "input" && node.getAttribute("data-documento-id") === id)[0];
  assert.ok(el, `documento ${id} não listado na janela`);
  await act(async () => (propsOf(el).onChange as () => void)());
  await settle();
};
/** Espera a lista de mandados carregar e escolhe o do veículo pelo rádio `data-documento-id`. */
const chooseMandado = async (root: MiniDomElement, id: string) => {
  await until(root, /Mandado · Guardado em/);
  await chooseDocument(root, id);
};
/** Outro destino: o documento, o número e o motivo ficam gravados no pedido; o servidor dublado aceita o ato. */
const answerOtherExit = (call: Call): Response | undefined => {
  const stmt = debtStatement(call);
  if (stmt) return stmt;
  const id = /^\/impound-processes\/([^/?]+)$/.exec(call.path)?.[1];
  if (call.method === "GET" && id) return json(200, { data: { ...processOf(id, "ACTIVE_CUSTODY"), exitDocuments: [DOC_A] } });
  const exitMatch = call.method === "POST" ? /^\/impound-processes\/([^/?]+)\/exits$/.exec(call.path) : null;
  if (exitMatch) {
    return json(201, { data: { id: "exit-a", processId: exitMatch[1], kind: "OTHER_DESTINATION", destinationType: "AUTHORITY", destinationLabel: "Órgão público", destinationRef: null, destinationYardId: null, exitAt: "2026-12-18T12:00:00.000Z", recordedAt: "2026-12-18T12:00:01.000Z", reason: MARK, courtCaseNumber: null, courtName: null, officerName: null, orderReference: null, debtOpenAmount: null, termDocumentId: null, authorizationDocumentKind: "RELEASE_DOCUMENT" } });
  }
  return undefined;
};
const OTHER_EXIT = inDialog("Registrar saída do pátio", async (window) => {
  if (buttons(window, /Outro destino/).length > 0) await press(window, /Outro destino/);
  await chooseDocument(window, DOC_A.id);
  await type(field(window, /^Número do documento/), MARK);
  await type(field(window, /^Motivo da saída/), "123");
});
/** A guia de débitos com saldo calculado: sem ela, a saída (judicial e outro destino) fica travada. */
const debtStatement = (call: Call): Response | undefined =>
  call.method === "GET" && /^\/impound-processes\/[^/]+\/charges\/statement/.test(call.path)
    ? json(200, { data: { processId: call.path.split("/")[2], lines: [], total: "150.00", paid: "0.00", paidTotal: "0.00", balance: "150.00", currency: "BRL" } })
    : undefined;
/** A ordem judicial: débito calculado e os mandados da ficha. */
const custodyWithDebt = (call: Call) => debtStatement(call) ?? custodyWithMandado(call);
const CANCEL = inDialog("Cancelar ordem de serviço", async (window) => {
  await act(async () => (propsOf(byTag(window, "input")[0]!).onChange as () => void)());
  await type(field(window, /^Motivo/), MARK);
});
/** A ficha nasce com as seções recolhidas: abre a linha da seção onde mora o botão. */
const openSection = async (root: MiniDomElement, id: string) => {
  const row = elements(root, (el) => el.localName === "button" && el.getAttribute("data-row-key") === id);
  assert.equal(row.length, 1, `seção ${id} na ficha`);
  if (row[0]!.getAttribute("aria-expanded") !== "true") await act(async () => row[0]!.click());
  await settle();
};
const opened = (label: RegExp, action: { fill: Action["fill"]; save: Action["save"] }, section?: string) => ({
  fill: async (page: MiniDomElement) => {
    if (section) await openSection(page, section);
    await press(page, label);
    await action.fill(page);
  },
  save: action.save,
});
const ACTIONS: readonly Action[] = [
  { name: "corrigir dados", ...dossier, ...opened(/^Corrigir dados/, EDIT) },
  { name: "registrar pessoa", ...dossier, ...opened(/^Registrar proprietário/, PERSON, "ident") },
  { name: "lançar valor", ...dossier, ...opened(/Lançar encargo manual/, CHARGE, "liberacao") },
  { name: "registrar saída", ...dossier, answer: custodyWithDebt, ...opened(/^Registrar saída/, EXIT) },
  { name: "registrar saída para outro destino com documento", ...dossier, answer: answerOtherExit, ...opened(/^Registrar saída/, OTHER_EXIT) },
  {
    name: "anular",
    ...dossier,
    fill: async (page) => {
      await openSection(page, "custodia");
      await type(elements(page, (el) => el.getAttribute("id") === "ato-anular-motivo")[0]!, MARK);
    },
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

// B-SAIDA-SEM-AUTORIZACAO (ED-6): o outro destino já tem os campos de documento e autorização. O documento e o texto
// escolhidos no A não podem ser gravados no B: a janela fecha na troca e nenhum pedido sai.
test("T-05b outro destino com documento aberto no A fecha ao trocar para o B e não envia nada", async () => {
  answer = answerOtherExit;
  await withApp(dossier.address(A), async (page) => {
    await until(page, dossier.shown(A));
    await settle();
    await press(page, /^Registrar saída/);
    const window = dialog(page, "Registrar saída do pátio")!;
    if (buttons(window, /Outro destino/).length > 0) await press(window, /Outro destino/);
    assert.ok(elements(window, (el) => el.getAttribute("data-campo") === "destinationType")[0], "o formulário do outro destino abre");
    await chooseDocument(window, DOC_A.id);
    await type(field(window, /^Número do documento/), MARK);
    await type(field(window, /^Motivo da saída/), MARK);
    assert.equal(typedOnScreen(page).length, 2, "o A ficou com número e motivo digitados");
    await move(dossier.address(B));
    await until(page, dossier.shown(B));
    await settle();
    assert.equal(dialog(page, "Registrar saída do pátio"), undefined, "a janela do A continuou aberta");
    assert.equal(typedOnScreen(page).length, 0, "o texto do A continuou na tela do B");
    assert.deepEqual(writes, [], "o documento ou o texto do A foi gravado no B");
  });
});

// Troca de pátio (ED-6): autorização, documento, pátio e vaga escolhidos no A não atravessam para o B. No A o mesmo gesto grava.
test("T-05d outro pátio da empresa: documento, autorização, pátio e vaga escolhidos no A não se gravam no B", async () => {
  const answerTransfer = (call: Call): Response | undefined => {
    if (call.method === "GET" && /^\/impound-processes\/[^/?]+\/yard-transfer-options$/.test(call.path)) return json(200, { data: { yards: [{ id: "patio-destino", name: "Pátio Destino", spots: [{ id: "vaga-destino", code: "D-01", vehicleClass: "CAR", covered: false }] }] } });
    const exit = call.method === "POST" ? /^\/impound-processes\/([^/?]+)\/exits$/.exec(call.path) : null;
    if (exit) return json(201, { data: { id: "troca-a", processId: exit[1], status: "IN_TRANSIT" } });
    return answerOtherExit(call);
  };
  const select = (root: MiniDomElement, label: RegExp) => byTag(root, "label").filter((el) => label.test(text(el).trim())).flatMap((el) => byTag(el, "select"))[0]!;
  const fill = async (page: MiniDomElement) => {
    await press(page, /^Registrar saída/);
    const window = dialog(page, "Registrar saída do pátio")!;
    if (buttons(window, /Outro destino/).length > 0) await press(window, /Outro destino/);
    await type(elements(window, (el) => el.getAttribute("data-campo") === "destinationType")[0]!, "SAME_TENANT_YARD");
    await settle();
    await type(select(window, /^Pátio de destino/), "patio-destino");
    await settle();
    await type(select(window, /^Vaga livre/), "vaga-destino");
    await chooseDocument(window, DOC_A.id);
    await type(field(window, /^Número do documento/), MARK);
    await type(field(window, /^Motivo da saída/), MARK);
    return window;
  };
  answer = answerTransfer;
  await withApp(dossier.address(A), async (page) => {
    await until(page, dossier.shown(A));
    await settle();
    await submit(await fill(page));
    const sent = sentTo(A).filter((call) => JSON.stringify(call.body).includes(MARK));
    assert.equal(sent.length, 1, `o gesto não gravou no A: ${JSON.stringify(writes)}`);
    assert.deepEqual([sent[0]!.body.document_id, sent[0]!.body.destination_yard_id, sent[0]!.body.destination_spot_id], [DOC_A.id, "patio-destino", "vaga-destino"]);
  });
  answer = answerTransfer;
  await withApp(dossier.address(A), async (page) => {
    await until(page, dossier.shown(A));
    await settle();
    await fill(page);
    await move(dossier.address(B));
    await until(page, dossier.shown(B));
    await settle();
    const leftover = dialog(page, "Registrar saída do pátio");
    if (leftover) await submit(leftover);
    assert.deepEqual(writes, [], "a autorização, o documento ou o destino do A foi gravado no B");
    assert.equal(leftover, undefined, "a janela do A continuou aberta no B");
    assert.equal(typedOnScreen(page).length, 0);
  });
});

// B-SAIDA-JUDICIAL-MANDADO: o mandado é mais um "o que a pessoa escolheu no A" — a troca de veículo tem de limpá-lo
// como limpa o texto. A prova é o PEDIDO: no A o mesmo gesto grava o mandado do A; no B o mandado do A não vem
// escolhido nem vai na gravação.
test("T-05c o mandado escolhido no A não fica escolhido no B", async () => {
  answer = custodyWithDebt;
  await withApp(dossier.address(A), async (page) => {
    await until(page, dossier.shown(A));
    await settle();
    await press(page, /^Registrar saída/);
    const window = dialog(page, "Registrar saída do pátio")!;
    if (buttons(window, /Ordem judicial/).length > 0) await press(window, /Ordem judicial/);
    await chooseMandado(window, mandadoOf(A).id);
    await type(field(window, /^Vara/), MARK);
    for (const label of [/^Nº do processo judicial/, /^Nome do oficial/, /^Identificação do oficial/, /^Documento da ordem/]) await type(field(window, label), "123");
    await submit(window);
    const sent = sentTo(A).filter((call) => JSON.stringify(call.body).includes(MARK));
    assert.equal(sent.length, 1, `o gesto não gravou no A: ${JSON.stringify(writes)}`);
    assert.equal((sent[0]!.body as Json).document_id, mandadoOf(A).id, "o mandado do A não foi na gravação do A");
  });
  answer = custodyWithDebt;
  await withApp(dossier.address(A), async (page) => {
    await until(page, dossier.shown(A));
    await settle();
    await press(page, /^Registrar saída/);
    const window = dialog(page, "Registrar saída do pátio")!;
    if (buttons(window, /Ordem judicial/).length > 0) await press(window, /Ordem judicial/);
    await chooseMandado(window, mandadoOf(A).id); // escolhe o mandado do A
    await move(dossier.address(B));
    await until(page, dossier.shown(B));
    await settle();
    assert.equal(dialog(page, "Registrar saída do pátio"), undefined, "a janela do A ficou aberta no B");
    assert.deepEqual(writes.filter((call) => JSON.stringify(call.body).includes(mandadoOf(A).id)), [], "o mandado do A foi gravado no B");
    // Reabre a janela no B: a lista é a do B (só o mandado do B), e nada vem selecionado.
    await press(page, /^Registrar saída/);
    const reopened = dialog(page, "Registrar saída do pátio")!;
    if (buttons(reopened, /Ordem judicial/).length > 0) await press(reopened, /Ordem judicial/);
    await until(reopened, /Mandado · Guardado em/);
    const radios = elements(reopened, (el) => el.localName === "input" && propsOf(el).type === "radio" && propsOf(el).name === "mandado");
    assert.equal(radios.length, 1, "a lista do B só tem o mandado do B");
    assert.equal(radios.some((el) => Boolean(propsOf(el).checked)), false, "o mandado do A veio escolhido no B");
  });
});

test("T-05 texto digitado no A não é gravado no B: corrigir dados, registrar pessoa, lançar valor, registrar saída (judicial e outro destino), anular, cancelar ordem de serviço, módulos", async (t) => {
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

// ── F1c: a ficha do veículo por cima do Pátio (T-06, T-22 e T-23) ───────────────────────────────────────────────
// Aqui o endereço da tela é o do pátio; o veículo vem depois do `?`, e a moldura da rota não recomeça nada.
const YARD = "33333333-3333-4333-8333-333333333333";
const inYard = (id: string) => `/patios/patios/${YARD}?dossie=${id}`;
const RUN = (id: string) => `run-${plateOf(id)}`;
/** Leituras que o teste manda falhar (trecho do endereço). */
const broken = new Set<string>();
const laudo = (id: string, done: boolean): Json => ({ id: `insp-${id}`, processId: id, inspectedAt: "2026-12-20T12:00:00.000Z", completedAt: done ? "2026-12-20T13:00:00.000Z" : null, signatureStatus: "ABSENT", bodyworkState: `Lataria de ${plateOf(id)}` });
const versionItem = (id: string, version: number): Json => ({ id: `v${version}-${id}`, version, state: version === 1 ? "ORIGINAL" : "CORRECTION", reason: version === 1 ? null : MARK, previousVersionId: null, createdAt: "2026-12-20T13:00:00.000Z", inspection: laudo(id, true), laudo: laudo(id, true) });
function yardServer(status: string) {
  broken.clear();
  let conflict = false;
  answer = (call) => {
    if (call.method === "GET" && [...broken].some((part) => call.path.endsWith(part))) return json(503, { error: { code: "IMPOUND", reason: "unavailable" } });
    if (call.method === "POST" && call.path.endsWith("/reopen")) return json(201, { data: { run: { id: "run-nova", status: "in_progress" }, answers: [], attachments: [], markers: [], acknowledgements: [], previousRunId: "run" } });
    const [, id, rest] = /^\/impound-processes\/([^/?]+)(\/.*)?$/.exec(call.path) ?? [];
    if (id !== A && id !== B) return undefined;
    if (!rest) return json(200, { data: processOf(id, status) });
    if (rest === "/checklist-runs") return json(200, { items: [{ id: RUN(id), templateId: "t", templateName: `Checklist de ${plateOf(id)}`, templateVersion: 1, role: "collection", status: "completed", startedAt: "2026-12-20T10:00:00.000Z", completedAt: "2026-12-20T10:30:00.000Z", reopenedFromRunId: null, supersededByRunId: null, currentRunId: null }] });
    if (rest === "/inspection/versions") {
      if (call.method === "GET") return json(200, { data: { currentVersion: 1, items: [] } });
      return conflict ? json(409, { error: { code: "IMPOUND", reason: "inspection_version_stale" } }) : json(201, { data: { version: versionItem(id, 2), previous: versionItem(id, 1) } });
    }
    if (rest === "/inspection" && call.method === "GET") return json(200, { inspection: laudo(id, status !== "RECEPTION"), photos: [], requiredSets: ["ROOF"], complete: status !== "RECEPTION", draftRevision: "rev-1", stages: [{ code: "ENTRY", label: "Entrada" }], positions: [{ stage: "ENTRY", code: "ROOF", label: "Teto", howTo: "Enquadre o teto.", recommended: false, compareKey: "ROOF" }] });
    if (rest === "/inspection") return json(200, { data: { ...laudo(id, false), observations: call.body.observations, draftRevision: "rev-2" } });
    return undefined;
  };
  return { refuseCorrection: () => void (conflict = true) };
}
const FICHA = "Dossiê do veículo";
const ficha = (root: MiniDomElement) => dialog(root, FICHA);
const shownIn = (root: MiniDomElement) => (ficha(root) ? seen(ficha(root)!) : "");
const plateShown = (root: MiniDomElement) => text(byTag(ficha(root)!, "h3")[0]!).trim();
const tabOpen = (root: MiniDomElement) => elements(ficha(root)!, (el) => el.getAttribute("role") === "tabpanel")[0]?.getAttribute("aria-label");
async function openYard(id: string, run: (page: MiniDomElement) => Promise<void>) {
  await withApp(inYard(id), async (page) => {
    await until(page, plateOf(id));
    await settle();
    await run(page);
  });
}
/** A troca de veículo com a mesma tela: Voltar, Avançar, link ou a vaga de trás. */
const switchTo = (id: string) => move(inYard(id));
const byId = (root: MiniDomElement, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0]!;

const CORRECT = "Corrigir a vistoria de recepção";
const REOPEN = "Reabrir checklist para correção";
const startCorrection = async (page: MiniDomElement) => {
  await press(page, /^Vistorias e correções/);
  await press(page, /^Corrigir vistoria/);
  const window = dialog(page, CORRECT)!;
  await type(elements(window, (el) => el.getAttribute("data-campo") === "bodyworkState")[0]!, "AMASSADO DO A");
  await type(byId(window, "motivo-correcao-vistoria"), MARK);
};
const saveCorrection = (page: MiniDomElement) => press(dialog(page, CORRECT)!, /^Salvar como versão 2/);

type YardWindow = { readonly name: string; readonly title: string; readonly status: string; readonly notice: RegExp | null; readonly fill: (page: MiniDomElement) => Promise<void>; readonly save: (page: MiniDomElement) => Promise<void>; readonly target: string };
const YARD_WINDOWS: readonly YardWindow[] = [
  { name: "corrigir a vistoria", title: CORRECT, status: "ACTIVE_CUSTODY", notice: /Vistoria corrigida: versão 2 gravada/, fill: startCorrection, save: saveCorrection, target: `/impound-processes/${A}/inspection/versions` },
  {
    name: "reabrir checklist",
    title: REOPEN,
    status: "ACTIVE_CUSTODY",
    notice: /Checklist reaberto para correção/,
    fill: async (page) => {
      await press(page, /^Vistorias e correções/);
      // O "Reabrir" mora no detalhe da linha do checklist, que começa fechada.
      await openEntry(page, "Preenchida pelo guincheiro");
      await press(page, /Reabrir para correção/);
      await type(byId(dialog(page, REOPEN)!, "motivo-reabertura-checklist"), MARK);
    },
    save: (page) => press(dialog(page, REOPEN)!, /Reabrir para correção/),
    target: `/mobile/checklist-runs/${RUN(A)}/reopen`,
  },
  {
    name: "lançar valor",
    title: "Lançar encargo manual",
    status: "ACTIVE_CUSTODY",
    notice: null,
    fill: async (page) => {
      await press(page, /^Débitos/);
      await press(page, /Lançar encargo manual/);
      await CHARGE.fill(page);
    },
    save: CHARGE.save,
    target: `/impound-processes/${A}/charges`,
  },
  {
    name: "recepção",
    title: "Recepção do veículo",
    status: "RECEPTION",
    notice: null,
    fill: async (page) => {
      await press(page, /^Vistorias e correções/);
      await press(page, /^Continuar vistoria/);
      await type(elements(page, (el) => el.getAttribute("data-recepcao-alvo") === "field:observations")[0]!, MARK);
    },
    // Fechar a janela grava o campo em que a pessoa está.
    save: (page) => press(dialog(page, "Recepção do veículo")!, /\|Fechar$/),
    target: `/impound-processes/${A}/inspection`,
  },
];

test("T-06 no Pátio a ficha troca limpa e não troca com janela aberta", async (t) => {
  await t.test("sem janela aberta, a do novo abre limpa: nada do anterior enquanto carrega, e a aba volta ao começo", async () => {
    yardServer("ACTIVE_CUSTODY");
    await openYard(A, async (page) => {
      await press(page, /^Vistorias e correções/);
      assert.match(shownIn(page), /Lataria de AAA1A11/);
      hold(B);
      await switchTo(B);
      assert.doesNotMatch(shownIn(page), /AAA1A11/, "a ficha do anterior ficou no endereço do novo");
      await release(B);
      await until(page, "BBB2B22");
      assert.equal(plateShown(page), "BBB2B22");
      assert.equal(tabOpen(page), "Visão Geral");
    });
  });

  await t.test("resposta do anterior chegando por último não aparece", async () => {
    yardServer("ACTIVE_CUSTODY");
    await openYard(B, async (page) => {
      hold(A);
      await switchTo(A);
      await switchTo(B);
      await until(page, "BBB2B22");
      await release(A);
      assert.equal(plateShown(page), "BBB2B22");
      assert.doesNotMatch(shownIn(page), /AAA1A11/);
    });
  });

  for (const window of YARD_WINDOWS) {
    await t.test(`${window.name}: aberta, o veículo não muda e o que foi digitado é gravado nele`, async () => {
      yardServer(window.status);
      await openYard(A, async (page) => {
        await window.fill(page);
        await switchTo(B);
        await settle();
        const kept = typedOnScreen(page).length;
        const plate = plateShown(page);
        if (kept > 0) await window.save(page);
        await settle();
        assert.deepEqual(sentTo(B), [], "o que foi digitado no A foi gravado no B");
        assert.equal(kept, 1, "o que a pessoa digitou se perdeu");
        assert.equal(plate, "AAA1A11", "a ficha trocou de veículo por baixo da janela");
        assert.deepEqual(writes.map((call) => call.path), [window.target]);
        assert.match(JSON.stringify(writes[0]!.body), new RegExp(MARK));
        assert.equal(Boolean(dialog(page, window.title)), false, "a janela fecha depois de gravar");
        if (window.notice) {
          assert.match(shownIn(page), window.notice);
          await press(page, /^Entendi/);
        }
        await until(page, "BBB2B22");
        assert.equal(plateShown(page), "BBB2B22");
        assert.doesNotMatch(shownIn(page), /AAA1A11/);
        assert.equal(typedOnScreen(page).length, 0);
        assert.equal(writes.length, 1, "abrir o novo não grava nada");
      });
    });
  }

  await t.test("desistir da janela abre a ficha do novo, sem gravar", async () => {
    yardServer("ACTIVE_CUSTODY");
    await openYard(A, async (page) => {
      await startCorrection(page);
      await switchTo(B);
      await press(dialog(page, CORRECT)!, /^Voltar/);
      await until(page, "BBB2B22");
      assert.equal(plateShown(page), "BBB2B22");
      assert.deepEqual(writes, []);
    });
  });

  await t.test("voltar para o pátio, sem outro veículo: a janela fica com o texto, e a ficha fecha depois dela", async () => {
    yardServer("ACTIVE_CUSTODY");
    await openYard(A, async (page) => {
      await startCorrection(page);
      await move(`/patios/patios/${YARD}`);
      assert.equal(typedOnScreen(page).length, 1, "o que a pessoa digitou se perdeu");
      assert.equal(plateShown(page), "AAA1A11");
      await saveCorrection(page);
      assert.match(shownIn(page), /Vistoria corrigida: versão 2 gravada/);
      await press(page, /^Entendi/);
      assert.equal(Boolean(ficha(page)), false);
      assert.deepEqual(writes.map((call) => call.path), [`/impound-processes/${A}/inspection/versions`]);
    });
  });

  await t.test("fechar a ficha com a janela aberta fecha tudo e solta", async () => {
    yardServer("ACTIVE_CUSTODY");
    await openYard(A, async (page) => {
      await startCorrection(page);
      await switchTo(B);
      await press(ficha(page)!, /\|Fechar$/);
      assert.equal(Boolean(ficha(page)), false);
      assert.equal(query, "");
      assert.deepEqual(writes, []);
      await switchTo(B);
      await until(page, "BBB2B22");
      assert.equal(plateShown(page), "BBB2B22");
      assert.equal(Boolean(dialog(page, CORRECT)), false);
    });
  });
});

test("T-22 a ficha não fica presa sem janela à vista", async (t) => {
  await t.test("correção pedida, mas sem versão lida: não há janela, e a ficha troca", async () => {
    const server = yardServer("ACTIVE_CUSTODY");
    await openYard(A, async (page) => {
      await startCorrection(page);
      server.refuseCorrection();
      await saveCorrection(page);
      broken.add(`${A}/inspection`);
      await press(dialog(page, CORRECT)!, /^Recarregar a vistoria/);
      assert.equal(Boolean(dialog(page, CORRECT)), false, "sem a versão, a janela não é desenhada");
      await switchTo(B);
      await until(page, "BBB2B22");
      assert.equal(plateShown(page), "BBB2B22");
    });
  });

  // ER-4: o aviso prende em todas as abas, então aparece em todas; e também quando a releitura falha.
  await t.test("presa pelo aviso, ele e o Entendi estão à vista em qualquer aba", async () => {
    for (const tab of ["Visão Geral", "Fotos", "Linha do Tempo", "Débitos", "Leilão/Liquidação"]) {
      yardServer("ACTIVE_CUSTODY");
      await openYard(A, async (page) => {
        await startCorrection(page);
        await saveCorrection(page);
        await press(page, new RegExp(`^${tab}`));
        assert.doesNotMatch(shownIn(page), /Vistoria corrigida/, "sem troca pendente, as outras abas ficam como sempre");
        await switchTo(B);
        assert.equal(plateShown(page), "AAA1A11");
        assert.equal(tabOpen(page), tab);
        assert.match(shownIn(page), /Vistoria corrigida: versão 2 gravada/, `presa na aba ${tab} sem dizer por quê`);
        await press(page, /^Entendi/);
        await until(page, "BBB2B22");
        assert.equal(plateShown(page), "BBB2B22");
      });
    }
  });

  await t.test("presa pelo aviso com a releitura falhando, o aviso e o Entendi continuam à vista", async () => {
    yardServer("ACTIVE_CUSTODY");
    await openYard(A, async (page) => {
      await startCorrection(page);
      await switchTo(B);
      broken.add(`/impound-processes/${A}`);
      await saveCorrection(page);
      assert.match(shownIn(page), /Não foi possível carregar o dossiê/);
      assert.match(shownIn(page), /Vistoria corrigida: versão 2 gravada/);
      await press(page, /^Entendi/);
      await until(page, "BBB2B22");
    });
  });
});

test("T-23 salva a correção com a ficha presa, o aviso fica até Entendi", async (t) => {
  await t.test("com troca pendente", async () => {
    yardServer("ACTIVE_CUSTODY");
    await openYard(A, async (page) => {
      await startCorrection(page);
      await switchTo(B);
      await saveCorrection(page);
      await settle();
      assert.equal(plateShown(page), "AAA1A11", "a ficha pulou para o B sem dizer que gravou");
      assert.equal(elements(ficha(page)!, (el) => el.hasAttribute("data-aviso-correcao")).length, 1, "um aviso só");
      assert.match(shownIn(page), /Vistoria corrigida: versão 2 gravada/);
      await press(page, /^Entendi/);
      await until(page, "BBB2B22");
      assert.equal(plateShown(page), "BBB2B22");
      assert.doesNotMatch(shownIn(page), /Vistoria corrigida/);
    });
  });

  await t.test("sem troca pendente, o aviso aparece como sempre, sem botão", async () => {
    yardServer("ACTIVE_CUSTODY");
    await openYard(A, async (page) => {
      await startCorrection(page);
      await saveCorrection(page);
      assert.match(shownIn(page), /Vistoria corrigida: versão 2 gravada/);
      assert.equal(buttons(page, /^Entendi/).length, 0);
    });
  });
});
