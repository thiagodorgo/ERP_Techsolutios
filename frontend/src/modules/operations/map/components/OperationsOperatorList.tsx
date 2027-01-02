import { useEffect, useMemo, useState, type DragEvent } from "react";

import {
  computeDistanceKm,
  estimateTravelMinutes,
  etaToneForMinutes,
  formatAllocationRoute,
  formatCompactKm,
  formatCompactMinutes,
  formatCompletionRate,
  operatorUserIdOf,
  type Coordinate,
} from "../allocation";
import { formatLastSeen } from "../operations-map.adapter";
import { canDropOnTechnician, readDraggedWorkOrderId } from "../map/dnd";
import {
  getFieldLocationGroup,
  getFieldLocationGroupColor,
  isAllocatableFieldLocationStatus,
  TECH_STALE_HEX,
} from "../map/mapMarkers";
import type { FieldLocationItem, OperationsRouteResult } from "../operations-map.types";
import { BoxFilters } from "./OperationsIncomingCallsList";

/**
 * Técnicos de campo: uma linha por pessoa (ponto da situação, nome, "~km · ~min" do chamado escolhido
 * ou "há X min"), filtros com contagem, ordenação e "Alocar". A linha também recebe o chamado
 * arrastado. Nenhuma coordenada crua (LGPD §12).
 */

export type TechnicianState = "available" | "route" | "service" | "off";
export const TECHNICIAN_STATE_LABEL: Record<TechnicianState, string> = { available: "Livre", route: "Em trânsito", service: "No atendimento", off: "Fora" };

/** A situação do despacho vence a da posição; só pausado, fora do ar e bloqueado ficam "Fora". */
export function technicianState(location: FieldLocationItem): TechnicianState {
  if (!isAllocatableFieldLocationStatus(location.status)) return "off";
  const dispatch = location.currentDispatch?.status;
  if (dispatch === "arrived" || dispatch === "in_service") return "service";
  if (dispatch === "on_route") return "route";
  const group = getFieldLocationGroup(location.status);
  return group === "atend" ? "service" : group === "rota" ? "route" : "available";
}

export type OperatorPanelFilter = "todos" | "livre" | "ocupado" | "off";
export type OperatorPanelSort = "dist" | "tempo" | "nome" | "status" | "indice";

const FILTERS: readonly { readonly key: OperatorPanelFilter; readonly label: string; readonly test: (state: TechnicianState) => boolean }[] = [
  { key: "todos", label: "Todos", test: () => true },
  { key: "livre", label: "Livres", test: (state) => state === "available" },
  { key: "ocupado", label: "Ocupados", test: (state) => state === "route" || state === "service" },
  { key: "off", label: "Fora", test: (state) => state === "off" },
];

type RowMetrics = { readonly km: number; readonly min: number } | null;

