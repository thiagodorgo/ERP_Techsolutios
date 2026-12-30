import { fork, type ForkOptions, type SpawnOptions } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  PHOTO_MAX_SOURCE_BYTES,
  PHOTO_PIPELINE_TIMEOUT_MS,
  PhotoPipelineError,
  type PhotoPipelineResult,
} from "./owner-portal.photo-pipeline.js";
import { PhotoConcurrencySaturatedError, type PhotoConcurrencyGuard } from "./photo-concurrency-guard.js";

type WorkerOptions = {
  readonly fork?: typeof fork;
  readonly scheduleDeadline?: (callback: () => void, ms: number) => () => void;
  readonly signal?: AbortSignal;
};

const workerPath = fileURLToPath(import.meta.url);

function workerEnvironment(): NodeJS.ProcessEnv {
  // O executável Node é absoluto. No Windows, o sistema pode precisar dessas duas variáveis.
  // O tsx herdado no execArgv de desenvolvimento não precisa gravar cache.
  const env: NodeJS.ProcessEnv = { TSX_DISABLE_CACHE: "1" };
  for (const key of ["SystemRoot", "WINDIR"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function isJpegResult(value: unknown): value is PhotoPipelineResult {
  return typeof value === "object" && value !== null &&
    "contentType" in value && value.contentType === "image/jpeg" &&
    "buffer" in value && Buffer.isBuffer(value.buffer) &&
    value.buffer.length >= 4 && value.buffer.length <= PHOTO_MAX_SOURCE_BYTES &&
    value.buffer.readUInt16BE(0) === 0xffd8 &&
    value.buffer.readUInt16BE(value.buffer.length - 2) === 0xffd9;
}

function scheduleDeadline(callback: () => void, ms: number): () => void {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
}

function runUntilClose(
  source: Buffer,
  nowMs: number,
  signal: AbortSignal,
  startChild: typeof fork,
): Promise<PhotoPipelineResult> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const childOptions = {
      env: workerEnvironment(),
      serialization: "advanced",
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    } satisfies ForkOptions & Pick<SpawnOptions, "windowsHide">;
    const child = startChild(workerPath, [], childOptions);

    let result: PhotoPipelineResult | undefined;
    let failed = false;
    const stop = () => {
      if (failed) return;
      failed = true;
      child.kill("SIGKILL");
    };
    signal.addEventListener("abort", stop, { once: true });
    child.on("error", stop);
    child.on("message", (message: unknown) => {
      if (failed) return;
      if (result || !isJpegResult(message)) {
        stop();
        return;
      }
      result = message;
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", stop);
      if (!failed && code === 0 && result) resolve(result);
      else reject(new PhotoPipelineError());
    });
    try {
      child.send({ buffer: source, nowMs }, (error) => {
        if (error) stop();
      });
    } catch {
      stop();
    }
  });
}

/** A vaga é vinculada ao ciclo de vida do filho. O portal fornece o sinal do prazo HTTP. */
export function runPhotoInWorker(
  source: Buffer,
  date: Date,
  guard: PhotoConcurrencyGuard,
  options: WorkerOptions = {},
): Promise<PhotoPipelineResult> {
  if (source.length === 0 || source.length > PHOTO_MAX_SOURCE_BYTES) {
    return Promise.reject(new PhotoPipelineError());
  }

  const startChild = options.fork ?? fork;
  const signal = options.signal;
  if (signal) {
    return guard.run(() => runUntilClose(source, date.getTime(), signal, startChild));
  }

  const deadline = new AbortController();
  return new Promise((resolve, reject) => {
    const cancelDeadline = (options.scheduleDeadline ?? scheduleDeadline)(() => {
      const error = new PhotoPipelineError();
      deadline.abort(error);
      reject(error);
    }, PHOTO_PIPELINE_TIMEOUT_MS);

    // O guard acompanha o close, inclusive quando fork emite error sem exit.
    const occupied = guard.run(() => runUntilClose(source, date.getTime(), deadline.signal, startChild));
    occupied.then(
      (result) => {
        cancelDeadline();
        resolve(result);
      },
      (error: unknown) => {
        cancelDeadline();
        reject(error instanceof PhotoConcurrencySaturatedError ? error : new PhotoPipelineError());
      },
    );
  });
}

async function processPhoto(message: unknown): Promise<void> {
  if (typeof message !== "object" || message === null ||
    !("buffer" in message) || !Buffer.isBuffer(message.buffer) ||
    message.buffer.length === 0 || message.buffer.length > PHOTO_MAX_SOURCE_BYTES ||
    !("nowMs" in message) || typeof message.nowMs !== "number" || !Number.isFinite(message.nowMs)) {
    process.exit(1);
  }
  try {
    const { runPipeline } = await import("./owner-portal.photo-pipeline.js");
    const now = new Date(message.nowMs);
    const result = await runPipeline(message.buffer, () => now);
    if (!isJpegResult(result) || !process.send) process.exit(1);
    process.send(result, (error) => process.exit(error ? 1 : 0));
  } catch {
    process.exit(1);
  }
}

if (process.send && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!process.connected) process.exit(1);
  process.once("disconnect", () => process.exit(1));
  process.once("message", (message: unknown) => { void processPhoto(message); });
}
