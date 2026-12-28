import { useMemo, useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, StatusPill } from "../../../../components/patterns";
import { formatMoney } from "../../charges/charges.adapter";
import { cashDay, cashMoment, cashRefusalMessage, isOtherDay } from "../../release/cash/yard-cash-session.adapter";
import type { YardCashLine } from "../../release/cash/yard-cash-session.types";
import type { ReleaseApiContext } from "../../release/release.types";
import type { CashDayTotals } from "../cash-page.types";
import { pastCashDay } from "../cash-page.adapter";
import { useCashYardTotals } from "../useCashPage";

export function PatioPorPatio({ lines, offline, compact, mobile, now, context, onSelect, onOpenCash }: {
  readonly lines: readonly YardCashLine[];
  readonly offline: boolean;
  readonly compact: boolean;
  readonly mobile: boolean;
  readonly now: Date;
  readonly context: ReleaseApiContext;
  readonly onSelect: (yardId: string) => void;
  readonly onOpenCash: (line: YardCashLine) => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const yardIds = useMemo(() => lines.map((line) => line.yardId).sort(), [lines]);
  const { source, refresh } = useCashYardTotals(context, yardIds);
  const columns: DenseColumn<YardCashLine>[] = [
    { key: "yard", header: "Pátio", render: (line) => <strong>{line.yardName}</strong> },
    { key: "status", header: "Caixa", render: (line) => <YardStatus line={line} now={now} /> },
  ];
  if (!compact) columns.push({ key: "opened", header: "Aberto por", render: (line) => line.current ? line.current.openedBy : "—" });
  if (!mobile) columns.push(
    { key: "received", header: "Entrou hoje", align: "right", tabular: true, render: (line) => {
      const totals = source.data?.get(line.yardId);
      const past = pastCashDay(totals?.day, now);
      return totals ? <>{formatMoney(totals.received)}{past ? <small style={{ display: "block" }}>Em {past}</small> : null}</> : "—";
    } },
    { key: "cash", header: "Em dinheiro", align: "right", tabular: true, render: (line) => {
      const totals = source.data?.get(line.yardId);
      return totals ? formatMoney(totals.byMethod.cash) : "—";
    } },
    { key: "drawer", header: "Na gaveta", align: "right", tabular: true, render: (line) => line.current ? <strong>{formatMoney(line.current.expected)}</strong> : "—" },
  );
  const incomplete = source.failed || (source.data && source.data.size < lines.length);

  return (
    <section aria-label="Pátio por pátio">
      {!source.data && !source.failed ? <p className="cx-movimento__conta" role="status">Carregando os totais por pátio…</p> : null}
      {incomplete ? <p className="cx-falha" role="status">Alguns totais por pátio estão indisponíveis. <button className="pat-link" type="button" onClick={() => void refresh()}>Tentar de novo</button></p> : null}
      <div style={{ overflowX: "auto" }}>
        <DenseTable columns={columns} rows={lines} keyForRow={(line) => line.yardId} sort={null} onSort={() => undefined}
          expandedKey={expanded} detailColumnWidth={mobile ? 30 : 40} onRowClick={(line) => setExpanded((id) => id === line.yardId ? null : line.yardId)}
          renderDetail={(line) => (
            <>
              {mobile ? <YardAmounts totals={source.data?.get(line.yardId)} line={line} now={now} /> : null}
              {line.current ? <DetailProp label="Aberto por">{line.current.openedBy}, {cashMoment(line.current.openedAt, now)}</DetailProp> : null}
              {line.problem ? <p>{cashRefusalMessage(line.problem, 422)}</p> : null}
              <div className="pat-ab-detail-actions">
                <button type="button" className="pat-btn pat-btn--primary" onClick={() => onSelect(line.yardId)}>Ver só este pátio</button>
                {line.current || !line.problem ? <button type="button" className="pat-btn" disabled={offline} onClick={() => onOpenCash(line)}>
                  {line.current ? "Conferir e fechar" : "Abrir caixa"}
                </button> : null}
              </div>
            </>
          )} />
      </div>
    </section>
  );
}

function YardAmounts({ totals, line, now }: { readonly totals: CashDayTotals | undefined; readonly line: YardCashLine; readonly now: Date }) {
  const past = pastCashDay(totals?.day, now);
  return (
    <div className="pat-ab-detail-col">
      <DetailProp label={past ? `Entrou em ${past}` : "Entrou hoje"}>{totals ? formatMoney(totals.received) : "—"}</DetailProp>
      <DetailProp label="Em dinheiro">{totals ? formatMoney(totals.byMethod.cash) : "—"}</DetailProp>
      <DetailProp label="Na gaveta">{line.current ? formatMoney(line.current.expected) : "—"}</DetailProp>
    </div>
  );
}

function YardStatus({ line, now }: { readonly line: YardCashLine; readonly now: Date }) {
  const old = line.current && isOtherDay(line.current.openedAt, now);
  const label = line.current ? (old ? `Aberto desde ${cashDay(line.current.openedAt)}` : "Aberto") :
    line.problem === "yard_disabled" ? "Pátio desativado" :
    line.problem === "yard_account_inactive" ? "Conta desativada" : line.problem ? "Sem conta" : "Fechado";
  const token = old || line.problem ? "--color-status-warning" : line.current ? "--color-status-success" : "--color-status-draft";
  return <StatusPill sm label={label} bg={`color-mix(in srgb, var(${token}) 14%, var(--surface-panel))`} fg={old || line.problem ? "var(--color-status-escalated)" : "var(--text-strong)"} dot={`var(${token})`} />;
}
