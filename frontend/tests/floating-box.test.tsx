import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fire, mount, dom } from "./helpers/floating-boxes-harness";

const PAGE = readFileSync(fileURLToPath(new URL("../src/modules/operations/map/pages/OperationsMapPage.tsx", import.meta.url)), "utf8");
const KEY = "erp.mapa.caixas.v1.org.user";

/** Arrasta a partir de `from` (alvo do ponteiro) pelos deslocamentos dados. */
async function drag(screen: Awaited<ReturnType<typeof mount>>, from: Parameters<typeof fire>[0], moves: readonly [number, number][], end = "onPointerUp") {
  const box = screen.box("lista");
  await fire(box, "onPointerDown", { target: from, clientX: 100, clientY: 100 });
  for (const [dx, dy] of moves) await fire(box, "onPointerMove", { target: from, clientX: 100 + dx, clientY: 100 + dy });
  if (end) await fire(box, end, { target: from });
}

test("T-02 arrasto: limiar de 4 px, captura e cancelamento", async () => {
  dom.storage.clear();
  const screen = await mount();
  const captured: number[] = [];
  Object.assign(screen.box("lista"), { setPointerCapture: (id: number) => captured.push(id) });

  await drag(screen, screen.head("lista"), [[2, 2]]);
  assert.deepEqual(captured, [1]);
  assert.equal(screen.api().boxes.lista.movida, false);
  assert.equal(screen.api().boxes.lista.x, 12);

  await drag(screen, screen.head("lista"), [[100, 80]]);
  assert.deepEqual([screen.api().boxes.lista.x, screen.api().boxes.lista.y], [112, 92]);
  assert.equal(screen.api().boxes.lista.movida, true);
  assert.equal(JSON.parse(dom.storage.get(KEY)!).lista.x, 112);

  // Cancelado pelo sistema: o arrasto termina e o movimento seguinte não mexe mais.
  await drag(screen, screen.head("lista"), [[50, 0]], "onPointerCancel");
  await fire(screen.box("lista"), "onPointerMove", { clientX: 900, clientY: 100 });
  assert.equal(screen.api().boxes.lista.x, 162);

  // Esc durante o arrasto devolve a caixa ao lugar.
  await drag(screen, screen.head("lista"), [[200, 0]], "");
  assert.equal(screen.api().boxes.lista.x, 362);
  const { act } = await import("react");
  await act(async () => { dom.win.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} } as never); });
  assert.equal(screen.api().boxes.lista.x, 162);
  await screen.unmount();
});

test("T-03 convivência: corpo da caixa não arrasta e as caixas ficam fora do contêiner do mapa", async () => {
  dom.storage.clear();
  const screen = await mount();
  await drag(screen, screen.body("lista"), [[100, 80]]);
  assert.equal(screen.api().boxes.lista.x, 12);
  assert.equal(screen.api().boxes.lista.movida, false);
  // Os botões do cabeçalho também não arrastam.
  await drag(screen, screen.button("Minimizar lista"), [[100, 80]]);
  assert.equal(screen.api().boxes.lista.x, 12);
  await screen.unmount();

  const mapSlot = PAGE.slice(PAGE.indexOf('className="opmap-stage__map"'));
  assert.doesNotMatch(mapSlot.slice(0, mapSlot.indexOf("</div>")), /FloatingBox/);
});

test("T-04 teclado: setas, Shift+seta e volta do foco", async () => {
  dom.storage.clear();
  const screen = await mount();
  const handle = screen.button("Mover lista");
  await fire(handle, "onKeyDown", { key: "ArrowRight" });
  await fire(handle, "onKeyDown", { key: "ArrowDown" });
  assert.deepEqual([screen.api().boxes.lista.x, screen.api().boxes.lista.y], [36, 36]);
  assert.match(screen.text(), /lista movida para baixo/);

  await fire(handle, "onKeyDown", { key: "ArrowRight", shiftKey: true });
  assert.deepEqual([screen.api().boxes.lista.ax, screen.api().boxes.lista.x], ["r", 12]);

  await fire(screen.button("Fechar lista"), "onClick");
  assert.equal(screen.box("lista"), undefined);
  assert.equal(dom.doc.activeElement, screen.bar("lista"));
  await screen.unmount();
});
