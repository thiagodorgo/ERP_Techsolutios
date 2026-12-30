import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Select, Skeleton } from "../../../../components/ui";
import { adaptFieldOperators } from "../../../dispatch/field-operators.adapter";
import { formatDateTime } from "../../../patios/processes/processes.adapter";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";
import type { RemovalItem, RequestsApiContext } from "../../../patios/requests/requests.types";
import { operatorUserIdOf } from "../../map/allocation";
import { isRingAvailable } from "../../map/map/mapMarkers";
import { getLatestTechnicianLocations } from "../../map/operations-map.service";
import { describeDispatchWriteError } from "../dispatches-view.logic";
import type { AcceptedRemovalsState } from "../useAcceptedRemovals";

// Chamados das autoridades aceitos e sem guincho, em Despachos. Molde: `dispatch/components/IncomingRemovals.tsx` (linha de
// uma linha que abre um detalhe por vez). O aceite continua no Console; aqui só se designa o guincho.

type Technician = { readonly userId: string; readonly label: string };
type Technicians = { readonly status: "loading" | "ready" | "error"; readonly items: readonly Technician[] };

const ellipsis = { display: "block", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" } as const;
const cell = (value: string | null, fallback = "—") => <span style={ellipsis} title={value ?? undefined}>{value || fallback}</span>;
const joined = (parts: ReadonlyArray<string | null>) => parts.filter(Boolean).join(" · ") || null;

const COLUMNS: readonly DenseColumn<RemovalItem>[] = [
  { key: "date", header: "Aceito em", width: "17%", tabular: true, render: (item) => cell(item.receivedAt ? formatDateTime(item.receivedAt) : null) },
  { key: "plate", header: "Placa", width: "13%", render: (item) => <strong className="pat-mono">{item.plate || "Sem placa"}</strong> },
  { key: "vehicle", header: "Veículo", width: "18%", render: (item) => cell(joined([item.vehicleModel, item.vehicleColor])) },
  { key: "authority", header: "Órgão", width: "20%", render: (item) => cell(joined([item.authorityName, item.authorityUnitName])) },
  { key: "yard", header: "Pátio", width: "14%", render: (item) => cell(item.yardName, "Sem pátio") },
  { key: "place", header: "Local", width: "18%", render: (item) => cell(joined([item.address, item.city])) },
];

export type RemovalCallsPanelProps = AcceptedRemovalsState & {
  readonly context: RequestsApiContext;
  readonly canAssign: boolean;
  readonly canSeeTechnicians: boolean;
  readonly canOpenWorkOrder: boolean;
  readonly onRetry: () => void;
  readonly offset: number;
  readonly pageSize: number;
  readonly changePage: (offset: number) => void;
  /** Cria o despacho pela rota real; rejeita quando o servidor recusa. */
  readonly onAssign: (workOrderId: string, operatorUserId: string) => Promise<void>;
};

export function RemovalCallsPanel(props: RemovalCallsPanelProps) {
  const { items, total, status, stale, lastUpdatedAt, onRetry, offset, pageSize, changePage } = props;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Tela estreita: veículo e local saem da linha (o detalhe traz tudo) em vez de cortar a data e a placa.
  const narrow = useNarrowScreen();
  const columns = narrow ? COLUMNS.filter((column) => column.key !== "vehicle" && column.key !== "place").map((column) => ({ ...column, width: "25%" })) : COLUMNS;

  function goToPage(nextOffset: number) {
    setExpanded(null);
    changePage(nextOffset);
  }

  return (
    <section aria-label="Chamados sem guincho" data-block="removals-without-truck" style={{ marginBottom: "var(--space-16)" }}>
      <Card
        title="Chamados sem guincho"
        action={<span style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 }}>{status === "ready" ? `${total} ${total === 1 ? "chamado" : "chamados"}` : "—"}</span>}
      >
        {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={onRetry} /> : null}
        {notice ? <p role="status" style={{ margin: "0 0 8px", color: "var(--ps-ok)", fontWeight: 700, fontSize: "var(--text-sm)" }}>{notice}</p> : null}
        {status === "loading" ? <Skeleton lines={2} /> : null}
        {status === "forbidden" ? (
          <StatePanel tone="forbidden" embedded title="Sem permissão para ver os chamados" detail="O seu perfil não tem permissão para ver os chamados das autoridades. Peça acesso ao administrador da organização." />
        ) : null}
        {status === "error" ? (
          <StatePanel tone="error" embedded title="Não foi possível carregar os chamados" detail="Tente novamente em instantes." actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />} />
        ) : null}
        {status === "ready" && items.length === 0 ? (
          <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>Todos os chamados aceitos já têm guincho.</p>
        ) : null}
        {status === "ready" && items.length > 0 ? (
          <DenseTable
            rows={items}
            keyForRow={(item) => item.id}
            columns={columns}
            sort={null}
            onSort={() => undefined}
            onRowClick={(item) => {
              setNotice(null);
              setExpanded((open) => (open === item.id ? null : item.id));
            }}
            expandedKey={expanded}
            renderDetail={(item) => (
              <CallDetail
                key={item.id}
                item={item}
                {...props}
                onAssigned={(name) => {
                  setExpanded(null);
                  setNotice(`Guincho designado: ${name}. O órgão já acompanha pelo portal.`);
                }}
              />
            )}
          />
        ) : null}
        {status === "ready" && total > pageSize ? (
          <nav className="dense-pagination" aria-label="Paginação dos chamados">
            <div className="dense-pagination__nav">
              <span className="dense-pagination__range" aria-live="polite">{offset + 1}–{offset + items.length} de {total}</span>
              <Button type="button" size="sm" variant="secondary" disabled={offset === 0} onClick={() => goToPage(offset - pageSize)}>Anterior</Button>
              <Button type="button" size="sm" variant="secondary" disabled={offset + pageSize >= total} onClick={() => goToPage(offset + pageSize)}>Próxima</Button>
            </div>
          </nav>
        ) : null}
      </Card>
    </section>
  );
}

