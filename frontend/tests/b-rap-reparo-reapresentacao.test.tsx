// B-RAP-REPARO-REAPRESENTACAO — fatia F2 (emenda emendas3-rap, ER2.6): as ações no detalhe da tela "Veículos a
// apresentar" — marcar como apresentado, corrigir o prazo (com a versão lida ao abrir o formulário) e notificar a
// reapresentação vencida pelo formulário real de Notificações. Gate por inclusão estrita da permissão.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const settle = async () => { for (let index = 0; index < 7; index++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
after(() => { console.error = originalConsoleError; assert.deepEqual(consoleErrors, []); });

type NotificationStatus = "DUE" | "ISSUED" | null;
const item = (opts: { readonly id?: string; readonly state?: string; readonly version?: number | undefined; readonly notification?: NotificationStatus } = {}) => {
  const id = opts.id ?? "apr-1";
  const state = opts.state ?? "OVERDUE";
  const notification = opts.notification === undefined ? "DUE" : opts.notification;
  return {
    id, processId: `${id}-process`, releaseId: null, dueAt: "2026-12-14T12:00:00.000Z",
    ...(opts.version === undefined ? {} : { version: opts.version }),
    presentedAt: state === "PRESENTED" ? "2026-12-17T12:00:00.000Z" : null, voidedAt: null, voidReason: null, state,
    vehicle: { plate: "AAA1A11", brand: "Marca", model: "Modelo", color: "Cinza" },
    notification: notification === null ? null : { id: `${id}-notification`, status: notification, issuedAt: notification === "ISSUED" ? "2026-12-16T12:00:00.000Z" : null, channel: "POSTAL", note: null },
  };
};

type Call = { readonly url: URL; readonly method: string; readonly body: unknown };
type Reply = (call: Call) => Response | Promise<Response>;
const calls: Call[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const failure = (status: number, reason: string) => json(status, { error: { code: "PRESENTATION_CONFLICT", reason, message: "recusado" } });
let listItems: unknown[] = [item({ version: 3 })];
let correctionDetail: (() => Response) | undefined;
let reply: Reply = () => json(200, { data: {} });
const listCalls = () => calls.filter((call) => call.method === "GET" && call.url.searchParams.get("page_size") === "25");
const writes = () => calls.filter((call) => call.method !== "GET");

function seed(permissions: readonly string[], role: string) {
  dom.storage.clear(); calls.length = 0; dom.intervals.length = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Organização A", tenantStatus: "active", role, permissions, enabledModules: ["patios"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const method = init?.method ?? "GET";
    const call: Call = { url, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body };
    calls.push(call);
    if (method === "GET" && url.pathname === "/api/v1/impound-presentations") {
      return url.searchParams.get("page_size") === "1" ? json(200, { items: [], total: 1 }) : json(200, { items: listItems, total: listItems.length });
    }
    if (method === "GET" && url.pathname === "/api/v1/impound-processes/apr-1-process/presentations/apr-1") {
      return correctionDetail?.() ?? json(200, { data: listItems[0] });
    }
    return reply(call);
  }) as typeof fetch;
}

