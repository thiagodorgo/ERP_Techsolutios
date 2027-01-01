import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import type { DragEvent, KeyboardEvent } from "react";
import { ASSEMBLY_MIME, useAssemblyDrag, type AssemblyPosition, type AssemblySource } from "../src/components/useAssemblyDrag";

function mount(enabled = true) {
  const placed: { source: AssemblySource; position: AssemblyPosition }[] = [];
  let assembly!: ReturnType<typeof useAssemblyDrag>;
  function Harness() {
    assembly = useAssemblyDrag({ enabled, positions: [{ section: 0, beforeId: "a" }, { section: 0, beforeId: "b" }, { section: 0, beforeId: null }], onPlace: (source, position) => placed.push({ source, position }) });
    return <button {...assembly.sourceProps({ kind: "available", id: "observation" })}>Campo</button>;
  }
  const html = renderToString(<Harness />);
  return { assembly, placed, html };
}

function event(data: Record<string, string> = {}, clientY = 1) {
  let prevented = false;
  const fake = {
    clientY, currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 100 }), querySelectorAll: () => [] }, relatedTarget: null,
    preventDefault: () => { prevented = true; }, stopPropagation() {},
    dataTransfer: { get types() { return Object.keys(data); }, setData: (type: string, value: string) => { data[type] = value; }, getData: (type: string) => data[type] ?? "", effectAllowed: "none", dropEffect: "none" },
  };
  return { event: fake as unknown as DragEvent<HTMLElement>, prevented: () => prevented, data };
}

for (const kind of ["available", "existing"] as const) {
  test(`T-peça-${kind}: tipo próprio e posição superior/inferior no drop real`, () => {
    for (const [y, beforeId] of [[10, "a"], [90, null]] as const) {
      const { assembly, placed } = mount();
      const drag = event({}, y);
      assembly.sourceProps({ kind, id: "campo" }).onDragStart(drag.event);
      assert.deepEqual(Object.keys(drag.data), [ASSEMBLY_MIME[kind]]);
      const target = assembly.targetProps({ section: 0, beforeId: "a" }, { section: 0, beforeId: null });
      target.onDrop(drag.event); // não depende do hover anterior
      assert.deepEqual(placed, [{ source: { kind, id: "campo" }, position: { section: 0, beforeId } }]);
    }
  });
}

test("T-peça-fora: terminar fora não insere e invalida drop posterior", () => {
  const { assembly, placed } = mount();
  const drag = event();
  const source = assembly.sourceProps({ kind: "available", id: "observation" });
  source.onDragStart(drag.event);
  source.onDragEnd();
  assembly.targetProps({ section: 0, beforeId: null }).onDrop(drag.event);
  assert.equal(placed.length, 0);
});

test("T-peça-intervalo: espaço entre cartões preserva o ponto escolhido", () => {
  for (const [y, expected] of [[-10, "a"], [50, "b"], [110, null]] as const) {
    const { assembly, placed } = mount();
    const drag = event({}, y);
    Object.assign(drag.event.currentTarget, { querySelectorAll: () => [
      { dataset: { assemblyItem: "a" }, getBoundingClientRect: () => ({ top: 0, height: 40 }) },
      { dataset: { assemblyItem: "b" }, getBoundingClientRect: () => ({ top: 60, height: 40 }) },
    ] });
    assembly.sourceProps({ kind: "available", id: "observation" }).onDragStart(drag.event);
    assembly.targetProps({ section: 0, beforeId: null }).onDrop(drag.event);
    assert.equal(placed[0]?.position.beforeId, expected);
  }
});

test("T-peça-travada: enabled falso impede fonte e drop", () => {
  const { assembly, placed, html } = mount(false);
  assert.match(html, /draggable="false"/);
  const drag = event();
  assembly.sourceProps({ kind: "available", id: "observation" }).onDragStart(drag.event);
  assert.equal(drag.prevented(), true);
  assert.deepEqual(drag.data, {});
  assembly.targetProps({ section: 0, beforeId: null }).onDrop(drag.event);
  assert.equal(placed.length, 0);
});

test("T-peça-externo: texto, arquivo e MIME próprio sem origem local não criam", () => {
  const samples: Record<string, string>[] = [{ "text/plain": "observation" }, { Files: "foto" }, { [ASSEMBLY_MIME.available]: "observation" }];
  for (const data of samples) {
    const { assembly, placed } = mount();
    const drag = event(data);
    const target = assembly.targetProps({ section: 0, beforeId: null });
    target.onDragOver(drag.event);
    target.onDrop(drag.event);
    assert.equal(placed.length, 0);
    assert.equal(drag.prevented(), true, "também impede navegação nativa ao soltar arquivo externo");
    assert.equal(drag.event.dataTransfer.dropEffect, "none");
  }
});

test("T-peça-alterado: payload de outro item ou arquivo durante arraste é rejeitado", () => {
  for (const payload of ["other", "file"] as const) {
    const { assembly, placed } = mount();
    const drag = event();
    assembly.sourceProps({ kind: "available", id: "observation" }).onDragStart(drag.event);
    if (payload === "file") drag.data.Files = "foto";
    else drag.data[ASSEMBLY_MIME.available] = "outro";
    assembly.targetProps({ section: 0, beforeId: null }).onDrop(drag.event);
    assert.equal(placed.length, 0);
  }
});


test("T-peça-teclado: Shift+Espaço escolhe e Escape cancela sem interceptar Espaço nativo", () => {
  const { assembly, placed, html } = mount();
  const source = assembly.sourceProps({ kind: "available", id: "observation" });
  function keyEvent(shiftKey: boolean, key = " ") {
    let prevented = false;
    const button = { tagName: "BUTTON" };
    const event = { target: button, currentTarget: button, altKey: false, shiftKey, key, code: key === " " ? "Space" : key, preventDefault: () => { prevented = true; }, stopPropagation() {} };
    return { event: event as unknown as KeyboardEvent<HTMLElement>, prevented: () => prevented };
  }
  const native = keyEvent(false);
  source.onKeyDown(native.event);
  assert.equal(native.prevented(), false);
  const pick = keyEvent(true);
  source.onKeyDown(pick.event);
  assert.equal(pick.prevented(), true, "Shift+Espaço inicia o gesto sem ativar o clique nativo");
  const escape = keyEvent(false, "Escape");
  source.onKeyDown(escape.event);
  assert.equal(escape.prevented(), true);
  assert.equal(placed.length, 0);
  const nativeAfterCancel = keyEvent(false);
  source.onKeyDown(nativeAfterCancel.event);
  assert.equal(nativeAfterCancel.prevented(), false);
  assert.match(html, /aria-keyshortcuts="Shift\+Space"/);
});
