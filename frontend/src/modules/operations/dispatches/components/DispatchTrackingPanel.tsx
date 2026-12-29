import { WifiOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DetailProp, StaleDataBanner } from "../../../../components/patterns";
import { isMockMode } from "../../../../config/env";
import { ApiError, apiRequest } from "../../../../services/api/client";
import { MapRouteCanvas, type MapRouteMarker } from "../../../work-orders/map/MapRouteCanvas";
import { getWorkOrderFromApi } from "../../../work-orders/work-orders.service";
import { formatEstimatedMinutes, formatStraightLineKm } from "../../map/allocation";
import { haversineKm } from "../../map/map/mapMarkers";
import { adaptFieldLocationsResponse } from "../../map/operations-map.adapter";
import { subscribeOperationsMapEvents } from "../../map/operations-map.service";
import type { OperationsMapApiContext } from "../../map/operations-map.types";
import { formatDispatchDate } from "../dispatches.adapter";
import type { DispatchStatus } from "../dispatches.types";

// B-J5 F2 — acompanhamento do guincho no detalhe do despacho. A posição é a do APARELHO do motorista (fonte do aplicativo);
// o ponto da viatura rastreada fica fora: a rota de posições ainda não aplica a regra de frota contratada (FALTA no servidor).
// Atualiza ao vivo pelos eventos do mapa operacional e, se a conexão cair, consulta a cada 30 s.
const POLL_MS = 30_000;
const RECONNECT_MS = 10_000;
const STALE_MS = 15 * 60_000;

export const isTrackableDispatch = (status: DispatchStatus) => status !== "draft" && status !== "completed" && status !== "cancelled" && status !== "failed";
/** Distância até o local só antes da chegada: depois dela não há mais o que percorrer. */
const isOnTheWay = (status: DispatchStatus) => status === "assigned" || status === "accepted" || status === "on_route" || status === "reassigned";

type Point = { readonly latitude: number; readonly longitude: number };
type Position = Point & { readonly capturedAt: string };
type Reading = { readonly position: Position | null; readonly destination: Point | null; readonly at: string };

export function latestAppPosition(response: unknown, operatorUserId: string): Position | null {
  const list: unknown = Array.isArray(response) ? response : (response as { data?: unknown } | null)?.data;
  if (!Array.isArray(list)) return null;
  const fromApp = list.filter((item) => (item as { source?: unknown } | null)?.source === "mobile");
  const found = adaptFieldLocationsResponse({ data: fromApp }).find((item) => item.operatorId === operatorUserId || item.userId === operatorUserId);
  return found ? { latitude: found.latitude, longitude: found.longitude, capturedAt: found.capturedAt } : null;
}