async function mount(permissions: readonly string[], role = "Operação") {
  seed(permissions, role);
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/apresentacoes"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ApresentacoesPage)))))));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const buttonExact = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
const rowsIn = (container: MiniDomNode) => elements(container, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").includes("pat-ab-row"));
const alertText = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("role") === "alert").map(text).join(" ");
function fieldControl(container: MiniDomNode, label: string, tag: "input" | "textarea"): MiniDomElement | undefined {
  const field = elements(container, (el) => el.localName === "label" && elements(el, (span) => span.localName === "span" && text(span).trim() === label).length > 0)[0];
  return field ? elements(field, (el) => el.localName === tag)[0] : undefined;
}
async function click(element: MiniDomElement | undefined) { assert.ok(element, "elemento ausente"); const handler = propsOf(element).onClick as (() => void) | undefined; assert.equal(typeof handler, "function"); await act(async () => handler!()); await settle(); }
async function typeInto(element: MiniDomElement | undefined, value: string) { assert.ok(element, "campo ausente"); await act(async () => { (propsOf(element).onChange as (event: unknown) => void)({ target: { value } }); }); await settle(); }
async function openRow(container: MiniDomNode) { await click(rowsIn(container)[0]); assert.match(text(container), /Prazo de apresentação/); }
const actionsVisible = (container: MiniDomNode) => ({
  apresentado: Boolean(buttonExact(container, "Marcar como apresentado")),
  corrigir: Boolean(buttonExact(container, "Corrigir prazo")),
  notificar: Boolean(buttonExact(container, "Notificar")),
});
const MANAGE = ["presentation:read", "presentation:manage"];

test("SEM PERMISSÃO, NÃO APARECE: atalhos do dossiê e da notificação exigem leitura do processo", async () => {
  listItems = [item({ version: 3 })];
  reply = () => json(200, { data: { versions: [], acts: [] } });
  for (const canReadProcess of [false, true]) {
    const permissions = canReadProcess ? ["presentation:read", "impound:read"] : ["presentation:read"];
    const mounted = await mount(permissions);
    try {
      await openRow(mounted.container);
      const shortcuts = elements(mounted.container, (el) => el.localName === "a").map(text);
      assert.equal(shortcuts.includes("Abrir o dossiê"), canReadProcess);
      assert.equal(shortcuts.includes("Ir para a notificação"), canReadProcess);
    } finally {
      await mounted.unmount();
    }
  }
});

test("SEM PERMISSÃO, NÃO APARECE: baixa e correção abrem janelas apenas para quem pode alterar", async () => {
  listItems = [item({ version: 3 })];
  reply = () => json(200, { data: { versions: [], acts: [] } });
  for (const canManage of [false, true]) {
    const mounted = await mount(canManage ? MANAGE : ["presentation:read"]);
    try {
      await openRow(mounted.container);
      for (const title of ["Marcar como apresentado", "Corrigir prazo"]) {
        const action = buttonExact(mounted.container, title);
        assert.equal(Boolean(action), canManage);
        if (!action) continue;
        await click(action);
        const dialog = elements(mounted.container, (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-label") === title)[0];
        assert.ok(dialog, `janela ${title}`);
        assert.match(String(propsOf(dialog).className), /ui-modal--lg/);
        await click(elements(dialog, (el) => el.getAttribute("aria-label") === "Fechar")[0]);
      }
    } finally {
      await mounted.unmount();
    }
  }
});

test("D-FOTOS-DESLIZANTES: o detalhe usa uma faixa para as fotos deste reparo", async () => {
  listItems = [item({ version: 3 })];
  reply = ({ url }) => url.pathname.endsWith("/inspection/photos/history")
    ? json(200, { data: ["apr-1", "apr-1", "outro"].map((presentationId, index) => ({
        id: `foto-${index}`, presentationId, stage: "REPAIRS", status: "stored",
        downloadPath: `https://example.invalid/foto-${index}.jpg`, createdAt: "2026-12-14T12:00:00.000Z",
      })) })
    : json(200, { data: { versions: [], acts: [] } });
  const mounted = await mount([...MANAGE, "impound:read"]);
  try {
    await openRow(mounted.container);
    const strip = elements(mounted.container, (el) => el.localName === "ul" && el.getAttribute("aria-label") === "Fotos do reparo")[0];
    assert.ok(strip);
    assert.equal(elements(strip, (el) => el.localName === "li").length, 2);
  } finally {
    await mounted.unmount();
  }
});

test("T-F08: falha na leitura da origem e reimpressão de obrigação anterior", async (t) => {
  await t.test("a impressão espera pelo histórico e permite nova tentativa", async () => {
    listItems = [item({ version: 3 })];
    let historyAvailable = false;
    reply = ({ url }) => {
      if (url.pathname.endsWith("/issuing-letterhead")) return failure(404, "letterhead_not_found");
      if (url.pathname.endsWith("/documents")) return json(200, { items: [] });
      if (url.pathname.endsWith("/presentations/apr-1/history")) {
        return historyAvailable
          ? json(200, { data: { versions: [{ kind: "LEGACY_IMPORT", version: 1 }], acts: [] } })
          : failure(500, "history_unavailable");
      }
      return json(200, { data: {} });
    };
    const mounted = await mount([...MANAGE, "release:process", "impound:read"]);
    try {
      await openRow(mounted.container);
      await click(buttonExact(mounted.container, "Imprimir termo de reapresentação"));
      const dialog = elements(mounted.container, (el) => el.getAttribute("role") === "dialog")[0];
      assert.ok(dialog);
      assert.equal(propsOf(buttonExact(dialog, "Emitir e imprimir")!).disabled, true);
      assert.match(text(dialog), /Não foi possível carregar o documento/);
      assert.equal(writes().length, 0);
      historyAvailable = true;
      await click(buttonExact(dialog, "Tentar de novo"));
      assert.equal(propsOf(buttonExact(dialog, "Emitir e imprimir")!).disabled, false);
      assert.match(text(dialog), /Origem do registro:.*importado do sistema antigo/);
    } finally {
      await mounted.unmount();
    }
  });

  await t.test("J1-TERMO-TELA: lista as duas emissões e reimprime o prazo guardado após correção", async () => {
    listItems = [item({ version: 3, state: "PRESENTED", notification: null })];
    const document = {
      documentType: "REPAIR_PRESENTATION_TERM", documentId: "termo-anterior", issuedAt: "2026-12-15T12:00:00.000Z",
      payload: { dueAt: "2026-12-10T12:00:00.000Z", sourceAct: { kind: "REPAIR_PRESENTATION", id: "apr-1", version: 2 } },
    };
    reply = ({ url, method }) => {
      if (url.pathname.endsWith("/issuing-letterhead")) return failure(404, "letterhead_not_found");
      if (url.pathname.endsWith("/documents")) {
        return json(200, { items: [{
          ...document, documentId: "termo-mais-recente", issuedAt: "2026-12-18T12:00:00.000Z",
          payload: { ...document.payload, sourceAct: { ...document.payload.sourceAct, id: "apr-2" } },
        }, {
          ...document, documentId: "termo-corrigido", issuedAt: "2026-12-17T12:00:00.000Z",
          payload: { ...document.payload, dueAt: "2026-12-14T12:00:00.000Z", sourceAct: { ...document.payload.sourceAct, version: 3 } },
        }, document] });
      }
      if (method === "POST" && url.pathname.endsWith("/issue-and-print")) {
        return json(201, { data: {
          document: { ...document, payload: { ...document.payload, printSnapshot: {
            vehicle: { plate: "XYZ2B22", brand: "Marca anterior", model: "Modelo anterior", color: "Verde" },
            issuer: { displayName: "Filial da primeira emissão", address: { city: "Cidade original", state: "SP" } },
            originLabel: "importado do sistema antigo",
          } } },
          print: { id: "impressao" },
        } });
      }
      return json(200, { data: { versions: [], acts: [] } });
    };
    let prints = 0;
    const originalPrint = Object.getOwnPropertyDescriptor(dom.win, "print");
    Object.defineProperty(dom.win, "print", { configurable: true, value: () => { prints += 1; } });
    const mounted = await mount([...MANAGE, "release:process", "impound:read"]);
    try {
      await openRow(mounted.container);
      await click(buttonExact(mounted.container, "Imprimir termo de reapresentação"));
      const picker = elements(mounted.container, (el) => el.localName === "select" &&
        elements(el, (option) => option.localName === "option" && text(option).includes("Versão 2")).length > 0)[0];
      assert.ok(picker);
      assert.match(text(picker), /Versão 3 · 17\/12\/2026/);
      assert.match(text(picker), /Versão 2 · 15\/12\/2026/);
      assert.doesNotMatch(text(picker), /18\/12\/2026/);
      await act(async () => (propsOf(picker).onChange as (event: unknown) => void)({ currentTarget: { value: "termo-anterior" } }));
      const print = buttonExact(mounted.container, "Imprimir");
      assert.ok(print, "a obrigação anterior oferece reimpressão do termo guardado");
      await click(print);
      assert.deepEqual(writes().map((call) => call.body), [{ presentation_id: "apr-1", documentId: "termo-anterior" }]);
      assert.equal(prints, 1);
      assert.match(text(mounted.container), /Prazo de apresentação:.*10\/12\/2026/);
      const printedSheet = elements(mounted.container, (el) => el.hasAttribute("data-repair-term-sheet"))[0];
      assert.ok(printedSheet);
      assert.match(text(printedSheet), /XYZ2B22.*Marca anterior.*Modelo anterior/);
      assert.match(text(printedSheet), /Filial da primeira .*Cidade original/);
      assert.match(text(printedSheet), /importado do sistema antigo/);
      assert.doesNotMatch(text(printedSheet), /AAA1A11/);
    } finally {
      await mounted.unmount();
      if (originalPrint) Object.defineProperty(dom.win, "print", originalPrint);
      else Reflect.deleteProperty(dom.win, "print");
    }
  });
});

const proofResponse = () => json(201, { data: { id: "prova-apr", status: "stored", entityType: "impound_presentation", entityId: "apr-1" } });
async function chooseProof(container: MiniDomNode) {
  const proof = fieldControl(container, "Comprovante", "input");
  assert.ok(proof, "formulário oferece comprovante");
  await act(async () => (propsOf(proof).onChange as (event: unknown) => void)({
    target: { files: [new File(["documento"], "comprovante.pdf", { type: "application/pdf" })] },
  }));
  await settle();
}

test("T-08 · CA-02 · baixa envia motivo e comprovante, recarrega; 409 mostra aviso", async () => {
  listItems = [item({ version: 3 })];
  reply = call => call.url.pathname.endsWith("/attachments") ? proofResponse() : json(200, { data: {} });
  const mounted = await mount(MANAGE);
  try {
    await openRow(mounted.container);
    await click(buttonExact(mounted.container, "Marcar como apresentado"));
    assert.equal(writes().length, 0, "o 1º clique só pede confirmação");
    assert.match(text(mounted.container), /Confirmar que o veículo foi apresentado\?/);
    assert.equal(propsOf(buttonExact(mounted.container, "Confirmar")!).disabled, true);
    await typeInto(fieldControl(mounted.container, "Motivo", "textarea"), "Veículo conferido");
    assert.equal(propsOf(buttonExact(mounted.container, "Confirmar")!).disabled, true, "motivo não basta");
    await chooseProof(mounted.container);
    const before = listCalls().length;
    await click(buttonExact(mounted.container, "Confirmar"));
    const complete = writes().find(call => call.url.pathname.endsWith("/complete"));
    assert.ok(complete, "complete chamado");
    assert.equal(complete.method, "POST");
    assert.equal(complete.url.pathname, "/api/v1/impound-processes/apr-1-process/presentations/apr-1/complete");
    const body = complete.body as Record<string, unknown>;
    assert.equal(body.reason, "Veículo conferido");
    assert.equal(body.proofId, "prova-apr");
    assert.equal(body.expected_version, 3);
    assert.equal(typeof body.occurredAt, "string");
    assert.ok(listCalls().length > before, "a lista é lida de novo depois do sucesso");
  } finally { await mounted.unmount(); }

  listItems = [item({ version: 3 })];
  reply = call => call.url.pathname.endsWith("/attachments") ? proofResponse() : failure(409, "presentation_closed");
  const closed = await mount(MANAGE);
  try {
    await openRow(closed.container);
    await click(buttonExact(closed.container, "Marcar como apresentado"));
    await typeInto(fieldControl(closed.container, "Motivo", "textarea"), "Veículo conferido");
    await chooseProof(closed.container);
    await click(buttonExact(closed.container, "Confirmar"));
    assert.match(alertText(closed.container), /Esta apresentação já foi encerrada\. Atualize a lista\./);
    const row = rowsIn(closed.container)[0];
    assert.ok(row && text(row).includes("Vencida"), `a situação da linha continua a anterior: ${row ? text(row) : "sem linha"}`);
    assert.ok(!text(row!).includes("Apresentado"), "nunca anuncia Apresentado na falha");
  } finally { reply = () => json(200, { data: {} }); await closed.unmount(); }
});

test("T-09 · CA-08 · Corrigir prazo envia due_at, reason e expected_version da linha", async () => {
  listItems = [item({ version: 3 })];
  let release!: (response: Response) => void;
  reply = () => new Promise<Response>((resolve) => { release = resolve; });
  const mounted = await mount(MANAGE);
  try {
    await openRow(mounted.container);
    await click(buttonExact(mounted.container, "Corrigir prazo"));
    await typeInto(fieldControl(mounted.container, "Novo prazo", "input"), "2026-12-30");
    await typeInto(fieldControl(mounted.container, "Motivo", "textarea"), "abcd");
    assert.equal(propsOf(buttonExact(mounted.container, "Salvar o novo prazo")!).disabled, true, "motivo com 4 caracteres desabilita o envio");
    await typeInto(fieldControl(mounted.container, "Motivo", "textarea"), "  termo retificado pelo juízo  ");
    assert.equal(propsOf(buttonExact(mounted.container, "Salvar o novo prazo")!).disabled, false);
    const before = listCalls().length;
    await click(buttonExact(mounted.container, "Salvar o novo prazo"));
    const [patch] = writes();
    assert.ok(patch, "correção enviada");
    assert.equal(patch.method, "PATCH");
    assert.equal(patch.url.pathname, "/api/v1/impound-processes/apr-1-process/presentations/apr-1");
    assert.deepEqual(patch.body, { due_at: "2026-12-31T02:59:59.999Z", reason: "termo retificado pelo juízo", expected_version: 3 });
    // Enviando (nota 2 da crítica critrapf2-ms1-1720): o botão fica desabilitado e marcado como ocupado até a resposta.
    const sending = buttonExact(mounted.container, "Salvar o novo prazo");
    assert.equal(propsOf(sending!).disabled, true, "enviando: botão desabilitado");
    assert.equal(sending!.getAttribute("aria-busy"), "true", "enviando: aria-busy");
    assert.equal(propsOf(buttonExact(mounted.container, "Corrigir prazo")!).disabled, true, "enviando: troca de ação travada");
    assert.equal(propsOf(buttonExact(mounted.container, "Marcar como apresentado")!).disabled, true, "enviando: troca de ação travada");
    await act(async () => release(json(200, { data: {} })));
    await settle();
    assert.ok(listCalls().length > before, "recarrega depois do sucesso");
    assert.equal(fieldControl(mounted.container, "Novo prazo", "input"), undefined, "o formulário fecha no sucesso");
    assert.equal(propsOf(buttonExact(mounted.container, "Corrigir prazo")!).disabled, false, "depois do envio as ações voltam");
  } finally { reply = () => json(200, { data: {} }); await mounted.unmount(); }

  listItems = [item({ version: undefined })];
  const noVersion = await mount(MANAGE);
  try {
    await openRow(noVersion.container);
    assert.equal(buttonExact(noVersion.container, "Corrigir prazo"), undefined, "item sem versão não oferece a correção");
    assert.equal(buttonExact(noVersion.container, "Marcar como apresentado"), undefined, "a baixa exige versão lida");
  } finally { await noVersion.unmount(); }
});

test("T-10 · CA-08 · 409 de versão mostra aviso e preserva o formulário", async () => {
  listItems = [item({ version: 3 })]; reply = () => failure(409, "presentation_version_conflict");
  const mounted = await mount(MANAGE);
  try {
    await openRow(mounted.container);
    await click(buttonExact(mounted.container, "Corrigir prazo"));
    await typeInto(fieldControl(mounted.container, "Novo prazo", "input"), "2026-12-30");
    await typeInto(fieldControl(mounted.container, "Motivo", "textarea"), "termo retificado pelo juízo");
    await click(buttonExact(mounted.container, "Salvar o novo prazo"));
    assert.equal(writes().length, 1);
    assert.match(alertText(mounted.container), /Outra pessoa alterou este registro\. Atualize a lista e corrija de novo\./);
    assert.equal(propsOf(fieldControl(mounted.container, "Novo prazo", "input")!).value, "2026-12-30", "a data continua no campo");
    assert.equal(propsOf(fieldControl(mounted.container, "Motivo", "textarea")!).value, "termo retificado pelo juízo", "o motivo continua no campo");
  } finally { reply = () => json(200, { data: {} }); await mounted.unmount(); }
});

test("T-11 · CA-03 · Notificar só com aviso DUE e presentation:manage, pelo formulário real", async () => {
  listItems = [item({ version: 3, notification: "DUE" })];
  reply = call => call.url.pathname.endsWith("/attachments") ? proofResponse() : json(200, { data: {} });
  const mounted = await mount(MANAGE);
  try {
    await openRow(mounted.container);
    await click(buttonExact(mounted.container, "Notificar"));
    await typeInto(fieldControl(mounted.container, "Motivo", "textarea"), "Aviso confirmado");
    await chooseProof(mounted.container);
    await click(buttonExact(mounted.container, "Confirmar notificação"));
    const issue = writes().find((call) => call.method === "POST" && call.url.pathname === "/api/v1/impound-processes/apr-1-process/presentations/apr-1/notify");
    assert.ok(issue, `envio pela rota real de emissão: ${writes().map((call) => call.url.pathname).join(",")}`);
  } finally { await mounted.unmount(); }

  for (const [label, notification, permissions] of [
    ["aviso já emitido", "ISSUED", MANAGE],
    ["sem aviso", null, MANAGE],
    ["sem presentation:manage", "DUE", ["presentation:read", "impound:notify"]],
  ] as const) {
    listItems = [item({ version: 3, notification })];
    const other = await mount(permissions);
    try {
      await openRow(other.container);
      assert.equal(buttonExact(other.container, "Notificar"), undefined, `${label}: Notificar fora do DOM`);
    } finally { await other.unmount(); }
  }
});

test("T-12 · CA-04 · sem a chave a ação não existe no DOM, nem para perfil de plataforma", async () => {
  const cases = [
    { label: "só leitura (sessão com Super Admin)", permissions: ["presentation:read"], role: "Operação", state: "OVERDUE", expected: { apresentado: false, corrigir: false, notificar: false } },
    { label: "perfil de plataforma só com leitura", permissions: ["presentation:read"], role: "Super Admin", state: "OVERDUE", expected: { apresentado: false, corrigir: false, notificar: false } },
    { label: "manage sem notify geral", permissions: ["presentation:read", "presentation:manage"], role: "Operação", state: "OVERDUE", expected: { apresentado: true, corrigir: true, notificar: true } },
    { label: "notify geral sem manage", permissions: ["presentation:read", "impound:notify"], role: "Operação", state: "OVERDUE", expected: { apresentado: false, corrigir: false, notificar: false } },
    { label: "no prazo com as duas", permissions: ["presentation:read", "presentation:manage", "impound:notify"], role: "Operação", state: "OPEN", expected: { apresentado: true, corrigir: true, notificar: false } },
    { label: "já apresentado", permissions: ["presentation:read", "presentation:manage", "impound:notify"], role: "Operação", state: "PRESENTED", expected: { apresentado: false, corrigir: false, notificar: false } },
    { label: "anulada", permissions: ["presentation:read", "presentation:manage", "impound:notify"], role: "Operação", state: "VOIDED", expected: { apresentado: false, corrigir: false, notificar: false } },
  ];
  for (const entry of cases) {
    listItems = [item({ version: 3, state: entry.state, notification: "DUE" })];
    const mounted = await mount(entry.permissions, entry.role);
    try {
      for (const row of rowsIn(mounted.container)) assert.equal(elements(row, (el) => el.localName === "button").length, 0, `${entry.label}: a linha nunca tem botão`);
      await openRow(mounted.container);
      assert.deepEqual(actionsVisible(mounted.container), entry.expected, entry.label);
    } finally { await mounted.unmount(); }
  }
});

test("M05-08a T-A01: a lista mantém a reapresentação notificada e vencida", async () => {
  listItems = [{ ...item({ version: 3, state: "NOTIFIED", notification: "ISSUED" }), overdue: true }];
  const mounted = await mount(MANAGE);
  try {
    await openRow(mounted.container);
    assert.match(text(rowsIn(mounted.container)[0]), /Notificado/);
    assert.deepEqual(actionsVisible(mounted.container), { apresentado: true, corrigir: true, notificar: false });
  } finally { await mounted.unmount(); }
});

test("Veículos a apresentar só entra no menu quando o acesso da sessão permite abrir a tela", async () => {
  const { buildSidebarNav, computeHiddenNavPaths } = await import("../src/layouts/appSidebarNav");
  const path = "/patios/apresentacoes";
  const items = [{ path, status: "implemented" }];
  const shown = (permissions: readonly string[], roles: readonly string[], governed = [path]) =>
    buildSidebarNav(["Administrador"], computeHiddenNavPaths(items, governed, permissions, roles))
      .some((group) => group.items.some((item) => item.path === path));
  assert.equal(shown(["presentation:read"], ["tenant_admin"]), true);
  assert.equal(shown([], ["tenant_admin"]), false);
  assert.equal(shown(["presentation:read"], ["tenant_admin"], []), false);
  assert.equal(shown(["presentation:read"], ["legacy_yard_operator"]), false);
  assert.equal(shown(["presentation:read", "screen:patios.presentations"], ["legacy_yard_operator"]), true);
});

test("CA-06: o histórico exibe autoria legível sem mostrar identificadores", async () => {
  listItems = [item({ version: 3 })];
  reply = () => json(200, { data: {
    versions: [{ kind: "CORRECTION", recordedBy: "id-operador", authorName: "Operadora de teste" }],
    acts: [{ kind: "NOTIFIED", originLabel: "importado do sistema antigo" }],
  } });
  const mounted = await mount(MANAGE);
  try {
    await openRow(mounted.container);
    assert.match(text(mounted.container), /Autor: Operadora de teste/);
    assert.match(text(mounted.container), /Autor: não informado/);
    assert.match(text(mounted.container), /Notificação emitida · data não informada/);
    assert.doesNotMatch(text(mounted.container), /id-operador/);
  } finally { reply = () => json(200, { data: {} }); await mounted.unmount(); }
});

test("T-13 · CA-08 · abre com a versão do detalhe, conserva durante a edição e relê depois de gravar", async () => {
  listItems = [item({ version: 3 })]; reply = () => json(200, { data: {} });
  const readsAfterWrites: number[] = [];
  correctionDetail = () => {
    readsAfterWrites.push(writes().length);
    return json(200, { data: item({ version: writes().length === 0 ? 4 : 5 }) });
  };
  const mounted = await mount(MANAGE);
  try {
    await openRow(mounted.container);
    await click(buttonExact(mounted.container, "Corrigir prazo"));
    await typeInto(fieldControl(mounted.container, "Novo prazo", "input"), "2026-12-30");
    listItems = [item({ version: 5 })];
    const before = listCalls().length;
    const timer = dom.intervals.find((entry) => entry.fn);
    assert.ok(timer?.fn, "a página tem a atualização automática");
    await act(async () => timer.fn!());
    await settle();
    assert.ok(listCalls().length > before, "a atualização automática leu a lista de novo");
    assert.equal(propsOf(fieldControl(mounted.container, "Novo prazo", "input")!).value, "2026-12-30", "o formulário continua aberto e preenchido");
    await typeInto(fieldControl(mounted.container, "Motivo", "textarea"), "termo retificado pelo juízo");
    await click(buttonExact(mounted.container, "Salvar o novo prazo"));
    const [patch] = writes();
    assert.ok(patch, "correção enviada");
    assert.equal((patch.body as { expected_version?: unknown }).expected_version, 4, "vai a versão do detalhe lida ao abrir o formulário");
    assert.deepEqual(readsAfterWrites, [0, 1], "uma leitura ao abrir e outra após gravar");
  } finally { correctionDetail = undefined; await mounted.unmount(); }
});

for (const action of ["complete", "void"] as const) {
  test(`J1-ATOS-TELA: ${action} mantém o formulário e exibe o prazo atualizado quando recebe 409`, async () => {
    const isComplete = action === "complete";
    listItems = [item({ version: 3 })];
    correctionDetail = () => json(200, { data: { ...item({ version: 4 }), dueAt: "2026-12-20T12:00:00.000Z" } });
    let attempts = 0;
    reply = (call) => {
      if (call.url.pathname.endsWith("/attachments")) return proofResponse();
      if (call.url.pathname.endsWith("/" + action)) {
        return ++attempts === 1 ? failure(409, "presentation_version_conflict") : json(200, { data: {} });
      }
      return json(200, { data: {} });
    };
    const mounted = await mount([...MANAGE, "presentation:void"]);
    const reasonLabel = isComplete ? "Motivo" : "Por que a reapresentação está sendo anulada? *";
    try {
      await openRow(mounted.container);
      await click(buttonExact(mounted.container, isComplete ? "Marcar como apresentado" : "Anular reapresentação"));
      await typeInto(fieldControl(mounted.container, reasonLabel, "textarea"), "Motivo em edição");
      await chooseProof(mounted.container);
      const submit = async () => {
        if (isComplete) return click(buttonExact(mounted.container, "Confirmar"));
        const form = elements(mounted.container, (el) => el.hasAttribute("data-anular-reapresentacao"))[0];
        assert.ok(form);
        await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
        await settle();
      };
      await submit();
      assert.match(alertText(mounted.container), /Seu motivo e comprovante continuam aqui/);
      assert.match(text(mounted.container), /Versão 4 · Prazo atual: 20\/12\/2026/);
      assert.equal(propsOf(fieldControl(mounted.container, reasonLabel, "textarea")!).value, "Motivo em edição");
      assert.equal(attempts, 1);
      await submit();
      const bodies = writes().filter((call) => call.url.pathname.endsWith("/" + action)).map((call) => call.body as Record<string, unknown>);
      assert.deepEqual(bodies.map(({ reason, proofId, expected_version }) => [reason, proofId, expected_version]), [
        ["Motivo em edição", "prova-apr", 3], ["Motivo em edição", "prova-apr", 4],
      ]);
    } finally {
      correctionDetail = undefined;
      reply = () => json(200, { data: {} });
      await mounted.unmount();
    }
  });
}

// ─── B-LEG-M05-08d (plano §8) — as quatro ações de escrita da tela: recusa do servidor, janela em paisagem e releitura. ───
const VOID_REASON = "Por que a reapresentação está sendo anulada? *";
const ALL_ACTIONS = [...MANAGE, "presentation:void"];
const ACTIONS = [
  { key: "complete", opener: "Marcar como apresentado", dialog: "Marcar como apresentado", confirm: "Confirmar", reason: "Motivo",
    denied: /O seu perfil não pode registrar esta ação\./, after: { state: "PRESENTED", version: 3 }, row: "Apresentado", event: "Baixada (veículo apresentado)" },
  { key: "correct", opener: "Corrigir prazo", dialog: "Corrigir prazo", confirm: "Salvar o novo prazo", reason: "Motivo",
    denied: /O seu perfil não pode registrar esta ação\./, after: { state: "OVERDUE", version: 4 }, row: "Vencida", event: "Corrigida" },
  { key: "notify", opener: "Notificar", dialog: "Notificar a reapresentação vencida", confirm: "Confirmar notificação", reason: "Motivo",
    denied: /O seu perfil não pode registrar notificações\./, after: { state: "NOTIFIED", version: 3, notification: "ISSUED" }, row: "Notificado", event: "Notificação emitida" },
  { key: "void", opener: "Anular reapresentação", dialog: "Anular reapresentação", confirm: "Confirmar e anular", reason: VOID_REASON,
    denied: /O seu perfil não pode registrar esta ação\./, after: { state: "VOIDED", version: 3 }, row: "Anulad", event: "Anulada" },
] as const;
type Action = (typeof ACTIONS)[number];
const dialogNamed = (container: MiniDomNode, title: string) => elements(container, (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-label") === title)[0];
const historyText = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-historico")).map(text).join(" ");

async function fillAndSend(container: MiniDomNode, action: Action) {
  await click(buttonExact(container, action.opener));
  if (action.key === "correct") await typeInto(fieldControl(container, "Novo prazo", "input"), "2026-12-30");
  await typeInto(fieldControl(container, action.reason, "textarea"), "Motivo registrado");
  if (action.key !== "correct") await chooseProof(container);
  if (action.key !== "void") return click(buttonExact(container, action.confirm));
  const form = elements(container, (el) => el.hasAttribute("data-anular-reapresentacao"))[0];
  assert.ok(form);
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}

for (const action of ACTIONS) {
  test(`M05-08d T-F05 (${action.key}): sem a permissão a ação some; recusada pelo servidor, avisa e preserva o preenchido`, async () => {
    listItems = [item({ version: 3 })];
    reply = () => json(200, { data: { versions: [], acts: [] } });
    const reader = await mount(["presentation:read", "impound:notify"]);
    try {
      await openRow(reader.container);
      assert.equal(buttonExact(reader.container, action.opener), undefined, "sem a permissão, fora da tela");
    } finally { await reader.unmount(); }

    reply = (call) => call.url.pathname.endsWith("/attachments") ? proofResponse()
      : call.method === "GET" ? json(200, { data: { versions: [], acts: [] } }) : failure(403, "permission_denied");
    const mounted = await mount(ALL_ACTIONS);
    try {
      await openRow(mounted.container);
      await fillAndSend(mounted.container, action);
      assert.equal(writes().filter((call) => !call.url.pathname.endsWith("/attachments")).length, 1, "o pedido chegou ao servidor uma vez");
      const dialog = dialogNamed(mounted.container, action.dialog);
      assert.ok(dialog, "a janela continua aberta");
      assert.match(alertText(dialog), action.denied);
      assert.equal(propsOf(fieldControl(dialog, action.reason, "textarea")!).value, "Motivo registrado");
      assert.match(text(rowsIn(mounted.container)[0]!), /Vencida/, "a situação não muda na recusa");
    } finally { reply = () => json(200, { data: {} }); await mounted.unmount(); }
  });

  test(`M05-08d T-F07 (${action.key}): depois do ato, a lista, o detalhe e o histórico mostram a situação nova`, async () => {
    listItems = [item({ version: 3 })];
    let done = false;
    const event = { occurredAt: "2026-12-18T12:00:00.000Z", authorName: "Operadora de teste", reason: "Motivo registrado", proofId: "prova-apr" };
    reply = (call) => {
      if (call.url.pathname.endsWith("/attachments")) return proofResponse();
      if (call.url.pathname.endsWith("/history")) {
        if (!done) return json(200, { data: { versions: [], acts: [] } });
        return json(200, { data: action.key === "correct"
          ? { versions: [{ kind: "CORRECTION", version: 4, recordedAt: event.occurredAt, authorName: event.authorName }], acts: [] }
          : { versions: [], acts: [{ ...event, kind: action.after.state }] } });
      }
      if (call.method === "GET") return json(200, { data: {} });
      done = true;
      listItems = [{ ...item(action.after), ...(action.key === "correct" ? { dueAt: "2026-12-31T02:59:59.999Z" } : {}) }];
      return json(200, { data: {} });
    };
    const mounted = await mount(ALL_ACTIONS);
    try {
      await openRow(mounted.container);
      assert.doesNotMatch(historyText(mounted.container), new RegExp(action.event.replace(/[()]/g, "\\$&")));
      const [lists, histories] = [listCalls().length, calls.filter((call) => call.url.pathname.endsWith("/history")).length];
      await fillAndSend(mounted.container, action);
      assert.equal(dialogNamed(mounted.container, action.dialog), undefined, "a janela fecha no sucesso");
      assert.ok(listCalls().length > lists, "a lista foi lida de novo");
      assert.ok(calls.filter((call) => call.url.pathname.endsWith("/history")).length > histories, "o histórico foi lido de novo");
      assert.ok(text(rowsIn(mounted.container)[0]!).includes(action.row), text(rowsIn(mounted.container)[0]!));
      assert.ok(historyText(mounted.container).includes(action.event), historyText(mounted.container));
      if (action.key === "correct") assert.match(text(rowsIn(mounted.container)[0]!), /30\/12\/2026/);
      else assert.equal(buttonExact(mounted.container, action.opener), undefined, "o ato feito não é oferecido de novo");
    } finally { reply = () => json(200, { data: {} }); listItems = [item({ version: 3 })]; await mounted.unmount(); }
  });
}

test("M05-08d T-F06: as quatro janelas abrem em paisagem, com o rodapé fixo e à vista em 924×540 e 1440×900", async () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const rule = (selector: string) => {
    const start = css.indexOf(`\n${selector} {`);
    assert.ok(start >= 0, selector);
    return css.slice(start, css.indexOf("}", start));
  };
  const large = rule(".ui-modal--lg");
  const [, maxWidth, widthShare] = /width: min\((\d+)px, (\d+)vw\)/.exec(large) ?? [];
  const [, heightShare] = /max-height: (\d+)vh/.exec(large) ?? [];
  for (const [width, height] of [[924, 540], [1440, 900]] as const) {
    const box = { width: Math.min(Number(maxWidth), width * Number(widthShare) / 100), height: height * Number(heightShare) / 100 };
    assert.ok(box.width <= width && box.height <= height, `cabe em ${width}×${height}`);
    assert.ok(box.width > box.height, `paisagem em ${width}×${height}`);
  }
  assert.match(rule(".exit-process-footer"), /position: sticky; bottom: 0;/);

  listItems = [item({ version: 3 })];
  reply = () => json(200, { data: { versions: [], acts: [] } });
  const mounted = await mount(ALL_ACTIONS);
  try {
    await openRow(mounted.container);
    for (const action of ACTIONS) {
      const opener = buttonExact(mounted.container, action.opener);
      assert.equal(opener?.getAttribute("aria-haspopup"), "dialog", action.opener);
      await click(opener);
      const dialog = dialogNamed(mounted.container, action.dialog);
      assert.ok(dialog, `janela ${action.dialog}`);
      assert.match(String(propsOf(dialog).className), /ui-modal--lg/, action.dialog);
      const footers = elements(dialog, (el) => (el.getAttribute("class") ?? "").includes("exit-process-footer"));
      assert.equal(footers.length, 1, `${action.dialog}: um rodapé`);
      assert.ok(buttonExact(footers[0]!, action.confirm), `${action.dialog}: confirmar no rodapé`);
      await click(elements(dialog, (el) => el.getAttribute("aria-label") === "Fechar")[0]);
      assert.equal(dialogNamed(mounted.container, action.dialog), undefined);
    }
  } finally { reply = () => json(200, { data: {} }); await mounted.unmount(); }
});
