// B-LEG-M06-06 (06b) — os dois impressos do leilão no MOLDE do sistema velho e a prévia em paisagem. Oráculos:
// `fixtures/impressos/auction-commitment.json` e `auction-release.json`, montados a partir do fonte do velho (jsPDF A4 em
// pt), independentes dos componentes; `corrections` registra cada texto do velho que a norma culta mudou. Prende a ordem,
// a coordenada, o corpo, o peso e o texto de cada elemento. A borda de rede (fetch) é o único dublê. Dados fictícios.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
let printCalls = 0;
(dom.win as unknown as { print: () => void }).print = () => {
  printCalls += 1;
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { textWidth } = await import("../src/lib/metrica-helvetica");
const { adaptAuctionTerm } = await import("../src/modules/patios/auction/auction-document.adapter");
const { AuctionCommitmentTermDocument } = await import("../src/modules/patios/auction/components/AuctionCommitmentTermDocument");
const { AuctionReleaseTermDocument } = await import("../src/modules/patios/auction/components/AuctionReleaseTermDocument");
const { AuctionTermPreviewDialog } = await import("../src/modules/patios/auction/components/AuctionTermPreviewDialog");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;

const settle = async () => {
  for (let step = 0; step < 6; step += 1) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

type Kind = "commitment" | "release";
type Placed = { campo: string; x: number; y: number; size: number; bold: boolean; text: string };
type Fixture = {
  corrections: [string, string][];
  snapshot: Record<string, any>;
  order: string[];
  rect?: { x: number; y: number; width: number; height: number };
  rules?: { x1: number; x2: number; y: number[] };
  texts: Placed[];
  paragraphs: { x: number; size: number; width: number; items: { campo: string; y: number; text: string }[] };
  anchored: { campo: string; x: number; y: number; anchor: string; text: string }[];
};
const fixture = (name: string): Fixture => JSON.parse(readFileSync(new URL(`./fixtures/impressos/${name}.json`, import.meta.url), "utf8"));
const FIX: Record<Kind, Fixture> = { commitment: fixture("auction-commitment"), release: fixture("auction-release") };

const PROCESS_ID = "550e8400-e29b-41d4-a716-446655440000";
const DOCUMENT_ID = "550e8400-e29b-41d4-a716-446655440001";
const TYPES: Record<Kind, string> = { commitment: "AUCTION_COMMITMENT_TERM", release: "AUCTION_RELEASE_TERM" };
const refOf = (kind: Kind, version = 1) => ({ kind, processId: PROCESS_ID, documentId: DOCUMENT_ID, version });
const answer = (kind: Kind, version: number, snapshot: unknown) => ({
  data: { processId: PROCESS_ID, documentId: DOCUMENT_ID, documentType: TYPES[kind], version, issuedAt: "2026-12-28T17:06:00.000Z", payload: { snapshot } },
});
function termOf(kind: Kind, snapshot: unknown = FIX[kind].snapshot): any {
  const reading = adaptAuctionTerm(answer(kind, 1, snapshot), refOf(kind));
  assert.equal(reading?.status, "ready");
  return (reading as { term: unknown }).term;
}

// ================================================ Montagem ================================================

type Mounted = { container: MiniDomElement; unmount: () => Promise<void> };
async function mount(element: unknown): Promise<Mounted> {
  const container = dom.doc.createElement("div") as MiniDomElement;
  dom.doc.body.appendChild(container);
  const root = createRoot(container as never);
  await act(async () => root.render(element as never));
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
const all = (root: MiniDomElement, match: (el: MiniDomElement) => boolean) => elements(root, match);
const one = (root: MiniDomElement, campo: string): MiniDomElement => {
  const found = all(root, (el) => el.getAttribute("data-campo") === campo);
  assert.equal(found.length, 1, `${campo}: exatamente um`);
  return found[0];
};
const num = (el: MiniDomElement, name: string) => Number(el.getAttribute(name));
const paragraphLines = (root: MiniDomElement, campo: string) => {
  const [group] = all(root, (el) => el.getAttribute("data-paragrafo") === campo);
  assert.ok(group, `${campo}: parágrafo presente`);
  return all(group, (el) => el.localName === "text");
};
const paragraphText = (root: MiniDomElement, campo: string) => paragraphLines(root, campo).map(text).join(" ");

const sheet = (kind: Kind, term: any) =>
  kind === "commitment" ? h(AuctionCommitmentTermDocument, { term, logoUrl: null }) : h(AuctionReleaseTermDocument, { term, logoUrl: null });

function assertMould(root: MiniDomElement, kind: Kind) {
  const fix = FIX[kind];
  const [svg] = all(root, (el) => el.localName === "svg" && el.getAttribute("data-exit-folha") !== null);
  assert.equal(svg.getAttribute("viewBox"), "0 0 595.28 841.89", "página A4 em pt");
  const drawn = all(root, (el) => el.getAttribute("data-campo") !== null || el.getAttribute("data-paragrafo") !== null);
  assert.deepEqual(drawn.map((el) => el.getAttribute("data-campo") ?? el.getAttribute("data-paragrafo")), fix.order, "mesmos campos, na mesma ordem");
  for (const item of fix.texts) {
    const el = one(root, item.campo);
    const weight = el.getAttribute("font-weight");
    assert.deepEqual(
      [num(el, "x"), num(el, "y"), num(el, "font-size"), weight === "bold", text(el), el.getAttribute("fill")],
      [item.x, item.y, item.size, item.bold, item.text, "#282828"],
      item.campo,
    );
  }
  for (const item of fix.anchored) {
    const el = one(root, item.campo);
    assert.deepEqual([num(el, "x"), num(el, "y"), el.getAttribute("text-anchor"), text(el)], [item.x, item.y, item.anchor, item.text], item.campo);
  }
  for (const item of fix.paragraphs.items) {
    const lines = paragraphLines(root, item.campo);
    assert.equal(paragraphText(root, item.campo), item.text, `${item.campo}: texto`);
    assert.deepEqual([num(lines[0], "x"), num(lines[0], "y")], [fix.paragraphs.x, item.y], `${item.campo}: posição`);
    for (const line of lines.slice(0, -1)) {
      const spaces = text(line).match(/[ \u00a0]/g)!.length;
      const width = textWidth(text(line), fix.paragraphs.size) + spaces * num(line, "word-spacing");
      assert.ok(Math.abs(width - fix.paragraphs.width) < 0.1, `${item.campo}: linha justificada até a margem (${width})`);
    }
  }
  if (fix.rect) {
    const [rect] = all(root, (el) => el.getAttribute("data-forma") === "titulo");
    assert.deepEqual(["x", "y", "width", "height"].map((name) => num(rect, name)), Object.values(fix.rect));
  }
  if (fix.rules) {
    const rules = all(root, (el) => el.localName === "line");
    assert.deepEqual(rules.map((el) => [num(el, "x1"), num(el, "x2"), num(el, "y1"), num(el, "y2")]), fix.rules.y.map((y) => [fix.rules!.x1, fix.rules!.x2, y, y]));
  }
  for (const [old] of fix.corrections) assert.ok(!text(root).includes(old), `texto do velho corrigido: ${old}`);
}

// Rede: a versão pedida responde o retrato DELA; `calls` registra "MÉTODO caminho".
let calls: string[] = [];
function installFetch(reply: (path: string) => { status: number; body: unknown }) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`).pathname;
    calls.push(`${init?.method ?? "GET"} ${path}`);
    const { status, body } = reply(path);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const versionPath = (version: number) => `/impound-processes/${PROCESS_ID}/documents/${DOCUMENT_ID}/versions/${version}`;

const KEYS = ["impound:read", "parties:read_personal", "reports:money:read"];
function preview(kind: Kind, { version = 1, permissions = KEYS, onClose = () => undefined }: { version?: number; permissions?: string[]; onClose?: () => void } = {}) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["manager" as never], permissions: permissions as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-teste", tenantName: "Organização de Teste", tenantStatus: "active", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  return h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(AuctionTermPreviewDialog, { context: CONTEXT, document: refOf(kind, version), onClose }))));
}
const CONTEXT = {};
const dialogOf = (root: MiniDomElement) => all(root, (el) => el.getAttribute("role") === "dialog")[0];
const button = (root: MiniDomElement, label: string) => all(root, (el) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label))[0];

// ================================================ Casos ================================================

test("B-LEG-M06-06 T-B01: compromisso reimprime a versão presa ao ato", async () => {
  const later = { ...FIX.commitment.snapshot, signer: { ...FIX.commitment.snapshot.signer, name: "Nome Corrigido Depois" } };
  installFetch((path) => (path === versionPath(1) ? { status: 200, body: answer("commitment", 1, FIX.commitment.snapshot) } : { status: 200, body: answer("commitment", 2, later) }));
  const view = await mount(preview("commitment"));
  assert.deepEqual(calls, [`GET ${versionPath(1)}`], "pede a versão 1, uma vez, e mais nada");
  assertMould(view.container, "commitment");
  assert.ok(!text(view.container).includes("Nome Corrigido Depois"));
  button(view.container, "Imprimir").click();
  assert.equal(printCalls, 1);
  assert.deepEqual(calls, [`GET ${versionPath(1)}`], "imprimir não grava nem relê");
  await view.unmount();

  // Resposta com outra versão do mesmo documento nunca vira folha.
  installFetch(() => ({ status: 200, body: answer("commitment", 2, later) }));
  const swapped = await mount(preview("commitment"));
  assert.match(text(swapped.container), /respondeu com outro documento/);
  assert.equal(all(swapped.container, (el) => el.getAttribute("data-exit-folha") !== null).length, 0);
  await swapped.unmount();
});

test("B-LEG-M06-06 T-B02: liberação reimprime retirante, instante e transporte gravados", async () => {
  installFetch(() => ({ status: 200, body: answer("release", 1, FIX.release.snapshot) }));
  const view = await mount(preview("release"));
  assert.equal(text(one(view.container, "retirante_nome")), "Retirante Exemplo");
  assert.equal(text(one(view.container, "retirante_documento")), "000.111.222-33");
  // 02:40Z do dia 29 é 23:40 do dia 28 no pátio: o papel leva o dia do lugar do ato.
  assert.equal(text(one(view.container, "data_liberacao")), "Data da Liberação 28/12/2026");
  const [side] = all(view.container, (el) => el.localName === "aside");
  for (const recorded of ["Retirante Exemplo", "28/12/2026, 23:40", "Rebocado · GUI0A00 · Transportes Exemplo"]) assert.ok(text(side).includes(recorded), recorded);
  await view.unmount();

  const foreign = { ...FIX.release.snapshot, retriever: { name: "Pessoa Estrangeira", document: "AB-12345", foreign: true, phone: null } };
  const sheetOnly = await mount(sheet("release", termOf("release", foreign)));
  const label = one(sheetOnly.container, "retirante_documento_rotulo");
  assert.deepEqual([num(label, "x"), text(label), text(one(sheetOnly.container, "retirante_documento"))], [285, "Identificação:", "AB-12345"]);
  assert.equal(text(one(sheetOnly.container, "retirante_fone")), "", "gravado como ausente: valor vazio no lugar dele");
  await sheetOnly.unmount();
});

test("B-LEG-M06-06 T-B03: compromisso é idêntico ao molde antigo campo por campo", async () => {
  const view = await mount(sheet("commitment", termOf("commitment")));
  assertMould(view.container, "commitment");
  await view.unmount();

  const proxy = await mount(sheet("commitment", termOf("commitment", { ...FIX.commitment.snapshot, byProxy: true })));
  assert.match(paragraphText(proxy.container, "identificacao"), /transferência dele para o nome do Outorgante\.$/);
  assert.ok(!text(proxy.container).includes("meu nome"));
  await proxy.unmount();

  // Dado comprido empurra o que vem abaixo: nenhum parágrafo passa por cima do outro e tudo cabe na página.
  const signer = { ...FIX.commitment.snapshot.signer, name: "Nome Muito Comprido ".repeat(12).trim(), street: "Avenida Extensa ".repeat(14).trim() };
  const long = await mount(sheet("commitment", termOf("commitment", { ...FIX.commitment.snapshot, signer })));
  let previous = 0;
  for (const { campo } of FIX.commitment.paragraphs.items) {
    const lines = paragraphLines(long.container, campo);
    assert.ok(num(lines[0], "y") > previous, `${campo}: abaixo do anterior`);
    previous = num(lines[lines.length - 1], "y");
  }
  assert.ok(num(one(long.container, "local_data"), "y") > previous);
  assert.ok(num(one(long.container, "assinante_documento"), "y") < 830);
  await long.unmount();
});

test("B-LEG-M06-06 T-B04: liberação é idêntica ao molde antigo campo por campo", async () => {
  const view = await mount(sheet("release", termOf("release")));
  assertMould(view.container, "release");
  await view.unmount();

  const vehicle = { ...FIX.release.snapshot.vehicle, ownerName: "Proprietário de Nome Muito Comprido ".repeat(3).trim() };
  const long = await mount(sheet("release", termOf("release", { ...FIX.release.snapshot, vehicle })));
  const owner = one(long.container, "proprietario");
  assert.ok(70 + textWidth(text(owner), num(owner, "font-size"), true) <= 302, "nome comprido não passa por cima do rótulo seguinte");
  await long.unmount();
});

test("B-LEG-M06-06 T-B05: razão social e CNPJ da matriz vêm do retrato", async () => {
  for (const kind of ["commitment", "release"] as const) {
    const view = await mount(sheet(kind, termOf(kind, { ...FIX[kind].snapshot, legalName: "Matriz do Ato S.A.", matrixDocument: "99888777000166" })));
    assert.equal(text(one(view.container, "razao_social")), "Matriz do Ato S.A.", kind);
    assert.equal(text(one(view.container, "cnpj")), "CNPJ: 99.888.777/0001-66", kind);
    await view.unmount();

    // Sem a matriz no retrato não há papel: a versão avisa, em vez de completar com o cadastro de hoje.
    for (const key of ["legalName", "matrixDocument", "timeZone"]) {
      const { [key]: _omitted, ...incomplete } = FIX[kind].snapshot;
      assert.deepEqual(adaptAuctionTerm(answer(kind, 1, incomplete), refOf(kind)), { status: "without_snapshot" }, `${kind}: sem ${key}`);
    }
  }
  installFetch(() => ({ status: 200, body: { data: { ...answer("commitment", 1, null).data, payload: { winnerRef: "Arrematante", soldAmount: "1.00", roundNumber: 1 } } } }));
  const old = await mount(preview("commitment"));
  assert.match(text(old.container), /Este documento não pode ser impresso/);
  assert.equal(all(old.container, (el) => el.getAttribute("data-exit-folha") !== null).length, 0);
  assert.equal(button(old.container, "Imprimir").hasAttribute("disabled"), true);
  assert.equal(calls.length, 1, "não busca cadastro nenhum para completar");
  await old.unmount();
});

test("B-LEG-M06-06 T-B06: prévia paisagem prende foco e fecha por Escape", async () => {
  installFetch(() => ({ status: 200, body: answer("release", 1, FIX.release.snapshot) }));
  const opener = dom.doc.createElement("button") as MiniDomElement;
  dom.doc.body.appendChild(opener);
  opener.focus();
  let closed = 0;
  const view = await mount(preview("release", { onClose: () => { closed += 1; } }));
  const dialog = dialogOf(view.container);
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(dialog.getAttribute("aria-label"), "Termo de liberação de veículo leiloado");
  assert.match(dialog.getAttribute("class") ?? "", /ui-modal--lg/);
  assert.equal(dom.doc.activeElement, dialog, "o foco entra na janela");

  const press = (key: string, shiftKey = false) => {
    let prevented = false;
    (propsOf(dialog).onKeyDown as (event: unknown) => void)({ key, shiftKey, preventDefault: () => { prevented = true; }, stopPropagation() {} });
    return prevented;
  };
  const first = button(view.container, "Fechar prévia");
  const last = button(view.container, "Fechar");
  assert.equal(press("Tab", true), true);
  assert.equal(dom.doc.activeElement, last, "Shift+Tab na entrada vai ao último");
  assert.equal(press("Tab"), true);
  assert.equal(dom.doc.activeElement, first, "Tab no último volta ao primeiro");
  assert.equal(press("Tab"), false, "no meio, o navegador anda sozinho");
  press("Escape");
  assert.equal(closed, 1);
  await view.unmount();
  assert.equal(dom.doc.activeElement, opener, "o foco volta para quem abriu");
  dom.doc.body.removeChild(opener);
});

test("B-LEG-M06-06 T-B07: documento sem porta mostra acesso não permitido sem baixar", async () => {
  for (const missing of KEYS) {
    installFetch(() => ({ status: 200, body: answer("commitment", 1, FIX.commitment.snapshot) }));
    const view = await mount(preview("commitment", { permissions: KEYS.filter((key) => key !== missing) }));
    assert.match(text(view.container), /Acesso não permitido/, missing);
    assert.deepEqual(calls, [], `${missing}: nada é baixado`);
    assert.ok(!text(view.container).includes("Arrematante Exemplo"));
    assert.equal(button(view.container, "Imprimir").hasAttribute("disabled"), true);
    await view.unmount();
  }
  // O servidor recusa mesmo com o perfil da tela certo; e a falha de rede oferece outra tentativa.
  installFetch(() => ({ status: 403, body: { error: { code: "X", reason: "commitment_term_permission_required", message: "x" } } }));
  const refused = await mount(preview("commitment"));
  assert.match(text(refused.container), /Acesso não permitido/);
  await refused.unmount();

  installFetch(() => ({ status: 500, body: { error: { code: "X", reason: "x", message: "detalhe interno" } } }));
  const failed = await mount(preview("commitment"));
  assert.ok(!text(failed.container).includes("detalhe interno"));
  installFetch(() => ({ status: 200, body: answer("commitment", 1, FIX.commitment.snapshot) }));
  await act(async () => button(failed.container, "Tentar de novo").click());
  await settle();
  assert.equal(text(one(failed.container, "assinante_nome")), "Arrematante Exemplo");
  await failed.unmount();
});
