import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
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

const isRefusal = (error: unknown) => error instanceof ApiError && (error.status === 401 || error.status === 403);

export type ProcessDossie = {
  readonly process: ProcessDetail | null;
  readonly events: CustodyEventItem[];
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

export function useProcessDossie(processId: string | undefined, enabled = true): ProcessDossie {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();

  const [process, setProcess] = useState<ProcessDetail | null>(null);
  const [events, setEvents] = useState<CustodyEventItem[]>([]);
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const [inspection, setInspection] = useState<InspectionView>(null);
  const [inspectionUnread, setInspectionUnread] = useState(false);
  const readingKey = `${activeContext?.tenantId ?? ""}/${activeContext?.branchId ?? ""}/${processId ?? ""}`;
  const [readFor, setReadFor] = useState<string | null>(null);
  const [unreadParts, setUnreadParts] = useState<readonly string[]>([]);
  const [yardName, setYardName] = useState<string | null>(null);
  const [currentSpot, setCurrentSpot] = useState<CurrentSpot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [denied, setDenied] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const loadedOnce = useRef(false);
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
      if (!background) setLoading(true);
      setError(null);
      setNotFound(false);
      try {
        const detail = await getProcess(context, processId);
        if (!detail) {
          setNotFound(true);
          setProcess(null);
          return;
        }
        setProcess(detail);
        loadedOnce.current = true;
        setDenied(false);
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());

        const page = currentPage();
        const unread: string[] = [];
        const orUnread = <T,>(label: string, fallback: T) => (failure: unknown): T => {
          if (!isRefusal(failure)) unread.push(label);
          return fallback;
        };
        const [eventList, verifyResult, inspectionRead] = await Promise.all([
          listEvents(context, processId).catch(orUnread("a linha do tempo", [] as CustodyEventItem[])),
          verifyChain(context, processId).catch(orUnread("a integridade do registro", null)),
          getInspection(context, processId).then(
            (view) => ({ ok: true as const, view }),
            () => ({ ok: false as const }),
          ),
        ]);
        setEvents(eventList);
        setVerify(verifyResult);
        setInspectionUnread(!inspectionRead.ok);
        if (inspectionRead.ok) {
          setInspection(inspectionRead.view);
          clearUnreadPart(page, INSPECTION_PART);
        } else {
          // A vistoria já lida deste processo fica na tela; a que nunca foi lida não vira "não registrada" em silêncio.
          setInspection((current) => (background ? current : null));
          reportUnreadPart({ page, label: INSPECTION_PART, retry: () => void reloadRef.current(true) });
        }

        // Nome do pátio + vaga atual (join client-side: a vaga onde currentProcessId === este processo).
        if (detail.yardId) {
          const [yardsData, occupancy] = await Promise.all([
            listYardsFromApi(context, { limit: 100 }).catch(() => null),
            getYardOccupancy(context, detail.yardId).catch(orUnread("a vaga do veículo", null)),
          ]);
          if (yardsData?.source === "fallback") unread.push("o pátio");
          setYardName(yardsData?.items.find((yard) => yard.id === detail.yardId)?.name ?? null);
          const spot = occupancy?.items.find((item) => item.currentProcessId === processId);
          setCurrentSpot(spot ? { id: spot.id, code: spot.code } : null);
        } else {
          setYardName(null);
          setCurrentSpot(null);
        }
        setUnreadParts(unread);
        setReadFor(readingKey);
      } catch (err) {
        const status = err && typeof err === "object" && "status" in err ? (err as { status?: number }).status : undefined;
        if (status === 404) setNotFound(true);
        else if (status === 401 || status === 403) setDenied(true);
        else {
          setError("Não foi possível carregar o dossiê do processo.");
          if (background && loadedOnce.current) setStale(true);
        }
      } finally {
        setLoading(false);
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

  return { process, events, verify, inspection, inspectionUnread, read, unreadParts, yardName, currentSpot, loading, error, notFound, denied, stale, lastUpdatedAt, reload, context };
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
        setRelease(view);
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
