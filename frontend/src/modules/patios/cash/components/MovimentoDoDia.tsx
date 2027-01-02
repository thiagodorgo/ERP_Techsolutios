import { Image as ImageIcon, Printer, Undo2 } from "lucide-react";
import { Link } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, FilterChip, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../../components/patterns";
import { Skeleton } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import { cashDay, cashTime } from "../../release/cash/yard-cash-session.adapter";
import { pastCashDay } from "../cash-page.adapter";
import { CASH_PAGE_SIZES } from "../cash-page.service";
import type { CashDayReport, CashFilters, CashInDetail, CashMovement } from "../cash-page.types";
import { CASH_METHOD_ICONS, CASH_METHOD_LABELS, OUTSIDE_DRAWER } from "./CaixaBlocos";
import { CASH_OUT_LABELS } from "./PendenciasAutorizacao";

const ELSEWHERE = "Veículo hoje em outro pátio";

export type MovimentoDoDiaProps = {
  readonly report: CashDayReport | null;
  readonly now: Date;
  /** A leitura falhou e não há nada para mostrar destes filtros. */
  readonly failed: boolean;
  readonly filters: CashFilters;
  /** Nome de cada pátio; com um só, a coluna não aparece. */
  readonly yardNames: ReadonlyMap<string, string>;
  readonly showYard: boolean;
  /** Tela estreita: quem recebeu fica no detalhe. */
  readonly compact?: boolean;
  readonly expandedId: string | null;
  readonly canSeeReceipt: boolean;
  readonly canOpenProcess: boolean;
  readonly onFilters: (change: Partial<Omit<CashFilters, "offset">>) => void;
  readonly onPage: (offset: number) => void;
  readonly onExpand: (id: string) => void;
  readonly onRetry: () => void;
  readonly onReceipt: (movement: CashMovement) => void;
  /** Abrir a foto do comprovante da saída; ausente = a pessoa não pode ver a foto. */
  readonly onCashOutReceipt?: (receiptId: string) => void;
  /** Estornar a despesa, a retirada ou a entrada avulsa desta linha; null = o caixa dela já fechou. Ausente = a pessoa não movimenta saídas. */
  readonly reverseOf?: (movement: CashMovement) => (() => void) | null | "not-yours";
};

export function MovimentoDoDia(props: MovimentoDoDiaProps) {
  const { report, filters, onFilters } = props;
  const past = pastCashDay(report?.totals.day, props.now);
  const filtered = filters.method !== undefined || filters.plate !== undefined;
  const clear = () => onFilters({ method: undefined, plate: undefined });
  return (
    <section className="ui-card cx-movimento" aria-labelledby="cx-movimento-titulo">
      <h2 id="cx-movimento-titulo" className="cx-movimento__titulo">{past ? `Movimento de ${past}` : "Movimento de hoje"}</h2>
      <div className="cx-movimento__barra">
        {report ? <span className="cx-movimento__conta" aria-live="polite">{countLabel(report.total)}</span> : null}
      </div>
      {filtered ? (
        <div className="cx-movimento__filtros">
          <FilterChip label={filters.method ? CASH_METHOD_LABELS[filters.method] : null} onClear={() => onFilters({ method: undefined })} />
          <FilterChip label={filters.plate ? `Placa: ${filters.plate}` : null} onClear={() => onFilters({ plate: undefined })} />
          {filters.method && filters.method !== "cash" ? <span className="cx-movimento__conta">{OUTSIDE_DRAWER}.</span> : null}
        </div>
      ) : null}
      <Lista {...props} filtered={filtered} onClear={clear} />
    </section>
  );
}

