import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";
import { abrirTodas } from "./helpers/abrir-todas";

// B-LEG-M07-05 (05c) — a nota lançada à mão, no painel REAL, contra um "servidor" que guarda a nota por chave de tentativa.
// O que se prova pela porta da interface: a justificativa e a identificação são exigidas; o corpo é o do contrato; repetir
// depois de uma queda usa a mesma chave e os mesmos dados; quem só consulta não escreve; nenhum valor aparece; a nota
// anulada fica na lista e não recebe mais nada.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ManualNotesPanel } = await import("../src/modules/finance/fiscal-documents/components/ManualNotesPanel");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { VehicleDossieModal } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
const { todayInSaoPaulo } = await import("../src/modules/finance/fiscal-documents/manual-notes.labels");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const READ = ["fiscal_documents:read"];
const EMIT = ["fiscal_documents:issue", "screen:patios:processo:nfse"];
const WRITE = [...READ, ...EMIT];
const BASE = "/impound-processes/proc-1/manual-fiscal-documents";
const KEY = "3526121234567800019955001000001234100000123" + "4";
const WHY = "Nota emitida no site da prefeitura antes do sistema.";

type Note = {
  id: string;
  documentType: string;
  documentNumber: string;
  issueDate: string;
  documentUrl: string | null;
  status: string;
  voidedAt: string | null;
  createdAt: string;
  justification?: string;
  notes?: string;
  voidReason?: string;
};
type StoredFile = { id: string; fileName: string; sizeBytes: number; status: string };
type Call = { readonly method: string; readonly path: string; readonly body: Record<string, unknown> };
let notes: Note[] = [];
let files: Record<string, StoredFile[]> = {};
let byKey = new Map<string, Note>();
const calls: Call[] = [];
let override: ((call: Call) => Response | Promise<Response> | undefined) | undefined;

const note = (id: string, over: Partial<Note> = {}): Note => ({ id, documentType: "NFSE", documentNumber: "1234", issueDate: "2026-12-20", documentUrl: null, status: "REGISTERED", voidedAt: null, createdAt: "2026-12-21T15:00:00.000Z", ...over });
const PROCESS = { id: "proc-1", vehiclePlate: "TST0A00", vehicleBrand: "MARCA", vehicleModel: "MODELO", yardId: "yard-1", profileId: "p-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento", enteredAt: "2026-12-10T10:00:00.000Z", createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z", custodySeqHead: 1 };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, reason: string) => json(status, { error: { code: "FISCAL", reason, message: "x" } });
function reset(initial: Note[] = [], stored: Record<string, StoredFile[]> = {}) {
  notes = initial;
  files = stored;
  byKey = new Map();
  override = undefined;
  calls.length = 0;
}
/** O que o servidor faz com o lançamento: a mesma chave devolve a mesma nota. */
function register(call: Call): Note {
  const key = String(call.body.client_action_id);
  const known = byKey.get(key);
  if (known) return known;
  const created = note(`nota-${notes.length + 1}`, { documentType: String(call.body.documentType), documentNumber: String(call.body.documentNumber), issueDate: String(call.body.issueDate), documentUrl: (call.body.documentUrl as string | undefined) ?? null });
  byKey.set(key, created);
  notes = [created, ...notes];
  return created;
}
globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost");
  const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : typeof init.body === "string" ? JSON.parse(init.body) : {};
  const call: Call = { method: init.method ?? "GET", path: url.pathname.replace(/^.*\/api\/v1/, ""), body };
  calls.push(call);
  const custom = await override?.(call);
  if (custom) return custom;
  if (call.path === BASE) return call.method === "POST" ? json(201, { data: { ...register(call), replayed: false } }) : json(200, { data: notes });
  const [, id, action, fileId] = /manual-fiscal-documents\/([^/]+)\/(void|files)(?:\/([^/]+))?$/.exec(call.path) ?? [];
  if (id && action === "void") {
    notes = notes.map((item) => (item.id === id ? { ...item, status: "VOIDED", voidedAt: "2026-12-22T12:00:00.000Z" } : item));
    return json(200, { data: { ...notes.find((item) => item.id === id)!, replayed: false } });
  }
  if (id && action === "files" && fileId) return new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } });
  if (id && action === "files") {
    if (call.method === "GET") return json(200, { data: files[id] ?? [] });
    const file = call.body.file as File;
    const stored = { id: `arq-${(files[id]?.length ?? 0) + 1}`, fileName: file.name, sizeBytes: file.size, status: "stored" };
    files = { ...files, [id]: [...(files[id] ?? []), stored] };
    return json(201, { data: stored });
  }
  if (call.path === "/impound-processes/proc-1") return json(200, { data: PROCESS });
  return refuse(404, "not_found");
}) as typeof fetch;
const posts = (suffix = "") => calls.filter((call) => call.method === "POST" && call.path.endsWith(suffix));

