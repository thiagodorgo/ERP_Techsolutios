import { AlertTriangle, LocateFixed, Map, MapPin, Minus, Plus } from "lucide-react";
import { useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";

import { Chip } from "../../../../components/ui";
import {
  formatLastSeen,
  getFieldLocationStatusLabel,
  getMarkerPosition,
  getVehicleFleetBadges,
} from "../operations-map.adapter";
import { getDispatchStatusLabel } from "../../dispatches/dispatches.adapter";
import { getWorkOrderStatusLabel } from "../../../work-orders/work-orders.adapter";
import type { FieldLocationItem, OperationsMapWorkOrderPin } from "../operations-map.types";
import type { OperationalVehiclePosition } from "../vehicle-assignments.service";

/** Afastar, centralizar e aproximar, juntos no canto inferior direito do mapa (normal e esquemático). */
export function OperationsMapZoomControls({ onZoomOut, onCenter, onZoomIn }: {
  readonly onZoomOut: () => void;
  readonly onCenter: () => void;
  readonly onZoomIn: () => void;
}) {
  return (
    <div className="opmap-zoom" role="group" aria-label="Aproximação do mapa">
      <button type="button" aria-label="Afastar" title="Afastar" onClick={onZoomOut}><Minus size={16} aria-hidden="true" /></button>
      <button type="button" aria-label="Centralizar" title="Centralizar" onClick={onCenter}><LocateFixed size={16} aria-hidden="true" /></button>
      <button type="button" aria-label="Aproximar" title="Aproximar" onClick={onZoomIn}><Plus size={16} aria-hidden="true" /></button>
    </div>
  );
}

/**
 * Ω1 — Visão esquemática (fallback estático) do Mapa Operacional.
 *
 * Renderizada quando o mapa interativo está indisponível. Continua
 * mostrando os pontos, o estado "localização antiga" e os avisos
 * navegáveis de Frota (Em manutenção / Sem seguro).
 */
export function OperationsMapSchematicCanvas({
  vehiclePositions,
  workOrderPins,
  locations,
  selectedId,
  onSelect,
  showDispatches = false,
  maintenanceVehicleIds,
  insuredVehicleIds,
}: {
  vehiclePositions?: readonly OperationalVehiclePosition[];
  workOrderPins?: readonly OperationsMapWorkOrderPin[];
  locations: readonly FieldLocationItem[];
  selectedId?: string;
  onSelect: (location: FieldLocationItem) => void;
  showDispatches?: boolean;
  maintenanceVehicleIds?: readonly string[];
  insuredVehicleIds?: readonly string[];
}) {
  const [zoom, setZoom] = useState(1);
  return (
    <section className="operations-map-canvas" aria-label="Visualização operacional">
      <header>
        <div>
          <Map size={20} />
          <strong>Visualização operacional</strong>
        </div>
        <Chip tone="warning">Mapa de ruas indisponível</Chip>
      </header>
      <p>O esquema abaixo mostra as últimas posições recebidas da equipe.</p>
      <div className="operations-map-canvas__surface" style={zoom === 1 ? undefined : { transform: `scale(${zoom})` }}>
        <span className="operations-map-canvas__road operations-map-canvas__road--primary" />
        <span className="operations-map-canvas__road operations-map-canvas__road--secondary" />
        {locations.map((location) => {
          const position = getMarkerPosition(location, locations);
          const fleetBadges = getVehicleFleetBadges(location, { maintenanceVehicleIds, insuredVehicleIds });

          return (
            <div
              key={location.id}
              className="operations-map-marker-wrap"
              style={{ "--x": `${position.x}%`, "--y": `${position.y}%` } as CSSProperties}
            >
              <button
                type="button"
                className={`operations-map-marker ${selectedId === location.id ? "is-selected" : ""} ${location.isStale ? "is-stale" : ""}`}
                onClick={() => onSelect(location)}
                aria-label={`Selecionar ${location.displayName}`}
              >
                {location.isStale ? <AlertTriangle size={15} /> : <MapPin size={15} />}
                <span>{location.displayName}</span>
                <small>
                  {showDispatches && location.currentDispatch
                    ? `Despacho · ${getDispatchStatusLabel(location.currentDispatch.status)}`
                    : location.currentWorkOrder
                    ? `${location.currentWorkOrder.code} · ${getWorkOrderStatusLabel(location.currentWorkOrder.status)}`
                    : getFieldLocationStatusLabel(location.status)}
                </small>
                {location.isStale ? (
                  <small className="operations-map-marker__stale">Último visto {formatLastSeen(location.capturedAt)}</small>
                ) : null}
              </button>
              {fleetBadges ? (
                <span className="operations-map-marker-badges">
                  {fleetBadges.inMaintenance ? (
                    <Link
                      className="ui-chip ui-tone-warning operations-map-marker-badge"
                      to={`/fleet/maintenance?vehicle=${encodeURIComponent(fleetBadges.vehicleId)}`}
                      aria-label={`Viatura da OS de ${location.displayName} em manutenção — abrir Manutenção da frota`}
                    >
                      Em manutenção
                    </Link>
                  ) : null}
                  {fleetBadges.missingInsurance ? (
                    <Link
                      className="ui-chip ui-tone-danger operations-map-marker-badge"
                      to={`/fleet/insurance?vehicle=${encodeURIComponent(fleetBadges.vehicleId)}`}
                      aria-label={`Viatura da OS de ${location.displayName} sem seguro vigente — abrir Seguros da frota`}
                    >
                      Sem seguro
                    </Link>
                  ) : null}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      <footer>
        {(workOrderPins?.length ?? 0) > 0 ? <span>◆ {workOrderPins!.length} OS com localização · consulte a lista de chamados</span> : null}
        {(vehiclePositions?.length ?? 0) > 0 ? <span>🚙 {vehiclePositions!.length} veículos com posição · consulte o painel Veículos</span> : null}
        <span>
          <MapPin size={14} /> Atual
        </span>
        <span>
          <AlertTriangle size={14} /> Localização antiga
        </span>
      </footer>
      <OperationsMapZoomControls
        onZoomOut={() => setZoom((value) => Math.max(0.5, value - 0.25))}
        onCenter={() => setZoom(1)}
        onZoomIn={() => setZoom((value) => Math.min(2.5, value + 0.25))}
      />
    </section>
  );
}
