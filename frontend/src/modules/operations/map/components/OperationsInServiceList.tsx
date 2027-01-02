import { useState } from "react";

import { getDispatchStatusLabel, getDispatchStatusTone } from "../../dispatches/dispatches.adapter";
import { getWorkOrderStatusLabel } from "../../../work-orders/work-orders.adapter";
import { countMapCalls, filterMapCalls, toggleMapCallFilter, type MapCall, type MapCallFilter } from "../map-calls.logic";
import { getWorkOrderPriorityKey } from "../map/mapMarkers";
import { BoxFilters, sortMapCalls } from "./OperationsIncomingCallsList";

const FILTERS = [
  ["all", "Todos"],
  ["waiting", "Aguardando"],
  ["onRoute", "Em trânsito"],
  ["onSite", "No local"],
] as const;

/** Chamados em atendimento: código, técnico e situação. A lista nunca trafega coordenada (LGPD). */
export function OperationsInServiceList({
  calls,
  selectedId,
  onSelect,
}: {
  readonly calls: readonly MapCall[];
  readonly selectedId?: string;
  readonly onSelect: (call: MapCall) => void;
}) {
  const [filter, setFilter] = useState<MapCallFilter>("all");
  const counts = countMapCalls(calls);
  const visible = sortMapCalls(filterMapCalls(calls, filter));

  return (
    <>
      <BoxFilters
        options={FILTERS.map(([key, label]) => ({ key, label, count: counts[key] }))}
        value={filter}
        onChange={(key) => setFilter((current) => (key === "all" ? "all" : toggleMapCallFilter(current, key)))}
      />
      {visible.length === 0 ? <div className="opmap-empty">Nenhum atendimento</div> : (
        <ul className="opmap-os-list opmap-rows" aria-label="Chamados em atendimento">
          {visible.map((call) => {
            const priority = call.priority === "unknown" ? "medium" : call.priority;
            const situation = call.dispatch ? getDispatchStatusLabel(call.dispatch.status) : call.status ? getWorkOrderStatusLabel(call.status) : "";
            return (
              <li key={call.id}>
                <div className={`opmap-os opmap-row p-${getWorkOrderPriorityKey(priority)}${call.id === selectedId ? " sel" : ""}`} data-osatd={call.id}>
                  <button
                    type="button"
                    className="opmap-row__hit"
                    aria-current={call.id === selectedId ? "true" : undefined}
                    title={[call.code, call.customerName, call.technicianName].filter(Boolean).join(" · ")}
                    aria-label={`Chamado ${call.code} em atendimento por ${call.technicianName}, ${situation}`}
                    onClick={() => onSelect(call)}
                  >
                    <span className="opmap-row__bar" aria-hidden="true" />
                    <span className="opmap-row__code">{call.code.slice(-4)}</span>
                    <span className="opmap-row__name">{call.technicianName}</span>
                    {situation ? <span className="pat-pill opmap-dsp-pill" data-tone={call.dispatch ? getDispatchStatusTone(call.dispatch.status) : "info"}>{situation}</span> : null}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