function Lista(props: MovimentoDoDiaProps & { readonly filtered: boolean; readonly onClear: () => void }) {
  const { report, filters, onPage } = props;
  const past = pastCashDay(report?.totals.day, props.now);
  if (!report) {
    return props.failed ? (
      <StatePanel embedded tone="error" title="Não foi possível carregar o movimento de hoje" detail="O servidor não respondeu como esperado. O que já foi recebido continua registrado." actions={<StatePanelAction label="Tentar de novo" onClick={props.onRetry} />} />
    ) : (
      <div className="pat-skel"><Skeleton lines={6} /></div>
    );
  }
  if (report.items.length === 0) {
    if (report.total > 0) return <StatePanel embedded tone="empty" title="Esta página não tem mais lançamentos" detail="O movimento mudou enquanto você olhava." actions={<StatePanelAction label="Voltar ao começo" onClick={() => onPage(0)} />} />;
    return props.filtered ? (
      <StatePanel embedded tone="empty" title="Nenhum lançamento com este filtro" detail="Tire o filtro para ver o dia inteiro." actions={<StatePanelAction label="Tirar o filtro" variant="secondary" onClick={props.onClear} />} />
    ) : (
      <StatePanel embedded tone="empty" title={past ? `Nada entrou em ${past}` : "Nada entrou hoje ainda"} detail="Pix, cartão, transferência e boleto podem ser recebidos com o caixa fechado. Para dinheiro, abra o caixa." />
    );
  }
  const last = filters.offset + report.items.length;
  return (
    <>
      <DenseTable
        rows={report.items}
        keyForRow={(row) => row.id}
        columns={columnsFor(props)}
        sort={null}
        onSort={() => undefined}
        expandedKey={props.expandedId}
        onRowClick={(row) => props.onExpand(row.id)}
        cellTitle={(row, key) => cellText(row, key, props.yardNames)}
        renderDetail={(row) => <Detalhe row={row} {...props} />}
      />
      <TablePager
        pageSize={filters.limit}
        pageSizeOptions={CASH_PAGE_SIZES}
        onPageSize={(limit) => props.onFilters({ limit })}
        rangeLabel={`${filters.offset + 1}–${last} de ${report.total}`}
        canPrev={filters.offset > 0}
        canNext={last < report.total}
        onPrev={() => onPage(Math.max(0, filters.offset - filters.limit))}
        onNext={() => onPage(filters.offset + filters.limit)}
      />
    </>
  );
}

function columnsFor({ showYard, compact, yardNames }: MovimentoDoDiaProps): readonly DenseColumn<CashMovement>[] {
  const columns: (DenseColumn<CashMovement> | null)[] = [
    { key: "at", header: "Hora", width: 64, tabular: true, render: (row) => cashTime(row.at) },
    { key: "vehicle", header: "Veículo", render: (row) => <Veiculo row={row} /> },
    showYard ? { key: "yard", header: "Pátio", width: compact ? 110 : 140, render: (row) => yardNames.get(row.yardId) ?? "—" } : null,
    { key: "method", header: "Forma", width: compact ? 118 : 130, render: (row) => <Forma row={row} /> },
    compact ? null : { key: "who", header: "Quem recebeu", width: 170, render: (row) => whoOf(row) ?? "—" },
    { key: "amount", header: "Valor", width: 124, align: "right", tabular: true, render: (row) => <b className={row.amount.startsWith("-") ? "cx-negativo" : undefined}>{formatMoney(row.amount)}</b> },
  ];
  return columns.filter((column) => column !== null);
}

function Forma({ row }: { readonly row: CashMovement }) {
  const Icon = CASH_METHOD_ICONS[row.method];
  return <span className="cx-icone-texto"><Icon size={13} aria-hidden="true" /> {CASH_METHOD_LABELS[row.method]}</span>;
}

const whoOf = (row: CashMovement): string | null => row.receivedBy ?? row.cashOut?.registeredBy ?? row.cashIn?.registeredBy ?? null;

/** O que a linha é, em uma frase, quando não há placa para mostrar. */
function rowName(row: CashMovement): string {
  if (row.vehicle) return [row.vehicle.plate, row.vehicle.model].filter(Boolean).join(" ");
  if (row.cashOut) return `${CASH_OUT_LABELS[row.cashOut.kind]}: ${row.cashOut.destination}`;
  if (row.cashOutReversalOf) return `Estorno de ${CASH_OUT_LABELS[row.cashOutReversalOf.kind].toLowerCase()}: ${row.cashOutReversalOf.destination}`;
  if (row.cashIn) return `${row.cashIn.reversal ? "Estorno de entrada" : "Entrada avulsa"}: ${row.cashIn.reason}`;
  if (row.kind === "other_out") return "Outra saída";
  if (row.kind === "other_in") return "Outra entrada";
  if (row.kind === "reversal") return "Quitação estornada";
  return row.processId ? "Veículo sem placa" : ELSEWHERE;
}

