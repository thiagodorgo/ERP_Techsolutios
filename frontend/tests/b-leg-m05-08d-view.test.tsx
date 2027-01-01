import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";
import type { ApresentacoesViewModel } from "../src/modules/patios/presentations/components/ApresentacoesView";
import type { PresentationItem, PresentationTarget } from "../src/modules/patios/presentations/presentations.types";

const dom = installMiniDom();
const React = await import("react");
(globalThis as { React?: typeof React }).React = React;
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ApresentacoesView } = await import("../src/modules/patios/presentations/components/ApresentacoesView");
const { presentationsQuery, presentationCountQuery } = await import("../src/modules/patios/presentations/presentations.adapter");
const { act } = React;

const item = (id: string): PresentationItem => ({
  id, processId: `process-${id}`, releaseId: null, dueAt: "2026-12-10T15:00:00.000Z", version: 1,
  presentedAt: null, voidedAt: null, voidReason: null, state: "OVERDUE", overdue: true,
  vehicle: { plate: `TST${id}A23`, brand: "Marca", model: "Modelo", color: "Cinza" }, notification: null,
});

function model(extra: Partial<ApresentacoesViewModel> = {}): ApresentacoesViewModel {
  return {
    list: { items: [item("1"), item("2")], total: 2 },
    counts: { vencidas: 12, "no-prazo": 8, "sem-notificacao": 5, apresentados: 3, anuladas: 1 },
    status: "ready", stale: false, lastUpdatedAt: null, target: null, page: 1, pageSize: 25, openKey: null,
    onTarget: () => undefined, onPage: () => undefined, onPageSize: () => undefined,
    onToggle: () => undefined, onRetry: () => undefined, renderDetail: row => <p>{`Detalhe ${row.id}`}</p>,
    ...extra,
  };
}

