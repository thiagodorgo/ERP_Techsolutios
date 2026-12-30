import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Request } from "express";
import { Jimp } from "jimp";

import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { OwnerPortalController, type ControllerResult } from "../src/modules/owner-portal/owner-portal.controller.js";
import { PhotoLruCache } from "../src/modules/owner-portal/owner-portal.photo-cache.js";
import { OwnerPortalService, type OwnerPortalDeps, type OwnerPortalImpoundPort } from "../src/modules/owner-portal/owner-portal.service.js";
import { PhotoConcurrencyGuard, PhotoConcurrencySaturatedError } from "../src/modules/owner-portal/photo-concurrency-guard.js";
import {
  PHOTO_MAX_SOURCE_BYTES,
  PHOTO_PIPELINE_TIMEOUT_MS,
  PhotoPipelineError,
} from "../src/modules/owner-portal/owner-portal.photo-pipeline.js";
import { runPhotoInWorker } from "../src/modules/owner-portal/owner-portal.photo-worker.js";
import {
  InMemoryPortalAccessLogRepository,
  InMemoryTokenBucketStore,
  TokenBucket,
  derivePhotoRefKey,
  photoRef,
  signOwnerSession,
} from "../src/modules/portal-shared/index.js";

const date = new Date("2026-01-01T12:00:00Z");
const bytes = Buffer.from("foto sintética");
const jpeg = { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), contentType: "image/jpeg" };

test("T-OP-FOTO-PRAZO · auditoria pendente termina após a resposta segura", { timeout: 10_000 }, async (t) => {
  const tenantId = "org-teste";
  const processId = "processo-teste";
  const attachmentId = "foto-teste";
  const sessionSecret = "sessao-sintetica";
  const logSecret = "auditoria-sintetica";
  const session = await signOwnerSession({ processId }, { secret: sessionSecret });
  const cache = new PhotoLruCache();
  cache.set(attachmentId, jpeg.buffer, jpeg.contentType);

  let notifyAuditStarted!: () => void;
  let releaseAudit!: () => void;
  const auditStarted = new Promise<void>((resolve) => { notifyAuditStarted = resolve; });
  const auditMayFinish = new Promise<void>((resolve) => { releaseAudit = resolve; });
  const auditLog = new InMemoryPortalAccessLogRepository();
  const append = auditLog.append.bind(auditLog);
  const write = t.mock.method(auditLog, "append", async (row: Parameters<typeof append>[0]) => {
    notifyAuditStarted();
    await auditMayFinish;
    await append(row);
  });
  const impound: Pick<OwnerPortalImpoundPort, "findByIdForPortal" | "listInspectionPhotosForPortal"> = {
    findByIdForPortal: async () => ({ id: processId } as ImpoundProcess),
    listInspectionPhotosForPortal: async () => [{ attachmentId, capturedAt: date }],
  };
  const deps = {
    tenantId, sessionSecret, logSecret, minLatencyMs: 0, photoCache: cache, accessLog: auditLog,
    photoRateLimiter: new TokenBucket(new InMemoryTokenBucketStore(), { capacity: 1, refillTokens: 1, refillIntervalMs: 1000 }),
    impound,
  };
  // O hit de cache usa apenas as portas de leitura e auditoria configuradas acima.
  const service = new OwnerPortalService(deps as OwnerPortalDeps);
  const controller = new OwnerPortalController(async () => service);
  const request = {
    ip: "127.0.0.1",
    params: { opaqueRef: photoRef(derivePhotoRefKey(logSecret), attachmentId, processId) },
    headers: { authorization: `Bearer ${session}` },
  } as unknown as Request;

  t.mock.timers.enable({ apis: ["setTimeout"] });
  let response: ControllerResult | undefined;
  const pendingResponse = controller.photo(request).then((result) => { response = result; });
  try {
    await auditStarted;
    t.mock.timers.tick(PHOTO_PIPELINE_TIMEOUT_MS);
    await setImmediate();
    assert.equal(response?.status, 404, "a resposta deve chegar antes de liberar a auditoria");
    assert.deepEqual(response?.body, {
      error: { code: "PHOTO_NOT_FOUND", message: "Não foi possível carregar a imagem." },
    });
    assert.equal(auditLog.readForTests().length, 0);
  } finally {
    releaseAudit();
    await pendingResponse;
    await write.mock.calls[0]?.result;
  }
  assert.equal(write.mock.callCount(), 1);
  assert.deepEqual(auditLog.readForTests().map((row) => row.outcome), ["AUTHORIZED"]);
});