function Veiculo({ row }: { readonly row: CashMovement }) {
  const paidOtherDay = row.kind === "settlement" && row.paidOn !== null && cashDay(row.paidOn) !== cashDay(row.at);
  return (
    <span className="cx-veiculo">
      <span className="cx-veiculo__nome">{row.vehicle ? <><b>{row.vehicle.plate}</b> {row.vehicle.model}</> : rowName(row)}</span>
      {paidOtherDay ? <StatusPill sm label={`Pago em ${cashDay(row.paidOn!)}`} bg="var(--color-neutral-50)" fg="var(--color-neutral-700)" /> : null}
      {row.kind === "reversal" ? <StatusPill sm label="Estorno" bg="color-mix(in srgb, var(--color-status-warning) 16%, var(--surface-panel))" fg="var(--color-status-escalated)" /> : null}
    </span>
  );
}

function cellText(row: CashMovement, key: string, yardNames: ReadonlyMap<string, string>): string | undefined {
  switch (key) {
    case "vehicle": return rowName(row);
    case "yard": return yardNames.get(row.yardId);
    case "method": return row.method === "cash" ? CASH_METHOD_LABELS.cash : `${CASH_METHOD_LABELS[row.method]}: ${OUTSIDE_DRAWER.toLowerCase()}`;
    case "who": return whoOf(row) ?? undefined;
    default: return undefined;
  }
}

function drawerText(row: CashMovement): string {
  if (row.method !== "cash") return OUTSIDE_DRAWER;
  if (!row.inDrawer) return "Fora do caixa";
  return row.amount.startsWith("-") ? "Sai da conta da gaveta" : "Entra na conta da gaveta";
}

