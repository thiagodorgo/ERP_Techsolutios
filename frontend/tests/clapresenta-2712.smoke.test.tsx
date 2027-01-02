// B-LEG-M02-11 — tela "Veículos a apresentar": anular reapresentação, imprimir o termo, histórico, fotos de reparo,
// reenvio sem repetir o ato e perda de acesso na recarga.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));

const React = await import("react");
(globalThis as { React?: typeof React }).React = React;
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { ApresentacoesPage } = await import("../src/modules/patios/presentations/pages/ApresentacoesPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => { for (let index = 0; index < 9; index++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
let printed = 0;
(window as unknown as { print: () => void }).print = () => { printed += 1; };
after(() => { console.error = originalConsoleError; assert.deepEqual(consoleErrors, []); });

const DUE = "2026-12-14T12:00:00.000Z";
const item = (state = "OVERDUE") => ({
  id: "apr-1", processId: "proc-1", releaseId: null, dueAt: DUE, version: 3, presentedAt: state === "PRESENTED" ? "2026-12-17T12:00:00.000Z" : null,
  voidedAt: state === "VOIDED" ? "2026-12-17T13:00:00.000Z" : null, voidReason: state === "VOIDED" ? "decisão registrada" : null, state,
  vehicle: { plate: "AAA1A11", brand: "Marca", model: "Modelo", color: "Cinza" }, notification: null,
});

type Call = { readonly path: string; readonly method: string; readonly query: URLSearchParams; readonly body: any };
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json(status, { error: { code: "PRESENTATION", reason, message: "x" } });
const lost = () => Promise.reject(new TypeError("fetch failed"));

let listItems: unknown[] = [item()];
let listFailure: (() => Response | Promise<Response>) | null = null;
let correctionDetail = item();
let history = { versions: [] as unknown[], acts: [] as unknown[] };
let photos: unknown[] = [];
let terms: unknown[] = [];
let write: (call: Call) => Response | Promise<Response> = () => json(200, { data: {} });
const writes = () => calls.filter((call) => call.method !== "GET" && !call.path.endsWith("/attachments"));
const origin = (id = "apr-1", version = 3) => ({ kind: "REPAIR_PRESENTATION", id, version });
const term = (dueAt = DUE, documentId = "doc-1", sourceAct: unknown = origin()) => ({ documentId, documentType: "REPAIR_PRESENTATION_TERM", issuedAt: "2026-12-20T12:00:00.000Z", payload: { dueAt, presentedAt: null, ...(sourceAct ? { sourceAct } : {}) } });

function reset() {
  listItems = [item()]; listFailure = null; correctionDetail = item(); history = { versions: [], acts: [] }; photos = []; terms = []; printed = 0;
  write = () => json(200, { data: {} });
}

const ALL = ["presentation:read", "presentation:manage", "presentation:void", "release:process", "impound:read"];

async function mount(permissions: readonly string[] = ALL) {
  dom.storage.clear(); calls.length = 0; dom.intervals.length = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Organização A", tenantStatus: "active", role: "Operação", permissions, enabledModules: ["patios"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const call: Call = { path: url.pathname.replace("/api/v1", ""), method: init?.method ?? "GET", query: url.searchParams, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body };
    calls.push(call);
    // O 401 só encerra a sessão quando a renovação também é recusada; renovação fora do ar mantém a sessão.
    if (call.path === "/auth/refresh") return json(401, { error: { code: "UNAUTHORIZED" } });
    if (call.path === "/impound-presentations") {
      if (listFailure) return listFailure();
      return json(200, call.query.get("page_size") === "1" ? { items: [], total: 7 } : { items: listItems, total: listItems.length });
    }
    if (call.method === "GET" && call.path === "/impound-processes/proc-1/presentations/apr-1") {
      return json(200, { data: correctionDetail });
    }
    if (call.path === "/attachments") return json(201, { data: { id: "prova-1", status: "stored", entityType: "impound_presentation", entityId: "apr-1" } });
    if (call.method === "GET" && call.path.endsWith("/history") && call.path.includes("/presentations/")) return json(200, { data: history });
    if (call.path.endsWith("/inspection/photos/history")) return json(200, photos);
    if (call.path.endsWith("/issuing-letterhead")) return json(200, { data: { source: "BRANCH", displayName: "Empresa Emissora", cnpj: null, phone: null, companyEmail: null, address: { postalCode: null, street: null, number: null, district: null, city: null, state: null } } });
    if (call.method === "GET" && call.path.endsWith("/documents")) return json(200, { items: terms });
    if (call.path.endsWith("/download")) return new Response("x", { status: 200, headers: { "content-type": "image/jpeg" } });
    return write(call);
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/apresentacoes"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ApresentacoesPage)))))));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const button = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
const rowsIn = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").includes("pat-ab-row"));
const alerts = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "alert").map(text).join(" ");
const dialogs = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "dialog");
const disabled = (element: MiniDomElement | undefined) => { assert.ok(element, "botão ausente"); return Boolean(propsOf(element).disabled); };
function control(container: MiniDomNode, label: string, tag: "input" | "textarea") {
  const field = elements(container, (el) => el.localName === "label" && elements(el, (span) => span.localName === "span" && text(span).trim() === label).length > 0)[0];
  return field ? elements(field, (el) => el.localName === tag)[0] : undefined;
}
async function click(element: MiniDomElement | undefined) { assert.ok(element, "elemento ausente"); assert.equal(propsOf(element).disabled ?? false, false, "botão desabilitado"); await act(async () => (propsOf(element).onClick as () => void)()); await settle(); }
async function type(element: MiniDomElement | undefined, value: string) { assert.ok(element, "campo ausente"); await act(async () => (propsOf(element).onChange as (event: unknown) => void)({ target: { value } })); await settle(); }
async function attach(container: MiniDomNode) {
  const proof = control(container, "Comprovante", "input");
  assert.ok(proof);
  await act(async () => (propsOf(proof).onChange as (event: unknown) => void)({ target: { files: [new File(["d"], "c.pdf", { type: "application/pdf" })] } }));
  await settle();
}
async function submitVoid(container: MiniDomNode) {
  const form = elements(container, (el) => el.localName === "form" && el.getAttribute("data-anular-reapresentacao") === "")[0];
  assert.ok(form, "janela de anular ausente");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault: () => undefined }));
  await settle();
}
const openRow = async (container: MiniDomNode) => click(rowsIn(container)[0]);
const WHY = "Por que a reapresentação está sendo anulada? *";

