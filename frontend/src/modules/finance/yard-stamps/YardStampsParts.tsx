import { useState, type ReactNode } from "react";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { TablePager } from "../../../components/patterns";
import { StatePanel, StatePanelAction } from "../../../components/patterns/StatePanel";
import { formatMoney } from "../cheques/cheque-cash-impact";
import { formatMoney as formatDecimalMoney } from "../../../lib/format-money";
import { recordKey } from "./yard-stamps.service";
import type { StampAmounts, StampBatchItem, StampFamily, StampItemStatus, StampOrigin, StampRecord, StampRecordRef, StampRecordType, UndoKeptReason } from "./yard-stamps.types";

// B-SEG-FINANCEIRO-CARIMBO (F2) — rótulos, lista e estados da tela "Sem pátio", no molde da tela-modelo de Cheques
// (`cheques.shared.tsx`): linha de uma altura, sem botão, que abre o detalhe logo abaixo, um por vez.

export const COMPANY_LABEL = "Geral da empresa";

export const TYPE_LABELS: Readonly<Record<StampRecordType, { readonly one: string; readonly many: string }>> = {
  title: { one: "Título", many: "Títulos" },
  entry: { one: "Lançamento", many: "Lançamentos" },
  cheque: { one: "Cheque", many: "Cheques" },
};

export const ORIGIN_LABELS: Readonly<Record<StampOrigin, string>> = {
  manual_settlement: "Quitação no pátio",
  work_order_title: "Chamado com entrada no pátio",
  title_propagation: "Título ligado",
  reversal: "Estorno",
  cheque_settlement: "Cheque compensado",
};

/** A prova da origem, por extenso. */
export const ORIGIN_PROOFS: Readonly<Record<StampOrigin, string>> = {
  manual_settlement: "O dinheiro entrou na quitação de um veículo que estava neste pátio.",
  work_order_title: "O título nasceu de um chamado cujo veículo deu entrada neste pátio.",
  title_propagation: "O título a que este registro está ligado é deste pátio.",
  reversal: "É o estorno de um lançamento deste pátio.",
  cheque_settlement: "A compensação ou a devolução veio de um cheque deste pátio.",
};

export const STATUS_LABELS: Readonly<Record<StampItemStatus, string>> = {
  proposed: "Na simulação",
  excluded: "Tirado do lote",
  applied: "Marcado",
  changed: "Mudou antes de marcar",
  undone: "Desfeito",
  kept: "Continuou marcado",
};

export const KEPT_LABELS: Readonly<Record<UndoKeptReason, string>> = {
  linked_record_after: "ganhou um registro novo depois de marcado",
  title_changed_after: "o título mudou depois de marcado",
  reconciled_after: "foi conciliado com o banco depois de marcado",
};

