import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

// B-LEG-M05-10 (F2) — a aba "Sistema antigo" na tela de Repasse: só leitura e só para quem pode ler o acervo.
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { PayoutsContent } = await import("../src/modules/finance/payouts/pages/PayoutsPage");
type Props = import("../src/modules/finance/payouts/pages/PayoutsPage").PayoutsContentProps;

const act = React.act;

async function mount(change: Partial<Props>) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const nothing = () => undefined;
  const props: Props = {
    status: "empty", list: null, summary: null, stale: false, updatedAt: null, permissions: [], filters: { page: 1 }, filtersOpen: false, expandedId: null, detail: null,
    onFilters: nothing, onPage: nothing, onToggleFilters: nothing, onExpand: nothing, onRetry: nothing, onRetryDetail: nothing, ...change,
  };
  await act(async () => { root.render(React.createElement(MemoryRouter, null, React.createElement(PayoutsContent, props))); });
  const tabs = () => elements(container, (el) => el.getAttribute("role") === "tab" || propsOf(el).role === "tab");
  return { container, tabs, close: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const panel = React.createElement("p", null, "PAINEL-ANTIGO");

test("T-F2-01: com acesso ao acervo há duas abas; a antiga troca o conteúdo e tira os filtros dos repasses de hoje", async () => {
  const chosen: string[] = [];
  const view = await mount({ archive: { active: false, panel, onSelect: (tab) => chosen.push(tab) } });
  assert.deepEqual(view.tabs().map((tab) => text(tab)), ["Repasses", "Sistema antigo"]);
  assert.doesNotMatch(text(view.container), /PAINEL-ANTIGO/);
  await act(async () => (propsOf(view.tabs()[1]!).onClick as () => void)());
  assert.deepEqual(chosen, ["antigo"]);
  await view.close();
  const old = await mount({ archive: { active: true, panel, onSelect: () => undefined } });
  assert.match(text(old.container), /PAINEL-ANTIGO/);
  assert.doesNotMatch(text(old.container), /Filtros|Nenhum repasse ainda/);
  await old.close();
});

test("T-F2-02: sem acesso ao acervo não há aba; sem acesso a repasses, nem a aba antiga", async () => {
  const none = await mount({});
  assert.equal(none.tabs().length, 0);
  await none.close();
  const forbidden = await mount({ status: "forbidden", archive: { active: true, panel, onSelect: () => undefined } });
  assert.equal(forbidden.tabs().length, 0);
  assert.doesNotMatch(text(forbidden.container), /PAINEL-ANTIGO/);
  await forbidden.close();
});
