import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { deflateSync } from "node:zlib";
import { Jimp } from "jimp";

import { app } from "../dist/app.js";
import { createPortalApp } from "../dist/portal-app.js";
import { saveAttachmentFile } from "../dist/modules/attachments/attachment.storage.js";
import { createUploadVerificationForTests } from "../dist/modules/evidence/upload-gate.js";
import { MAX_DECODED_PIXELS } from "../dist/modules/owner-portal/image-header-guard.js";
import {
  createOwnerPortalRouter,
  OwnerPortalService,
  PhotoConcurrencyGuard,
  PhotoLruCache,
  PHOTO_PIPELINE_TIMEOUT_MS,
} from "../dist/modules/owner-portal/index.js";
import {
  InMemoryPortalAccessLogRepository,
  InMemoryTokenBucketStore,
  TokenBucket,
  derivePhotoRefKey,
  photoRef,
  signOwnerSession,
} from "../dist/modules/portal-shared/index.js";

const tenantId = "ci-photo";
const processId = "ci-photo-process";
const sessionSecret = "ci-photo-session-placeholder";
const logSecret = "ci-photo-log-placeholder";
const photoKey = derivePhotoRefKey(logSecret);
const attachments = new Map();

// Instala o router e o serviço compilados, com registros e storage locais da prova.
class ObservedGuard extends PhotoConcurrencyGuard {
  tasks = [];
  run(task) {
    const result = super.run(task);
    this.tasks.push(result);
    return result;
  }
  async idle() {
    await Promise.allSettled(this.tasks);
    this.tasks.length = 0;
    assert.equal(this.inFlightCountForTests, 0);
    assert.deepEqual(childPids(), [], "filhos ainda vivos após a devolução das vagas");
  }
}
const photoConcurrencyGuard = new ObservedGuard();
const service = new OwnerPortalService({
  tenantId,
  impound: {
    findByIdForPortal: async (_tenant, id) => id === processId ? { id } : undefined,
    listInspectionPhotosForPortal: async () => [...attachments.values()],
    getInspectionPhotoAttachmentForPortal: async (_tenant, _process, id) => attachments.get(id),
  },
  accessLog: new InMemoryPortalAccessLogRepository(),
  logSecret,
  sessionSecret,
  minLatencyMs: 0,
  photoRateLimiter: new TokenBucket(new InMemoryTokenBucketStore(), {
    capacity: 10, refillTokens: 10, refillIntervalMs: 300_000,
  }),
  photoConcurrencyGuard,
  photoCache: new PhotoLruCache(),
});
const portal = createPortalApp({ ownerRouter: createOwnerPortalRouter(() => service) });

async function seed(id, buffer, type) {
  const mimeType = `image/${type}`;
  const stored = await saveAttachmentFile({
    tenantId,
    entityType: "impound_intake_inspection",
    entityId: id,
    upload: { buffer, originalName: `${id}.${type === "jpeg" ? "jpg" : type}`, mimeType, sizeBytes: buffer.length },
    verification: createUploadVerificationForTests(buffer, mimeType),
  });
  attachments.set(id, { ...stored, attachmentId: id, capturedAt: new Date(), status: "stored" });
  return photoRef(photoKey, id, processId);
}

function pngChunk(type, data) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, payload, checksum]);
}

function limitPng(width, height) {
  assert.equal(width * height, MAX_DECODED_PIXELS);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8 bits, escala de cinza, sem entrelaçamento.
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height), { level: 1 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function childPids() {
  return readFileSync(`/proc/self/task/${process.pid}/children`, "utf8").trim().split(/\s+/).filter(Boolean);
}

function childRssKiB(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    return Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return 0; // O filho encerrou entre a enumeração e a amostra.
  }
}

async function measure(health, workload) {
  const latencies = [];
  let responsesDuringLoad = 0;
  let peakChildren = 0;
  let peakRssKiB = 0;
  function sample() {
    const pids = childPids();
    peakChildren = Math.max(peakChildren, pids.length);
    peakRssKiB = Math.max(peakRssKiB, process.memoryUsage.rss() / 1024 + pids.reduce((sum, pid) => sum + childRssKiB(pid), 0));
    return pids.length;
  }

  const sampler = setInterval(sample, 20);
  let done = false;
  const run = workload().finally(() => { done = true; });
  const probe = async () => {
    do {
      const start = performance.now();
      const response = await fetch(health);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).status, "ok");
      latencies.push(performance.now() - start);
      if (sample() > 0) responsesDuringLoad += 1;
      if (!done) await delay(20);
    } while (!done);
  };
  try {
    const [probeResult, loadResult] = await Promise.allSettled([probe(), run]);
    latencies.sort((a, b) => a - b);
    const p99Ms = latencies[Math.ceil(latencies.length * 0.99) - 1];
    const summary = { samples: latencies.length, p99Ms, peakRssKiB, peakChildren, responsesDuringLoad };
    console.log(JSON.stringify(summary));
    if (probeResult.status === "rejected") throw probeResult.reason;
    if (loadResult.status === "rejected") throw loadResult.reason;
    return summary;
  } finally {
    clearInterval(sampler);
  }
}

