import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { clearUnreadPart, currentPage, reportUnreadPart } from "../../../services/api/screen-refusal";
import { fetchReceivedDocuments } from "../notifications/notifications.service";
import { getRelease } from "../release/release.service";
import type { ReleaseView } from "../release/release.types";
import type { InspectionReading } from "./components/RecepcaoPanel";
import { receptionReadErrorMessage } from "./recepcao.logic";
import { getInspection, getProcess, listEvents, verifyChain } from "./processes.service";
import type { CustodyEventItem, InspectionView, ProcessDetail, ProcessesApiContext, VerifyResult } from "./processes.types";

// Ω-VID PR-07 — hook COMPARTILHADO do dossiê de 1 processo. Extrai a lógica de fetch que a ProcessoDossiePage já
// tinha (getProcess + eventos/verify/vistoria em paralelo) para que a página
// (deep-link/fallback) e o VehicleDossieModal (aberto pela vaga ocupada) leiam os MESMOS dados sem duplicar.
// O nome do pátio e a vaga vêm no próprio processo: quem cuida do veículo não lê o cadastro nem o mapa de Pátios.
export type CurrentSpot = { readonly id: string; readonly code: string };

const INSPECTION_PART = "a vistoria";
const EVENTS_PART = "o histórico do processo";
type OwnInspectionReading = Omit<InspectionReading, "retry">;

const INSPECTION_READING: OwnInspectionReading = { state: "reading", view: null, message: null, refused: false };

export type ProcessDossie = {
  readonly process: ProcessDetail | null;
  readonly events: CustodyEventItem[];
  // A última leitura do histórico falhou: `events` traz o que já se tinha lido deste processo (vazio = nunca foi lido).
  readonly eventsUnread: boolean;
  readonly verify: VerifyResult | null;
  readonly inspection: InspectionView;
  // B-GRV-TELA-OPERACAO-PATIO (F3) — a vistoria não pôde ser lida (recusa ou falha). `inspection: null` com isto falso é
  // "não existe" (404 do servidor); com isto verdadeiro, não se sabe.
  readonly inspectionUnread: boolean;
  readonly inspectionReading: InspectionReading;
  /** Leitura concluída da organização, da filial e do processo atuais: sem isto, o dossiê não pode ir para o papel. */
  readonly read: boolean;
  /** Partes que falharam e aparecem vazias ("a linha do tempo"). Falta de acesso não entra: não é falha de leitura. */
  readonly unreadParts: readonly string[];
  readonly yardName: string | null;
  readonly currentSpot: CurrentSpot | null;
  // O servidor não informou a vaga, ou a última atualização falhou: com isto verdadeiro, `currentSpot: null` é "não se sabe",
  // nunca "sem vaga".
  readonly spotUnread: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly notFound: boolean;
  // B-LEG-M01-04 (04b, §7) — estados próprios: 401/403 é "acesso não permitido" (não erro genérico); "desatualizado" é
  // a atualização em segundo plano que falhou depois de a ficha ter carregado (o dado fica, a tela avisa). O `error`
  // continua como antes (o VehicleDossieModal o lê).
  readonly denied: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly reload: (background?: boolean) => Promise<void>;
  readonly context: ProcessesApiContext;
};

function statusOf(error: unknown): number | undefined {
  return error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : undefined;
}

function isRefusal(error: unknown): boolean {
  const status = statusOf(error);
  return status === 401 || status === 403;
}

