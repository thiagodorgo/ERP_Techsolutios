import type { DispatchesApiContext } from "../dispatches.types";
import { DispatchLookup, type DispatchOption } from "./DispatchLookup";
import { getDispatchPriorityLabel, getDispatchStatusLabel } from "../dispatches.adapter";
import { DISPATCH_PRIORITIES, DISPATCH_STATUSES, type DispatchesFilters as DispatchesFilterState } from "../dispatches.types";
import { DISPATCH_GROUPS, type DispatchGroup } from "../dispatches-view.logic";

export function DispatchesListFilters({
  status, group, counts, canReadPriority, onGroup, onStatus,
}: {
  readonly status: DispatchesFilterState["status"];
  readonly group: DispatchGroup;
  readonly counts?: Readonly<Record<DispatchGroup, number>>;
  readonly canReadPriority: boolean;
  readonly onGroup: (group: DispatchGroup) => void;
  readonly onStatus: (status: DispatchesFilterState["status"]) => void;
}) {
  return (
    <div className="pat-filter-card pat-os-toolbar dispatch-list-toolbar">
      <div className="pat-os-tabs" role="group" aria-label="Grupo de situação">
        {DISPATCH_GROUPS.filter((entry) => entry.key !== "urgent" || canReadPriority).map((entry) => (
          <button
            key={entry.key}
            type="button"
            className={group === entry.key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
            aria-pressed={group === entry.key}
            onClick={() => onGroup(entry.key)}
          >
            {entry.label} · {counts?.[entry.key] ?? "—"}
          </button>
        ))}
      </div>
      <div className="pat-filter-field">
        <label htmlFor="despachos-situacao">Situação</label>
        <select id="despachos-situacao" value={status} onChange={(event) => onStatus(event.target.value as DispatchesFilterState["status"])}>
          <option value="all">Todas</option>
          {DISPATCH_STATUSES.map((entry) => <option key={entry} value={entry}>{getDispatchStatusLabel(entry)}</option>)}
        </select>
      </div>
    </div>
  );
}

export function DispatchesFilters({
  filters, context, canReadUsers, selectedOperator, onOperator, canReadPriority, onChange, onClear,
}: {
  readonly filters: DispatchesFilterState;
  readonly context: DispatchesApiContext;
  readonly canReadUsers: boolean;
  readonly selectedOperator: DispatchOption | null;
  readonly onOperator: (option: DispatchOption | null) => void;
  readonly canReadPriority: boolean;
  readonly onChange: (filters: DispatchesFilterState) => void;
  readonly onClear: () => void;
}) {
  return (
    <section id="despachos-filtros" className="pat-filter-card" aria-label="Filtros dos despachos">
      <div className="pat-filter-grid">
        {canReadPriority ? (
          <div className="pat-filter-field">
            <label htmlFor="despachos-prioridade">Prioridade</label>
            <select id="despachos-prioridade" value={filters.priority} onChange={(event) => onChange({ ...filters, priority: event.target.value as DispatchesFilterState["priority"] })}>
              <option value="all">Todas</option>
              {DISPATCH_PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>{getDispatchPriorityLabel(priority)}</option>
              ))}
            </select>
          </div>
        ) : null}
        {canReadUsers ? (
          <DispatchLookup kind="operator" context={context} allowed label="Operador" selected={selectedOperator} onSelect={onOperator} />
        ) : null}
        <div className="pat-ab-detail-actions">
          <button type="button" className="pat-btn" onClick={onClear}>Limpar</button>
        </div>
      </div>
    </section>
  );
}