class FakeChild extends EventEmitter {
  readonly kills: string[] = [];
  sent: unknown;
  sendError?: Error;

  send(message: unknown, callback: (error: Error | null) => void): boolean {
    this.sent = message;
    callback(this.sendError ?? null);
    return !this.sendError;
  }

  kill(signal: string): boolean {
    this.kills.push(signal);
    return true;
  }
}

function fixture() {
  const child = new FakeChild();
  let expires: (() => void) | undefined;
  let launch: Parameters<typeof fork> | undefined;
  const options = {
    fork: ((...args: Parameters<typeof fork>) => {
      launch = args;
      return child as unknown as ChildProcess;
    }) as typeof fork,
    scheduleDeadline(callback: () => void, ms: number) {
      assert.equal(ms, PHOTO_PIPELINE_TIMEOUT_MS);
      expires = callback;
      return () => { expires = undefined; };
    },
  };
  return { child, options, expire: () => { assert.ok(expires); expires(); }, launch: () => launch };
}

test("T-OP-FOTO · envia só foto e data, recebe JPEG e libera a vaga em close", async (t) => {
  const { child, options, launch } = fixture();
  const guard = new PhotoConcurrencyGuard(1);
  process.env.PHOTO_WORKER_TEST_PRIVATE_VALUE = "synthetic";
  t.after(() => { delete process.env.PHOTO_WORKER_TEST_PRIVATE_VALUE; });
  const result = runPhotoInWorker(bytes, date, guard, options);
  void result.catch(() => {});
  const args = launch();
  assert.ok(args, "uma foto abre um processo");
  assert.match(args[0], /owner-portal\.photo-worker\.(ts|js)$/);
  const childOptions = args[2];
  assert.ok(childOptions?.env);
  assert.ok(Object.keys(childOptions.env).every((key) => ["SystemRoot", "WINDIR", "TSX_DISABLE_CACHE"].includes(key)));
  assert.equal(childOptions.env.PHOTO_WORKER_TEST_PRIVATE_VALUE, undefined);
  assert.equal(childOptions.execArgv, undefined, "fork herda a configuração do Node");
  assert.deepEqual(child.sent, { buffer: bytes, nowMs: date.getTime() });

  child.emit("message", jpeg);
  child.emit("exit", 0);
  assert.equal(guard.inFlightCountForTests, 1, "mensagem e exit ainda não devolvem a vaga");
  await assert.rejects(runPhotoInWorker(bytes, date, guard, options), PhotoConcurrencySaturatedError);
  child.emit("close", 0);
  assert.deepEqual(await result, jpeg);
  assert.equal(guard.inFlightCountForTests, 0);
});

test("T-OP-FOTO · 4 s enviam SIGKILL; a vaga fica ocupada até close", async () => {
  const { child, options, expire } = fixture();
  const guard = new PhotoConcurrencyGuard(1);
  const result = assert.rejects(runPhotoInWorker(bytes, date, guard, options), PhotoPipelineError);
  expire();
  await result;
  assert.deepEqual(child.kills, ["SIGKILL"]);
  child.emit("exit", null, "SIGKILL");
  await Promise.resolve();
  assert.equal(guard.inFlightCountForTests, 1);
  await assert.rejects(runPhotoInWorker(bytes, date, guard, options), PhotoConcurrencySaturatedError);
  child.emit("close", null, "SIGKILL");
  await Promise.resolve();
  assert.equal(guard.inFlightCountForTests, 0);
});