test("anular aparece só com presentation:void e com a obrigação aberta", async () => {
  for (const [state, permissions, expected] of [
    ["OPEN", ALL, true], ["OVERDUE", ALL, true], ["NOTIFIED", ALL, true], ["PRESENTED", ALL, false], ["VOIDED", ALL, false],
    ["OPEN", ["presentation:read", "presentation:manage"], false],
  ] as const) {
    reset(); listItems = [item(state)];
    const mounted = await mount(permissions);
    try {
      await openRow(mounted.container);
      assert.equal(Boolean(button(mounted.container, "Anular reapresentação")), expected, `${state} ${permissions.join()}`);
    } finally { await mounted.unmount(); }
  }
});

test("anular: motivo e comprovante são obrigatórios; o POST leva motivo, comprovante e hora", async () => {
  reset();
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    await click(button(mounted.container, "Anular reapresentação"));
    await attach(mounted.container);
    assert.equal(disabled(button(mounted.container, "Confirmar e anular")), true, "sem motivo não envia");
    await type(control(mounted.container, WHY, "textarea"), "   ");
    assert.equal(disabled(button(mounted.container, "Confirmar e anular")), true, "espaço não é motivo");
    await submitVoid(mounted.container);
    assert.equal(writes().length, 0);
    await type(control(mounted.container, WHY, "textarea"), "Lançada por engano");
    await submitVoid(mounted.container);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0]!.path, "/impound-processes/proc-1/presentations/apr-1/void");
    assert.equal(writes()[0]!.body.reason, "Lançada por engano");
    assert.equal(writes()[0]!.body.proofId, "prova-1");
    assert.equal(writes()[0]!.body.expected_version, 3);
    assert.ok(!Number.isNaN(Date.parse(writes()[0]!.body.occurredAt)));
    assert.equal(dialogs(mounted.container).length, 0, "a janela fecha no sucesso");
  } finally { await mounted.unmount(); }
});