export function useProcessDossie(processId: string | undefined, enabled = true): ProcessDossie {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();

  const [process, setProcess] = useState<ProcessDetail | null>(null);
  const [events, setEvents] = useState<CustodyEventItem[]>([]);
  const [eventsUnread, setEventsUnread] = useState(false);
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const [inspectionResult, setInspectionResult] = useState<{ key: string; reading: OwnInspectionReading } | null>(null);
  const readingKey = `${session?.user.id ?? ""}/${activeContext?.tenantId ?? ""}/${activeContext?.branchId ?? ""}/${processId ?? ""}`;
  const [detailFor, setDetailFor] = useState<string | null>(null);
  const [readFor, setReadFor] = useState<string | null>(null);
  const [unreadParts, setUnreadParts] = useState<readonly string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [denied, setDenied] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const loadedOnce = useRef(false);
  // De qual processo é o histórico guardado: só o do mesmo processo sobrevive a uma leitura que falhou.
  const partsOf = useRef<string | null>(null);
  // Até onde a corrente já foi conferida (ou recusada): a volta automática só confere de novo se ela andou.
  const verifiedAt = useRef<string | null>(null);
  // Só a leitura mais nova entra: a resposta atrasada de outro processo (janela `?dossie=`) é descartada.
  const request = useRef(0);
  const reloadRef = useRef<(background?: boolean) => Promise<void>>(async () => undefined);

  const context = useMemo<ProcessesApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const load = useCallback(
    async (background: boolean, automatic: boolean) => {
      if (!processId || !activeContext || !enabled) return;
      const id = ++request.current;
      const late = () => id !== request.current;
      if (!background) setLoading(true);
      setError(null);
      setNotFound(false);
      try {
        const detail = await getProcess(context, processId);
        if (late()) return;
        if (!detail) {
          setNotFound(true);
          setProcess(null);
          setDetailFor(null);
          return;
        }
        setProcess(detail);
        setDetailFor(readingKey);
        if (partsOf.current !== readingKey) {
          partsOf.current = readingKey;
          setEvents([]);
          setEventsUnread(false);
        }
        loadedOnce.current = true;
        setDenied(false);
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());

        const page = currentPage();
        const unread: string[] = [];
        const noteRead = (label: string, ok: boolean) =>
          ok ? clearUnreadPart(page, label) : reportUnreadPart({ page, label, retry: () => void reloadRef.current(true) });
        const chain = `${readingKey}/${detail.custodySeqHead}/${detail.custodyHashHead ?? ""}`;
        const verifyNow = !automatic || verifiedAt.current !== chain;
        const [eventList, verifyResult, inspectionRead] = await Promise.all([
          listEvents(context, processId).catch((err: unknown) => ({ refused: isRefusal(err) })),
          verifyNow
            ? verifyChain(context, processId).then(
                (result) => ({ settled: true, result }),
                (err: unknown) => {
                  const refused = isRefusal(err);
                  if (!refused) unread.push("a integridade do registro");
                  return { settled: refused, result: null };
                },
              )
            : null,
          getInspection(context, processId).then(
            (view) => ({ ok: true as const, view }),
            (error: unknown) => ({ ok: false as const, error }),
          ),
        ]);
        if (late()) return;
        // Falha não é histórico vazio: o já lido fica, e com ele o bloqueio ativo e o formulário em preenchimento.
        const eventsRead = Array.isArray(eventList);
        if (eventsRead) setEvents(eventList);
        setEventsUnread(!eventsRead);
        // Acesso recusado não ganha um "tentar de novo" que nunca resolve; a tela diz, no lugar, que não foi lido.
        noteRead(EVENTS_PART, eventsRead || eventList.refused);
        if (!eventsRead && !eventList.refused) unread.push("a linha do tempo");
        if (verifyResult) {
          verifiedAt.current = verifyResult.settled ? chain : null;
          setVerify(verifyResult.result);
        }
        if (inspectionRead.ok) {
          setInspectionResult({ key: readingKey, reading: { state: "read", view: inspectionRead.view, message: null, refused: false } });
        } else {
          const status = statusOf(inspectionRead.error);
          setInspectionResult({ key: readingKey, reading: { state: "failed", view: null, message: receptionReadErrorMessage(status), refused: isRefusal(inspectionRead.error) } });
        }
        noteRead(INSPECTION_PART, inspectionRead.ok);
        setUnreadParts(unread);
        setReadFor(readingKey);
      } catch (err) {
        if (late()) return;
        const status = err && typeof err === "object" && "status" in err ? (err as { status?: number }).status : undefined;
        if (status === 404) setNotFound(true);
        else if (isRefusal(err)) setDenied(true);
        else {
          setError("Não foi possível carregar o dossiê do processo.");
          if (background && loadedOnce.current) setStale(true);
        }
      } finally {
        if (!late()) setLoading(false);
      }
    },
    [processId, activeContext, enabled, context, readingKey],
  );

  const reload = useCallback((background = false) => load(background, false), [load]);
  const refreshAutomatically = useCallback(() => load(true, true), [load]);
  reloadRef.current = reload;

  useLayoutEffect(() => () => { request.current += 1; }, [readingKey, enabled]);
  useEffect(() => {
    void reload();
    return () => { request.current += 1; };
  }, [reload]);

  useAutoRefresh(refreshAutomatically, { enabled: Boolean(processId && activeContext && enabled) });

  const read = readFor === readingKey && !loading && !error && !denied && !stale;

  const current = detailFor === readingKey && enabled;
  const shown = current ? process : null;
  const reading = current && inspectionResult?.key === readingKey ? inspectionResult.reading : INSPECTION_READING;
  const inspectionReading = { ...reading, retry: () => void reload(true) };

  return {
    process: shown,
    events: current ? events : [],
    eventsUnread, verify: current ? verify : null,
    inspection: reading.view, inspectionUnread: reading.state === "failed", inspectionReading,
    read, unreadParts, yardName: shown?.yardName ?? null,
    currentSpot: shown?.currentSpot ?? null, spotUnread: Boolean(shown?.yardId) && (stale || shown?.currentSpot === undefined), loading, error, notFound, denied, stale, lastUpdatedAt, reload, context,
  };
}

/**
 * B-LEG-M01-04 (04b, EMENDA 04b-M) — o que a Ficha B/C mostra além do detalhe: os checks da liberação (o que falta para
 * liberar, T-34) e quantos ofícios recebidos há. As duas leituras vêm do servidor, sem lista montada na tela:
 * - `release`: `undefined` carregando; `null` quando a liberação ainda não foi aberta (404 do servidor); erro → `releaseFailed`.
 * - `documentsCount`: `undefined` carregando; `null` sem resposta (nunca zero inventado).
 * `version` refaz as leituras quando a ficha recarrega.
 */
export function useDossieIndicators(processId: string | undefined, context: ProcessesApiContext, version: string | null, enabled = true) {
  const [release, setRelease] = useState<ReleaseView | null | undefined>(undefined);
  const [releaseFailed, setReleaseFailed] = useState(false);
  const [documentsCount, setDocumentsCount] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    if (!processId || !enabled || !context.tenantId) return undefined;
    let active = true;
    void getRelease(context, processId)
      .then((view) => {
        if (!active) return;
        // A concluída vem com a data da saída, mas já não falta nada para liberar: aqui conta como sem liberação aberta.
        setRelease(view?.data.status === "COMPLETED" ? null : view);
        setReleaseFailed(false);
      })
      .catch(() => {
        if (active) setReleaseFailed(true);
      });
    void fetchReceivedDocuments(context, processId, false)
      .then((documents) => {
        if (active) setDocumentsCount(documents.length);
      })
      .catch(() => {
        if (active) setDocumentsCount(null);
      });
    return () => {
      active = false;
    };
  }, [context, enabled, processId, version]);

  return { release, releaseFailed, documentsCount };
}
