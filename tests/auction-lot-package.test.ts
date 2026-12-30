import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";

import { buildLotPackage } from "../src/modules/auction/auction-lot-package.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

test("prévia do pacote lista apenas os lotes que realmente ficaram sem foto", async () => {
  const destination = new PassThrough();
  destination.resume();
  const result = await buildLotPackage({
    eventPublicId: "EVT-001",
    vehicles: [
      { publicId: "vehicle1", data: { lotNumber: "001" }, photoRefs: ["a"] },
      { publicId: "vehicle2", data: { lotNumber: "002" }, photoRefs: [], legacyProcessId: "com-foto" },
      { publicId: "vehicle3", data: { lotNumber: "003", plate: "ABC1D23", model: "Modelo exemplo", chassis: "restrito" }, photoRefs: [], legacyProcessId: "sem-foto" },
    ],
  }, async () => JPEG, destination, async function* (processId) {
    if (processId === "com-foto") yield JPEG;
  });
  assert.deepEqual(result.lotsWithoutPhotos, ["003"]);
  assert.deepEqual(result.vehiclesWithoutPhotos, [
    { lotNumber: "003", plate: "ABC1D23", model: "Modelo exemplo" },
  ]);
});

test("pacote do lote tem árvore exata e índice sem dado proibido", async () => {
  const destination = new PassThrough();
  const chunks: Buffer[] = [];
  destination.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  const ended = new Promise<void>((resolve) => destination.once("end", resolve));
  const result = await buildLotPackage(
    {
      eventPublicId: "EVT-001",
      vehicles: [
        { publicId: "vehicle1", data: { lotNumber: "001", plate: "ABC1D23" }, photoRefs: ["a", "b"] },
        { publicId: "vehicle2", data: { lotNumber: "002", plate: "DEF4G56" }, photoRefs: ["c", "d", "e"] },
      ],
    },
    async () => JPEG,
    destination,
  );
  await ended;
  assert.deepEqual(result.entries, [
    "LEIA-ME.txt",
    "001-vehicle1/fotos/001.jpg", "001-vehicle1/fotos/002.jpg", "001-vehicle1/dados.txt", "001-vehicle1/dados.json",
    "002-vehicle2/fotos/001.jpg", "002-vehicle2/fotos/002.jpg", "002-vehicle2/fotos/003.jpg", "002-vehicle2/dados.txt", "002-vehicle2/dados.json",
    "indice.csv", "resultado.xlsx", "resultado.csv",
  ]);
  assert.ok(chunks.length > 0);
  assert.doesNotMatch(Buffer.concat(chunks).toString("latin1"), /owner.*email|storage|bucket|token/i);
});