test("M05-08d T-F02 · CA-13: blocos aplicam o mesmo filtro da contagem e o chip remove", async () => {
  const targets: (PresentationTarget | null)[] = [];
  function Harness() {
    const [target, setTarget] = React.useState<PresentationTarget | null>(null);
    return <ApresentacoesView model={model({ target, onTarget: next => { targets.push(next); setTarget(next); } })} />;
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(<Harness />));
    const blocks = [
      ["Apresentação vencida", "vencidas", { state: "OVERDUE" }],
      ["No prazo", "no-prazo", { state: "OPEN" }],
      ["Vencidas sem notificação emitida", "sem-notificacao", { state: "OVERDUE", notified: "false" }],
      ["Apresentados", "apresentados", { state: "PRESENTED" }],
    ] as const;
    for (const [label, target, expected] of blocks) {
      const block = elements(container, el => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith(`${label}:`))[0];
      assert.ok(block);
      assert.match(text(block), new RegExp(String(model().counts[target])));
      await act(async () => (propsOf(block).onClick as () => void)());
      assert.equal(targets.at(-1), target);
      assert.equal(block.getAttribute("aria-pressed"), "true");
      const query = new URLSearchParams(presentationsQuery(target, 2, 25));
      const count = new URLSearchParams(presentationCountQuery(target));
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(query.get(key), value);
        assert.equal(count.get(key), value);
      }
      const remove = elements(container, el => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith("Remover o filtro"))[0];
      assert.ok(remove);
      await act(async () => (propsOf(remove).onClick as () => void)());
      assert.equal(targets.at(-1), null);
      assert.equal(elements(container, el => (el.getAttribute("class") ?? "") === "pat-filtro-chip").length, 0);
    }
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("M05-08d T-F03 · CA-13: clique, Enter e Espaço mantêm só um detalhe aberto", async () => {
  function Harness() {
    const [openKey, setOpenKey] = React.useState<string | null>(null);
    return <ApresentacoesView model={model({ openKey, onToggle: id => setOpenKey(current => current === id ? null : id) })} />;
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(<Harness />));
    const rows = () => elements(container, el => el.localName === "tr" && (el.getAttribute("class") ?? "").split(" ").includes("pat-ab-row"));
    const details = () => elements(container, el => el.localName === "p" && text(el).startsWith("Detalhe "));
    await act(async () => (propsOf(rows()[0]!).onClick as () => void)());
    assert.deepEqual(details().map(text), ["Detalhe 1"]);
    let prevented = false;
    const key = async (row: MiniDomElement, value: string) => act(async () => {
      (propsOf(row).onKeyDown as (event: unknown) => void)({ key: value, target: row, currentTarget: row, preventDefault: () => { prevented = true; } });
    });
    await key(rows()[1]!, "Enter");
    assert.equal(prevented, true);
    assert.deepEqual(details().map(text), ["Detalhe 2"]);
    await key(rows()[1]!, " ");
    assert.equal(details().length, 0);
    assert.equal(elements(rows()[0]!, el => el.localName === "button").length, 0);
    assert.equal(rows()[0]?.getAttribute("tabindex"), "0");
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("M05-08d T-F04 · CA-13: carregando, vazio, erro, acesso recusado e dados antigos têm estados próprios", () => {
  const html = (extra: Partial<ApresentacoesViewModel>) => renderToStaticMarkup(<ApresentacoesView model={model(extra)} />);
  assert.match(html({ status: "loading" }), /aria-busy="true"/);
  assert.match(html({ list: { items: [], total: 0 } }), /Nenhum veículo a apresentar/);
  assert.match(html({ list: { items: [], total: 0 }, target: "vencidas" }), /Nada neste filtro/);
  assert.match(html({ status: "error" }), /Não foi possível carregar os veículos a apresentar/);
  assert.match(html({ status: "error" }), /Tentar de novo/);
  const refused = html({ status: "forbidden" });
  assert.match(refused, /Acesso não permitido/);
  assert.doesNotMatch(refused, /TST1A23|TST2A23|Filtrar a lista|Apresentações no prazo × atrasadas/);
  assert.match(html({ stale: true, lastUpdatedAt: "2026-12-10T12:00:00.000Z" }), /desatualizad/i);
  assert.match(html({ stale: true }), /TST1A23/);
});

test("M05-08d T-F08 · CA-06: leitura autorizada imprime o histórico completo e falha de leitura bloqueia impressão", async () => {
  const { PresentationHistory } = await import("../src/modules/patios/presentations/components/PresentationHistory");
  const originalFetch = globalThis.fetch;
  const originalPrint = Object.getOwnPropertyDescriptor(dom.win, "print");
  let invalid = true;
  let printed = "";
  let prints = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  globalThis.fetch = async () => new Response(JSON.stringify({ data: invalid ? { versions: [null], acts: [] } : {
    versions: [{ kind: "LEGACY_IMPORT", version: 1, snapshot: { vehiclePlate: "TST1A23", repair: "Reparo histórico", dueAt: "2026-12-10T15:00:00.000Z" } }],
    acts: [{ kind: "PRESENTED", occurredAt: "2026-12-12T15:00:00.000Z", reason: "Reparo conferido", authorName: "Operador de teste" }],
  } }), { headers: { "content-type": "application/json" } });
  Object.defineProperty(dom.win, "print", { configurable: true, value: () => {
    prints++;
    const sheet = elements(container, el => el.hasAttribute("data-presentation-history-print"))[0];
    assert.ok(sheet);
    printed = text(sheet);
  } });
  try {
    await act(async () => root.render(<PresentationHistory item={item("1")} context={{ token: "test-session", permissions: ["presentation:read"] }} onRefused={() => undefined} />));
    assert.match(text(container), /Não foi possível carregar o histórico/);
    assert.equal(elements(container, el => el.localName === "button" && text(el).trim() === "Imprimir histórico").length, 0);
    invalid = false;
    const retry = elements(container, el => el.localName === "button" && text(el).trim() === "Tentar de novo")[0];
    assert.ok(retry);
    await act(async () => (propsOf(retry).onClick as () => void)());
    const print = elements(container, el => el.localName === "button" && text(el).trim() === "Imprimir histórico")[0];
    assert.ok(print, "consulta autorizada oferece impressão do histórico");
    await act(async () => (propsOf(print).onClick as () => void)());
    assert.equal(prints, 1);
    assert.match(printed, /Histórico de reapresentação.*Reparo histórico.*Reparo conferido/s);
    assert.match(printed, /importado do sistema antigo/);
    assert.equal(elements(container, el => el.hasAttribute("data-presentation-history-print")).length, 0);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = originalFetch;
    if (originalPrint) Object.defineProperty(dom.win, "print", originalPrint);
    else Reflect.deleteProperty(dom.win, "print");
  }
});

test("M05-08d T-F07/T-F08 · CA-06: versão nova suspende o histórico anterior até concluir a releitura", async () => {
  const { PresentationHistory } = await import("../src/modules/patios/presentations/components/PresentationHistory");
  const originalFetch = globalThis.fetch;
  let reads = 0;
  const empty = () => new Response(JSON.stringify({ data: { versions: [], acts: [] } }), { headers: { "content-type": "application/json" } });
  let release: (value: Response) => void = () => undefined;
  globalThis.fetch = async () => {
    if (++reads === 1) return new Response(JSON.stringify({ data: { versions: [], acts: [{ kind: "PRESENTED", reason: "Dados da leitura anterior" }] } }), { headers: { "content-type": "application/json" } });
    return new Promise<Response>(resolve => { release = resolve; });
  };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const context = { token: "test-session", permissions: ["presentation:read"] };
  try {
    await act(async () => root.render(<PresentationHistory item={item("1")} context={context} onRefused={() => undefined} />));
    assert.match(text(container), /Dados da leitura anterior/);
    await act(async () => root.render(<PresentationHistory item={{ ...item("1"), version: 2 }} context={context} onRefused={() => undefined} />));
    assert.equal(reads, 2);
    assert.doesNotMatch(text(container), /Dados da leitura anterior/);
    assert.match(text(container), /Carregando o histórico/);
    assert.equal(elements(container, el => el.localName === "button" && text(el).trim() === "Imprimir histórico").length, 0);
    await act(async () => release(empty()));
    assert.match(text(container), /Nenhum registro no histórico/);
  } finally {
    await act(async () => { release(empty()); root.unmount(); });
    dom.doc.body.removeChild(container);
    globalThis.fetch = originalFetch;
  }
});
