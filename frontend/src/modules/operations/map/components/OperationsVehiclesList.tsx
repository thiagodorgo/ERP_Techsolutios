import { Truck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { StaleDataBanner } from "../../../../components/patterns";
import { Button, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { OperationsMapApiContext } from "../operations-map.types";
import {
  fixVehicle,
  getVehicleResponsibility,
  listAllocationVehicles,
  releaseVehicle,
  type AllocationVehicle,
  type VehiclePositionLayer,
  type VehicleResponsibilityPeriod,
} from "../vehicle-assignments.service";
import { BoxFilters } from "./OperationsIncomingCallsList";
import type { FichaCall } from "./OperationsTechnicianWindow";
import { OperationsVehicleWindow } from "./OperationsVehicleWindow";

export type AllocationVehiclesState = {
  readonly items: readonly AllocationVehicle[];
  readonly status: "loading" | "ready" | "error" | "forbidden";
  readonly reload: () => void;
};

/** As mesmas chaves que a rota de viaturas aceita. */
export function canListAllocationVehicles(context: OperationsMapApiContext): boolean {
  return ["work_orders:create", "work_orders:assign", "field_dispatch:create"].some((key) => context.permissions?.includes(key));
}

/** Viaturas da organização. Troca de contexto nunca reaproveita a lista anterior; falha mantém a última boa. */
export function useAllocationVehicles(context: OperationsMapApiContext): AllocationVehiclesState {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ context: OperationsMapApiContext; items: readonly AllocationVehicle[]; status: "ready" | "error" | "forbidden" }>();
  const allowed = canListAllocationVehicles(context);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    void listAllocationVehicles(context, controller.signal)
      .then((items) => { if (!controller.signal.aborted) setLoaded({ context, items, status: "ready" }); })
      .catch((error) => {
        if (controller.signal.aborted) return;
        const forbidden = error instanceof ApiError && error.status === 403;
        setLoaded((previous) => ({ context, items: !forbidden && previous?.context === context ? previous.items : [], status: forbidden ? "forbidden" : "error" }));
      });
    return () => controller.abort();
  }, [context, attempt, allowed]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  const current = loaded?.context === context ? loaded : undefined;
  return { items: current?.items ?? [], status: current?.status ?? "loading", reload };
}

export function vehicleHolderName(vehicle: AllocationVehicle): string {
  if (!vehicle.holder) return "Livre";
  return "name" in vehicle.holder ? vehicle.holder.name : "Fora do alcance";
}

const FILTERS = [
  { key: "all", label: "Todos", test: () => true },
  { key: "with", label: "Com técnico", test: (vehicle: AllocationVehicle) => Boolean(vehicle.holder) },
  { key: "free", label: "Livres", test: (vehicle: AllocationVehicle) => !vehicle.holder },
] as const;

export function OperationsVehiclesList({ state, positionsError, onOpen }: {
  readonly state: AllocationVehiclesState;
  readonly positionsError?: string;
  readonly onOpen: (vehicleId: string) => void;
}) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const { items, status } = state;
  if (status === "forbidden") return <p className="opmap-empty" role="alert">Acesso aos veículos não permitido.</p>;
  if (status === "loading" && !items.length) return <div aria-label="Carregando veículos" role="status"><Skeleton lines={3} /></div>;
  if (status === "error" && !items.length) {
    return (
      <div className="opmap-empty" role="alert">
        <p>Não foi possível carregar os veículos.</p>
        <Button type="button" size="sm" variant="secondary" onClick={state.reload}>Tentar novamente</Button>
      </div>
    );
  }
  const visible = items.filter(FILTERS.find((item) => item.key === filter)!.test);
  return (
    <>
      <BoxFilters options={FILTERS.map(({ key, label, test }) => ({ key, label, count: items.filter(test).length }))} value={filter} onChange={setFilter} />
      {status === "error" ? <div className="opmap-box__stale"><StaleDataBanner lastUpdatedAt={null} onRetry={state.reload} /></div> : null}
      {positionsError ? <p className="opmap-box__warn" role="alert">{positionsError}</p> : null}
      {visible.length === 0 ? <div className="opmap-empty">Nenhum veículo</div> : (
        <ul className="opmap-rows" aria-label="Veículos">
          {visible.map((vehicle) => (
            <li key={vehicle.id}>
              <div className="opmap-row">
                <button type="button" className="opmap-row__hit" title={`${vehicle.plate} · ${vehicle.model}`} onClick={() => onOpen(vehicle.id)}>
                  <span className="opmap-row__mark" aria-hidden="true"><Truck size={16} /></span>
                  <span className="opmap-row__code">{vehicle.plate}</span>
                  <span className="opmap-row__name">{vehicle.model}</span>
                  <span className={`opmap-row__time${vehicle.holder ? "" : " free"}`}>{vehicle.holder ? vehicleHolderName(vehicle).split(" ")[0] : "Livre"}</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Liga a ficha da viatura aos dados: histórico, fixar, trocar e soltar o técnico do carro. */
export function OperationsVehicleFicha({ context, vehicle, positions, technicians, calls, onChanged, onOpenCall, onClose, onPan }: {
  readonly context: OperationsMapApiContext;
  readonly vehicle: AllocationVehicle;
  readonly positions: VehiclePositionLayer;
  readonly technicians: readonly { readonly userId: string; readonly name: string }[];
  readonly calls: readonly FichaCall[];
  readonly onChanged: () => void;
  readonly onOpenCall: (workOrderId: string) => void;
  readonly onClose: () => void;
  readonly onPan: (latitude: number, longitude: number) => void;
}) {
  const canEdit = context.permissions?.includes("field_dispatch:create") === true;
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<{ items?: readonly VehicleResponsibilityPeriod[]; error?: boolean }>({});
  useEffect(() => {
    if (!canEdit) return;
    const controller = new AbortController();
    setHistory({});
    void getVehicleResponsibility(context, vehicle.id, controller.signal)
      .then((items) => { if (!controller.signal.aborted) setHistory({ items }); })
      .catch(() => { if (!controller.signal.aborted) setHistory({ error: true }); });
    return () => controller.abort();
  }, [context, vehicle.id, attempt, canEdit]);
  const point = positions.enabled ? positions.items.find((item) => item.vehicleId === vehicle.id) : undefined;
  return (
    <OperationsVehicleWindow
      vehicle={vehicle}
      positionAgeMinutes={positions.enabled ? (point ? Math.max(0, (Date.now() - Date.parse(point.recordedAt)) / 60_000) : null) : undefined}
      calls={calls}
      technicians={technicians}
      canEdit={canEdit}
      history={history.items}
      historyError={history.error}
      onRetryHistory={() => setAttempt((value) => value + 1)}
      onSave={async (operatorUserId, replace) => { await fixVehicle(context, vehicle.id, operatorUserId, replace); onChanged(); }}
      onRelease={async () => { await releaseVehicle(context, vehicle.id); onChanged(); }}
      onLocate={point ? () => { onClose(); onPan(point.latitude, point.longitude); } : undefined}
      onOpenCall={onOpenCall}
      onClose={onClose}
    />
  );
}
