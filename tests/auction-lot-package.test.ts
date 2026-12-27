import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";

import { buildLotPackage } from "../src/modules/auction/auction-lot-package.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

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