function assertMinimizedJpeg(bytes) {
  // Jimp emite JPEG baseline com APP0/JFIF. A prova lê os marcadores sem decodificar pixels.
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
  let longestSide;
  for (let marker = 2; marker + 4 < bytes.length;) {
    assert.equal(bytes[marker], 0xff);
    const kind = bytes[marker + 1];
    if (kind === 0xda) break; // Início dos dados comprimidos.
    assert.ok(kind !== 0xfe && !(kind >= 0xe1 && kind <= 0xef), "JPEG contém metadados");
    const length = bytes.readUInt16BE(marker + 2);
    assert.ok(length >= 2 && marker + 2 + length <= bytes.length);
    if (kind === 0xc0) longestSide = Math.max(bytes.readUInt16BE(marker + 5), bytes.readUInt16BE(marker + 7));
    marker += 2 + length;
  }
  assert.equal(longestSide, 1024);
}

async function fetchPhoto(portalUrl, ref, session) {
  const start = performance.now();
  const response = await fetch(`${portalUrl}/portal/v1/owner/photos/${ref}`, {
    headers: { authorization: `Bearer ${session}` },
  });
  const body = Buffer.from(await response.arrayBuffer());
  const elapsedMs = performance.now() - start;
  console.log(JSON.stringify({ photoStatus: response.status, elapsedMs }));
  assert.ok(elapsedMs <= PHOTO_PIPELINE_TIMEOUT_MS, `foto respondeu em ${elapsedMs.toFixed(1)} ms`);
  if (response.status === 404) {
    assert.deepEqual(JSON.parse(body.toString()), {
      error: { code: "PHOTO_NOT_FOUND", message: "Não foi possível carregar a imagem." },
    });
    return null;
  }
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assertMinimizedJpeg(body);
  return body;
}

async function listen(application) {
  const server = application.listen(0, "127.0.0.1");
  await once(server, "listening");
  return [server, `http://127.0.0.1:${server.address().port}`];
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

async function main() {
  const original = await new Jimp({ width: 1200, height: 100, color: 0x3366ccff }).getBuffer("image/jpeg");
  const metadata = Buffer.from("comentário sintético da origem", "utf8");
  const comment = Buffer.from([0xff, 0xfe, 0, metadata.length + 2]);
  const source = Buffer.concat([original.subarray(0, 2), comment, metadata, original.subarray(2)]);
  const first = await seed("normal", source, "jpeg");
  const afterLoad = await seed("after-load", source, "jpeg");
  const loadPng = limitPng(8000, 5000);
  const load = await Promise.all([1, 2, 3].map((index) => seed(`load-${index}`, loadPng, "png")));
  const session = await signOwnerSession({ processId }, { secret: sessionSecret });
  const [apiServer, apiUrl] = await listen(app);
  try {
    const [portalServer, portalUrl] = await listen(portal);
    try {
      const result = await fetchPhoto(portalUrl, first, session);
      assert.ok(result, "o filho emitido em dist deve devolver a foto");
      assert.equal(result.includes(metadata), false);
      await photoConcurrencyGuard.idle();

      console.log("baseline");
      const health = `${apiUrl}/api/v1/health`;
      await measure(health, () => delay(PHOTO_PIPELINE_TIMEOUT_MS));

      console.log("load: 3 × 40,000,000 pixels");
      const loaded = await measure(health, async () => {
        const result = await Promise.allSettled(load.map((ref) => fetchPhoto(portalUrl, ref, session)));
        await photoConcurrencyGuard.idle();
        for (const item of result) if (item.status === "rejected") throw item.reason;
      });
      assert.equal(loaded.peakChildren, 3, "a amostra precisa de três filhos simultâneos");
      assert.ok(loaded.responsesDuringLoad > 0, "rota leve precisa responder com os filhos ativos");
      assert.ok(await fetchPhoto(portalUrl, afterLoad, session), "a vaga voltou e admite outra foto");
      await photoConcurrencyGuard.idle();
    } finally {
      await close(portalServer);
    }
  } finally {
    await close(apiServer);
  }
}

// Teto da execução do ensaio, inclusive diante de um listener ou filho que não encerra.
const watchdog = setTimeout(() => {
  console.error("o ensaio da imagem não terminou");
  process.exit(1);
}, 45_000);
try {
  await main();
} finally {
  clearTimeout(watchdog);
}
