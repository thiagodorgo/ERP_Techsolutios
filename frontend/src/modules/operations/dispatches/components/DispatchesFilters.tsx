import { getDispatchPriorityLabel, getDispatchStatusLabel } from "../dispatches.adapter";
import { DISPATCH_PRIORITIES, DISPATCH_STATUSES, type DispatchesFilters as DispatchesFilterState } from "../dispatches.types";
import { DISPATCH_GROUPS, type DispatchGroup } from "../dispatches-view.logic";

export function DispatchesFilters({
  filters,
  operatorOptions,
  group,
  counts,
  onGroup,
  onChange,
  onClear,
}: {
  readonly filters: DispatchesFilterState;
  readonly operatorOptions: readonly string[];
  readonly group: DispatchGroup;
  /** `null` = sem número conhecido (carregando ou erro). */
  readonly counts: Readonly<Record<DispatchGroup, number>> | null;
  readonly onGroup: (group: DispatchGroup) => void;
  readonly onChange: (filters: DispatchesFilterState) => void;
  readonly onClear: () => void;
}) {
  return (
    <section id="despachos-filtros" className="pat-filter-card" aria-label="Filtros dos despachos">
      <div className="pat-os-tabs" role="group" aria-label="Grupo de situação" style={{ flexWrap: "wrap", marginBottom: "var(--space-12)" }}>
        {DISPATCH_GROUPS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            className={group === entry.key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
            aria-pressed={group === entry.key}
            onClick={() => onGroup(entry.key)}
          >
            {`${entry.label} · ${counts ? counts[entry.key] : "—"}`}
          </button>
        ))}
      </div>
      <div className="pat-filter-grid">
        <div className="pat-filter-field">
          <label htmlFor="despachos-busca">Busca</label>
          <input id="despachos-busca" value={filters.search} onChange={(event) => onChange({ ...filters, search: event.target.value })} placeholder="Buscar por OS, código ou operador" />
        </div>
        <div className="pat-filter-field">
          <label htmlFor="despachos-situacao">Situação</label>
          <select id="despachos-situacao" value={filters.status} onChange={(event) => onChange({ ...filters, status: event.target.value as DispatchesFilterState["status"] })}>
            <option value="all">Todas</option>
            {DISPATCH_STATUSES.map((status) => (
              <option key={status} value={status}>{getDispatchStatusLabel(status)}</option>
            ))}
          </select>
        </div>
        <div className="pat-filter-field">
          <label htmlFor="despachos-prioridade">Prioridade</label>
          <select id="despachos-prioridade" value={filters.priority} onChange={(event) => onChange({ ...filters, priority: event.target.value as DispatchesFilterState["priority"] })}>
            <option value="all">Todas</option>
            {DISPATCH_PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>{getDispatchPriorityLabel(priority)}</option>
            ))}
          </select>
        </div>
        <div className="pat-filter-field">
          <label htmlFor="despachos-operador">Operador</label>
          <input id="despachos-operador" list="despachos-operadores" value={filters.operatorUserId} onChange={(event) => onChange({ ...filters, operatorUserId: event.target.value })} placeholder="Escolha ou digite" />
          <datalist id="despachos-operadores">
            {operatorOptions.map((operatorId) => (
              <option key={operatorId} value={operatorId} />
            ))}
          </datalist>
        </div>
        <button type="button" className="pat-btn" onClick={onClear}>Limpar</button>
      </div>
    </section>
  );
}
