// Monta caixas de verdade (hook, caixa e barra) num DOM mínimo, para os testes de arrasto, teclado e barra.

import assert from "node:assert/strict";

import { installMiniDom, elements, propsOf, text, type MiniDomElement } from "./mini-dom";

export const dom = installMiniDom();

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { FloatingBox, FloatingBoxBar, useFloatingBoxes } = await import("../../src/components/floating-boxes");
type Api = import("../../src/components/floating-boxes").FloatingBoxesApi;

const IDS = ["lista", "equipe", "painel"] as const;
const FOLDS = { painel: ["equipe", "lista"] } as const;
const TRANSIENT = ["painel"] as const;
const base = { width: 320, height: 200, aberta: true, min: false } as const;
const defaults = () => ({
  lista: { ...base, ax: "l" as const, ay: "t" as const, x: 12, y: 12, z: 1 },
  equipe: { ...base, ax: "r" as const, ay: "b" as const, x: 12, y: 12, z: 2 },
  painel: { ...base, ax: "r" as const, ay: "b" as const, x: 12, y: 12, z: 3, width: 652, height: 352, aberta: false },
});

export async function mount(storageKey: string | null = "erp.mapa.caixas.v1.org.user") {
  const holder: { api?: Api } = {};
  function Harness() {
    const api = useFloatingBoxes({ storageKey, ids: IDS, defaults, stage: { width: 1200, height: 640 }, transient: TRANSIENT, foldTargets: FOLDS });
    holder.api = api;
    return createElement("div", null,
      createElement(FloatingBoxBar, { api, label: "Caixas", items: IDS.map((id) => ({ id, label: id, icon: null })) }),
      ...IDS.map((id) => createElement(FloatingBox, { key: id, id, title: id, api, children: createElement("p", { className: "corpo" }, id) })));
  }
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(createElement(Harness)); });
  const find = (match: (el: MiniDomElement) => boolean) => elements(container, match)[0];
  return {
    api: () => holder.api!,
    box: (id: string) => find((el) => el.getAttribute("data-box") === id),
    bar: (id: string) => find((el) => el.getAttribute("data-bar") === id),
    button: (label: string) => find((el) => el.localName === "button" && el.getAttribute("aria-label") === label),
    head: (id: string) => elements(find((el) => el.getAttribute("data-box") === id), (el) => el.localName === "h2")[0],
    body: (id: string) => elements(find((el) => el.getAttribute("data-box") === id), (el) => el.localName === "p")[0],
    find,
    text: () => text(container),
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

/** Dispara um manipulador do React no elemento, como se o evento tivesse nascido em `target`. */
export async function fire(element: MiniDomElement, handler: string, event: Record<string, unknown> = {}) {
  const run = propsOf(element)[handler] as ((e: unknown) => void) | undefined;
  assert.ok(run, `${handler} ausente em <${element.localName}>`);
  await act(async () => {
    run({ target: element, currentTarget: element, button: 0, pointerId: 1, preventDefault() {}, stopPropagation() {}, ...event });
  });
}

export async function run(action: () => void) {
  await act(async () => action());
}
