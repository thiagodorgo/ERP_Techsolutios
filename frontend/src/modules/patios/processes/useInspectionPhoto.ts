import { useEffect, useState } from "react";
import { ApiError } from "../../../services/api/client";
import { downloadInspectionPhoto } from "./processes.service";
import type { ProcessesApiContext } from "./processes.types";

type PhotoState =
  | { status: "loading" }
  | { status: "ready"; url: string; contentType: string }
  | { status: "error"; message: string };

export function useInspectionPhoto(path: string, context: ProcessesApiContext) {
  const protectedPhoto = path.startsWith("/api/v1/impound-processes/") || path.startsWith("/api/v1/legacy-archive/");
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ path: string; context: ProcessesApiContext; state: PhotoState } | null>(null);

  useEffect(() => {
    if (!protectedPhoto) return;
    const controller = new AbortController();
    let active = true;
    let objectUrl: string | undefined;
    setResult({ path, context, state: { status: "loading" } });
    const timeout = setTimeout(() => controller.abort(), 15_000);
    void downloadInspectionPhoto(context, path, controller.signal).then((blob) => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setResult({ path, context, state: { status: "ready", url: objectUrl, contentType: blob.type } });
    }).catch((error: unknown) => {
      if (!active) return;
      setResult({ path, context, state: { status: "error", message:
        error instanceof ApiError && [401, 403].includes(error.status)
          ? "Acesso à foto não permitido."
          : "Não foi possível carregar a foto.",
      } });
    }).finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, context, protectedPhoto, attempt]);

  const state: PhotoState = !protectedPhoto ? { status: "ready", url: path, contentType: "" }
    : result?.path === path && result.context === context ? result.state : { status: "loading" };
  return { state, retry: () => setAttempt((value) => value + 1) };
}