test("anular: recusa em português com o formulário preservado", async () => {
  reset(); write = () => refusal(400, "invalid_presentation_proof");
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    await click(button(mounted.container, "Anular reapresentação"));
    await type(control(mounted.container, WHY, "textarea"), "Lançada por engano");
    await attach(mounted.container);
    await submitVoid(mounted.container);
    assert.match(alerts(mounted.container), /O comprovante não está armazenado para este ato\. Anexe o arquivo de novo\./);
    assert.equal(propsOf(control(mounted.container, WHY, "textarea")!).value, "Lançada por engano");
  } finally { await mounted.unmount(); }
});

for (const [name, verb, suffix, kind] of [["baixar", "complete", "/complete", "PRESENTED"], ["anular", "void", "/void", "VOIDED"]] as const) {
  test(`${name}: resposta perdida reenvia o mesmo corpo e o ato já gravado vale como feito`, async () => {
    reset();
    const mounted = await mount();
    try {
      await openRow(mounted.container);
      const send = async () => {
        if (verb === "void") await submitVoid(mounted.container);
        else await click(button(mounted.container, "Confirmar"));
      };
      await click(button(mounted.container, verb === "void" ? "Anular reapresentação" : "Marcar como apresentado"));
      await type(control(mounted.container, verb === "void" ? WHY : "Motivo", "textarea"), "Conferido no pátio");
      await attach(mounted.container);
      write = lost;
      await send();
      assert.match(alerts(mounted.container), /A resposta do servidor não chegou\./);
      assert.equal(propsOf(control(mounted.container, verb === "void" ? WHY : "Motivo", "textarea")!).value, "Conferido no pátio");
      await new Promise((resolve) => globalThis.setTimeout(resolve, 0));
      const originalNow = Date;
      // O relógio anda entre os envios: o corpo do reenvio não pode andar junto.
      (globalThis as { Date: DateConstructor }).Date = class extends originalNow { constructor(...args: any[]) { if (args.length) super(...(args as [string])); else super(originalNow.now() + 60_000); } } as DateConstructor;
      write = () => refusal(409, "presentation_closed");
      history = { versions: [], acts: [{ kind, occurredAt: DUE, reason: "Conferido no pátio", proofId: "prova-1" }] };
      try { await send(); } finally { (globalThis as { Date: DateConstructor }).Date = originalNow; }
      const sent = writes().filter((call) => call.path.endsWith(suffix));
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[1]!.body, sent[0]!.body);
      assert.doesNotMatch(alerts(mounted.container), /já foi encerrada|não chegou/);
      assert.equal(control(mounted.container, verb === "void" ? WHY : "Motivo", "textarea"), undefined, "o formulário fecha");
    } finally { await mounted.unmount(); }
  });
}

test("baixar: encerrada por OUTRO pedido continua sendo recusa", async () => {
  reset();
  history = { versions: [], acts: [{ kind: "PRESENTED", occurredAt: DUE, reason: "outro", proofId: "prova-de-outra-pessoa" }] };
  write = () => refusal(409, "presentation_closed");
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    await click(button(mounted.container, "Marcar como apresentado"));
    await type(control(mounted.container, "Motivo", "textarea"), "Conferido");
    await attach(mounted.container);
    await click(button(mounted.container, "Confirmar"));
    assert.match(alerts(mounted.container), /Esta apresentação já foi encerrada/);
  } finally { await mounted.unmount(); }
});

test("corrigir: resposta perdida e conflito de versão com a própria correção gravada vale como feito", async () => {
  reset();
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    await click(button(mounted.container, "Corrigir prazo"));
    await type(control(mounted.container, "Motivo", "textarea"), "termo retificado");
    await type(elements(mounted.container, (el) => el.localName === "input" && propsOf(el).type === "date")[0], "2027-01-10");
    write = lost;
    await click(button(mounted.container, "Salvar o novo prazo"));
    assert.match(alerts(mounted.container), /não chegou/);
    write = () => refusal(409, "presentation_version_conflict");
    correctionDetail = { ...item(), version: 4, dueAt: "2027-01-11T02:59:59.999Z" };
    history = { versions: [{ version: 4, kind: "CORRECTION", reason: "termo retificado", recordedAt: DUE, snapshot: { dueAt: correctionDetail.dueAt } }], acts: [] };
    await click(button(mounted.container, "Salvar o novo prazo"));
    const sent = writes().filter((call) => call.method === "PATCH");
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1]!.body, sent[0]!.body);
    assert.equal(button(mounted.container, "Salvar o novo prazo"), undefined);
  } finally { await mounted.unmount(); }
});

