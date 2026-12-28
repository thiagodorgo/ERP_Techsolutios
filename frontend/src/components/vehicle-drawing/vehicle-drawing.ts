// D-DONO-2712-FOTOS-LEGENDA-E-DESENHO — os desenhos de contorno do app na web. Os arquivos de `images/` são cópias byte a
// byte de `mobile/flutter_app/assets/images`, e a tabela é a do app (`vehicle_asset_helper.dart`): o teste
// `fotos-legenda-desenho.test.tsx` compara os dois lados, para nunca divergirem.

export type VehicleDrawingSide = "front" | "back" | "left" | "right";
export type VehicleDrawingFolder = "sedan" | "pickup" | "van" | "truck" | "motorcycle" | "bus";

export const VEHICLE_DRAWING_FOLDERS: Readonly<Record<string, VehicleDrawingFolder>> = {
  sedan: "sedan",
  car: "sedan",
  motorcycle: "motorcycle",
  truck: "truck",
  van: "van",
  pickup: "pickup",
  bus: "bus",
  generic: "sedan",
};

/** A mesma regra do app: tipo desconhecido cai em sedan. */
export function vehicleDrawingFolder(vehicleType: string): VehicleDrawingFolder {
  const key = vehicleType.toLowerCase();
  return Object.hasOwn(VEHICLE_DRAWING_FOLDERS, key) ? VEHICLE_DRAWING_FOLDERS[key]! : "sedan";
}

// `new URL(…, import.meta.url)`, como em `brand/patiosul.ts`: o build publica cada arquivo à parte e o navegador só baixa o
// desenho que aparece na tela.
export function vehicleDrawingUrl(vehicleType: string, side: VehicleDrawingSide): string {
  const folder = vehicleDrawingFolder(vehicleType);
  return new URL(`./images/${folder}/${folder}-${side}.png`, import.meta.url).href;
}

const SIDES: Readonly<Record<string, VehicleDrawingSide>> = { FRONT: "front", REAR: "back", LEFT: "left", RIGHT: "right" };

/** O lado do desenho de uma posição de foto; `null` quando o app não tem desenho para ela (teto, painel, hodômetro…). */
export function vehicleDrawingSide(position: { readonly code: string; readonly compareKey?: string | null }): VehicleDrawingSide | null {
  const key = position.compareKey ?? position.code;
  return Object.hasOwn(SIDES, key) ? SIDES[key]! : null;
}

/** O tipo do cadastro da organização → o tipo do app. A categoria decide moto; o nome separa ônibus, van e picape. */
export function vehicleDrawingType(type: { readonly name: string; readonly category: string } | null): string {
  if (!type) return "sedan";
  if (type.category === "MOTORCYCLE") return "motorcycle";
  const name = type.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const has = (words: string) => new RegExp(`(?:^|[^a-z0-9])(?:${words})(?:$|[^a-z0-9])`).test(name);
  if (has("caminhao|carreta|reboque|semirreboque")) return "truck";
  if (has("onibus|micro-?onibus")) return "bus";
  if (has("van|furgao|kombi")) return "van";
  if (has("caminhonete|camionete|picape|pick-?up")) return "pickup";
  return type.category === "TRUCK" ? "truck" : "sedan";
}
