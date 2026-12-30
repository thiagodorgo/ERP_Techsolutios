import { useEffect, useState } from "react";
import { ApiError } from "../../../services/api/client";
import { downloadInspectionPhoto } from "./processes.service";
import type { ProcessesApiContext } from "./processes.types";

type PhotoState =
  | { status: "loading" }
  | { status: "ready"; url: string; contentType: string }
  | { status: "error"; message: string; retryable: boolean };

type Download = {
  readonly controller: AbortController;
  readonly promise: Promise<PhotoState>;
  users: number;
  state?: PhotoState;
};

const loading: PhotoState = { status: "loading" };
// Miniatura, faixa e visualizador compartilham somente o contexto desta ficha. Ao sair dela, liberam o arquivo.
const downloads = new WeakMap<ProcessesApiContext, Map<string, Download>>();

function isProtectedPhoto(path: string) {
  return path.startsWith("/api/v1/impound-processes/") || path.startsWith("/api/v1/legacy-archive/");
}

function startDownload(context: ProcessesApiContext, path: string): Download {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  const promise = downloadInspectionPhoto(context, path, controller.signal)
    .then<PhotoState>((blob) => {
      controller.signal.throwIfAborted();
      return { status: "ready", url: URL.createObjectURL(blob), contentType: blob.type };
    })
    .catch((error: unknown): PhotoState => {
      const refused = error instanceof ApiError && (error.status === 401 || error.status === 403);
      return {
        status: "error",
        message: refused ? "Acesso à foto não permitido." : "Não foi possível carregar a foto.",
        retryable: !refused,
      };
    })
    .finally(() => clearTimeout(timeout));
  const entry: Download = { controller, promise, users: 0 };
  void promise.then((state) => { entry.state = state; });
  return entry;
}

function acquire(context: ProcessesApiContext, path: string, retry: boolean) {
  let entries = downloads.get(context);
  if (!entries) {
    entries = new Map();
    downloads.set(context, entries);
  }
  let cached = entries.get(path);
  if (!cached || (retry && cached.state?.status === "error")) {
    cached = startDownload(context, path);
    entries.set(path, cached);
  }
  const entry = cached;
  entry.users += 1;
  return {
    promise: entry.promise,
    release() {
      if (--entry.users > 0) return;
      // O React pode soltar e remontar a mesma leitura no mesmo ciclo.
      queueMicrotask(() => {
        if (entry.users > 0) return;
        if (entries.get(path) === entry) entries.delete(path);
        entry.controller.abort();
        void entry.promise.then((state) => {
          if (state.status === "ready") URL.revokeObjectURL(state.url);
        });
      });
    },
  };
}

export function useInspectionPhotoSources(paths: readonly string[], context: ProcessesApiContext) {
  const key = JSON.stringify([...new Set(paths.filter(isProtectedPhoto))]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; context: ProcessesApiContext; states: ReadonlyMap<string, PhotoState> } | null>(null);

  useEffect(() => {
    let active = true;
    const subscriptions = (JSON.parse(key) as string[]).map((path) => {
      const download = acquire(context, path, attempt > 0);
      void download.promise.then((state) => {
        if (!active) return;
        setResult((current) => {
          const previous = current?.key === key && current.context === context ? current.states : [];
          return { key, context, states: new Map(previous).set(path, state) };
        });
      });
      return download;
    });
    return () => {
      active = false;
      for (const subscription of subscriptions) subscription.release();
    };
  }, [attempt, context, key]);

  const states = result?.key === key && result.context === context ? result.states : null;
  return {
    at: (path: string): PhotoState => isProtectedPhoto(path)
      ? states?.get(path) ?? loading
      : { status: "ready", url: path, contentType: "" },
    retry: () => {
      setResult(null);
      setAttempt((value) => value + 1);
    },
  };
}

export function useInspectionPhoto(path: string, context: ProcessesApiContext) {
  const source = useInspectionPhotoSources([path], context);
  return { state: source.at(path), retry: source.retry };
}
