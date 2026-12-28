import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { clearUnreadPart, currentPage, reportUnreadPart } from "../../../services/api/screen-refusal";
import { fetchReceivedDocuments } from "../notifications/notifications.service";
import { getRelease } from "../release/release.service";
import type { ReleaseView } from "../release/release.types";
import { getYardOccupancy, listYardsFromApi } from "../yards/yards.service";
import { getInspection, getProcess, listEvents, verifyChain } from "./processes.service";
import type { CustodyEventItem, InspectionView, ProcessDetail, ProcessesApiContext, VerifyResult } from "./processes.types";

// Ω-VID PR-07 — hook COMPARTILHADO do dossiê de 1 processo. Extrai a lógica de fetch que a ProcessoDossiePage já
// tinha (getProcess + eventos/verify/vistoria em paralelo + join client-side de pátio/vaga) para que a página
// (deep-link/fallback) e o VehicleDossieModal (aberto pela vaga ocupada) leiam os MESMOS dados sem duplicar. Sem
// mudança de comportamento na página: mesmas chamadas, mesma ordem, mesmo auto-refresh em segundo plano.
export type CurrentSpot = { readonly id: string; readonly code: string };

const INSPECTION_PART = "a vistoria";
const EVENTS_PART = "o histórico do processo";
const SPOT_PART = "a vaga do veículo";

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
  /** Leitura concluída da organização, da filial e do processo atuais: sem isto, o dossiê não pode ir para o papel. */
  readonly read: boolean;
  /** Partes que falharam e aparecem vazias ("a linha do tempo"). Falta de acesso não entra: não é falha de leitura. */
  readonly unreadParts: readonly string[];
  readonly yardName: string | null;
  readonly currentSpot: CurrentSpot | null;
  // A última leitura da vaga falhou: `currentSpot: null` com isto verdadeiro é "não se sabe", nunca "sem vaga".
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

function isRefusal(err: unknown): boolean {
  const status = err && typeof err === "object" && "status" in err ? (err as { status?: number }).status : undefined;
  return status === 401 || status === 403;
}

export function useProcessDossie(processId: string | undefined, enabled = true): ProcessDossie {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();

  const [process, setProcess] = useState<ProcessDetail | null>(null);
  const [events, setEvents] = useState<CustodyEventItem[]>([]);
  const [eventsUnread, setEventsUnread] = useState(false);
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const [inspection, setInspection] = useState<InspectionView>(null);
  const [inspectionUnread, setInspectionUnread] = useState(false);
  const readingKey = `${activeContext?.tenantId ?? ""}/${activeContext?.branchId ?? ""}/${processId ?? ""}`;
  const [readFor, setReadFor] = useState<string | null>(null);
  const [unreadParts, setUnreadParts] = useState<readonly string[]>([]);
  const [yardName, setYardName] = useState<string | null>(null);
  const [currentSpot, setCurrentSpot] = useState<CurrentSpot | null>(null);
  const [spotUnread, setSpotUnread] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [denied, setDenied] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const loadedOnce = useRef(false);
  // De qual processo são o histórico e a vaga guardados: só os do mesmo processo sobrevivem a uma leitura que falhou.
  const partsOf = useRef<string | null>(null);
  const spotYard = useRef<string | null>(null);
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

  const reload = useCallback(
    async (background = false) => {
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
          return;
        }
        setProcess(detail);
        if (partsOf.current !== processId) {
          partsOf.current = processId;
          setEvents([]);
          setEventsUnread(false);
          setCurrentSpot(null);
          setSpotUnread(false);
        }
        loadedOnce.current = true;
        setDenied(false);
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());

        const page = currentPage();
        const unread: string[] = [];
        const noteRead = (label: string, ok: boolean) =>
          ok ? clearUnreadPart(page, label) : reportUnreadPart({ page, label, retry: () => void reloadRef.current(true) });
        const [eventList, verifyResult, inspectionRead] = await Promise.all([
          listEvents(context, processId).catch((err: unknown) => ({ refused: isRefusal(err) })),
          verifyChain(context, processId).catch((err: unknown) => {
            if (!isRefusal(err)) unread.push("a integridade do registro");
            return null;
          }),
          getInspection(context, processId).then(
            (view) => ({ ok: true as const, view }),
            () => ({ ok: false as const }),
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
        setVerify(verifyResult);
        setInspectionUnread(!inspectionRead.ok);
        if (inspectionRead.ok) {
          setInspection(inspectionRead.view);
        } else {
          // A vistoria já lida deste processo fica na tela; a que nunca foi lida não vira "não registrada" em silêncio.
          setInspection((current) => (background ? current : null));
        }
        noteRead(INSPECTION_PART, inspectionRead.ok);

        // Nome do pátio + vaga atual (join client-side: a vaga onde currentProcessId === este processo).
        if (detail.yardId) {
          const [yardsData, occupancy] = await Promise.all([
            listYardsFromApi(context, { limit: 100 }).catch(() => null),
            getYardOccupancy(context, detail.yardId).catch((err: unknown) => ({ refused: isRefusal(err) })),
          ]);
          if (late()) return;
          if (yardsData?.source === "fallback") unread.push("o pátio");
          setYardName(yardsData?.items.find((yard) => yard.id === detail.yardId)?.name ?? null);
          const spotRead = "items" in occupancy;
          if (spotRead) {
            const spot = occupancy.items.find((item) => item.currentProcessId === processId);
            setCurrentSpot(spot ? { id: spot.id, code: spot.code } : null);
          } else if (spotYard.current !== detail.yardId) {
            setCurrentSpot(null); // o veículo mudou de pátio: a vaga guardada era do anterior
          }
          spotYard.current = detail.yardId;
          setSpotUnread(!spotRead);
          noteRead(SPOT_PART, spotRead || occupancy.refused);
          if (!spotRead && !occupancy.refused) unread.push(SPOT_PART);
        } else {
          setYardName(null);
          setCurrentSpot(null);
          setSpotUnread(false);
          clearUnreadPart(page, SPOT_PART);
        }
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

  reloadRef.current = reload;

  useEffect(() => {
    void reload();
  }, [reload]);

  useAutoRefresh(reload, { enabled: Boolean(processId && activeContext && enabled) });

  const read = readFor === readingKey && !loading && !error && !denied && !stale;

  return { process, events, eventsUnread, verify, inspection, inspectionUnread, read, unreadParts, yardName, currentSpot, spotUnread, loading, error, notFound, denied, stale, lastUpdatedAt, reload, context };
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