function CallDetail({ item, context, canAssign, canSeeTechnicians, canOpenWorkOrder, onAssign, onAssigned }: RemovalCallsPanelProps & { readonly item: RemovalItem; readonly onAssigned: (name: string) => void }) {
  const [technicians, setTechnicians] = useState<Technicians>({ status: "loading", items: [] });
  const [attempt, setAttempt] = useState(0);
  const [chosen, setChosen] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choosing = canAssign && canSeeTechnicians && item.workOrderId !== null;

  useEffect(() => {
    if (!choosing) return undefined;
    let alive = true;
    setTechnicians({ status: "loading", items: [] });
    void getLatestTechnicianLocations(context).then(
      (map) => {
        if (alive) setTechnicians(map.source === "fallback" ? { status: "error", items: [] } : { status: "ready", items: technicianOptions(map.locations) });
      },
      () => {
        if (alive) setTechnicians({ status: "error", items: [] });
      },
    );
    return () => {
      alive = false;
    };
  }, [context, choosing, attempt]);

  async function assign() {
    const technician = technicians.items.find((entry) => entry.userId === chosen);
    if (saving || !item.workOrderId || !technician) return;
    setSaving(true);
    setError(null);
    try {
      await onAssign(item.workOrderId, technician.userId);
      onAssigned(technician.label);
    } catch (reason) {
      setError(describeDispatchWriteError(reason));
      setSaving(false);
    }
  }

  const facts: ReadonlyArray<readonly [string, string | null]> = [
    ["Pedido em", formatDateTime(item.requestedAt)],
    ["Placa", item.plate],
    ["Veículo", joined([item.vehicleModel, item.vehicleColor])],
    ["Órgão", joined([item.authorityName, item.authorityUnitName])],
    ["Pátio", item.yardName],
    ["Local", joined([item.address, item.city, item.state])],
  ];
  return (
    <div data-detalhe-chamado={item.id} style={{ display: "grid", gap: 14 }}>
      <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px 18px", margin: 0 }}>
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--text-secondary)" }}>{label}</dt>
            <dd style={{ margin: "2px 0 0", fontSize: "var(--text-sm)" }}>{value ?? "Não informado"}</dd>
          </div>
        ))}
      </dl>
      {error ? <div role="alert" className="pat-banner pat-banner--error" style={{ marginBottom: 0 }}>{error}</div> : null}
      {canAssign && !choosing ? (
        <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>
          {item.workOrderId ? "O seu perfil não vê a equipe em campo. Use “Novo despacho” para informar o operador." : "Este chamado ainda não tem ordem de serviço."}
        </p>
      ) : null}
      {choosing && technicians.status === "error" ? (
        <StatePanel tone="error" embedded title="Não foi possível carregar os técnicos" detail="Tente novamente em instantes." actions={<StatePanelAction label="Tentar novamente" onClick={() => setAttempt((value) => value + 1)} />} />
      ) : null}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 12 }}>
        {choosing && technicians.status !== "error" ? (
          <>
            <div style={{ flex: "1 1 280px", maxWidth: 420 }}>
              <Select label="Técnico" value={chosen} disabled={saving || technicians.status === "loading"} onChange={(event) => setChosen(event.target.value)}>
                <option value="">{technicians.status === "loading" ? "Carregando os técnicos…" : technicians.items.length === 0 ? "Nenhum técnico em campo" : "Escolha o técnico"}</option>
                {technicians.items.map((entry) => <option key={entry.userId} value={entry.userId}>{entry.label}</option>)}
              </Select>
            </div>
            <Button type="button" disabled={saving || !chosen} onClick={() => void assign()}>{saving ? "Designando…" : "Designar guincho"}</Button>
          </>
        ) : null}
        {canOpenWorkOrder && item.workOrderId ? <Link className="pat-link" to={`/work-orders/${encodeURIComponent(item.workOrderId)}`}>Abrir a ordem de serviço</Link> : null}
      </div>
    </div>
  );
}

/** Os técnicos com posição recebida, disponíveis primeiro; um por pessoa. */
function technicianOptions(locations: Awaited<ReturnType<typeof getLatestTechnicianLocations>>["locations"]): readonly Technician[] {
  const now = new Date();
  const rows = new Map(adaptFieldOperators(locations, now).map((row) => [row.id, row]));
  const seen = new Set<string>();
  return locations
    .map((location) => ({ location, available: isRingAvailable(location, now.getTime()) }))
    .sort((a, b) => Number(b.available) - Number(a.available) || a.location.displayName.localeCompare(b.location.displayName, "pt-BR"))
    .flatMap(({ location }) => {
      const userId = operatorUserIdOf(location);
      if (seen.has(userId)) return [];
      seen.add(userId);
      const status = rows.get(location.id)?.statusLabel;
      return [{ userId, label: status ? `${location.displayName} · ${status}` : location.displayName }];
    });
}
