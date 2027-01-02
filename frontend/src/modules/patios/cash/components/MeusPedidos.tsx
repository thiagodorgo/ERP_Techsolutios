import { useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp } from "../../../../components/patterns";
import { formatMoney } from "../../charges/charges.adapter";
import { CASH_OUT_LABELS, cashDay, cashTime, isOtherDay } from "../../release/cash/yard-cash-session.adapter";
import type { MyCashOut } from "../cash-page.types";

// Os pedidos de saída de quem está no caixa que não viraram lançamento. Tela-modelo: `PendenciasAutorizacao`, sem ação:
// quem decide é o gestor, e nada daqui entra nos totais.

const STATUS: Readonly<Record<MyCashOut["status"], string>> = { pending: "Esperando o gestor", rejected: "Recusado" };

export function MeusPedidos({ items, yardNames, showYard, now }: {
  readonly items: readonly MyCashOut[];
  readonly yardNames: ReadonlyMap<string, string>;
  readonly showYard: boolean;
  readonly now: Date;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  if (items.length === 0) return null;
  const when = (iso: string) => (isOtherDay(iso, now) ? `${cashDay(iso)} ${cashTime(iso)}` : cashTime(iso));
  const columns: readonly (DenseColumn<MyCashOut> | null)[] = [
    { key: "at", header: "Hora", width: 96, tabular: true, render: (row) => when(row.requestedAt) },
    { key: "kind", header: "Tipo", width: 90, render: (row) => CASH_OUT_LABELS[row.kind] },
    { key: "destination", header: "Destino", render: (row) => row.destination },
    showYard ? { key: "yard", header: "Pátio", width: 140, render: (row) => yardNames.get(row.yardId) ?? "—" } : null,
    { key: "status", header: "Situação", width: 160, render: (row) => STATUS[row.status] },
    { key: "amount", header: "Valor", width: 124, align: "right", tabular: true, render: (row) => <b>{formatMoney(row.amount)}</b> },
  ];
  return (
    <section className="ui-card cx-movimento" aria-labelledby="cx-meus-titulo">
      <div className="cx-movimento__barra">
        <h2 id="cx-meus-titulo" className="cx-movimento__titulo cx-espera__titulo">Meus pedidos</h2>
        <span className="cx-movimento__conta" aria-live="polite">{items.length === 1 ? "1 pedido" : `${items.length} pedidos`}</span>
      </div>
      <DenseTable
        rows={items} keyForRow={(row) => row.id} columns={columns.filter((column) => column !== null)} sort={null} onSort={() => undefined}
        expandedKey={expandedId} onRowClick={(row) => setExpandedId((current) => (current === row.id ? null : row.id))}
        cellTitle={(row, key) => (key === "destination" ? row.destination : key === "yard" ? yardNames.get(row.yardId) : undefined)}
        renderDetail={(row) => (
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
              <div className="pat-ab-detail-col">
                <DetailProp label={row.kind === "expense" ? "Para quem" : "Para onde"}>{row.destination}</DetailProp>
                {row.description ? <DetailProp label="O que é">{row.description}</DetailProp> : null}
              </div>
              <div className="pat-ab-detail-col">
                <DetailProp label="Pedido">{`${cashDay(row.requestedAt)} às ${cashTime(row.requestedAt)}`}</DetailProp>
                {row.rejectReason ? <DetailProp label="Motivo da recusa">{row.rejectReason}</DetailProp> : null}
              </div>
            </div>
            <p className="cx-falha">{row.status === "pending" ? "Nada saiu da gaveta. O gestor ainda vai decidir." : "O gestor recusou. Nada saiu da gaveta."}</p>
          </div>
        )}
      />
    </section>
  );
}
