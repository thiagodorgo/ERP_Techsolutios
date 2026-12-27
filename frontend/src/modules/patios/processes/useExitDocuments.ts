import { useCallback, useEffect, useState } from "react";

import { isVersionedExitDocument } from "./exit-documents.adapter";
import { ExitDocumentError, getExitDocument, listExitDocumentPrints, listIssuedExitDocuments } from "./exit-documents.service";
import type { ExitDocumentIssue, ExitDocumentPayload, ExitDocumentPrintRecord, ExitDocumentType, ExitDocumentsApiContext } from "./exit-documents.types";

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
  /** `issues`: os termos já emitidos (o mais recente primeiro). Vazio → `payload` é a prévia com os dados de hoje. */
  | { readonly status: "ready"; readonly payload: ExitDocumentPayload; readonly issues: readonly ExitDocumentIssue[] }
  | { readonly status: "forbidden" }
  | { readonly status: "error"; readonly message: string };

/** Termo já emitido → o retrato guardado, sem ler os dados de hoje. Ainda não emitido → a prévia. */
async function loadExitDocument(context: ExitDocumentsApiContext, processId: string, documentType: ExitDocumentType) {
  const issues = isVersionedExitDocument(documentType) ? await listIssuedExitDocuments(context, processId, documentType) : [];
  const payload = issues.length > 0 ? issues[0].payload : await getExitDocument(context, processId, documentType);
  return payload ? { payload, issues } : null;
}

/** A carga de um documento de saída (o que a folha imprime). */
export function useExitDocumentLoad(context: ExitDocumentsApiContext | undefined, processId: string, documentType: ExitDocumentType) {
  const [load, setLoad] = useState<ExitDocumentLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!context) {
      setLoad({ status: "error", message: "Os dados do documento não chegaram." });
      return;
    }
    let cancelled = false;
    setLoad({ status: "loading" });
    loadExitDocument(context, processId, documentType)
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
  }, [context, processId, documentType, attempt]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  return { load, retry };
}
