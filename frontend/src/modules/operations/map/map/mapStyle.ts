import type { StyleSpecification } from "maplibre-gl";
import { readFrontendEnv } from "../../../../config/env";

/**
 * Ω1 (J-002) → J-MAPAS-10 (PLANO-MAPA-PIXEL, D1) → B-MAPA-AWS F4 — Estilo do Mapa Operacional.
 *
 * Fonte de tiles: Amazon Location ("Standard" recolorido nas cores do ERP), com a chave SÓ de mapa
 * restrita ao domínio (P-MAPA-4). Termos §82.4.f/§82.10: só propriedades de COR mudam; fontes,
 * camadas, atribuição e metadados ficam como a AWS entrega. A preferência de idioma do
 * Mapa Operacional usa as traduções que fazem parte do próprio mapa. Sem chave configurada o mapa NÃO
 * inventa tiles: os consumidores caem no esquemático (A-W3, P-MAPA-CHAVE-NO-BUILD).
 *
 * A paleta clara "voyager-like" do protótipo do dono (CARTO Voyager rejeitado por ToS; a opção de
 * tiles gratuita de terceiro saiu na F4) virou o token-set de recoloração das camadas da AWS, com
 * atribuição sempre ligada.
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

/**
 * B-MAPA-AWS F4 — sem chave de mapa configurada o mapa NÃO tem tiles: os consumidores usam o
 * fallback esquemático (A-W3). A chave SÓ de mapa nunca aparece no DOM nem no console.
 */
export function hasAwsMapKey(): boolean {
  return readFrontendEnv("VITE_AWS_LOCATION_MAP_KEY").length > 0;
}

/**
 * Atribuição da AWS SEMPRE ligada (Termos §82.4.f: nada nosso sobre o mapa base, atribuição mantida).
 * Este é o único estado aceito; desligar a atribuição é o defeito que a mutação M17 prova em T-W01.
 */
export const AWS_MAP_ATTRIBUTION_CONTROL: { readonly compact: true } = { compact: true };

// --- B-MAPA-AWS F4: mapa base da Amazon Location, recolorido nas cores do ERP ---------------------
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

// O descritor da AWS usa coalesce entre os nomes traduzidos e o nome local.
// Preferir o idioma antes dessa sequência preserva as reservas definidas pelo provedor.
function preferLabelLanguage(expression: unknown, property: string): unknown {
  if (!Array.isArray(expression) || expression[0] === "literal") return expression;
  const [, preferred, fallback] = expression;
  if (
    expression[0] === "coalesce" &&
    Array.isArray(preferred) && preferred[0] === "get" &&
    typeof preferred[1] === "string" && /^name:[a-z_-]+$/i.test(preferred[1]) &&
    Array.isArray(fallback) && fallback[0] === "get"
  ) {
    return preferred[1] === property ? expression : ["coalesce", ["get", property], ...expression.slice(1)];
  }
  return expression.map((part: unknown) => preferLabelLanguage(part, property));
}

function localizeAwsLabels(style: StyleSpecification, language: string): StyleSpecification {
  return {
    ...style,
    layers: style.layers.map((layer) => {
      if (layer.type !== "symbol" || !layer.layout?.["text-field"]) return layer;
      const text = preferLabelLanguage(layer.layout["text-field"], `name:${language}`) as typeof layer.layout["text-field"];
      return { ...layer, layout: { ...layer.layout, "text-field": text } };
    }),
  };
}

let awsStyleRequest: Promise<StyleSpecification> | null = null;

/**
 * Estilo que os três mapas usam. Com a chave de mapa configurada: Amazon Location recolorido.
 * Sem chave: recusa NA HORA — o canvas cai no fallback esquemático/honesto (A-W3), nunca num
 * mapa de terceiro. Falha da AWS vira erro SEM endereço nem chave: o mapa cai no estado honesto.
 */
export function loadOperationalMapStyle(fetcher: typeof fetch = fetch, labelLanguage?: "pt"): Promise<StyleSpecification> {
  const key = readFrontendEnv("VITE_AWS_LOCATION_MAP_KEY");
  if (!key) return Promise.reject(new Error("map_style_unavailable"));
  awsStyleRequest ??= fetcher(awsStyleDescriptorUrl(key, readFrontendEnv("VITE_AWS_LOCATION_REGION") || "sa-east-1"))
    .then(async (response) => {
      if (!response.ok) throw new Error("map_style_unavailable");
      return buildPatioSulAwsStyle((await response.json()) as StyleSpecification);
    })
    .catch(() => {
      awsStyleRequest = null; // a próxima abertura tenta de novo
      throw new Error("map_style_unavailable");
    });
  return labelLanguage ? awsStyleRequest.then((style) => localizeAwsLabels(style, labelLanguage)) : awsStyleRequest;
}

// D4 (J-MAPAS-10) — default de câmera: BRASIL inteiro (verbatim do protótipo do dono:
// "Brasil — só até o operador focar em outra área"). [lng, lat] na ordem MapLibre.
export const OPERATIONAL_MAP_DEFAULT_CENTER: [number, number] = [-52.5, -15.5];
export const OPERATIONAL_MAP_DEFAULT_ZOOM = 4;