test("histórico e fotos: só o que a resposta traz; foto de outra obrigação e invalidada ficam fora", async () => {
  reset(); listItems = [item("VOIDED")];
  history = {
    versions: [
      { version: 1, kind: "ORIGINAL", reason: null, recordedAt: "2026-11-01T12:00:00.000Z", snapshot: { dueAt: DUE, ownerName: "Proprietário Exemplo", campoInterno: "NAO-MOSTRAR" } },
      { version: 2, kind: "CORRECTION", reason: "termo retificado", recordedAt: "2026-11-02T12:00:00.000Z", snapshot: { dueAt: DUE } },
    ],
    acts: [{ kind: "VOIDED", occurredAt: "2026-12-17T13:00:00.000Z", reason: "decisão registrada", proofId: "p", actorId: "ator-interno" }],
  };
  const photo = (id: string, extra: object = {}) => ({ id, stage: "REPAIRS", presentationId: "apr-1", status: "stored", downloadPath: `/api/v1/impound-processes/proc-1/inspection/photos/${id}/download`, createdAt: DUE, uploadedByName: null, ...extra });
  photos = [photo("f1"), photo("f2", { presentationId: "outra" }), photo("f3", { status: "invalidated" }), photo("f4", { stage: "ENTRY" })];
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    const content = text(mounted.container);
    assert.match(content, /Criada · .*Corrigida · .*termo retificado.*Anulada · .*decisão registrada/);
    // CA-06 do M05-08: cada versão mostra os campos previstos; chave fora da lista nunca aparece.
    assert.match(content, /Dados da versão 1.*Proprietário Exemplo/);
    assert.doesNotMatch(content, /Baixada|NAO-MOSTRAR|ator-interno/);
    const strip = elements(mounted.container, (el) => el.hasAttribute("data-fotos-reparo"))[0];
    assert.ok(strip);
    const openPhotos = elements(strip, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith("Abrir foto:"));
    assert.equal(openPhotos.length, 1);
    assert.deepEqual(calls.filter((call) => call.path.endsWith("/download")).map((call) => call.path), [
      "/impound-processes/proc-1/inspection/photos/f1/download",
    ]);
  } finally { await mounted.unmount(); }
});

test("termo: exige release:process; emite pelo documento certo e imprime só depois do servidor", async () => {
  reset();
  const without = await mount(["presentation:read", "presentation:manage"]);
  try { await openRow(without.container); assert.equal(button(without.container, "Imprimir termo de reapresentação"), undefined); } finally { await without.unmount(); }

  reset();
  write = () => json(201, { data: { document: term(), print: { id: "i1" } } });
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    await click(button(mounted.container, "Imprimir termo de reapresentação"));
    assert.equal(printed, 0);
    assert.match(text(mounted.container), /Prévia, ainda não emitida/);
    await click(button(mounted.container, "Emitir e imprimir"));
    assert.equal(writes()[0]!.path, "/impound-processes/proc-1/documents/REPAIR_PRESENTATION_TERM/issue-and-print");
    assert.deepEqual(writes()[0]!.body ?? {}, { presentation_id: "apr-1" });
    assert.equal(printed, 1);
    assert.match(text(mounted.container), /Empresa Emissora.*AAA1A11/);
    await click(button(mounted.container, "Imprimir"));
    assert.deepEqual(writes()[1]!.body, { presentation_id: "apr-1", documentId: "doc-1" }, "a reimpressão repete o termo emitido");
    assert.equal(printed, 2);
  } finally { await mounted.unmount(); }
});

test("termo: de outra reapresentação não vai para o papel nem é reaproveitado", async () => {
  reset();
  terms = [term("2026-10-01T12:00:00.000Z", "doc-velho", origin("apr-0"))];
  write = () => json(201, { data: { document: term("2027-02-01T12:00:00.000Z", "doc-novo", origin("apr-2")), print: { id: "i1" } } });
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    await click(button(mounted.container, "Imprimir termo de reapresentação"));
    await click(button(mounted.container, "Emitir e imprimir"));
    assert.equal(printed, 0);
    assert.match(alerts(mounted.container), /outra reapresentação/);
  } finally { await mounted.unmount(); }
});

