import { createHash } from "node:crypto";
import { Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { ZipArchive } from "archiver";

import type { LegacyProcessPhotoGateway } from "../legacy-archive/legacy-process-photos.js";
import { buildXlsx, csvCell } from "../reports/report.export.js";
import type { AuctionLotWithoutPhoto } from "./auction-lot-dispatch.types.js";
import { RESULT_COLUMNS, type AuctionResultColumnKey } from "./auction-result-columns.js";

export const MAX_PHOTOS_PER_VEHICLE = 100;
export const MAX_PACKAGE_BYTES = 500 * 1024 * 1024;

const VEHICLE_FIELDS = new Set([
  "lotNumber", "plate", "chassis", "renavam", "brand", "model", "color", "year", "category", "daysInYard", "renajud",
]);

export type LotPackageSnapshot = {
  readonly eventPublicId: string;
  readonly vehicles: readonly {
    readonly publicId: string;
    readonly data: Readonly<Record<string, unknown>>;
    readonly photoRefs: readonly string[];
    readonly legacyProcessId?: string;
  }[];
};

function safeVehicleId(value: string): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
  if (normalized.length !== 8) throw new Error("invalid_vehicle_public_id");
  return normalized;
}

type PhotoGateway = Pick<LegacyProcessPhotoGateway, "readAuctionPackagePhotos">;

export async function* readLegacyLotPhotos(gateway: PhotoGateway, tenantId: string, processId: string): AsyncGenerator<Buffer> {
  for await (const file of gateway.readAuctionPackagePhotos(tenantId, processId)) yield file.body;
}

function csvLine(cells: readonly string[]): string {
  return cells.map(csvCell).join(";");
}

export async function buildLotPackage(
  snapshot: LotPackageSnapshot,
  readPhoto: (ref: string) => Promise<Buffer>,
  destination: Writable,
  readLegacyPhotos?: (processId: string) => AsyncIterable<Buffer>,
): Promise<{
  sha256: string;
  bytes: number;
  entries: string[];
  lotsWithoutPhotos: readonly string[] | null;
  vehiclesWithoutPhotos: readonly AuctionLotWithoutPhoto[] | null;
}> {
  const archive = new ZipArchive({ zlib: { level: 0 } });
  const hash = createHash("sha256");
  let bytes = 0;
  const entries: string[] = [];
  const vehiclesWithoutPhotos: AuctionLotWithoutPhoto[] = [];
  let hasUnnumberedVehicleWithoutPhoto = false;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_PACKAGE_BYTES) return callback(new Error("lot_package_too_large"));
      hash.update(chunk);
      callback(null, chunk);
    },
  });

  function append(content: string | Buffer, name: string): void {
    entries.push(name);
    archive.append(content, { name });
  }

  async function writeEntries(): Promise<void> {
    const headers = RESULT_COLUMNS.map(({ title }) => title);
    const resultRows: string[][] = [];
    const indexRows = [csvLine(["lote", "id_publico", "placa", "chassi", "renavam", "marca", "modelo", "cor", "ano", "tipo", "dias_no_patio", "fotos", "restricao"])];
    append(`Pacote do evento ${snapshot.eventPublicId}. Arquivos originais permanecem no sistema.\n`, "LEIA-ME.txt");

    for (const vehicle of snapshot.vehicles) {
      if (vehicle.photoRefs.length > MAX_PHOTOS_PER_VEHICLE) throw new Error("too_many_photos");
      const publicId = safeVehicleId(vehicle.publicId);
      const data = Object.fromEntries(Object.entries(vehicle.data).filter(
        ([key, value]) => VEHICLE_FIELDS.has(key) && (value === null || ["string", "number", "boolean"].includes(typeof value)),
      ));
      const field = (key: string) => String(data[key] ?? "");
      const lotNumber = field("lotNumber");
      const numbered = /^\d{1,20}$/.test(lotNumber);
      const directory = numbered ? `${lotNumber}-${publicId}` : publicId;
      let photoCount = 0;
      const appendPhoto = async (photo: Buffer) => {
        if (photoCount >= MAX_PHOTOS_PER_VEHICLE) throw new Error("too_many_photos");
        photoCount++;
        append(photo, `${directory}/fotos/${String(photoCount).padStart(3, "0")}.jpg`);
        await new Promise((resolve) => setImmediate(resolve));
      };
      for (const ref of vehicle.photoRefs) await appendPhoto(await readPhoto(ref));
      if (vehicle.photoRefs.length === 0 && vehicle.legacyProcessId && readLegacyPhotos) {
        for await (const photo of readLegacyPhotos(vehicle.legacyProcessId)) await appendPhoto(photo);
      }

      const photos = photoCount === 0 ? "sem foto" : String(photoCount);
      if (photoCount === 0) {
        if (numbered) vehiclesWithoutPhotos.push({ lotNumber, plate: field("plate") || null, model: field("model") || null });
        else hasUnnumberedVehicleWithoutPhoto = true;
      }
      const details = { ...data, photos };
      append(Object.entries(details).map(([key, value]) => `${key}: ${String(value ?? "")}`).join("\n"), `${directory}/dados.txt`);
      append(JSON.stringify(details), `${directory}/dados.json`);
      indexRows.push(csvLine([
        lotNumber, publicId, field("plate"), field("chassis"), field("renavam"), field("brand"), field("model"),
        field("color"), field("year"), field("category"), field("daysInYard"), photos, data.renajud === true ? "Renajud ativo" : "",
      ]));
      const resultValues: Partial<Record<AuctionResultColumnKey, string>> = {
        lot: lotNumber,
        plate: field("plate"),
        chassis: field("chassis"),
        renavam: field("renavam"),
        vehicle: [field("brand"), field("model")].filter(Boolean).join(" "),
      };
      resultRows.push(RESULT_COLUMNS.map(({ key }) => resultValues[key] ?? ""));
    }

    append(indexRows.join("\n"), "indice.csv");
    append(buildXlsx(headers, resultRows), "resultado.xlsx");
    append([csvLine(headers), ...resultRows.map(csvLine)].join("\n"), "resultado.csv");
    await archive.finalize();
  }

  try {
    await Promise.all([pipeline(archive, meter, destination), writeEntries()]);
  } catch (error) {
    archive.abort();
    archive.destroy();
    throw error;
  }
  return {
    sha256: hash.digest("hex"),
    bytes,
    entries,
    lotsWithoutPhotos: hasUnnumberedVehicleWithoutPhoto ? null : vehiclesWithoutPhotos.map(({ lotNumber }) => lotNumber),
    vehiclesWithoutPhotos: hasUnnumberedVehicleWithoutPhoto ? null : vehiclesWithoutPhotos,
  };
}