test("T-OP-FOTO · tamanho, tipo, erro de IPC e saída vazia têm falha segura", async () => {
  const oversized = Buffer.alloc(PHOTO_MAX_SOURCE_BYTES + 1);
  const guard = new PhotoConcurrencyGuard(1);
  const { options, launch } = fixture();
  await assert.rejects(runPhotoInWorker(oversized, date, guard, options), PhotoPipelineError);
  assert.equal(launch(), undefined);

  for (const outcome of [
    { message: { ...jpeg, buffer: oversized } },
    { message: { ...jpeg, contentType: "image/png" } },
    { sendError: new Error("IPC indisponível") },
    {},
  ]) {
    const next = fixture();
    next.child.sendError = outcome.sendError;
    const result = assert.rejects(runPhotoInWorker(bytes, date, guard, next.options), PhotoPipelineError);
    if (outcome.message) next.child.emit("message", outcome.message);
    assert.equal(guard.inFlightCountForTests, 1);
    next.child.emit("close", 0);
    await result;
    assert.equal(guard.inFlightCountForTests, 0);
  }
});

test("T-OP-FOTO-NASCE · executável inexistente não perde vagas após N+1 falhas", { timeout: 15_000 }, async () => {
  const guard = new PhotoConcurrencyGuard(3);
  const unavailable = ((file, args, options) => fork(file, args, {
    ...options,
    execPath: `${process.execPath}.owner-portal-no-such-executable`,
  })) as typeof fork;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await assert.rejects(runPhotoInWorker(bytes, date, guard, { fork: unavailable }), PhotoPipelineError);
    assert.equal(guard.inFlightCountForTests, 0, "close após ENOENT deve liberar a vaga sem exit");
  }

  const { options, child } = fixture();
  const next = runPhotoInWorker(bytes, date, guard, options);
  void next.catch(() => {});
  assert.ok(child.sent, "a foto seguinte foi admitida");
  child.emit("message", jpeg);
  child.emit("close", 0);
  assert.deepEqual(await next, jpeg);
});

test("T-OP-FOTO · filho real reduz para 1024 px e descarta o comentário da origem", async () => {
  const original = await new Jimp({ width: 1200, height: 100, color: 0x3366ccff }).getBuffer("image/jpeg");
  const metadata = Buffer.from("comentário sintético da origem", "utf8");
  const header = Buffer.from([0xff, 0xfe, 0, metadata.length + 2]); // segmento JPEG COM
  const source = Buffer.concat([original.subarray(0, 2), header, metadata, original.subarray(2)]);
  const guard = new PhotoConcurrencyGuard(1);
  let pid: number | undefined;
  let exitCode: number | null | undefined;
  const observe = ((file, args, options) => {
    const child = fork(file, args, options);
    pid = child.pid;
    child.once("close", (code) => { exitCode = code; });
    return child;
  }) as typeof fork;

  const result = await runPhotoInWorker(source, date, guard, { fork: observe });
  assert.ok(pid && pid !== process.pid);
  assert.equal(exitCode, 0);
  assert.equal(result.contentType, "image/jpeg");
  assert.ok(source.includes(metadata));
  assert.equal(result.buffer.includes(metadata), false);
  const image = await Jimp.read(result.buffer);
  assert.equal(Math.max(image.width, image.height), 1024);
  assert.equal(guard.inFlightCountForTests, 0);
});

test("T-OP-FOTO · filho real encerra quando o canal com a API fecha", { timeout: 8_000 }, async (t) => {
  const entry = fileURLToPath(new URL("../src/modules/owner-portal/owner-portal.photo-worker.ts", import.meta.url));
  const child = fork(entry, [], { env: { TSX_DISABLE_CACHE: "1" }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const exited = once(child, "exit");
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  child.disconnect();
  const [code, signal] = await exited;
  assert.equal(code, 1, "o filho fecha de forma explícita ao perder o canal");
  assert.equal(signal, null);
});
