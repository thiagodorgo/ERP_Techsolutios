import type { StyleSpecification } from "maplibre-gl";

// O mesmo mapa do site (frontend/src/modules/operations/map/map/mapStyle.ts): Amazon Location "Standard" nas cores da casa. O
// portal tem build próprio e não enxerga as dependências do site, por isso a cópia; tests/authority-portal-inicio.test.ts
// falha se as duas divergirem. Termos do provedor: só cor muda; fontes, camadas e atribuição ficam como vieram.
const COLORS = {
  background: "#f6f2ea",
  water: "#b7d9ec",
  landuse: "#efece2",
  park: "#d5e8c9",
  building: "#e2dccd",
  roadMinor: "#ffffff",
  roadMajor: "#fbe7a3",
  boundary: "#b9a8c9",
  label: "#3f4a5c",
  labelHalo: "#ffffff",
} as const;

const GROUPS: ReadonlyArray<readonly [RegExp, string]> = [
  [/water|ocean|river|lake/i, COLORS.water],
  [/building/i, COLORS.building],
  [/motorway|highway|major|trunk|primary/i, COLORS.roadMajor],
  [/road|street|bridge|tunnel|path/i, COLORS.roadMinor],
  [/park|forest|wood|green/i, COLORS.park],
  [/land|earth|sand|area/i, COLORS.landuse],
  [/boundar|admin/i, COLORS.boundary],
];

type StyleLayer = { id: string; type: string; paint?: Record<string, unknown> };

function layerColor(layer: StyleLayer, property: string): string | null {
  if (layer.type === "background") return COLORS.background;
  if (layer.type === "symbol") {
    if (property === "text-color") return COLORS.label;
    return property === "text-halo-color" ? COLORS.labelHalo : null;
  }
  return GROUPS.find(([pattern]) => pattern.test(layer.id))?.[1] ?? null;
}

export function buildPortalMapStyle(descriptor: StyleSpecification): StyleSpecification {
  const layers = (descriptor.layers as unknown as StyleLayer[]).map((layer) => layer.paint
    ? {
        ...layer,
        paint: Object.fromEntries(Object.entries(layer.paint).map(([property, value]) => [
          property, property.endsWith("-color") ? layerColor(layer, property) ?? value : value,
        ])),
      }
    : layer);
  return { ...descriptor, layers: layers as unknown as StyleSpecification["layers"] };
}

export function mapStyleUrl(key: string, region: string): string {
  return `https://maps.geo.${region}.amazonaws.com/v2/styles/Standard/descriptor?key=${encodeURIComponent(key)}&color-scheme=Light`;
}

/** A falha nunca leva o endereço nem a chave. */
export async function loadPortalMapStyle(key: string, region: string, fetcher: typeof fetch = fetch): Promise<StyleSpecification> {
  try {
    const response = await fetcher(mapStyleUrl(key, region));
    if (response.ok) return buildPortalMapStyle((await response.json()) as StyleSpecification);
  } catch {
    // cai na recusa abaixo
  }
  throw new Error("map_style_unavailable");
}
