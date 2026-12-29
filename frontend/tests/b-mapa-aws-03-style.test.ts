// B-MAPA-AWS F4 — mapa base da AWS recolorido: só cor muda (termos da AWS), endereço certo e reserva sem chave.
import assert from "node:assert/strict";
import test from "node:test";
import type { StyleSpecification } from "maplibre-gl";

import {
  OPERATIONAL_MAP_STYLE,
  OPERATIONAL_MAP_TOKENS as t,
  awsStyleDescriptorUrl,
  buildPatioSulAwsStyle,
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

test("T-W03 sem chave usa o mapa de reserva; falha não leva a chave no erro", async (context) => {
  const original = process.env.VITE_AWS_LOCATION_MAP_KEY;
  context.after(() => {
    if (original === undefined) delete process.env.VITE_AWS_LOCATION_MAP_KEY;
    else process.env.VITE_AWS_LOCATION_MAP_KEY = original;
  });
  delete process.env.VITE_AWS_LOCATION_MAP_KEY;
  let called = 0;
  const offline = (async () => { called += 1; throw new Error("https://x?key=chave-teste"); }) as typeof fetch;
  assert.equal(await loadOperationalMapStyle(offline), OPERATIONAL_MAP_STYLE);
  assert.equal(called, 0);

  process.env.VITE_AWS_LOCATION_MAP_KEY = "chave-teste";
  await assert.rejects(loadOperationalMapStyle(offline), (error: Error) => error.message === "map_style_unavailable");
  const ok = (async () => new Response(JSON.stringify(synthetic), { status: 200 })) as typeof fetch;
  const styled = await loadOperationalMapStyle(ok);
  assert.deepEqual(styled, buildPatioSulAwsStyle(synthetic), "depois da falha, tenta de novo");
});