test("termo: exige também impound:read, porque a janela consulta os documentos antes de emitir", async () => {
  for (const [permissions, expected] of [
    [["presentation:read", "release:process"], false],
    [["presentation:read", "impound:read"], false],
    [["presentation:read", "release:process", "impound:read"], true],
  ] as const) {
    reset();
    const mounted = await mount(permissions);
    try {
      await openRow(mounted.container);
      assert.equal(Boolean(button(mounted.container, "Imprimir termo de reapresentação")), expected, permissions.join());
    } finally { await mounted.unmount(); }
  }
});

test("termo: a recusa presentation_changed aparece em português e nada é impresso", async () => {
  reset();
  write = () => refusal(409, "presentation_changed");
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    await click(button(mounted.container, "Imprimir termo de reapresentação"));
    await click(button(mounted.container, "Emitir e imprimir"));
    assert.deepEqual(writes()[0]!.body, { presentation_id: "apr-1" });
    assert.match(alerts(mounted.container), /A reapresentação mudou\. Atualize a lista e confira antes de imprimir\./);
    assert.equal(printed, 0);
  } finally { await mounted.unmount(); }
});

test("termo: com prazos iguais, a reimpressão exige origem da mesma obrigação", async () => {
  for (const [nome, sourceAct] of [["de outra obrigação", origin("apr-0")], ["sem origem", null]] as const) {
    reset(); terms = [term(DUE, "doc-anterior", sourceAct)];
    write = () => json(201, { data: { document: term(DUE, "doc-novo"), print: { id: "i1" } } });
    const mounted = await mount();
    try {
      await openRow(mounted.container);
      await click(button(mounted.container, "Imprimir termo de reapresentação"));
      assert.equal(button(mounted.container, "Imprimir"), undefined, nome);
      await click(button(mounted.container, "Emitir e imprimir"));
      assert.deepEqual(writes()[0]!.body, { presentation_id: "apr-1" }, nome);
      assert.equal(printed, 1, nome);
      assert.doesNotMatch(text(mounted.container), /apr-[01]/, "o identificador não aparece");
    } finally { await mounted.unmount(); }
  }
});

const tick = async () => { for (const interval of dom.intervals) { const fn = interval.fn; if (fn) await act(async () => { fn(); }); } await settle(); };

for (const status of [401, 403]) {
  test(`recarga com ${status} apaga lista, números, detalhe e janela; a queda depois não devolve`, async () => {
    reset();
    const mounted = await mount();
    try {
      await openRow(mounted.container);
      await click(button(mounted.container, "Anular reapresentação"));
      assert.equal(dialogs(mounted.container).length, 1);
      listFailure = () => (status === 401 ? json(401, { error: { code: "UNAUTHORIZED" } }) : refusal(403, "permission_required"));
      await tick();
      const gone = () => {
        assert.match(text(mounted.container), /Acesso não permitido/);
        assert.doesNotMatch(text(mounted.container), /AAA1A11|Apresentação vencida/);
        assert.equal(dialogs(mounted.container).length, 0);
      };
      gone();
      if (status === 401) return; // o cliente HTTP encerra a sessão; não há volta nesta tela.
      listFailure = () => json(500, {});
      await tick();
      gone();
      listFailure = null;
      await tick();
      assert.match(text(mounted.container), /AAA1A11/);
      assert.doesNotMatch(text(mounted.container), /Abrir o dossiê/, "o detalhe não reabre sozinho");
    } finally { await mounted.unmount(); }
  });
}

test("queda de rede na recarga mantém os dados com aviso", async () => {
  reset();
  const mounted = await mount();
  try {
    await openRow(mounted.container);
    listFailure = lost;
    await tick();
    assert.match(text(mounted.container), /AAA1A11/);
    assert.match(text(mounted.container), /Abrir o dossiê/);
    assert.ok(elements(mounted.container, (el) => (el.getAttribute("class") ?? "").includes("stale")).length > 0 || /desatualizad/i.test(text(mounted.container)), "aviso de dado desatualizado");
  } finally { await mounted.unmount(); }
});
