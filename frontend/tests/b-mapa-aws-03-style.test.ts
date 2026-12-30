// B-MAPA-AWS F4 — mapa base da AWS recolorido: só cor muda (termos da AWS), endereço certo e reserva sem chave.
import assert from "node:assert/strict";
import test from "node:test";
import type { StyleSpecification } from "maplibre-gl";

import {
  AWS_MAP_ATTRIBUTION_CONTROL,
  OPERATIONAL_MAP_TOKENS as t,
  awsStyleDescriptorUrl,
  buildPatioSulAwsStyle,
  hasAwsMapKey,
  loadOperationalMapStyle,
} from "../src/modules/operations/map/map/mapStyle";

const source = { type: "vector", url: "https://exemplo.invalid/tiles", attribution: "© Fonte do mapa" };
const synthetic = {
  version: 8,
  metadata: { a: 1 },
  sources: { base: source },
  glyphs: "https://exemplo.invalid/{fontstack}/{range}.pbf",
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#000" } },
    { id: "water_area", type: "fill", paint: { "fill-color": "#000", "fill-opacity": 0.5 } },
    { id: "road_major", type: "line", paint: { "line-color": "#000", "line-width": 3 } },
    { id: "place_label", type: "symbol", layout: { "text-size": 12 }, paint: { "text-color": "#000", "text-halo-color": "#111", "icon-color": "#222" } },
    { id: "coisa_desconhecida", type: "fill", paint: { "fill-color": "#333" } },
  ],
} as unknown as StyleSpecification;

test("T-W01 recolorir estilo sintético: só as cores mudam", () => {
  const styled = buildPatioSulAwsStyle(synthetic);
  assert.deepEqual(styled.sources, synthetic.sources);
  assert.deepEqual((styled as { metadata?: unknown }).metadata, { a: 1 });
  assert.deepEqual(styled.layers.map((layer) => layer.id), synthetic.layers.map((layer) => layer.id));
  assert.deepEqual(styled.layers.map((layer) => (layer as { paint?: unknown }).paint), [
    { "background-color": t.background },
    { "fill-color": t.water, "fill-opacity": 0.5 },
    { "line-color": t.roadMajor, "line-width": 3 },
    { "text-color": t.label, "text-halo-color": t.labelHalo, "icon-color": "#222" },
    { "fill-color": "#333" },
  ]);
  assert.equal((synthetic.layers[0] as { paint: Record<string, string> }).paint["background-color"], "#000", "o original não muda");
});

test("T-W02 endereço com região e esquema claro", () => {
  assert.equal(
    awsStyleDescriptorUrl("k y", "sa-east-1"),
    "https://maps.geo.sa-east-1.amazonaws.com/v2/styles/Standard/descriptor?key=k%20y&color-scheme=Light",
  );
});

test("T-W03 sem chave há esquema, erro sem chave e P-MAPA-NOMES-INGLES prefere português", async (context) => {
  const original = process.env.VITE_AWS_LOCATION_MAP_KEY;
  context.after(() => {
    if (original === undefined) delete process.env.VITE_AWS_LOCATION_MAP_KEY;
    else process.env.VITE_AWS_LOCATION_MAP_KEY = original;
  });
  delete process.env.VITE_AWS_LOCATION_MAP_KEY;

  // Sem chave configurada o mapa NÃO tem tiles: o canvas usa a visão esquemática (A-W3).
  assert.equal(hasAwsMapKey(), false);
  let called = 0;
  const offline = (async () => { called += 1; throw new Error("https://x?key=chave-teste"); }) as typeof fetch;
  // Recusa NA HORA, sem fetch, sem exceção para a tela (o canvas trata o fallback).
  await assert.rejects(loadOperationalMapStyle(offline), (error: Error) => error.message === "map_style_unavailable");
  assert.equal(called, 0);

  process.env.VITE_AWS_LOCATION_MAP_KEY = "chave-teste";
  assert.equal(hasAwsMapKey(), true);
  await assert.rejects(loadOperationalMapStyle(offline), (error: Error) => !error.message.includes("chave-teste"), "erro não vaza o valor da chave");
  const english = ["coalesce", ["get", "name:en"], ["get", "name"]];
  const reference = ["get", "ref"];
  const descriptor = {
    ...synthetic,
    layers: [{
      id: "place_label",
      type: "symbol",
      layout: {
        "text-size": 12,
        "text-field": ["case", ["has", "ref"], reference, ["upcase", english]],
      },
    }],
  };
  const ok: typeof fetch = async () => new Response(JSON.stringify(descriptor), { status: 200 });
  const styled = await loadOperationalMapStyle(ok);
  assert.deepEqual(styled, descriptor, "depois da falha, tenta de novo");

  const localized = await loadOperationalMapStyle(ok, "pt");
  assert.deepEqual(localized.sources, descriptor.sources);
  assert.deepEqual(localized.layers[0], {
    ...descriptor.layers[0],
    layout: {
      "text-size": 12,
      "text-field": ["case", ["has", "ref"], reference, ["upcase", [
        "coalesce", ["get", "name:pt"], ["get", "name:en"], ["get", "name"],
      ]]],
    },
  });
  assert.deepEqual(await loadOperationalMapStyle(ok), descriptor, "a preferência do mapa operacional não altera os outros consumidores");
});

test("T-W01/M17 atribuição da AWS fica sempre ligada (AWS_MAP_ATTRIBUTION_CONTROL)", () => {
  assert.deepEqual(AWS_MAP_ATTRIBUTION_CONTROL, { compact: true });
});
