import { AlertTriangle, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { StatePanel } from "../../../../components/patterns";
import { Button, Card, Skeleton } from "../../../../components/ui";
import { formatDateTime } from "../processes.adapter";
import type { ProcessesApiContext, YardTransferView } from "../processes.types";
import { useYardTransferReach, useYardTransfers } from "../useYardTransfers";
import { YardTransferCard } from "./YardTransferCard";
import { YardTransferArrivalModal } from "./YardTransferModals";

const vehicleText = (transfer: YardTransferView) => [transfer.vehicleBrand, transfer.vehicleModel].filter(Boolean).join(" ") || "Não informado";
const COLUMNS: readonly (DenseColumn<YardTransferView> & { readonly value: (transfer: YardTransferView) => string })[] = (
  [
    ["plate", "Placa", "12%", (transfer) => transfer.vehiclePlate ?? "Sem placa"],
    ["vehicle", "Veículo", "17%", vehicleText],
    ["from", "De", "17%", (transfer) => transfer.fromYardName],
    ["to", "Para", "17%", (transfer) => transfer.toYardName],
    ["spot", "Vaga", "8%", (transfer) => transfer.toSpotCode],
    ["since", "Desde", undefined, (transfer) => formatDateTime(transfer.startedAt)],
  ] as const satisfies readonly (readonly [string, string, string | undefined, (transfer: YardTransferView) => string])[]
).map(([key, header, width, value]) => ({ key, header, width, value, render: value }));

/**
 * A lista de chegadas, na tela Processos. É por ela que quem trabalha só no pátio de destino confirma a chegada: até lá a
 * ficha do veículo ainda é do pátio de saída e não abre para essa pessoa.
 */
export function YardTransfersPanel({ context, onChanged }: { readonly context: ProcessesApiContext; readonly onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  // A releitura pode remover a linha enquanto a observação está sendo digitada.
  const [arrival, setArrival] = useState<{ context: ProcessesApiContext; transfer: YardTransferView } | null>(null);
  const { items, problem, stale, reload } = useYardTransfers(context);
  const reach = useYardTransferReach(context, open && Boolean(items?.length));
  const count = items?.length;
  const refresh = () => {
    void reload();
    onChanged();
  };

  return (
    <div data-painel="trocas-de-patio" style={{ marginBottom: "var(--space-12)" }}>
      <Card
        title="Veículos a caminho de outro pátio"
        action={
          <button type="button" className="pat-btn" aria-expanded={open} onClick={() => setOpen((value) => !value)} data-acao="ver-chegadas">
            {count === undefined ? "" : `${count} · `}{open ? "Fechar" : "Ver chegadas"}
          </button>
        }
      >
        {!open ? null : problem === "forbidden" ? (
          <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="O seu perfil não permite ver as trocas de pátio." />
        ) : (
          <>
            {problem ? (
              <div role="alert" className="pat-banner pat-banner--warning">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{stale ? "Não foi possível atualizar a lista. O que aparece pode estar desatualizado." : "Não foi possível carregar as trocas de pátio."}</span>
                <Button type="button" size="sm" variant="secondary" onClick={() => void reload()} data-acao="reler-chegadas">
                  <RefreshCw size={14} aria-hidden /> Tentar novamente
                </Button>
              </div>
            ) : null}
            {items === null ? (
              problem ? null : <Skeleton lines={3} />
            ) : items.length === 0 ? (
              <StatePanel embedded tone="empty" title="Nenhum veículo a caminho" detail="Quando um veículo sair para outro pátio da empresa, ele aparece aqui até a chegada ser confirmada." />
            ) : (
              <DenseTable
                columns={COLUMNS}
                rows={items}
                keyForRow={(transfer) => transfer.id}
                sort={null}
                onSort={() => undefined}
                expandedKey={expandedKey}
                onRowClick={(transfer) => setExpandedKey((current) => (current === transfer.id ? null : transfer.id))}
                cellTitle={(transfer, key) => COLUMNS.find((column) => column.key === key)?.value(transfer)}
                renderDetail={(transfer) => (
                  <YardTransferCard
                    key={transfer.id}
                    transfer={transfer}
                    reach={reach}
                    context={context}
                    extra={reach.reachesOrigin(transfer) ? <Link to={`/patios/processos/${encodeURIComponent(transfer.processId)}`} className="pat-btn">Abrir ficha do processo</Link> : null}
                    onArrival={(selected) => setArrival({ context, transfer: selected })}
                    onChanged={refresh}
                  />
                )}
              />
            )}
          </>
        )}
      </Card>
      {arrival?.context === context && problem !== "forbidden" ? (
        <YardTransferArrivalModal
          key={arrival.transfer.id}
          transfer={arrival.transfer}
          context={context}
          onClose={() => {
            setArrival(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}
