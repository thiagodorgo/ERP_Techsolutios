import type { StyleSpecification } from "maplibre-gl";
import { readFrontendEnv } from "../../../../config/env";

/**
 * Estilo do mapa base: Amazon Location (B-MAPA-AWS F4), recolorido nas cores do ERP.
 * Sem chave de mapa, ou com falha da AWS, não há mapa base: cada tela cai no seu esquema simples.
 */

// Tokens do basemap operacional CLARO (calibrado visualmente contra o Voyager do protótipo).
export const OPERATIONAL_MAP_TOKENS = {
  background: "#f6f2ea",
  water: "#b7d9ec",
  waterwayLine: "#a9cfe4",
  landcover: "#ebeee3",
  landuse: "#efece2",
  park: "#d5e8c9",
  building: "#e2dccd",
  roadMinor: "#ffffff",
  roadMajor: "#fbe7a3",
  roadMotorway: "#f8d98a",
  boundary: "#b9a8c9",
  label: "#3f4a5c",
  labelHalo: "#ffffff",
  roadLabel: "#6b7280",
} as const;

// --- Mapa base da Amazon Location, recolorido nas cores do ERP ------------------------------
// Termos (§82.4.f e §82.10): só propriedades de COR mudam. Fontes, camadas, atribuição e metadados
// ficam como a AWS entrega, e nada nosso vai sobre o mapa base.

const AWS_COLOR_GROUPS: ReadonlyArray<readonly [RegExp, string]> = [
  [/water|ocean|river|lake/i, OPERATIONAL_MAP_TOKENS.water],
  [/building/i, OPERATIONAL_MAP_TOKENS.building],
  [/motorway|highway|major|trunk|primary/i, OPERATIONAL_MAP_TOKENS.roadMajor],
  [/road|street|bridge|tunnel|path/i, OPERATIONAL_MAP_TOKENS.roadMinor],
  [/park|forest|wood|green/i, OPERATIONAL_MAP_TOKENS.park],
  [/land|earth|sand|area/i, OPERATIONAL_MAP_TOKENS.landuse],
  [/boundar|admin/i, OPERATIONAL_MAP_TOKENS.boundary],
];

type StyleLayer = { id: string; type: string; paint?: Record<string, unknown> };

function awsLayerColor(layer: StyleLayer, property: string): string | null {
  const t = OPERATIONAL_MAP_TOKENS;
  if (layer.type === "background") return t.background;
  if (layer.type === "symbol") {
    if (property === "text-color") return t.label;
    if (property === "text-halo-color") return t.labelHalo;
    return null; // ícones (placas de rodovia e afins) ficam como vieram
  }
  return AWS_COLOR_GROUPS.find(([pattern]) => pattern.test(layer.id))?.[1] ?? null;
}

export function buildPatioSulAwsStyle(descriptor: StyleSpecification): StyleSpecification {
  const layers = (descriptor.layers as unknown as StyleLayer[]).map((layer) => {
    if (!layer.paint) return layer;
    const paint = Object.fromEntries(
      Object.entries(layer.paint).map(([property, value]) => [
        property,
        property.endsWith("-color") ? awsLayerColor(layer, property) ?? value : value,
      ]),
    );
    return { ...layer, paint };
  });
  return { ...descriptor, layers: layers as unknown as StyleSpecification["layers"] };
}

export function awsStyleDescriptorUrl(key: string, region: string): string {
  return `https://maps.geo.${region}.amazonaws.com/v2/styles/Standard/descriptor?key=${encodeURIComponent(key)}&color-scheme=Light`;
}

/** Há chave de mapa no ambiente? Sem ela, as telas mostram o esquema simples sem tentar a rede. */
export function hasAwsMapKey(): boolean {
  return readFrontendEnv("VITE_AWS_LOCATION_MAP_KEY").trim().length > 0;
}

/** Atribuição do mapa base: sempre ligada (termos §82.10). */
export const AWS_MAP_ATTRIBUTION_CONTROL = { compact: true } as const;

let awsStyleRequest: Promise<StyleSpecification> | null = null;

/**
 * Estilo que os três mapas usam. Sem chave ou com falha da AWS vira erro SEM endereço nem chave:
 * o mapa cai no estado honesto de quem chamou.
 */
export function loadOperationalMapStyle(fetcher: typeof fetch = fetch): Promise<StyleSpecification> {
  if (!hasAwsMapKey()) return Promise.reject(new Error("map_key_missing"));
  const key = readFrontendEnv("VITE_AWS_LOCATION_MAP_KEY").trim();
  awsStyleRequest ??= fetcher(awsStyleDescriptorUrl(key, readFrontendEnv("VITE_AWS_LOCATION_REGION") || "sa-east-1"))
    .then(async (response) => {
      if (!response.ok) throw new Error("map_style_unavailable");
      return buildPatioSulAwsStyle((await response.json()) as StyleSpecification);
    })
    .catch(() => {
      awsStyleRequest = null; // a próxima abertura tenta de novo
      throw new Error("map_style_unavailable");
    });
  return awsStyleRequest;
}

// D4 (J-MAPAS-10) — default de câmera: BRASIL inteiro (verbatim do protótipo do dono:
// "Brasil — só até o operador focar em outra área"). [lng, lat] na ordem MapLibre.
export const OPERATIONAL_MAP_DEFAULT_CENTER: [number, number] = [-52.5, -15.5];
export const OPERATIONAL_MAP_DEFAULT_ZOOM = 4;