function Detalhe({ row, yardNames, canSeeReceipt, canOpenProcess, onReceipt, onCashOutReceipt, reverseOf }: MovimentoDoDiaProps & { readonly row: CashMovement }) {
  const registered = `${cashDay(row.at)} às ${cashTime(row.at)}`;
  if (row.cashOut) {
    const { description, responsible, approvedBy, receiptId, reversed } = row.cashOut;
    const reverse = reversed ? undefined : reverseOf?.(row);
    const photo = receiptId !== undefined && onCashOutReceipt ? () => onCashOutReceipt(receiptId) : undefined;
    return (
      <div className="pat-ab-detail-content">
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <DetailProp label="Tipo">{CASH_OUT_LABELS[row.cashOut.kind]}</DetailProp>
            <DetailProp label={row.cashOut.kind === "expense" ? "Para quem" : "Para onde"}>{row.cashOut.destination}</DetailProp>
            {description ? <DetailProp label="O que é">{description}</DetailProp> : null}
            {responsible ? <DetailProp label="Quem levou">{responsible}</DetailProp> : null}
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Registrado">{registered}</DetailProp>
            <DetailProp label="Quem registrou">{row.cashOut.registeredBy ?? "—"}</DetailProp>
            {approvedBy ? <DetailProp label="Quem autorizou">{approvedBy}</DetailProp> : null}
            <DetailProp label="Pátio">{yardNames.get(row.yardId) ?? "—"}</DetailProp>
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Valor">{formatMoney(row.amount)}</DetailProp>
            <DetailProp label="Gaveta">{drawerText(row)}</DetailProp>
            {receiptId ? <DetailProp label="Comprovante">Com foto</DetailProp> : null}
          </div>
        </div>
        {reversed ? <p className="cx-falha">Esta saída já foi estornada.</p> : null}
        {reverse === "not-yours" ? <p className="cx-falha">Só quem registrou esta saída, ou o gestor, pode estornar.</p> : reverse === null ? <p className="cx-falha">O caixa desta saída já fechou. Estorno pelo Financeiro.</p> : null}
        {typeof reverse === "function" || photo ? (
          <div className="pat-ab-detail-actions">
            {photo ? <button type="button" className="pat-btn" onClick={photo}><ImageIcon size={14} aria-hidden="true" /> Ver comprovante</button> : null}
            {typeof reverse === "function" ? <button type="button" className="pat-btn" onClick={reverse}><Undo2 size={14} aria-hidden="true" /> Estornar</button> : null}
          </div>
        ) : null}
      </div>
    );
  }
  if (row.cashOutReversalOf) {
    const { kind, destination, description } = row.cashOutReversalOf;
    return (
      <div className="pat-ab-detail-content">
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <DetailProp label="Tipo">{`Estorno de ${CASH_OUT_LABELS[kind].toLowerCase()}`}</DetailProp>
            <DetailProp label={kind === "expense" ? "Para quem" : "Para onde"}>{destination}</DetailProp>
            {description ? <DetailProp label="O que é">{description}</DetailProp> : null}
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Registrado">{registered}</DetailProp>
            <DetailProp label="Quem estornou">{row.receivedBy ?? "—"}</DetailProp>
            <DetailProp label="Pátio">{yardNames.get(row.yardId) ?? "—"}</DetailProp>
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Valor">{formatMoney(row.amount)}</DetailProp>
            <DetailProp label="Gaveta">{drawerText(row)}</DetailProp>
          </div>
        </div>
      </div>
    );
  }
  if (row.cashIn) return <DetalheEntrada row={row} entry={row.cashIn} yard={yardNames.get(row.yardId) ?? "—"} registered={registered} reverse={reverseOf?.(row)} />;
  if (row.kind === "other_out") {
    return (
      <div className="pat-ab-detail-content">
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col"><DetailProp label="Registrado">{registered}</DetailProp></div>
          <div className="pat-ab-detail-col"><DetailProp label="Valor">{formatMoney(row.amount)}</DetailProp></div>
        </div>
      </div>
    );
  }
  const receipt = canSeeReceipt && row.processId !== null && row.receiptId !== null;
  const process = canOpenProcess && row.processId !== null;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <DetailProp label={row.vehicle || row.kind === "settlement" ? "Veículo" : "Lançamento"}>{rowName(row)}</DetailProp>
          <DetailProp label="Pátio">{yardNames.get(row.yardId) ?? "—"}</DetailProp>
          <DetailProp label={row.kind === "reversal" ? "Quem estornou" : row.kind === "other_in" ? "Quem registrou" : "Quem recebeu"}>{row.receivedBy ?? "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Registrado">{registered}</DetailProp>
          {row.paidOn ? <DetailProp label="Data do pagamento">{cashDay(row.paidOn)}</DetailProp> : null}
          <DetailProp label="Forma">{CASH_METHOD_LABELS[row.method]}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Valor">{formatMoney(row.amount)}</DetailProp>
          <DetailProp label="Gaveta">{drawerText(row)}</DetailProp>
        </div>
      </div>
      {receipt || process ? (
        <div className="pat-ab-detail-actions">
          {receipt ? <button type="button" className="pat-btn pat-btn--primary" onClick={() => onReceipt(row)}><Printer size={14} aria-hidden="true" /> Ver recibo</button> : null}
          {process ? <Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(row.processId!)}`}>Abrir a ficha do veículo</Link> : null}
        </div>
      ) : null}
    </div>
  );
}

/** `reverse`: função = o servidor aceita agora; null = não aceita; ausente = a pessoa não movimenta a gaveta. */
function DetalheEntrada({ row, entry, yard, registered, reverse }: { readonly row: CashMovement; readonly entry: CashInDetail; readonly yard: string; readonly registered: string; readonly reverse: ReturnType<NonNullable<MovimentoDoDiaProps["reverseOf"]>> | undefined }) {
  const why = entry.reversal ? null
    : entry.reversed ? "Esta entrada já foi estornada."
    : reverse === null ? (entry.reverseUnavailableReason ?? "Só quem registrou, ou o gestor, estorna, com o caixa ainda aberto.") : null;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <DetailProp label="Tipo">{entry.reversal ? "Estorno de entrada avulsa" : "Entrada avulsa"}</DetailProp>
          <DetailProp label="Motivo da entrada">{entry.reason}</DetailProp>
          <DetailProp label="De quem veio">{entry.broughtBy}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Registrado">{registered}</DetailProp>
          <DetailProp label={entry.reversal ? "Quem estornou" : "Quem registrou"}>{entry.registeredBy}</DetailProp>
          <DetailProp label="Pátio">{yard}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Valor">{formatMoney(row.amount)}</DetailProp>
          <DetailProp label="Gaveta">{drawerText(row)}</DetailProp>
        </div>
      </div>
      {typeof reverse === "function" ? <div className="pat-ab-detail-actions"><button type="button" className="pat-btn" onClick={reverse}><Undo2 size={14} aria-hidden="true" /> Estornar entrada</button></div> : null}
      {why ? <p className="cx-falha">{why}</p> : null}
    </div>
  );
}

const countLabel = (total: number) => (total === 0 ? "Nenhum lançamento" : total === 1 ? "1 lançamento" : `${total} lançamentos, do mais novo ao mais antigo`);
