import { useCallback, useEffect, useMemo, useState } from "react";

import type { TermHistoryItem } from "./exit-documents.adapter";
import { ExitDocumentError, getExitDocument, getIssuedExitDocument, listExitDocumentPrints, listIssuedExitDocuments, listTermHistory } from "./exit-documents.service";
import { listProcessParties } from "./processes.service";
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
  /** `issues`: emissões da mais recente à mais antiga. `payload` é a folha inicial quando a lista está vazia. */
  | { readonly status: "ready"; readonly payload: ExitDocumentPayload | null; readonly issues: readonly ExitDocumentIssue[] }
  | { readonly status: "forbidden" }
  | { readonly status: "error"; readonly message: string };

/** Emissões existentes são selecionadas pelo histórico. A prévia só é carregada com a lista vazia. */
async function loadExitDocument(context: ExitDocumentsApiContext, processId: string, documentType: ExitDocumentType, versioned: boolean, printId?: string) {
  const issues = versioned ? await listIssuedExitDocuments(context, processId, documentType) : [];
  if (issues.length > 0) return { payload: null, issues };
  const payload = await getExitDocument(context, processId, documentType, printId);
  return payload ? { payload, issues } : null;
}

/** A carga de um documento de saída (o que a folha imprime). */
export function useExitDocumentLoad(context: ExitDocumentsApiContext | undefined, processId: string, documentType: ExitDocumentType, versioned: boolean, printId?: string) {
  const [load, setLoad] = useState<ExitDocumentLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!context) {
      setLoad({ status: "error", message: "Os dados do documento não chegaram." });
      return;
    }
    let cancelled = false;
    setLoad({ status: "loading" });
    loadExitDocument(context, processId, documentType, versioned, printId)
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
  }, [context, processId, documentType, versioned, printId, attempt]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  return { load, retry };
}

type ExitDocumentSnapshotLoad =
  | { readonly status: "idle" | "loading" | "forbidden" | "error" }
  | { readonly status: "ready"; readonly payload: ExitDocumentPayload };

/** Carrega apenas a versão selecionada. No transporte, os dados vêm diretamente do registro 201. */
export function useExitDocumentSnapshot(
  context: ExitDocumentsApiContext | undefined, processId: string, documentType: ExitDocumentType, documentId: string | null, version?: number,
): { readonly load: ExitDocumentSnapshotLoad; readonly retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => context && documentId && (documentType === "DRIVER_TERM" || documentType === "REPAIR_SHOP_TERM")
    ? { context, processId, documentType, documentId, version, attempt }
    : null, [context, processId, documentType, documentId, version, attempt]);
  const [result, setResult] = useState<{ readonly request: typeof request; readonly load: ExitDocumentSnapshotLoad }>();
  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    getIssuedExitDocument(request.context, request.processId, request.documentType, request.documentId, request.version)
      .then((payload) => {
        if (!cancelled) setResult({ request, load: { status: "ready", payload } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setResult({ request, load: { status: error instanceof ExitDocumentError && error.status === 403 ? "forbidden" : "error" } });
      });
    return () => { cancelled = true; };
  }, [request]);
  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  return { load: !request ? { status: "idle" } : result?.request === request ? result.load : { status: "loading" }, retry };
}

export type TransporterChoice = {
  readonly partyId: string;
  readonly name: string;
  /** Como o servidor devolve: mascarado para quem não pode ler dado pessoal. */
  readonly document: string | null;
};

export type TransporterChoicesLoad =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly items: readonly TransporterChoice[] }
  | { readonly status: "forbidden" }
  | { readonly status: "error" };

/** Os transportadores do processo, para escolher quem vai na autorização. O servidor confere de novo na emissão. */
export function useTransporterChoices(context: ExitDocumentsApiContext | undefined, processId: string, enabled: boolean) {
  const [load, setLoad] = useState<TransporterChoicesLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !context) return;
    let cancelled = false;
    setLoad({ status: "loading" });
    listProcessParties(context, processId)
      .then((entries) => {
        if (cancelled) return;
        const byParty = new Map<string, TransporterChoice>();
        for (const entry of entries) {
          if (entry.processId !== processId || entry.role !== "TRANSPORTER" || entry.endedAt) continue;
          const party = entry.party as typeof entry.party & { readonly isActive?: boolean; readonly kinds?: readonly string[] };
          if (party.isActive === false || (party.kinds && !party.kinds.includes("AUTHORIZED_TRANSPORTER"))) continue;
          byParty.set(entry.partyId, {
            partyId: entry.partyId,
            name: party.displayName || entry.snapshot.displayName,
            document: party.document ?? null,
          });
        }
        setLoad({ status: "ready", items: [...byParty.values()] });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const status = error && typeof error === "object" && "status" in error ? (error as { status?: number }).status : undefined;
        setLoad(status === 403 ? { status: "forbidden" } : { status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [context, processId, enabled, attempt]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  return { load, retry };
}

export type TermHistoryLoad =
  | { readonly status: "idle" | "loading" | "forbidden" | "error" }
  | { readonly status: "ready"; readonly items: readonly TermHistoryItem[] };

/** Termos já emitidos. A leitura vale para UM processo e UMA organização: trocar recomeça e descarta a resposta antiga. */
export function useTermHistory(context: ExitDocumentsApiContext | undefined, processId: string, enabled: boolean) {
  const key = `${context?.tenantId ?? ""}|${context?.token ?? ""}|${processId}`;
  const [state, setState] = useState<{ readonly key: string; readonly load: TermHistoryLoad }>({ key: "", load: { status: "idle" } });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !context) return;
    let cancelled = false;
    setState((current) => (current.key === key && current.load.status === "ready" ? current : { key, load: { status: "loading" } }));
    listTermHistory(context, processId)
      .then((items) => {
        if (!cancelled) setState({ key, load: { status: "ready", items } });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ key, load: { status: error instanceof ExitDocumentError && error.status === 403 ? "forbidden" : "error" } });
      });
    return () => {
      cancelled = true;
    };
  }, [context, processId, key, enabled, attempt]);

  const reload = useCallback(() => setAttempt((current) => current + 1), []);
  return { load: state.key === key ? state.load : ({ status: "loading" } as const), reload };
}
