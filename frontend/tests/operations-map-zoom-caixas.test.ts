import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToString } from "react-dom/server";

import { moveBox, overlaps, rectOf } from "../src/components/floating-boxes/floating-boxes.geometry";
import { OperationsMapSchematicCanvas } from "../src/modules/operations/map/components/OperationsMapSchematicCanvas";
import { MAP_BOX_IDS, MAP_CONTROLS_RESERVE, mapBoxDefaults } from "../src/modules/operations/map/pages/OperationsMapPage";

// Ordem do dono (01/01): aproximação e centralizar juntos no canto INFERIOR DIREITO; nenhuma caixa os cobre.
const CSS = readFileSync(fileURLToPath(new URL("../src/styles/app.css", import.meta.url)), "utf8");
const LIBRE = readFileSync(fileURLToPath(new URL("../src/modules/operations/map/components/OperationsMapLibreCanvas.tsx", import.meta.url)), "utf8");
const STAGES = [{ width: 1184, height: 730 }, { width: 1024, height: 550 }];
const cornerOf = (stage: { width: number; height: number }) => ({
  left: stage.width - MAP_CONTROLS_RESERVE.width, top: stage.height - MAP_CONTROLS_RESERVE.height,
  width: MAP_CONTROLS_RESERVE.width, height: MAP_CONTROLS_RESERVE.height,
});

test("zoom e centralizar no canto inferior direito, no mapa normal e no esquema simples", () => {
  const rule = CSS.match(/(?:^|\n)\.opmap-zoom\s*\{([^}]*)\}/)![1];
  assert.match(rule, /right:\s*12px/);
  assert.match(rule, /bottom:\s*40px/); // acima da atribuição do mapa
  assert.doesNotMatch(rule, /\b(left|top):/);
  // 40 px de afastamento + 38 px de altura cabem no canto reservado.
  assert.ok(MAP_CONTROLS_RESERVE.height >= 40 + 38);
  assert.doesNotMatch(CSS, /\.maplibregl-ctrl-bottom-right\s*\{/);
  assert.match(LIBRE, /<OperationsMapZoomControls/);
  const html = renderToString(createElement(OperationsMapSchematicCanvas, { locations: [], onSelect: () => undefined }));
  for (const label of ["Afastar", "Centralizar", "Aproximar"]) assert.match(html, new RegExp(`aria-label="${label}"`));
});

test("nenhuma caixa cobre o canto dos controles: posição inicial (e restaurada) e arrasto até o canto", () => {
  for (const stage of STAGES) {
    const defaults = mapBoxDefaults(stage);
    for (const id of MAP_BOX_IDS) {
      const box = defaults[id];
      const rect = rectOf(box, { width: box.width, height: box.height }, stage, MAP_CONTROLS_RESERVE);
      assert.equal(overlaps(rect, cornerOf(stage)), false, `${id} cobre os controles em ${stage.width}×${stage.height}`);
    }
    for (const size of [{ width: 320, height: 250 }, { width: 652, height: 352 }]) {
      const anchor = moveBox({ left: 9999, top: 9999, size, stage, reserved: MAP_CONTROLS_RESERVE });
      assert.deepEqual([anchor.ax, anchor.ay, anchor.x, anchor.y], ["r", "b", 12, MAP_CONTROLS_RESERVE.height]);
    }
    // Do outro lado a caixa continua descendo até o encaixe normal.
    assert.equal(moveBox({ left: 0, top: 9999, size: { width: 320, height: 200 }, stage, reserved: MAP_CONTROLS_RESERVE }).y, 12);
  }
});
