import { useCallback, useEffect, useState } from "react";

import { ExitDocumentError, getExitDocument, listActiveTransporterIds, listExitDocumentPrints, listIssuedExitDocuments } from "./exit-documents.service";
import type { ExitDocumentIssue, ExitDocumentPayload, ExitDocumentPrintRecord, ExitDocumentType, ExitDocumentsApiContext, TransporterReadSource } from "./exit-documents.types";

type TransporterLoad =
  | { readonly status: "loading" | "error" }
  | { readonly status: "ready"; readonly ids: readonly string[] };

export function useActiveTransporters(
  context: ExitDocumentsApiContext | undefined,
  source: TransporterReadSource | undefined,
  attempt: number,
): TransporterLoad {
  const [load, setLoad] = useState<TransporterLoad>({ status: "loading" });

  useEffect(() => {
    if (!source || !context) return;
    let cancelled = false;
    setLoad({ status: "loading" });
    listActiveTransporterIds(context, source).then(
      (ids) => { if (!cancelled) setLoad({ status: "ready", ids }); },
      () => { if (!cancelled) setLoad({ status: "error" }); },
    );
    return () => { cancelled = true; };
  }, [context, source, attempt]);

  return load;
}

// B-LEG-M08-06b — leituras do painel e da folha dos documentos de saída. Estados §7: carregando, pronto (lista vazia é
// "pronto" com zero itens), acesso não permitido (403) e erro com "tentar de novo".

export type ExitPrintsLoad =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly items: readonly ExitDocumentPrintRecord[] }
  | { readonly status: "forbidden" }
  | { readonly status: "error" };

/** Impressões registradas do processo. Só busca com `enabled` (o painel carrega ao abrir). */
export function useExitDocumentPrints(context: ExitDocumentsApiContext | undefined, processId: string, enabled: boolean) {
  const [load, setLoad] = useState<ExitPrintsLoad>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    if (!context) {
      setLoad({ status: "error" });
      return;
    }
    let cancelled = false;
    setLoad({ status: "loading" });
    listExitDocumentPrints(context, processId)
      .then((list) => {
        if (!cancelled) setLoad({ status: "ready", items: list.items });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoad(error instanceof ExitDocumentError && error.status === 403 ? { status: "forbidden" } : { status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [context, processId, enabled, attempt]);

  const reload = useCallback(() => setAttempt((current) => current + 1), []);
  return { load, reload };
}

export type ExitDocumentLoad =
  | { readonly status: "loading" }
  /** `issues`: emissões da mais recente à mais antiga. `payload` é a folha inicial quando a lista está vazia. */
  | { readonly status: "ready"; readonly payload: ExitDocumentPayload | null; readonly issues: readonly ExitDocumentIssue[] }
  | { readonly status: "forbidden" }
  | { readonly status: "error"; readonly message: string };

/** Emissões existentes são selecionadas pelo histórico. A prévia só é carregada com a lista vazia. */
async function loadExitDocument(context: ExitDocumentsApiContext, processId: string, documentType: ExitDocumentType, versioned: boolean) {
  const issues = versioned ? await listIssuedExitDocuments(context, processId, documentType) : [];
  if (issues.length > 0) return { payload: null, issues };
  const payload = await getExitDocument(context, processId, documentType);
  return payload ? { payload, issues } : null;
}

/** A carga de um documento de saída (o que a folha imprime). */
export function useExitDocumentLoad(context: ExitDocumentsApiContext | undefined, processId: string, documentType: ExitDocumentType, versioned: boolean) {
  const [load, setLoad] = useState<ExitDocumentLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!context) {
      setLoad({ status: "error", message: "Os dados do documento não chegaram." });
      return;
    }
    let cancelled = false;
    setLoad({ status: "loading" });
    loadExitDocument(context, processId, documentType, versioned)
      .then((loaded) => {
        if (cancelled) return;
        setLoad(loaded ? { status: "ready", ...loaded } : { status: "error", message: "O documento não está disponível neste ambiente." });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ExitDocumentError && error.status === 403) {
          setLoad({ status: "forbidden" });
          return;
        }
        const message =
          error instanceof ExitDocumentError && error.status === 409 ? error.message : "Os dados do documento não chegaram.";
        setLoad({ status: "error", message });
      });
    return () => {
      cancelled = true;
    };
  }, [context, processId, documentType, versioned, attempt]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  return { load, retry };
}