export function DispatchTrackingPanel({
  context,
  workOrderId,
  operatorUserId,
  status,
  canSeeWorkOrder,
}: {
  readonly context: OperationsMapApiContext;
  readonly workOrderId: string;
  readonly operatorUserId: string;
  readonly status: DispatchStatus;
  readonly canSeeWorkOrder: boolean;
}) {
  const [reading, setReading] = useState<Reading | null>(null);
  const [problem, setProblem] = useState<"failed" | "refused" | null>(null);
  const [live, setLive] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  const [mapFailed, setMapFailed] = useState(false);
  const sequence = useRef(0);
  const destination = useRef<{ readonly value: Point | null } | null>(null);

  const load = useCallback(async () => {
    const mine = ++sequence.current;
    try {
      if (!destination.current && canSeeWorkOrder) {
        const result = await getWorkOrderFromApi(context, workOrderId);
        const order = result.workOrder;
        // Falha de leitura não vira "sem endereço": tenta de novo na próxima rodada.
        if (order || result.notFound || result.forbidden) {
          const latitude = order?.serviceLatitude;
          const longitude = order?.serviceLongitude;
          destination.current = { value: typeof latitude === "number" && typeof longitude === "number" ? { latitude, longitude } : null };
        }
      }
      const response = isMockMode() ? [] : await apiRequest<unknown>("/field-locations/latest", context);
      if (mine !== sequence.current) return;
      setReading({ position: latestAppPosition(response, operatorUserId), destination: destination.current?.value ?? null, at: new Date().toISOString() });
      setProblem(null);
    } catch (error) {
      if (mine !== sequence.current) return;
      const refused = error instanceof ApiError && error.status === 403;
      if (refused) setReading(null);
      setProblem(refused ? "refused" : "failed");
    }
  }, [canSeeWorkOrder, context, operatorUserId, workOrderId]);

  useEffect(() => {
    void load();
    return () => {
      sequence.current += 1;
    };
  }, [load]);

  const refused = problem === "refused";
  useEffect(() => {
    if (refused) return undefined;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: () => void = () => undefined;
    const connect = () => {
      unsubscribe = subscribeOperationsMapEvents(context, {
        onOpen: () => {
          if (!closed) setLive(true);
        },
        onEvent: () => {
          if (!closed) void load();
        },
        onError: () => {
          if (closed) return;
          setLive(false);
          retry = setTimeout(connect, RECONNECT_MS);
        },
      });
    };
    connect();
    return () => {
      closed = true;
      setLive(false);
      unsubscribe();
      if (retry) clearTimeout(retry);
    };
  }, [context, load, refused]);

  useEffect(() => {
    if (live || refused) return undefined;
    const id = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(id);
  }, [live, load, refused]);

  useEffect(() => {
    const up = () => {
      setOnline(true);
      void load();
    };
    const down = () => setOnline(false);
    window.addEventListener?.("online", up);
    window.addEventListener?.("offline", down);
    return () => {
      window.removeEventListener?.("online", up);
      window.removeEventListener?.("offline", down);
    };
  }, [load]);

  const position = reading?.position ?? null;
  const target = isOnTheWay(status) ? (reading?.destination ?? null) : null;
  const distanceKm = position && target ? haversineKm({ lat: position.latitude, lng: position.longitude }, { lat: target.latitude, lng: target.longitude }) : null;
  const markers = useMemo<MapRouteMarker[]>(() => {
    const list: MapRouteMarker[] = [];
    if (position) list.push({ id: "driver", latitude: position.latitude, longitude: position.longitude, kind: "start", label: "Motorista" });
    if (position && target) list.push({ id: "service", latitude: target.latitude, longitude: target.longitude, kind: "destination", label: "Atendimento" });
    return list;
  }, [position, target]);
  const route = useMemo(() => (distanceKm === null ? [] : markers.map(({ latitude, longitude }) => ({ latitude, longitude }))), [distanceKm, markers]);
  const old = position ? Date.parse(reading!.at) - Date.parse(position.capturedAt) > STALE_MS : false;

  return (
    <section className="work-order-inline-panel" aria-label="Acompanhar guincho">
      {!online ? (
        <div role="status" data-state="offline" className="pat-banner pat-banner--warning">
          <WifiOff size={14} aria-hidden="true" />
          <span>Sem conexão — a posição mostrada é a última recebida.</span>
        </div>
      ) : problem === "failed" && reading ? (
        <StaleDataBanner lastUpdatedAt={reading.at} onRetry={() => void load()} />
      ) : null}

      {refused ? (
        <p role="alert" data-state="forbidden" className="pat-banner pat-banner--warning">O seu perfil não permite ver a posição do motorista.</p>
      ) : !reading ? (
        problem === "failed" ? (
          <div role="alert" data-state="error" className="pat-banner pat-banner--error">
            <span>Não foi possível consultar a posição.</span>
            <button type="button" className="pat-link" onClick={() => void load()}>Tentar novamente</button>
          </div>
        ) : (
          <span className="pat-skel" role="status" aria-label="Carregando a posição" style={{ display: "block", height: 160 }} />
        )
      ) : !position ? (
        <p role="status" data-state="empty" className="pat-ab-detail-field">Posição indisponível. O aplicativo do motorista ainda não enviou a localização.</p>
      ) : (
        <>
          <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
            <div className="pat-ab-detail-col">
              <DetailProp label="Posição enviada em">{formatDispatchDate(position.capturedAt)}</DetailProp>
              <DetailProp label="Origem da posição">Aparelho do motorista, não o rastreador do guincho</DetailProp>
              {old ? <p role="status" className="pat-banner pat-banner--warning">Posição sem atualização há mais de 15 minutos.</p> : null}
            </div>
            <div className="pat-ab-detail-col">
              {!isOnTheWay(status) ? (
                <DetailProp label="Trajeto">O guincho já chegou ao local</DetailProp>
              ) : distanceKm !== null ? (
                <>
                  <DetailProp label="Distância até o atendimento">{formatStraightLineKm(distanceKm)}</DetailProp>
                  <DetailProp label="Tempo até o atendimento">{formatEstimatedMinutes(distanceKm)}</DetailProp>
                </>
              ) : (
                <DetailProp label="Distância até o atendimento">
                  {canSeeWorkOrder ? "Atendimento sem localização no mapa" : "O seu perfil não vê o local do atendimento"}
                </DetailProp>
              )}
            </div>
          </div>
          {mapFailed ? (
            <p role="status" className="pat-ab-detail-field">O mapa não pôde ser carregado agora. A posição e a distância seguem acima.</p>
          ) : (
            <MapRouteCanvas markers={markers} routeGeometry={route} onInitError={() => setMapFailed(true)} />
          )}
        </>
      )}
      {refused ? null : <p className="pat-ab-detail-field">{live ? "Atualizando ao vivo." : "Atualização a cada 30 segundos."}</p>}
    </section>
  );
}