export function OperationsOperatorList({
  locations,
  selectedCallId,
  selectedCallCode,
  canAllocateLocation,
  selectedCallCoordinate,
  routesByUser,
  canAllocate = false,
  completionByOperator,
  onAllocate,
  onDropAllocate,
  onOpenDetail,
  onHoverDetail,
  now,
}: {
  readonly locations: readonly FieldLocationItem[];
  readonly selectedCallId?: string;
  /** Código do chamado escolhido, no nome do botão "Alocar". */
  readonly selectedCallCode?: string;
  /** Regra do chamado escolhido (rascunho só aceita o próprio técnico). */
  readonly canAllocateLocation?: (location: FieldLocationItem) => boolean;
  readonly selectedCallCoordinate?: Coordinate | null;
  readonly routesByUser?: ReadonlyMap<string, OperationsRouteResult>;
  readonly canAllocate?: boolean;
  readonly completionByOperator?: ReadonlyMap<string, number | null>;
  readonly onAllocate?: (location: FieldLocationItem) => void;
  readonly onDropAllocate?: (workOrderId: string, location: FieldLocationItem) => void;
  readonly onOpenDetail: (location: FieldLocationItem) => void;
  /** Hover na linha: detalhe efêmero (some ao sair). Diretiva do dono (2026-08-06). */
  readonly onHoverDetail?: (location: FieldLocationItem | null) => void;
  readonly now?: Date;
}) {
  const [filtro, setFiltro] = useState<OperatorPanelFilter>("todos");
  const [ordem, setOrdem] = useState<OperatorPanelSort>("dist");
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const reference = now ?? new Date();

  // Regra do protótipo: selecionar uma OS salta a ordenação para "Distância" (exceto "Tempo").
  useEffect(() => {
    if (selectedCallId) {
      setOrdem((current) => (current === "tempo" ? current : "dist"));
    }
  }, [selectedCallId]);

  const rows = useMemo(() => {
    const withMetrics = locations.map((location) => {
      const km = selectedCallCoordinate ? computeDistanceKm(location, selectedCallCoordinate) : null;
      const route = location.userId ? routesByUser?.get(location.userId) : undefined;
      const metrics: RowMetrics = km === null ? null : { km, min: Math.max(1, Math.round(estimateTravelMinutes(km))) };
      return { location, metrics, route, group: technicianState(location) };
    });

    const test = FILTERS.find((item) => item.key === filtro)!.test;
    const filtered = withMetrics.filter((row) => test(technicianState(row.location)));

    return [...filtered].sort((a, b) => {
      if (ordem === "nome") return a.location.displayName.localeCompare(b.location.displayName, "pt-BR");
      if (ordem === "status") return a.group.localeCompare(b.group);
      if (ordem === "indice") {
        const rateA = completionByOperator?.get(operatorUserIdOf(a.location)) ?? null;
        const rateB = completionByOperator?.get(operatorUserIdOf(b.location)) ?? null;
        if (rateA === null && rateB === null) return a.location.displayName.localeCompare(b.location.displayName, "pt-BR");
        if (rateA === null) return 1;
        if (rateB === null) return -1;
        return rateB - rateA;
      }
      // dist/tempo: sem métrica (sem OS selecionada/sem coordenada) preserva a ordem de chegada.
      if (!a.metrics || !b.metrics) return 0;
      return ordem === "tempo" ? a.metrics.min - b.metrics.min : a.metrics.km - b.metrics.km;
    });
  }, [locations, filtro, ordem, selectedCallCoordinate, completionByOperator, routesByUser]);

  const dropEnabled = canAllocate && Boolean(onDropAllocate);

  const handleDragOver = (event: DragEvent<HTMLElement>, location: FieldLocationItem) => {
    if (!canDropOnTechnician(location.status, dropEnabled)) return; // pausado/offline/bloqueado não aceita
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTargetId(location.id);
  };

  const handleDrop = (event: DragEvent<HTMLElement>, location: FieldLocationItem) => {
    if (!canDropOnTechnician(location.status, dropEnabled)) return;
    event.preventDefault();
    setDropTargetId(null);
    const workOrderId = readDraggedWorkOrderId(event.dataTransfer);
    if (workOrderId) onDropAllocate?.(workOrderId, location);
  };

  return (
    <>
      <BoxFilters
        options={FILTERS.map(({ key, label, test }) => ({ key, label, count: locations.filter((location) => test(technicianState(location))).length }))}
        value={filtro}
        onChange={setFiltro}
      >
        <select
          className="opmap-sort"
          aria-label="Ordenar técnicos"
          value={ordem}
          onChange={(event) => setOrdem(event.target.value as OperatorPanelSort)}
        >
          <option value="dist">Distância</option>
          <option value="tempo">Tempo</option>
          <option value="nome">Nome</option>
          <option value="status">Situação</option>
          {canAllocate ? <option value="indice">Índice de conclusão</option> : null}
        </select>
      </BoxFilters>
      {rows.length === 0 ? (
        <div className="opmap-empty">Nenhum técnico</div>
      ) : (
        <ul className="opmap-trows opmap-rows" aria-label="Técnicos de campo">
          {rows.map(({ location, metrics, route }) => {
            // Só o indisponível EXPLÍCITO (pausado/offline/bloqueado) apaga a linha e trava "Alocar";
            // sem status (`unknown`) aloca e o backend decide (recusa com 422 quem não é Técnico de Campo).
            const isOff = !isAllocatableFieldLocationStatus(location.status);
            const dotColor = location.isStale ? TECH_STALE_HEX : getFieldLocationGroupColor(location.status);
            const completion = completionByOperator?.get(operatorUserIdOf(location)) ?? null;
            const etaTone = metrics ? etaToneForMinutes(metrics.min) : "far";
            return (
              <li key={location.id}>
                <div
                  className={`opmap-trow opmap-row${isOff ? " off" : ""}${dropTargetId === location.id ? " droptarget" : ""}`}
                  data-tec={location.id}
                  onDragOver={(event) => handleDragOver(event, location)}
                  onDragLeave={() => setDropTargetId((current) => (current === location.id ? null : current))}
                  onDrop={(event) => handleDrop(event, location)}
                  onMouseEnter={() => onHoverDetail?.(location)}
                  onMouseLeave={() => onHoverDetail?.(null)}
                  onFocus={() => onHoverDetail?.(location)}
                  onBlur={() => onHoverDetail?.(null)}
                >
                  <button
                    type="button"
                    className="opmap-trow__hit opmap-row__hit"
                    title={`${location.displayName} · ${TECHNICIAN_STATE_LABEL[technicianState(location)]}`}
                    aria-label={`Abrir detalhes de ${location.displayName}`}
                    onClick={() => onOpenDetail(location)}
                  >
                    <span className="opmap-trow__dot" style={{ background: dotColor }} aria-hidden="true" />
                    <span className="opmap-trow__nm">{location.displayName}</span>
                    {location.isStale ? <span className="opmap-trow__old">antiga</span> : null}
                    {ordem === "indice" ? (
                      <span className="opmap-trow__eta">
                        <b>{formatCompletionRate(completion)}</b>
                      </span>
                    ) : metrics ? (
                      <span className={`opmap-trow__eta ${etaTone === "far" ? "" : etaTone}`.trim()}>
                        {route ? formatAllocationRoute(metrics.km, route) : <><b>{formatCompactKm(metrics.km)}</b> · <b>{formatCompactMinutes(metrics.km)}</b></>}
                      </span>
                    ) : (
                      <span className="opmap-trow__eta">{formatLastSeen(location.capturedAt, reference)}</span>
                    )}
                  </button>
                  {canAllocate && selectedCallId && (canAllocateLocation?.(location) ?? true) ? (
                    <button
                      type="button"
                      className="opmap-trow__go"
                      disabled={isOff}
                      aria-label={`Alocar ${selectedCallCode ?? "chamado"} para ${location.displayName}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onAllocate?.(location);
                      }}
                    >
                      Alocar
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
