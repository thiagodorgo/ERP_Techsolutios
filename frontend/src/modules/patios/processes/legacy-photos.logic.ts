// B-LEILAO-ENVIO-E-RETORNO FA2 — leitura da resposta e rótulos das fotos do sistema antigo. A resposta é reduzida a
// identificador, etapa, posição e disponibilidade: nenhum outro campo do servidor chega à tela.

import { vehicleDrawingSide, type VehicleDrawingSide } from "../../../components/vehicle-drawing/vehicle-drawing";

export type LegacyPhotoStage = "ENTRY" | "EXIT" | "REPAIRS";

export type LegacyPhoto = {
  readonly id: string;
  readonly stage: LegacyPhotoStage;
  readonly position: string;
  readonly available: boolean;
};

export const LEGACY_PHOTO_STAGE_LABELS: Readonly<Record<LegacyPhotoStage, string>> = {
  ENTRY: "Entrada",
  EXIT: "Saída",
  REPAIRS: "Reparos",
};

const VEHICLE_POSITIONS = [
  "FRONT", "REAR", "LEFT", "RIGHT", "ROOF", "DASH_PANEL", "ENGINE", "CHASSIS_ID", "ODOMETER", "INNER_OBJECTS", "DAMAGES",
] as const;
const VEHICLE_LABELS = [
  "Frente do veículo", "Traseira do veículo", "Lateral esquerda", "Lateral direita", "Teto", "Painel",
  "Compartimento do motor", "Identificação do chassi", "Hodômetro", "Objetos no interior", "Avarias",
];
const EXIT_LABELS = [
  "Frente na saída", "Traseira na saída", "Lateral esquerda na saída", "Lateral direita na saída", "Teto na saída",
  "Painel na saída", "Compartimento do motor na saída", "Identificação do chassi na saída", "Hodômetro na saída",
  "Interior na saída", "Avarias na saída",
];

export function legacyPhotoLabel(stage: LegacyPhotoStage, position: string): string {
  const numbered = /^(PHOTO|ADDITIONAL)_(\d{2})$/.exec(position);
  const number = numbered ? Number(numbered[2]) : 0;
  if (stage === "ENTRY") {
    const known = VEHICLE_LABELS[(VEHICLE_POSITIONS as readonly string[]).indexOf(position)];
    if (known) return known;
    if (numbered?.[1] === "ADDITIONAL") return `Foto adicional ${number}`;
  }
  if (stage === "EXIT" && numbered?.[1] === "PHOTO" && EXIT_LABELS[number - 1]) return EXIT_LABELS[number - 1]!;
  if (stage === "REPAIRS" && numbered?.[1] === "PHOTO") return `Reparo ${number}`;
  return "Foto do veículo";
}

/** A posição do antigo → o lado do desenho do app (as quatro primeiras da saída são frente, traseira, esquerda e direita). */
export function legacyPhotoSide(stage: LegacyPhotoStage, position: string): VehicleDrawingSide | null {
  if (stage === "ENTRY") return vehicleDrawingSide({ code: position });
  const exit = stage === "EXIT" ? /^PHOTO_0([1-4])$/.exec(position) : null;
  return exit ? vehicleDrawingSide({ code: VEHICLE_POSITIONS[Number(exit[1]) - 1]! }) : null;
}

export function legacyPhotoPath(processId: string, photoId: string): string {
  return `/api/v1/impound-processes/${processId}/legacy-photos/${photoId}/file`;
}

export function adaptLegacyPhotos(response: unknown): LegacyPhoto[] {
  const data = response && typeof response === "object" && "data" in response ? (response as { data?: unknown }).data : response;
  if (!Array.isArray(data)) throw new Error("Resposta inesperada das fotos do sistema antigo.");
  return data.flatMap((item) => {
    const row = (item ?? {}) as Record<string, unknown>;
    const { id, stage, position } = row;
    if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id) || typeof position !== "string") return [];
    if (stage !== "ENTRY" && stage !== "EXIT" && stage !== "REPAIRS") return [];
    return [{ id, stage, position, available: row.available === true }];
  });
}
