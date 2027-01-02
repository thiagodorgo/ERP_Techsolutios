import { useState, type ReactNode } from "react";

import type { FieldLocationItem, OperationsMapFocusTarget, OperationsMapPadding, OperationsMapWorkOrderPin } from "../operations-map.types";
import type { WorkOrderRouteFeatureCollection } from "../map/routeLines";
import type { MapViewState } from "../hooks/useMapViewMemory";
import { hasAwsMapKey } from "../map/mapStyle";
import { OperationsMapLibreCanvas } from "./OperationsMapLibreCanvas";
import { OperationsMapSchematicCanvas } from "./OperationsMapSchematicCanvas";
import type { OperationalVehiclePosition } from "../vehicle-assignments.service";

export function OperationsMapCanvas({
  vehiclePositions,
  locations,
  selectedId,
  onSelect,
  showDispatches = false,
  maintenanceVehicleIds,
  insuredVehicleIds,
  onHoverTechnician,
  workOrderPins,
  selectedWorkOrderId,
  onSelectWorkOrder,
  pulsingWorkOrderIds,
  resizeSignal,
  mapPadding,
  routes,
  initialView,
  onMoveEnd,
  panTarget,
  renderWorkOrderPopup,
  closePopupSignal,
  canDropWorkOrder,
  onDropWorkOrder,
  onSelectVehicle,
}: {
  canDropWorkOrder?: boolean;
  onDropWorkOrder?: (workOrderId: string, location: FieldLocationItem) => void;
  onSelectVehicle?: (vehicleId: string) => void;
  vehiclePositions?: readonly OperationalVehiclePosition[];
  locations: readonly FieldLocationItem[];
  selectedId?: string;
  onSelect: (location: FieldLocationItem) => void;
  showDispatches?: boolean;
  maintenanceVehicleIds?: readonly string[];
  onHoverTechnician?: (location: FieldLocationItem | null) => void;
  insuredVehicleIds?: readonly string[];
  // Ω1b — pins de chamado. O canvas MapLibre exibe operadores + chamados; o esquemático
  // (sem coordenada real) segue só com operadores.
  workOrderPins?: readonly OperationsMapWorkOrderPin[];
  selectedWorkOrderId?: string;
  onSelectWorkOrder?: (id: string) => void;
  // M-5 — ids de OS recém-chegadas que pulsam (alerta de OS nova); já filtrado por reduced-motion.
  pulsingWorkOrderIds?: ReadonlySet<string>;
  resizeSignal?: number;
  mapPadding?: OperationsMapPadding;
  // J-MAPAS-10 — deltas do protótipo: rotas tracejadas, memória da visão (câmera inicial + save
  // no moveend), pan imperativo e popup React do marker de OS.
  routes?: WorkOrderRouteFeatureCollection;
  initialView?: MapViewState;
  onMoveEnd?: (view: MapViewState) => void;
  panTarget?: OperationsMapFocusTarget | null;
  renderWorkOrderPopup?: (workOrderId: string) => ReactNode;
  closePopupSignal?: number;
}) {
  // B-MAPA-AWS F4: sem a chave SÓ de mapa, o mapa NÃO inventa tiles — cai direto na visão
  // esquemática (A-W3, P-MAPA-CHAVE-NO-BUILD). Com chave: MapLibre + estilo AWS recolorido;
  // falha de init (WebGL/tiles) ainda cai no esquemático (a tela nunca quebra).
  const [libreFailed, setLibreFailed] = useState(false);

  const drop = { canDropWorkOrder, onDropWorkOrder, onSelectVehicle };

  if (!hasAwsMapKey()) {
    return (
      <OperationsMapSchematicCanvas
        {...drop}
        vehiclePositions={vehiclePositions}
        workOrderPins={workOrderPins}
        locations={locations}
        selectedId={selectedId}
        onSelect={onSelect}
        showDispatches={showDispatches}
        maintenanceVehicleIds={maintenanceVehicleIds}
        insuredVehicleIds={insuredVehicleIds}
      />
    );
  }

  if (!libreFailed) {
    return (
      <OperationsMapLibreCanvas
        {...drop}
        vehiclePositions={vehiclePositions}
        locations={locations}
        selectedId={selectedId}
        onSelect={onSelect}
        onHoverTechnician={onHoverTechnician}
        onInitError={() => setLibreFailed(true)}
        workOrderPins={workOrderPins}
        selectedWorkOrderId={selectedWorkOrderId}
        onSelectWorkOrder={onSelectWorkOrder}
        pulsingWorkOrderIds={pulsingWorkOrderIds}
        resizeSignal={resizeSignal}
        mapPadding={mapPadding}
        routes={routes}
        initialView={initialView}
        onMoveEnd={onMoveEnd}
        panTarget={panTarget}
        renderWorkOrderPopup={renderWorkOrderPopup}
        closePopupSignal={closePopupSignal}
      />
    );
  }

  return (
    <OperationsMapSchematicCanvas
      {...drop}
      vehiclePositions={vehiclePositions}
      workOrderPins={workOrderPins}
      locations={locations}
      selectedId={selectedId}
      onSelect={onSelect}
      showDispatches={showDispatches}
      maintenanceVehicleIds={maintenanceVehicleIds}
      insuredVehicleIds={insuredVehicleIds}
    />
  );
}
