import { createHash } from "node:crypto";
import type { Writable } from "node:stream";

import { ZipArchive } from "archiver";

export const MAX_PHOTOS_PER_VEHICLE = 100;
export const MAX_PACKAGE_BYTES = 500 * 1024 * 1024;
const ALLOWED_ROOT_ENTRIES = ["indice.csv", "LEIA-ME.txt"];

export type LotPackageSnapshot = {
  readonly eventPublicId: string;
  readonly vehicles: readonly {
    readonly publicId: string;
    readonly data: Readonly<Record<string, unknown>>;
    readonly photoRefs: readonly string[];
  }[];
};

function safeVehicleId(value: string): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
  if (normalized.length !== 8) throw new Error("invalid_vehicle_public_id");
  return normalized;
}

export async function buildLotPackage(
  snapshot: LotPackageSnapshot,
  readPhoto: (ref: string) => Promise<Buffer>,
  destination: Writable,
): Promise<{ sha256: string; bytes: number; entries: string[] }> {
  if (ALLOWED_ROOT_ENTRIES.length !== 2) throw new Error("invalid_package_root_contract");
  const archive = new ZipArchive({ zlib: { level: 0 } });
  const hash = createHash("sha256");
  let bytes = 0;
  const entries: string[] = [];
  archive.on("data", (chunk: Buffer) => { bytes += chunk.length; hash.update(chunk); if (bytes > MAX_PACKAGE_BYTES) archive.abort(); });
  archive.pipe(destination);

  const append = (content: string | Buffer, name: string) => { entries.push(name); archive.append(content, { name }); };
  append("ordem,id_publico,fotos\n" + snapshot.vehicles.map((vehicle, index) => `${index + 1},${safeVehicleId(vehicle.publicId)},${vehicle.photoRefs.length}`).join("\n"), ALLOWED_ROOT_ENTRIES[0]);
  append(`Pacote do evento ${snapshot.eventPublicId}. Arquivos originais permanecem no sistema.\n`, ALLOWED_ROOT_ENTRIES[1]);
  for (const [vehicleIndex, vehicle] of snapshot.vehicles.entries()) {
    if (vehicle.photoRefs.length > MAX_PHOTOS_PER_VEHICLE) throw new Error("too_many_photos");
    const directory = `${String(vehicleIndex + 1).padStart(3, "0")}-${safeVehicleId(vehicle.publicId)}`;
    const safeData = Object.fromEntries(Object.entries(vehicle.data).filter(([key]) => !/cpf|email|storage|bucket|token|path/i.test(key)));
    append(Object.entries(safeData).map(([key, value]) => `${key}: ${String(value)}`).join("\n"), `${directory}/dados.txt`);
    append(JSON.stringify(safeData), `${directory}/dados.json`);
    for (const [photoIndex, ref] of vehicle.photoRefs.entries()) {
      append(await readPhoto(ref), `${directory}/fotos/${String(photoIndex + 1).padStart(3, "0")}.jpg`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  await archive.finalize();
  return { sha256: hash.digest("hex"), bytes, entries };
}
