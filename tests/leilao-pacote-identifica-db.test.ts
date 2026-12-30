import { scopeFromPersistedRows } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";

import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { createAuctionLotDispatchPrepareJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { buildLotPackage, readLegacyLotPhotos } from "../src/modules/auction/auction-lot-package.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyProcessPhotoGateway } from "../src/modules/legacy-archive/legacy-process-photos.js";
import { withAuctionPackageFixture } from "./helpers/leilao-pacote-fixture.js";
import { zipEntries } from "./helpers/leilao-pacote-zip.js";

test("lote: foto antiga disponível no banco com armazenamento indisponível impede pacote", async () => {
  await withAuctionPackageFixture(async ({ client, org, addLot }) => {
    const lot = await addLot("001");
    await client.historicalAttachment.create({ data: {
      tenant_id: org.tenantId, process_id: lot.process_id,
      source_system: "legado", source_table: "fotos", source_key: "1", source_column: "arquivo", piece_role: "photo",
      stage: "ENTRY", position: "FRONT", kind: "photo", content_type: "image/jpeg",
      status: "stored", storage_provider: "local", storage_key: `${org.tenantId}/foto.jpg`, size_bytes: 4n,
      checksum_sha256: "a".repeat(64), integrity_verified_at: new Date(), content_check_approved_at: new Date(),
    } });
    const gateway = new LegacyProcessPhotoGateway(new PrismaLegacyArchiveReadRepository(client), async () => {
      throw new Error("storage offline");
    });
    const photos = await gateway.listServableProcessPhotos(org.tenantId, lot.process_id, "auction_package");
    assert.equal(photos.length, 1);
    assert.equal(photos[0].available, true);
    const destination = new PassThrough();
    destination.resume();
    await assert.rejects(buildLotPackage({
      eventPublicId: "evento", vehicles: [{ publicId: "vehicle1", data: {}, photoRefs: [], legacyProcessId: lot.process_id }],
    }, async () => Buffer.alloc(0), destination, (processId) => readLegacyLotPhotos(gateway, org.tenantId, processId)),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "storage_unavailable");
  });
});

test("lote: preparo grava sequência, preserva número e exclui documento antigo", async () => {
  await withAuctionPackageFixture(async ({ client, org, eventId, repository, addLot, addAuctioneer }) => {
    const cancelled = await addLot("998");
    await client.auctionLot.update({ where: { id: cancelled.id }, data: { status: "CANCELLED" } });
    const numbered = await addLot("004");
    const first = await addLot(null);
    await client.auctionLot.update({ where: { id: first.id }, data: { created_at: new Date("2026-01-01") } });
    const next = await addLot(null);
    await client.historicalAttachment.create({
      data: {
        tenant_id: org.tenantId, process_id: first.process_id,
        source_system: "legado", source_table: "documentos", source_key: "1", source_column: "arquivo", piece_role: "photo",
        stage: "DOCUMENTS", position: "FRONT", kind: "photo", content_type: "image/jpeg",
        status: "stored", storage_provider: "local", storage_key: `${org.tenantId}/documento.jpg`, size_bytes: 4n,
        checksum_sha256: "a".repeat(64), integrity_verified_at: new Date(), content_check_approved_at: new Date(),
      },
    });
    const auctioneerId = await addAuctioneer();
    const auctioneerSnapshot = await repository.findAuctioneer(org.tenantId, auctioneerId);
    assert.ok(auctioneerSnapshot?.email);
    const recipientEmail = auctioneerSnapshot.email;
    async function prepare() {
      const dispatch = await repository.createDispatch({
        scope: scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]),
        tenantId: org.tenantId, actorId: org.userId, branchId: null, eventId, auctioneerId, auctioneerSnapshot, recipientEmail,
      });
      let output: Buffer | undefined;
      const handler = createAuctionLotDispatchPrepareJobHandler({
        client,
        store: {
          retention: "permanent",
          put: async ({ filePath }) => { output = await readFile(filePath); return { ref: "lote.zip" }; },
          head: async () => ({ bytes: output?.length ?? 0 }),
          open: async () => Readable.from([]),
          assertPermanentRetention: async () => undefined,
        },
      });
      const now = new Date().toISOString();
      const payload = { dispatch_id: dispatch.id };
      await handler(payload, {
        id: randomUUID(), name: "auction.lot-dispatch.prepare", payload, status: "processing", attempts: 1,
        maxAttempts: 3, backoffMs: 1000, tenantId: org.tenantId, correlationId: randomUUID(), runAfter: now, createdAt: now, updatedAt: now,
      });
      assert.ok(output);
      return { dispatch, entries: zipEntries(output) };
    }

    const { dispatch, entries } = await prepare();
    assert.deepEqual([...entries.keys()].filter((name) => name.endsWith(".jpg")), []);
    assert.match(entries.get("indice.csv")!.toString(), /999.*sem foto/);
    assert.deepEqual(readXlsx(entries.get("resultado.xlsx")!).rows.slice(1).map((row) => row.cells[0].text), [
      "004", "999", "1000",
    ]);
    const [prepared] = await repository.listDispatches(org.tenantId, eventId, scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]));
    assert.equal(prepared?.id, dispatch.id);
    assert.equal(prepared.status, "READY");
    assert.deepEqual(prepared.lotsWithoutPhotos, ["004", "999", "1000"]);
    await client.impoundProcess.update({
      where: { id: first.process_id },
      data: { vehicle_plate: "DEF4G56", vehicle_model: "Modelo atualizado" },
    });
    const [reread] = await repository.listDispatches(org.tenantId, eventId, scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]));
    assert.deepEqual(reread?.vehiclesWithoutPhotos, ["004", "999", "1000"].map((lotNumber) => ({
      lotNumber, plate: "ABC1D23", model: "Modelo",
    })));
    const saved = async (id: string) => (await client.auctionLot.findUniqueOrThrow({ where: { id } })).lot_number;
    assert.deepEqual(await Promise.all([saved(numbered.id), saved(first.id), saved(next.id), saved(cancelled.id)]), ["004", "999", "1000", "998"]);

    await client.auctionLotDispatch.update({ where: { id: dispatch.id }, data: { status: "FAILED" } });
    const later = await addLot(null);
    await prepare();
    assert.deepEqual(await Promise.all([saved(first.id), saved(next.id), saved(later.id)]), ["999", "1000", "1001"]);
  });
});