async function mount(permissions: readonly string[] = WRITE, props: Record<string, unknown> = {}, screen?: React.ReactElement) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-teste" }, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-teste", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions, enabledModules: ["dashboard", "finance", "patios"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/processos/proc-1"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, screen ?? h(ManualNotesPanel, { processId: "proc-1", ...props })))))));
  await settle();
  if (await abrirTodas(container, act)) await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
const buttons = (root: MiniDomNode, pattern: RegExp) => elements(root, (el) => el.localName === "button" && pattern.test(text(el).trim()));
const one = (root: MiniDomNode, pattern: RegExp) => {
  const found = buttons(root, pattern);
  assert.equal(found.length, 1, `esperava 1 botão ${pattern}, achei ${found.length}`);
  return found[0]!;
};
const dialogOf = () => elements(dom.doc.body, (el) => el.getAttribute("role") === "dialog")[0];
const row = (root: MiniDomNode, id: string) => elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === id)[0];
const noticeOf = (root: MiniDomNode) => elements(root, (el) => el.hasAttribute("data-aviso-nota")).map(text).join("");
async function press(el: MiniDomElement | undefined, wait = true) {
  assert.ok(el, "elemento a acionar não encontrado");
  assert.notEqual(propsOf(el).disabled, true, `"${text(el)}" está desabilitado`);
  await act(async () => void (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  if (wait) await settle();
}
const control = (name: string) => elements(dialogOf()!, (el) => propsOf(el).name === name)[0]!;
async function fill(name: string, value: string | File[]) {
  const target = typeof value === "string" ? { value } : { files: value, value: "" };
  await act(async () => void (propsOf(control(name)).onChange as (event: unknown) => void)({ target, currentTarget: target }));
}
async function submit(wait = true) {
  const form = elements(dialogOf()!, (el) => el.localName === "form")[0]!;
  await act(async () => void (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  if (wait) await settle();
}
async function openRegister(container: MiniDomNode) {
  await press(one(container, /^Lançar nota à mão$/));
  assert.ok(dialogOf(), "a janela abriu");
}
async function fillValid() {
  await fill("numero", "4321");
  await fill("emissao", "2026-12-20");
  await fill("chave", KEY.replace(/(.{4})/g, "$1 "));
  await fill("justificativa", WHY);
}

test("P-NOTA-A-MAO-DETALHE: abre a justificativa, a observação e o motivo da anulação da nota", async () => {
  reset([
    note("nota-anulada", {
      status: "VOIDED", voidedAt: "2026-12-22T12:00:00.000Z", justification: WHY,
      notes: "Conferida com o documento da prefeitura.", voidReason: "Lançamento em duplicidade.",
    }),
    note("nota-ativa", { documentNumber: "1235" }),
  ]);
  const { container, unmount } = await mount(READ);
  try {
    assert.doesNotMatch(text(container), /Lançamento em duplicidade/);
    await press(row(container, "nota-anulada"));
    assert.match(text(container), /Justificativa do lançamento.*Nota emitida no site da prefeitura/);
    assert.match(text(container), /Observação.*Conferida com o documento da prefeitura/);
    assert.match(text(container), /Motivo da anulação.*Lançamento em duplicidade/);
    await press(row(container, "nota-ativa"));
    assert.doesNotMatch(text(container), /Conferida com o documento da prefeitura|Lançamento em duplicidade/);
  } finally {
    await unmount();
  }
});

test("lança com chave de acesso: o corpo é o do contrato, a nota aparece identificada como lançada à mão e sem valor", async () => {
  reset();
  const { container, unmount } = await mount();
  try {
    assert.match(text(container), /Nenhuma nota lançada à mão/);
    await openRegister(container);
    await fillValid();
    await submit();
    assert.equal(posts().length, 1);
    const { client_action_id: action, ...body } = posts()[0]!.body;
    assert.deepEqual(body, { documentType: "NFSE", documentNumber: "4321", issueDate: "2026-12-20", accessKey: KEY, justification: WHY });
    assert.ok(typeof action === "string" && action.length >= 8);
    assert.equal(dialogOf(), undefined, "a janela fecha");
    assert.match(noticeOf(container), /Nota nº 4321 lançada à mão\./);
    assert.match(text(row(container, "nota-1")!), /4321.*20\/12\/2026.*Lançada à mão.*Registrada/);
    assert.match(text(container), /Chave de acesso guardada com a nota/);
    assert.doesNotMatch(text(container), /R\$|[Vv]alor/, "o servidor não devolve valor: a tela não mostra nenhum");
  } finally {
    await unmount();
  }
});

test("lança com link: vai só o link, e o detalhe abre o link em outra aba", async () => {
  reset();
  const { container, unmount } = await mount();
  try {
    await openRegister(container);
    await fillValid();
    await fill("tipo", "CTE");
    await fill("identificar", "documentUrl");
    await fill("link", "https://nfse.exemplo.gov.br/nota/1");
    await fill("observacao", "Nota do guincho");
    await submit();
    const body = posts()[0]!.body;
    assert.equal(body.documentType, "CTE");
    assert.equal(body.documentUrl, "https://nfse.exemplo.gov.br/nota/1");
    assert.equal(body.notes, "Nota do guincho");
    assert.ok(!("accessKey" in body), "chave e link nunca vão juntos");
    const link = elements(container, (el) => el.localName === "a")[0]!;
    assert.equal(link.getAttribute("href"), "https://nfse.exemplo.gov.br/nota/1");
    assert.equal(link.getAttribute("rel"), "noopener noreferrer");
  } finally {
    await unmount();
  }
});

test("falta de dado para na tela, no campo certo e sem pedido", async () => {
  const cases: [string, string, RegExp][] = [
    ["justificativa", "curta", /justificativa, de 10 a 500/],
    ["numero", "12A", /número/i],
    ["emissao", "", /data/i],
    ["emissao", `${Number(todayInSaoPaulo().slice(0, 4)) + 1}-01-01`, /data/i],
    ["chave", "123", /44/],
  ];
  for (const [name, value, message] of cases) {
    reset();
    const { container, unmount } = await mount();
    try {
      await openRegister(container);
      await fillValid();
      await fill(name, value);
      await submit();
      assert.equal(posts().length, 0, `${name}: nada foi enviado`);
      assert.equal(control(name).getAttribute("aria-invalid"), "true", `${name}: o campo fica marcado`);
      const alert = elements(dialogOf()!, (el) => el.getAttribute("role") === "alert");
      assert.equal(alert.length, 1);
      assert.match(text(alert[0]!), message);
    } finally {
      await unmount();
    }
  }
});

test("a recusa do servidor vai para o campo dela, e os dados digitados ficam", async () => {
  reset();
  const { container, unmount } = await mount();
  try {
    override = (call) => (call.method === "POST" ? refuse(409, "duplicate_access_key") : undefined);
    await openRegister(container);
    await fillValid();
    await submit();
    assert.equal(control("chave").getAttribute("aria-invalid"), "true");
    assert.match(text(dialogOf()!), /Já existe uma nota com esta chave/);
    assert.equal(propsOf(control("numero")).value, "4321");
    override = (call) => (call.method === "POST" ? refuse(422, "justification_sensitive") : undefined);
    await submit();
    assert.equal(control("justificativa").getAttribute("aria-invalid"), "true");
    assert.match(text(dialogOf()!), /Não escreva CPF/);
  } finally {
    await unmount();
  }
});

test("a resposta caiu: não diz que falhou, trava os campos e repete com a mesma chave — uma nota só", async () => {
  reset();
  const { container, unmount } = await mount();
  try {
    let first = true;
    override = (call) => {
      if (call.method !== "POST" || !first) return undefined;
      first = false;
      register(call);
      throw new TypeError("network");
    };
    await openRegister(container);
    await fillValid();
    await submit();
    assert.match(text(dialogOf()!), /pode já ter sido lançada/);
    assert.equal(propsOf(elements(dialogOf()!, (el) => el.localName === "fieldset")[0]!).disabled, true, "os dados não mudam entre as tentativas");
    one(dialogOf()!, /^Tentar de novo$/);
    await submit();
    assert.equal(posts().length, 2);
    assert.deepEqual(posts()[1]!.body, posts()[0]!.body, "mesma chave e mesmos dados");
    assert.equal(notes.length, 1);
    assert.equal(dialogOf(), undefined);
  } finally {
    await unmount();
  }
});

test("dois cliques no envio geram um pedido; janela fechada no meio avisa no painel", async () => {
  reset();
  const { container, unmount } = await mount();
  try {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    override = async (call) => {
      if (call.method === "POST") await wait;
      return undefined as never;
    };
    await openRegister(container);
    await fillValid();
    await submit(false);
    await submit(false);
    assert.equal(posts().length, 1);
    await press(one(dialogOf()!, /^Fechar$/));
    assert.equal(dialogOf(), undefined);
    await act(async () => release());
    await settle();
    assert.match(noticeOf(container), /Nota nº 4321 lançada à mão\./);
    assert.ok(row(container, "nota-1"));
  } finally {
    await unmount();
  }
});

test("arquivos do lançamento: um por vez; o que falha fica para repetir com a mesma chave, e a nota não se desfaz", async () => {
  reset();
  const { container, unmount } = await mount();
  try {
    let fail = true;
    override = (call) => (call.path.endsWith("/files") && call.method === "POST" && (call.body.file as File).name === "b.png" && fail ? refuse(503, "scan_unavailable") : undefined);
    await openRegister(container);
    await fillValid();
    await fill("arquivos", [new File(["1"], "a.pdf"), new File(["2"], "b.png")]);
    await submit();
    assert.match(text(dialogOf()!), /Nota nº 4321 lançada, mas 1 arquivo não entrou/);
    assert.match(text(dialogOf()!), /b\.png: a verificação de segurança/);
    assert.match(noticeOf(container), /1 arquivo não entrou: b\.png/);
    fail = false;
    await submit();
    const sent = posts("/files");
    assert.deepEqual(sent.map((call) => (call.body.file as File).name), ["a.pdf", "b.png", "b.png"]);
    assert.equal(sent[1]!.body.client_action_id, sent[2]!.body.client_action_id);
    assert.notEqual(sent[0]!.body.client_action_id, sent[1]!.body.client_action_id);
    assert.equal(posts().filter((call) => call.path === BASE).length, 1, "a nota não foi lançada de novo");
    assert.equal(dialogOf(), undefined);
  } finally {
    await unmount();
  }
});

test("mais de quatro arquivos não saem da tela", async () => {
  reset();
  const { container, unmount } = await mount();
  try {
    await openRegister(container);
    await fillValid();
    await fill("arquivos", Array.from({ length: 5 }, (_, i) => new File(["x"], `${i}.pdf`)));
    await submit();
    assert.equal(posts().length, 0);
    assert.match(text(dialogOf()!), /no máximo 4 arquivos/);
  } finally {
    await unmount();
  }
});

test("anexar pelo detalhe, com teto de quatro, e baixar só o arquivo guardado", async () => {
  const stored = (n: number, status = "stored") => ({ id: `arq-${n}`, fileName: `doc-${n}.pdf`, sizeBytes: 2048, status });
  reset([note("n1")], { n1: [stored(1), stored(2), stored(3, "pending_review")] });
  const { container, unmount } = await mount();
  try {
    await press(row(container, "n1"));
    assert.match(text(container), /Arquivos da nota \(3 de 4\)/);
    assert.equal(elements(container, (el) => /^Baixar /.test(el.getAttribute("aria-label") ?? "")).length, 2, "o que está em verificação não se baixa");
    const picker = elements(container, (el) => el.localName === "input" && propsOf(el).type === "file")[0]!;
    const target = { files: [new File(["x"], "novo.pdf")], value: "x" };
    await act(async () => void (propsOf(picker).onChange as (event: unknown) => void)({ target, currentTarget: target }));
    await settle();
    assert.equal(posts("/n1/files").length, 1);
    assert.match(text(container), /Arquivos da nota \(4 de 4\)/);
    assert.equal(propsOf(one(container, /^Anexar arquivo$/)).disabled, true);
    assert.equal(buttons(container, /[Aa]pagar|[Ee]xcluir/).length, 0);
  } finally {
    await unmount();
  }
});

test("anula com motivo: curto não sai; a nota continua na lista e não recebe mais nada", async () => {
  reset([note("n1")]);
  const { container, unmount } = await mount();
  try {
    await press(row(container, "n1"));
    await press(one(container, /^Anular nota$/));
    await fill("motivo", "erro");
    await submit();
    assert.equal(posts().length, 0);
    assert.equal(control("motivo").getAttribute("aria-invalid"), "true");
    await fill("motivo", "  Número digitado errado  ");
    await submit();
    assert.equal(posts("/n1/void").length, 1);
    assert.equal(posts("/n1/void")[0]!.body.reason, "Número digitado errado");
    assert.equal(dialogOf(), undefined);
    assert.match(text(row(container, "n1")!), /Anulada/);
    assert.match(text(container), /Anulada em/);
    assert.equal(buttons(container, /^(Anular nota|Anexar arquivo)$/).length, 0);
  } finally {
    await unmount();
  }
});

test("anulação sem resposta: mesma chave e mesmo motivo na repetição", async () => {
  reset([note("n1")]);
  const { container, unmount } = await mount();
  try {
    let first = true;
    override = (call) => {
      if (!call.path.endsWith("/void") || !first) return undefined;
      first = false;
      return refuse(503, "unavailable");
    };
    await press(row(container, "n1"));
    await press(one(container, /^Anular nota$/));
    await fill("motivo", "Número digitado errado");
    await submit();
    assert.match(text(dialogOf()!), /pode já ter sido anulada/);
    assert.equal(propsOf(control("motivo")).disabled, true);
    await submit();
    assert.deepEqual(posts("/void")[1]!.body, posts("/void")[0]!.body);
  } finally {
    await unmount();
  }
});

test("acesso: quem consulta não escreve; meia chave de emissão não escreve; quem emite sem consultar lança e vê o aviso", async () => {
  for (const permissions of [READ, [...READ, EMIT[0]!], [...READ, EMIT[1]!]]) {
    reset([note("n1")]);
    const view = await mount(permissions);
    try {
      await press(row(view.container, "n1"));
      assert.equal(buttons(view.container, /^(Lançar nota à mão|Anular nota|Anexar arquivo)$/).length, 0, permissions.join());
    } finally {
      await view.unmount();
    }
  }
  reset([note("n1")]);
  const { container, unmount } = await mount(EMIT);
  try {
    assert.equal(calls.length, 0, "sem a chave de consulta a lista não é pedida");
    assert.match(text(container), /Sem acesso à lista de notas/);
    await openRegister(container);
    await fillValid();
    await submit();
    assert.match(noticeOf(container), /Nota nº 4321 lançada à mão\./);
    assert.equal(calls.filter((call) => call.method === "GET").length, 0);
  } finally {
    await unmount();
  }
});

test("estados: erro com nova tentativa, sem acesso ao pátio, filtro por situação e um detalhe por vez", async () => {
  reset([note("n1"), note("n2", { documentNumber: "99", status: "VOIDED", voidedAt: "2026-12-22T12:00:00.000Z" })]);
  override = () => refuse(500, "x");
  const { container, unmount } = await mount();
  try {
    assert.match(text(container), /Não foi possível carregar/);
    override = undefined;
    await press(one(container, /^Tentar novamente$/));
    await press(row(container, "n1"));
    await press(row(container, "n2"));
    assert.deepEqual(["n1", "n2"].map((id) => row(container, id)!.getAttribute("aria-expanded")), ["false", "true"]);
    await press(one(container, /^Anuladas: 1$/));
    assert.equal(row(container, "n1"), undefined);
    assert.ok(row(container, "n2"));
    assert.equal(one(container, /^Anuladas: 1$/).getAttribute("aria-pressed"), "true");
  } finally {
    await unmount();
  }
  reset();
  override = () => refuse(404, "not_found");
  const other = await mount();
  try {
    assert.match(text(other.container), /não atende o pátio/);
  } finally {
    await other.unmount();
  }
});

test("link que não é https não vira link; a janela aberta avisa quem hospeda", async () => {
  reset([note("n1", { documentUrl: "javascript:alert(1)" })]);
  const seen: boolean[] = [];
  const { container, unmount } = await mount(WRITE, { onWindowChange: (open: boolean) => void seen.push(open) });
  try {
    await press(row(container, "n1"));
    assert.equal(elements(container, (el) => el.localName === "a").length, 0);
    assert.doesNotMatch(serialize(container), /javascript:/);
    await openRegister(container);
    assert.equal(seen.at(-1), true);
    await press(one(dialogOf()!, /^Cancelar$/));
    assert.equal(seen.at(-1), false);
    await openRegister(container);
    await act(async () => void dom.win.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" })));
    assert.equal(dialogOf(), undefined, "Esc fecha a janela");
  } finally {
    await unmount();
  }
});

test("as duas fichas do veículo têm o painel, e a janela aberta segura a ficha do pátio no mesmo veículo", async () => {
  reset([note("n1")]);
  const permissions = ["impound:read", ...WRITE];
  const page = await mount(permissions, {}, h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })));
  try {
    assert.ok(row(page.container, "n1"), "a página do processo mostra a nota");
  } finally {
    await page.unmount();
  }
  const holds: (string | null)[] = [];
  const modal = await mount(permissions, {}, h(VehicleDossieModal, { processId: "proc-1", onClose: () => undefined, onHoldChange: (id: string | null) => void holds.push(id) }));
  try {
    const body = dom.doc.body;
    await press(elements(body, (el) => el.getAttribute("role") === "tab" && /^Liberação/.test(text(el).trim()))[0]);
    assert.ok(row(body, "n1"), "a aba Liberação mostra a nota");
    assert.equal(holds.at(-1), null);
    await press(one(body, /^Lançar nota à mão$/));
    assert.equal(holds.at(-1), "proc-1");
    await press(one(body, /^Cancelar$/));
    assert.equal(holds.at(-1), null);
  } finally {
    await modal.unmount();
  }
});

test("veículo ainda em remoção: estado vazio, sem erro e sem botão de lançar", async () => {
  reset();
  override = () => new Response(JSON.stringify({ error: { code: "CONFLICT", reason: "process_not_eligible" } }), { status: 409, headers: { "content-type": "application/json" } });
  const { container, unmount } = await mount();
  try {
    assert.match(text(container), /depois que o veículo der entrada no pátio/);
    assert.doesNotMatch(text(container), /Não foi possível carregar/);
    assert.equal(buttons(container, /^Lançar nota à mão$/).length, 0);
  } finally {
    override = undefined;
    await unmount();
  }
});
