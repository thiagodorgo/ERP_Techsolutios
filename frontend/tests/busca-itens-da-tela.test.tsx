import assert from "node:assert/strict";
import test from "node:test";

import { installMiniDom } from "./helpers/mini-dom";

// A tela aberta entrega os itens dela à busca da barra lateral (D-BUSCA-PADRAO).
installMiniDom();

const React = (await import("react")).default;
const { createRoot } = await import("react-dom/client");
const { findPaletteItems, usePaletteSource } = await import("../src/components/command-palette/sources");
const { findWorkOrdersForPalette, workOrderPaletteLabel } = await import("../src/modules/work-orders/work-orders-palette");
const { adaptWorkOrderResponse } = await import("../src/modules/work-orders/work-orders.adapter");

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;

const order = (id: string, code: string, plate?: string) =>
  adaptWorkOrderResponse({ id, code, title: "Remoção", status: "open", priority: "medium", serviceDetails: plate ? { plate } : null })!;
const answer = (items: ReturnType<typeof order>[], source: "api" | "fallback" = "api") => async () => ({
  items,
  pagination: { limit: 20, offset: 0, total: items.length },
  source,
});

test("ordens de serviço: acha pela placa, soma o que o servidor devolve e não repete", async () => {
  const loaded = [order("1", "OS-1", "ABC1D23"), order("2", "OS-2")];
  assert.equal(workOrderPaletteLabel(loaded[0]!), "OS-1 · ABC1D23 · Remoção");
  const asked: string[] = [];
  const found = await findWorkOrdersForPalette("abc-1d", loaded, async (term) => {
    asked.push(term);
    return answer([loaded[0]!, order("3", "OS-3")])();
  });
  assert.deepEqual(found.map((item) => item.id), ["1", "3"]);
  assert.deepEqual(asked, ["abc-1d"], "a procura do servidor recebe o que foi digitado");
});

test("ordens de serviço: leitura que falha mantém o que a tela já tem", async () => {
  const loaded = [order("1", "OS-1", "ABC1D23")];
  for (const failing of [async () => Promise.reject(new Error("rede")), answer([order("9", "OS-9")], "fallback")]) {
    assert.deepEqual((await findWorkOrdersForPalette("ABC1D23", loaded, failing)).map((item) => item.id), ["1"]);
  }
});

test("a fonte vale enquanto a tela está aberta; fonte que falha não derruba a busca", async () => {
  const item = (label: string) => ({ id: label, label, open: () => undefined });
  function Screen({ label, fail = false }: { label: string; fail?: boolean }) {
    const source = React.useCallback(async () => {
      if (fail) throw new Error("rede");
      return [item(label)];
    }, [label, fail]);
    usePaletteSource(source);
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(React.createElement(React.Fragment, null,
    React.createElement(Screen, { key: "a", label: "Vistoria" }),
    React.createElement(Screen, { key: "b", label: "Quebrada", fail: true }))));
  assert.deepEqual((await findPaletteItems("vis")).map((found) => found.label), ["Vistoria"]);
  assert.deepEqual(await findPaletteItems("v"), [], "uma letra não dispara leitura");
  await act(async () => root.unmount());
  assert.deepEqual(await findPaletteItems("vis"), [], "ao sair da tela a fonte some");
});

test("a busca em aberto invalida os resultados quando a página retira a fonte", async () => {
  const { getPaletteSources, getServerPaletteSources, subscribePaletteSources } = await import("../src/components/command-palette/sources");
  const source = () => [{ id: "1", label: "Vistoria", open: () => undefined }];
  let registered: ReturnType<typeof getPaletteSources> = new Set();
  function PaletteObserver() {
    registered = React.useSyncExternalStore(subscribePaletteSources, getPaletteSources, getServerPaletteSources);
    return null;
  }
  function Screen({ visible }: { readonly visible: boolean }) {
    usePaletteSource(visible ? source : null);
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container as unknown as Element);
  const render = (visible: boolean) => root.render(React.createElement(React.Fragment, null,
    React.createElement(PaletteObserver), React.createElement(Screen, { visible })));
  try {
    await act(async () => render(true));
    const previous = registered;
    assert.equal(previous.size, 1);
    assert.deepEqual((await findPaletteItems("vis")).map(({ label }) => label), ["Vistoria"]);
    await act(async () => render(false));
    assert.notEqual(registered, previous, "a busca é avisada da retirada");
    assert.equal(registered.size, 0);
    assert.deepEqual(await findPaletteItems("vis"), []);
  } finally {
    await act(async () => root.unmount());
  }
});