test("pacote do lote sai em streaming antes do fim da fonte", async () => {
  const destination = new PassThrough();
  let emitted = 0;
  destination.on("data", (chunk) => { emitted += chunk.length; });
  let releaseLast!: () => void;
  const last = new Promise<void>((resolve) => { releaseLast = resolve; });
  const building = buildLotPackage(
    { eventPublicId: "EVT-002", vehicles: [{ publicId: "veiculo03", data: {}, photoRefs: ["first", "last"] }] },
    async (ref) => {
      if (ref === "last") await last;
      return JPEG;
    },
    destination,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(emitted > 0, "o ZIP deve produzir bytes antes de a última foto terminar");
  releaseLast();
  await building;
  destination.resume();
});


test("F2 T-02/T-03: pacote real com fotos padronizadas EXIF/1600, índice, limites (>100 fotos e Zip-Slip) e checksums SHA-256", async () => {
  const { createHash } = await import("node:crypto");
  const { Writable } = await import("node:stream");
  const { Jimp: JimpLib } = await import("jimp");
  const { standardizePhoto } = await import("../src/modules/owner-portal/photo-standardizer.js");
  const { zipEntries } = await import("./helpers/leilao-pacote-zip.js");

  const tiff = Buffer.alloc(38, 0);
  tiff.write("II", 0, "ascii");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(6, 18); // Orientation 6 (90 CW)
  const exifBody = Buffer.concat([Buffer.from("Exif\0\0", "ascii"), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(2 + exifBody.length) >> 8, (2 + exifBody.length) & 0xff]), exifBody]);

  const bigStored = await new JimpLib({ width: 1200, height: 2400, color: 0xcc2222ff }).getBuffer("image/jpeg", { quality: 85 });
  const bigExifJpeg = Buffer.concat([bigStored.subarray(0, 2), app1, bigStored.subarray(2)]);
  const smallPng = await new JimpLib({ width: 320, height: 240, color: 0x22cc44ff }).getBuffer("image/png");
  const sources = new Map<string, Buffer>([["foto-grande", bigExifJpeg], ["foto-pequena", smallPng]]);
  const standardizedSha = new Map<string, string>();
  const policy = { policyVersion: "auction-photo-1600-v1", maxLongestSide: 1600, jpegQuality: 80, watermark: false };

  const chunks: Buffer[] = [];
  const sink = new Writable({ write(chunk: Buffer, _enc, done) { chunks.push(chunk); done(); } });
  const result = await buildLotPackage(
    {
      eventPublicId: "evt12345",
      vehicles: [
        {
          publicId: "lotveh01",
          data: {
            lotNumber: "001", plate: "ABC1D23", chassis: "CHASSI01", renavam: "REN01",
            brand: "Marca", model: "Modelo", color: "Prata", year: 2020,
            category: "Automóvel", daysInYard: 45, renajud: false,
            ownerName: "Não Vazar", phone: "11999999999",
          },
          photoRefs: ["foto-grande", "foto-pequena"],
        },
        {
          publicId: "lotveh02",
          data: { lotNumber: "../../evil", plate: "XYZ9Z99" },
          photoRefs: [],
        },
      ],
    },
    async (ref) => {
      const raw = sources.get(ref);
      assert.ok(raw, `foto esperada para ${ref}`);
      const standardized = await standardizePhoto(raw, policy);
      standardizedSha.set(ref, standardized.sha256);
      return standardized.bytes;
    },
    sink,
  );

  const zipBuffer = Buffer.concat(chunks);
  assert.equal(result.lotsWithoutPhotos, null, "um veículo sem número não vira confirmação de que todos têm foto");
  assert.equal(result.vehiclesWithoutPhotos, null);
  assert.equal(result.bytes, zipBuffer.length);
  assert.equal(result.sha256, createHash("sha256").update(zipBuffer).digest("hex"));
  const entries = zipEntries(zipBuffer);

  // Nenhuma entrada pode escapar da raiz (Zip-Slip); lotNumber malicioso vira apenas publicId.
  for (const entryName of entries.keys()) {
    assert.equal(entryName.includes(".."), false, `Zip-Slip proibido em ${entryName}`);
    assert.equal(entryName.startsWith("/"), false, `caminho absoluto proibido em ${entryName}`);
  }
  assert.ok(entries.has("LEIA-ME.txt"));
  assert.ok(entries.has("indice.csv"));
  assert.ok(entries.has("resultado.csv"));
  assert.ok(entries.has("resultado.xlsx"));
  assert.ok(entries.has("001-lotveh01/dados.json"));
  assert.ok(entries.has("001-lotveh01/dados.txt"));
  assert.ok(entries.has("lotveh02/dados.json"));

  const photo1 = entries.get("001-lotveh01/fotos/001.jpg")!;
  const photo2 = entries.get("001-lotveh01/fotos/002.jpg")!;
  assert.equal(createHash("sha256").update(photo1).digest("hex"), standardizedSha.get("foto-grande"));
  assert.equal(createHash("sha256").update(photo2).digest("hex"), standardizedSha.get("foto-pequena"));
  const decoded1 = await JimpLib.read(photo1);
  const decoded2 = await JimpLib.read(photo2);
  assert.equal(decoded1.width, 1600);
  assert.equal(decoded1.height, 800);
  assert.equal(decoded2.width, 320);
  assert.equal(decoded2.height, 240);
  assert.equal(photo1.includes(Buffer.from("Exif\0\0")), false, "APP1/EXIF não entra no ZIP");

  const vehicleJson = entries.get("001-lotveh01/dados.json")!.toString("utf8");
  assert.doesNotMatch(vehicleJson, /ownerName|ownerDocument|phone|email/i);
  const indiceCsv = entries.get("indice.csv")!.toString("utf8");
  assert.match(indiceCsv, /^001;lotveh01;ABC1D23;/m);
  assert.match(indiceCsv, /lotveh02;XYZ9Z99;/);

  // Limite de 100 fotos por veículo
  await assert.rejects(
    () => buildLotPackage(
      {
        eventPublicId: "evtlimit",
        vehicles: [{ publicId: "vehlimit", data: { lotNumber: "1" }, photoRefs: Array.from({ length: 101 }, (_, i) => `p${i}`) }],
      },
      async () => smallPng,
      new Writable({ write(_c, _e, d) { d(); } }),
    ),
    (err: unknown) => err instanceof Error && err.message === "too_many_photos",
  );

  // Zip-Slip explícito em publicId rejeitado na raiz
  await assert.rejects(
    () => buildLotPackage(
      { eventPublicId: "evtslip", vehicles: [{ publicId: "../escape", data: {}, photoRefs: [] }] },
      async () => smallPng,
      new Writable({ write(_c, _e, d) { d(); } }),
    ),
    (err: unknown) => err instanceof Error && err.message === "invalid_vehicle_public_id",
  );
});
