import { MapPinOff, Siren, X } from "lucide-react";
import { useState, type DragEvent, type ReactNode } from "react";

import { countMapCalls, filterMapCalls, toggleMapCallFilter, type MapCall, type MapCallFilter } from "../map-calls.logic";
import { beginWorkOrderDrag } from "../map/dnd";
import { getWorkOrderPriorityKey } from "../map/mapMarkers";
import { formatIncomingCallSlaProxy, formatLastSeen, incomingCallSlaTone, SLA_DUE_SOON_THRESHOLD_MS, sortIncomingCalls } from "../operations-map.adapter";
import { getWorkOrderPriorityLabel } from "../../../work-orders/work-orders.adapter";
import type { OperationsIncomingCall } from "../operations-map.types";

/** Filtros de uma caixa: contagem real, um clique filtra e a etiqueta tira com um clique. */
export function BoxFilters<Key extends string>({ options, value, onChange, children }: {
  readonly options: readonly { readonly key: Key; readonly label: string; readonly count: number }[];
  /** A primeira opção é "Todos". */
  readonly value: Key;
  readonly onChange: (key: Key) => void;
  readonly children?: ReactNode;
}) {
  const all = options[0]!.key;
  const active = value === all ? undefined : options.find((option) => option.key === value);
  return (
    <>
      <div className="opmap-filters">
        {options.map((option) => (
          <button
            key={option.key}
            type="button"
            className={`opmap-fchip${value === option.key ? " on" : ""}`}
            aria-pressed={value === option.key}
            onClick={() => onChange(value === option.key ? all : option.key)}
          >
            {option.label} {option.count}
          </button>
        ))}
        {children}
      </div>
      {active ? (
        <div className="opmap-filter-active">
          <span className="pat-filtro-chip">
            <span>{`Filtro: ${active.label}`}</span>
            <button type="button" aria-label="Limpar filtro" onClick={() => onChange(all)}><X size={12} aria-hidden="true" /></button>
          </span>
        </div>
      ) : null}
    </>
  );
}

/** Prioridade, depois prazo e abertura. Pedido sem prioridade informada fica entre os médios. */
export function sortMapCalls(calls: readonly MapCall[]): MapCall[] {
  const byId = new Map(calls.map((call) => [call.id, call]));
  const sortable = calls.map((call) => ({ ...call, priority: call.priority === "unknown" ? "medium" : call.priority }));
  return sortIncomingCalls(sortable as unknown as OperationsIncomingCall[]).map((call) => byId.get(call.id)!);
}

function remaining(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
}

const FILTERS = [
  ["all", "Todos"],
  ["urgent", "Urgentes"],
  ["authority", "Autoridades"],
  ["withoutLocation", "Sem mapa"],
] as const;

export function OperationsIncomingCallsList({
  calls,
  selectedId,
  onSelect,
  now,
  newIds,
  draggableEnabled = false,
}: {
  readonly calls: readonly MapCall[];
  readonly selectedId?: string;
  readonly onSelect: (call: MapCall, options?: { readonly pan?: boolean }) => void;
  readonly now?: Date;
  readonly newIds?: ReadonlySet<string>;
  readonly draggableEnabled?: boolean;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<MapCallFilter>("all");
  const reference = now ?? new Date();
  const counts = countMapCalls(calls);
  const visible = sortMapCalls(filterMapCalls(calls, filter));

  const handleDragStart = (event: DragEvent<HTMLElement>, call: MapCall) => {
    // Payload mínimo (LGPD): só o id ("text/os"). Seleciona sem mover o mapa.
    beginWorkOrderDrag(event.dataTransfer, call.id);
    setDraggingId(call.id);
    if (call.id !== selectedId) onSelect(call, { pan: false });
  };

  return (
    <>
      <BoxFilters
        options={FILTERS.map(([key, label]) => ({ key, label, count: counts[key] }))}
        value={filter}
        onChange={(key) => setFilter((current) => (key === "all" ? "all" : toggleMapCallFilter(current, key)))}
      />
      {visible.length === 0 ? <div className="opmap-empty">Nenhum chamado</div> : (
        <ul className="opmap-os-list opmap-rows" aria-label="Chamados recebidos">
          {visible.map((call) => {
            const asCall = call as unknown as OperationsIncomingCall;
            const sla = formatIncomingCallSlaProxy(asCall, reference);
            const due = call.slaDueAt ? Date.parse(call.slaDueAt) - reference.getTime() : Number.NaN;
            const text = sla.kind === "due_future" ? remaining(due)
              : sla.kind === "due_past" ? "vencido"
              : sla.kind === "scheduled" ? sla.label
              : sla.kind === "opened" ? formatLastSeen(call.createdAt ?? undefined, reference)
              : "";
            const late = sla.kind === "due_past" || (sla.kind === "due_future" && due <= SLA_DUE_SOON_THRESHOLD_MS);
            const selected = call.id === selectedId;
            const isNew = newIds?.has(call.id) ?? false;
            const priority = call.priority === "unknown" ? "medium" : call.priority;
            const priorityKey = getWorkOrderPriorityKey(priority);
            const priorityLabel = call.priority === "unknown" ? null : getWorkOrderPriorityLabel(priority);
            const name = call.customerName ?? call.title;
            const draggable = draggableEnabled && call.canDispatch;
            return (
              <li key={call.id}>
                <div
                  className={`opmap-os opmap-row p-${priorityKey}${selected ? " sel" : ""}${isNew ? " is-new" : ""}${draggingId === call.id ? " dragging" : ""}`}
                  data-os={call.id}
                  data-new={isNew ? "true" : undefined}
                  draggable={draggable || undefined}
                  onDragStart={draggable ? (event) => handleDragStart(event, call) : undefined}
                  onDragEnd={draggable ? () => setDraggingId(null) : undefined}
                >
                  <button
                    type="button"
                    className="opmap-os__hit opmap-row__hit"
                    aria-current={selected ? "true" : undefined}
                    title={[call.code, name, priorityLabel].filter(Boolean).join(" · ")}
                    aria-label={`${isNew ? "Novo chamado" : "Chamado"} ${call.code}, ${name}${priorityLabel ? `, prioridade ${priorityLabel}` : ""}, ${sla.label}${call.hasLocation ? "" : ", sem posição no mapa"}`}
                    onClick={() => onSelect(call)}
                  >
                    <span className="opmap-row__bar" aria-hidden="true" />
                    <span className="opmap-row__code">{call.code.slice(-4)}</span>
                    {call.removal ? <span className="opmap-row__mark" data-tone="info" title="Autoridade"><Siren size={15} aria-hidden="true" /></span> : null}
                    <span className="opmap-row__name">{name}</span>
                    {isNew ? <span className="opmap-os__new" data-testid="operations-call-new">Novo</span> : null}
                    {call.hasLocation ? null : <span className="opmap-row__mark" data-tone="warning" title="Sem posição no mapa"><MapPinOff size={15} aria-hidden="true" /></span>}
                    {call.dispatch?.status === "draft" ? <span className="pat-pill opmap-dsp-pill" data-tone="warning">Rascunho</span> : (
                      <span className={`opmap-row__time${late ? " late" : ""}`} data-kind={sla.kind} data-tone={incomingCallSlaTone(asCall, reference)}>{text}</span>
                    )}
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