export function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("pt-BR")} ${count === 1 ? one : many}`;
}

export const recordsText = (count: number) => plural(count, "registro", "registros");

export function formatDay(value: string | null): string {
  if (!value) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo" }).format(date);
}

export function formatMoment(value: string | null): string {
  if (!value || Number.isNaN(Date.parse(value))) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export const moneyText = (value: number | null | undefined) => (value === null || value === undefined ? "—" : formatMoney(value));

/** O registro que dá nome à família: o título, senão o lançamento, senão o cheque. */
export function mainRecord(items: readonly StampRecordRef[]): StampRecordRef {
  return items.find((item) => item.type === "title") ?? items.find((item) => item.type === "entry") ?? items[0];
}

/** Os conjuntos de registros de um lote, na ordem do servidor. */
export function familiesOf(items: readonly StampBatchItem[]): readonly (readonly StampBatchItem[])[] {
  const map = new Map<string, StampBatchItem[]>();
  for (const item of items) map.set(item.familyId, [...(map.get(item.familyId) ?? []), item]);
  return [...map.values()];
}

/** Quantos registros vão para cada destino, na ordem em que aparecem. */
export function byDestination(families: readonly StampFamily[]): readonly { readonly yardId: string | null; readonly count: number }[] {
  const map = new Map<string | null, number>();
  for (const family of families) map.set(family.yardId, (map.get(family.yardId) ?? 0) + family.items.length);
  return [...map.entries()].map(([yardId, count]) => ({ yardId, count }));
}

export const countRecords = (families: readonly StampFamily[]) => families.flatMap((family) => family.items).length;

/** Texto do registro na linha: o nome quando já lido, um esqueleto enquanto não chega e um texto honesto se não vier. */
export function RecordName({ item, record }: { readonly item: StampRecordRef; readonly record: StampRecord | null | undefined }) {
  if (record === undefined) return <span className="pat-skel" role="status" aria-label="Carregando o registro" style={{ display: "inline-block", width: 120, height: 11, verticalAlign: "middle" }} />;
  if (record === null) return <span className="pat-cell-muted">{`${TYPE_LABELS[item.type].one}: não foi possível ler`}</span>;
  return <b>{record.person ?? `${TYPE_LABELS[item.type].one} sem descrição`}</b>;
}

export function LoadingRows() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      {Array.from({ length: 6 }).map((_, row) => (
        <div key={row} className="sem-patio__loading-row">
          <span className="pat-skel" style={{ width: "34%", height: 12 }} />
          <span className="pat-skel" style={{ width: "18%", height: 12 }} />
          <span className="pat-skel" style={{ width: "22%", height: 12 }} />
        </div>
      ))}
    </div>
  );
}

export function EmptyRows({ children }: { readonly children: ReactNode }) {
  return (
    <p data-state="empty" className="sem-patio__empty">
      {children}
    </p>
  );
}

export function LoadFailed({ what, onRetry }: { readonly what: string; readonly onRetry: () => void }) {
  return (
    <StatePanel
      tone="error"
      embedded
      title={`Não foi possível carregar ${what}`}
      detail="A consulta ao servidor falhou. Nada foi alterado."
      actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />}
    />
  );
}

/** A lista do padrão com página local: linha de uma altura, um detalhe aberto por vez. */
export function PagedList<T>({
  rows,
  columns,
  keyForRow,
  noun,
  renderDetail,
  cellTitle,
}: {
  readonly rows: readonly T[];
  readonly columns: readonly DenseColumn<T>[];
  readonly keyForRow: (row: T) => string;
  readonly noun: readonly [string, string];
  readonly renderDetail: (row: T) => ReactNode;
  readonly cellTitle?: (row: T, key: string) => string | undefined;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [size, setSize] = useState(20);
  const start = offset < rows.length ? offset : 0;
  const shown = rows.slice(start, start + size);
  return (
    <>
      <div className="sem-patio__scroll">
        <DenseTable
          columns={columns}
          rows={shown}
          keyForRow={keyForRow}
          sort={null}
          onSort={() => undefined}
          onRowClick={(row) => setOpen((current) => (current === keyForRow(row) ? null : keyForRow(row)))}
          expandedKey={open}
          renderDetail={renderDetail}
          cellTitle={cellTitle}
        />
      </div>
      <TablePager
        pageSize={size}
        onPageSize={(next) => {
          setSize(next);
          setOffset(0);
        }}
        rangeLabel={`${start + 1}–${start + shown.length} de ${plural(rows.length, noun[0], noun[1])}`}
        onPrev={() => setOffset(Math.max(0, start - size))}
        onNext={() => setOffset(start + size)}
        canPrev={start > 0}
        canNext={start + size < rows.length}
      />
    </>
  );
}

/** A soma por tipo do lote, com indicação dos registros sem valor disponível. */
export function AmountsByType({ amounts }: { readonly amounts: StampAmounts | null }) {
  if (!amounts) return null;
  const rows = (["title", "entry", "cheque"] as const).filter((type) => amounts[type].count > 0 || Number(amounts[type].amount ?? 0) !== 0 || amounts[type].unavailable > 0);
  if (rows.length === 0) return null;
  return (
    <ul className="sem-patio__linked" aria-label="Valores por tipo">
      {rows.map((type) => (
        <li key={type}>
          <b>{TYPE_LABELS[type].many}</b>
          {amounts[type].unavailable > 0 ? <em>{plural(amounts[type].unavailable, "sem valor disponível", "sem valor disponível")}</em> : null}
          <span className="sem-patio__money">{formatDecimalMoney(amounts[type].amount)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Os registros de um conjunto, um por linha, no detalhe. */
export function LinkedRecords({ items, records }: { readonly items: readonly (StampRecordRef & { readonly status?: StampItemStatus })[]; readonly records: Readonly<Record<string, StampRecord | null>> }) {
  return (
    <ul className="sem-patio__linked">
      {items.map((item) => {
        const record = records[recordKey(item)];
        return (
          <li key={recordKey(item)}>
            <span>{TYPE_LABELS[item.type].one}</span>
            <RecordName item={item} record={record} />
            <span>{formatDay(record?.date ?? null)}</span>
            <span className="sem-patio__money">{moneyText(record?.amount)}</span>
            {item.status ? <em>{STATUS_LABELS[item.status]}</em> : null}
          </li>
        );
      })}
    </ul>
  );
}
