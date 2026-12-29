import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { HistoricalAttachment } from "@prisma/client";
import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { readFile } from "node:fs/promises";

import { LegacyProcessPhotoGateway } from "../src/modules/legacy-archive/legacy-process-photos.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";
import { LegacyArchiveError } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { buildLotPackage, readLegacyLotPhotos } from "../src/modules/auction/auction-lot-package.js";
import { RESULT_COLUMNS } from "../src/modules/auction/auction-result-columns.js";
import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";

import { zipEntries } from "./helpers/leilao-pacote-zip.js";

async function packageEntries(data: Record<string, unknown>) {
  const destination = new PassThrough();
  const output = buffer(destination);
  await buildLotPackage({ eventPublicId: "evento", vehicles: [{ publicId: "vehicle1", data, photoRefs: [] }] },
    async () => { throw new Error("Veículo sem foto não tem arquivo para ler"); }, destination);
  return zipEntries(await output);
}

test("lote: pacote identifica o veiculo e nao leva o dono", async () => {
  const entries = await packageEntries({
    lotNumber: "007", plate: "ABC1D23", chassis: "9BWZZZ377VT004251", renavam: "00123456789",
    brand: "Marca", model: "Modelo", futurePrivateField: "não divulgar",
  });
  const json = entries.get("007-vehicle1/dados.json");
  assert.ok(json);
  assert.equal(JSON.parse(json.toString()).futurePrivateField, undefined);
  assert.equal(JSON.parse(json.toString()).lotNumber, "007");
  assert.match(entries.get("indice.csv")!.toString(), /sem foto/);
  assert.deepEqual([...entries.keys()].filter((name) => name.endsWith(".jpg")), []);
  const workbook = entries.get("resultado.xlsx");
  assert.ok(workbook);
  const [header, vehicle] = readXlsx(workbook).rows;
  assert.deepEqual(header.cells.map((cell) => cell.text), RESULT_COLUMNS.map((column) => column.title));
  assert.deepEqual(vehicle.cells.map((cell) => cell.text), [
    "007", "ABC1D23", "9BWZZZ377VT004251", "00123456789", "Marca Modelo", ...Array<string>(9).fill(""),
  ]);
});

test("lote: os quatro prefixos de fórmula permanecem texto", async () => {
  const entries = await packageEntries({ lotNumber: "007", plate: "=1+1", chassis: "+ABC", renavam: "-001", model: "@Modelo" });
  const workbook = entries.get("resultado.xlsx");
  assert.ok(workbook);
  assert.deepEqual(readXlsx(workbook).rows[1].cells.slice(1, 5).map(({ type, text }) => [type, text]), [
    ["text", "'=1+1"], ["text", "'+ABC"], ["text", "'-001"], ["text", "'@Modelo"],
  ]);
  assert.match(entries.get("indice.csv")!.toString(), /'=1\+1/);
});

test("lote: fotos da recepção prevalecem e documento antigo não entra no ZIP", async () => {
  const destination = new PassThrough();
  const output = buffer(destination);
  const jpeg = JPEG_BYTES;
  const tenantId = randomUUID();
  const [p1, p2] = [randomUUID(), randomUUID()];
  const opened: string[] = [];
  const listed: string[] = [];
  const rows = ["DOCUMENTS", "ENTRY", "ENTRY"].map((stage, i) => ({
    id: randomUUID(), source_system: "teste", source_table: "fotos", source_key: String(i), source_column: "frente",
    piece_role: "photo", stage, position: "FRONT", status: "stored", content_type: "image/jpeg",
    integrity_verified_at: new Date(), content_check_approved_at: new Date(), storage_provider: "local",
    storage_key: `${tenantId}/foto-${i}`, checksum_sha256: createHash("sha256").update(jpeg).digest("hex"),
    size_bytes: BigInt(jpeg.length),
  } as HistoricalAttachment));
  const photoGateway = new LegacyProcessPhotoGateway({
    findPhotoProcess: async () => null,
    listProcessAttachments: async (tenant, processId) => {
      assert.equal(tenant, tenantId);
      listed.push(processId);
      return rows;
    },
  }, async (_provider, key) => {
    opened.push(key);
    if (key.endsWith("-1")) throw new LegacyArchiveError(404, "LEGACY_ARCHIVE_NOT_FOUND", "not_found", "Ausente");
    return { body: jpeg };
  });
  await buildLotPackage({
    eventPublicId: "evento",
    vehicles: [
      { publicId: "vehicle1", data: { lotNumber: "001" }, photoRefs: ["modern"], legacyProcessId: p1 },
      { publicId: "vehicle2", data: { lotNumber: "002" }, photoRefs: [], legacyProcessId: p2 },
    ],
  }, async (ref) => {
    assert.equal(ref, "modern");
    return jpeg;
  }, destination, (processId) => readLegacyLotPhotos(photoGateway, tenantId, processId));
  const entries = zipEntries(await output);
  assert.deepEqual(listed, [p2]);
  assert.deepEqual(opened, [rows[1]!.storage_key, rows[2]!.storage_key]);
  assert.deepEqual([...entries].filter(([path]) => path.endsWith(".jpg")), [
    ["001-vehicle1/fotos/001.jpg", jpeg], ["002-vehicle2/fotos/001.jpg", jpeg],
  ]);
});

test("lote: falha temporária ao ler foto antiga impede a conclusão do pacote", async () => {
  const failure = new LegacyArchiveError(503, "LEGACY_ARCHIVE_UNAVAILABLE", "storage_unavailable", "Indisponível");
  const gateway = {
    async *readAuctionPackagePhotos() { throw failure; },
  };
  const destination = new PassThrough();
  destination.resume();
  await assert.rejects(buildLotPackage({
    eventPublicId: "evento",
    vehicles: [{ publicId: "vehicle1", data: {}, photoRefs: [], legacyProcessId: "p1" }],
  }, async () => Buffer.alloc(0), destination, (processId) => readLegacyLotPhotos(gateway, "tenant", processId)),
  (error) => error === failure);
});

test("envio: migração declara o índice único parcial depois da contagem", async () => {
  const migration = await readFile(new URL("../prisma/migrations/20270102110000_lot_send_unique/migration.sql", import.meta.url), "utf8");
  const sql = migration.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();
  const index = 'CREATE UNIQUE INDEX "auction_lot_dispatches_active_event_key" ON "auction_lot_dispatches" ("tenant_id", "event_id") WHERE "status" <> \'FAILED\';';
  assert.ok(sql.indexOf("HAVING count(*) > 1") >= 0);
  assert.ok(sql.indexOf(index) > sql.indexOf("HAVING count(*) > 1"), sql);
});
