import { Undo2 } from "lucide-react";
import { useEffect, useState } from "react";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { StatusPill } from "../../../components/patterns";
import { StatePanel, StatePanelAction } from "../../../components/patterns/StatePanel";
import { ApiError } from "../../../services/api/client";
import type { Cheque } from "../cheques/cheques.types";
import { RECONCILED_LOCK_PHRASE, reconciliationPill } from "../entries/components/EntryDetail";
import type { FinanceApiContext, FinancialEntry } from "../entries/financial-entries.types";
import { paymentMethodLabel } from "../entries/useFinanceActions";
import { formatBRL, formatDueDate } from "../titles/financial-titles.adapter";
import { outstandingBatchPart } from "./settlement-batch.logic";
import { batchErrorMessage, readBatchHistory } from "./settlement-batch.service";

export type ReverseEntry = (entryId: string, reason?: string) => Promise<FinancialEntry>;

const UNVERIFIED_STATUS = "Situação ainda não conferida";

type LancamentosProps = {
  readonly entries: readonly FinancialEntry[];
  readonly reversedIds: ReadonlySet<string>;
  readonly partialStatement?: boolean;
  readonly labelOf: (titleId: string | null) => string;
  readonly accountName: (accountId: string) => string;
  /** Sem ação para o lançamento quando a pessoa não pode estorná-lo. */
  readonly reverseFor: (entry: FinancialEntry) => ReverseEntry | undefined;
  readonly onReversed: (entryId: string) => void;
};

/** Os lançamentos de uma baixa agrupada: um por linha; o detalhe abre abaixo, com o estorno de quem pode. */
export function BaixaAgrupadaLancamentos({ entries, reversedIds, partialStatement, labelOf, accountName, reverseFor, onReversed }: LancamentosProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const columns: readonly DenseColumn<FinancialEntry>[] = [
    { key: "parcela", header: "PARCELA", width: "38%", render: (entry) => labelOf(entry.titleId) },
    { key: "meio", header: "MEIO", width: "16%", render: (entry) => paymentMethodLabel(entry.paymentMethod) },
    { key: "conta", header: "CONTA", width: "20%", render: (entry) => accountName(entry.accountId) },
    { key: "valor", header: "VALOR", width: "14%", align: "right", tabular: true, render: (entry) => formatBRL(entry.amount) },
    {
      key: "situacao",
      header: "SITUAÇÃO",
      width: "12%",
      render: (entry) =>
        reversedIds.has(entry.id) ? (
          <StatusPill sm label="Estornado" bg="var(--surface-panel-muted)" fg="var(--text-secondary)" />
        ) : partialStatement ? (
          <StatusPill sm label={UNVERIFIED_STATUS} bg="var(--surface-panel-muted)" fg="var(--text-secondary)" />
        ) : (
          <StatusPill sm label="Lançado" bg="color-mix(in srgb, var(--color-status-success) 12%, transparent)" fg="var(--color-status-success)" />
        ),
    },
  ];
  return (
    <div className="baixa-agrupada__lista baixa-agrupada__lista--lancamentos">
      <DenseTable
        columns={columns}
        rows={entries}
        keyForRow={(entry) => entry.id}
        sort={null}
        onSort={() => undefined}
        onRowClick={(entry) => setOpenId((current) => (current === entry.id ? null : entry.id))}
        expandedKey={openId}
        cellTitle={(entry, key) => (key === "parcela" ? labelOf(entry.titleId) : key === "conta" ? accountName(entry.accountId) : undefined)}
        renderDetail={(entry) => (
          <LancamentoDetalhe key={entry.id} entry={entry} label={labelOf(entry.titleId)} accountName={accountName(entry.accountId)} reversed={reversedIds.has(entry.id)} reverseEntry={partialStatement ? undefined : reverseFor(entry)} onReversed={() => onReversed(entry.id)} />
        )}
      />
    </div>
  );
}

function LancamentoDetalhe({ entry, label, accountName, reversed, reverseEntry, onReversed }: { readonly entry: FinancialEntry; readonly label: string; readonly accountName: string; readonly reversed: boolean; readonly reverseEntry?: ReverseEntry; readonly onReversed: () => void }) {
  const [stage, setStage] = useState<"idle" | "confirm" | "sending">("idle");
  const [needsReason, setNeedsReason] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  async function reverse() {
    if (!reverseEntry || stage === "sending") return;
    setStage("sending");
    setMessage(null);
    try {
      await reverseEntry(entry.id, needsReason ? reason.trim() : undefined);
      setStage("idle");
      onReversed();
    } catch (error) {
      if (error instanceof ApiError && error.reason === "already_reversed") onReversed();
      if (error instanceof ApiError && error.reason === "undo_reason_required") setNeedsReason(true);
      setMessage(batchErrorMessage(error));
      setStage("confirm");
    }
  }

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-actions">
        <span className="pat-ab-detail-field">
          <span className="pat-ab-detail-label">Parcela</span>
          <span className="pat-ab-detail-val">{label}</span>
        </span>
        <span className="pat-ab-detail-field">
          <span className="pat-ab-detail-label">Data</span>
          <span className="pat-ab-detail-val">{formatDueDate(entry.occurredAt)}</span>
        </span>
        <span className="pat-ab-detail-field">
          <span className="pat-ab-detail-label">Meio</span>
          <span className="pat-ab-detail-val">{paymentMethodLabel(entry.paymentMethod)}</span>
        </span>
        <span className="pat-ab-detail-field">
          <span className="pat-ab-detail-label">Conta</span>
          <span className="pat-ab-detail-val">{accountName}</span>
        </span>
        <span className="pat-ab-detail-field">
          <span className="pat-ab-detail-label">Conciliação</span>
          <span className="pat-ab-detail-val">{reconciliationPill(entry)}</span>
        </span>
      </div>
      {message ? (
        <div className="ui-alert ui-alert--danger" role="alert">
          {message}
        </div>
      ) : null}
      {reversed ? (
        <p className="baixa-agrupada__nota">Estornado: a parcela voltou a ficar em aberto.</p>
      ) : !reverseEntry ? null : entry.reconciled ? (
        <p className="baixa-agrupada__nota">{RECONCILED_LOCK_PHRASE}</p>
      ) : stage === "idle" ? (
        <div className="pat-ab-detail-actions">
          <button type="button" className="pat-btn" onClick={() => setStage("confirm")}>
            <Undo2 size={14} aria-hidden="true" />
            Estornar
          </button>
        </div>
      ) : (
        <>
          <p className="baixa-agrupada__nota">O estorno devolve só este lançamento e reabre o valor correspondente na parcela.</p>
          {needsReason ? (
            <label className="ui-field">
              <span>Motivo (obrigatório)</span>
              <input className="ui-input" name="motivo" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
            </label>
          ) : null}
          <div className="pat-ab-detail-actions">
            <button type="button" className="pat-btn pat-btn--primary" disabled={stage === "sending" || (needsReason && reason.trim() === "")} onClick={() => void reverse()}>
              {stage === "sending" ? "Estornando…" : "Confirmar estorno"}
            </button>
            <button type="button" className="pat-btn" disabled={stage === "sending"} onClick={() => setStage("idle")}>
              Não estornar
            </button>
          </div>
        </>
      )}
    </div>
  );
}

type BatchComponents = { entries: FinancialEntry[]; cheques: Cheque[] };
type Batch = BatchComponents & {
  readonly id: string;
  readonly status: "Registrada" | "Estornada" | "Estornada em parte" | typeof UNVERIFIED_STATUS;
  readonly outstanding: readonly { id: string; label: string }[];
};

function summarizeBatch(id: string, components: BatchComponents, reversedIds: ReadonlySet<string>, complete: boolean, labelOf: LancamentosProps["labelOf"]): Batch {
  if (!complete) return { id, ...components, status: UNVERIFIED_STATUS, outstanding: [] };
  const { cheques, entries } = components;
  const chequeEntryIds = new Set(cheques.map((cheque) => cheque.clearedEntryId));
  const directEntries = entries.filter((entry) => !chequeEntryIds.has(entry.id));
  const entryParts = directEntries.map((entry) => {
    const reversed = reversedIds.has(entry.id);
    const method = entry.paymentMethod;
    const label = method === "cash" || method === "pix"
      ? outstandingBatchPart(method, reversed)
      : reversed ? null : `${paymentMethodLabel(method)} a estornar`;
    return { id: `entry:${entry.id}`, label: label === null ? null : `${label} · ${labelOf(entry.titleId)}` };
  });
  const chequeParts = cheques.map((cheque) => {
    const kind = cheque.status === "registered" || cheque.status === "deposited" ? "pending" : cheque.status;
    const clearingReversed = cheque.clearedEntryId !== null && reversedIds.has(cheque.clearedEntryId);
    // A devolução após compensação tem contralançamento próprio, sem reversalOf no extrato.
    const bounceReversed = cheque.status === "bounced" && cheque.bounceEntryId !== null && !reversedIds.has(cheque.bounceEntryId);
    const detail = outstandingBatchPart(kind, clearingReversed || bounceReversed);
    const name = cheque.chequeNumber ? `Cheque ${cheque.chequeNumber}` : "Cheque";
    return { id: `cheque:${cheque.id}`, label: detail === null ? null : `${name} · ${detail}` };
  });
  const parts = [...entryParts, ...chequeParts];
  const outstanding = parts.flatMap(({ id, label }) => label === null ? [] : [{ id, label }]);
  const reversed = parts.length - outstanding.length;
  const status = reversed === 0 ? "Registrada" : outstanding.length === 0 ? "Estornada" : "Estornada em parte";
  return { id, ...components, status, outstanding };
}

/** Baixas agrupadas que aparecem entre os lançamentos mais recentes do extrato. */
export function BaixasAgrupadasFeitas({
  context,
  canReadCheques,
  yardName,
  onChanged,
  ...shared
}: Omit<LancamentosProps, "entries" | "reversedIds" | "partialStatement" | "onReversed"> & { readonly context: FinanceApiContext; readonly canReadCheques: boolean; readonly yardName: (yardId: string | null) => string; readonly onChanged: () => void }) {
  const [loaded, setLoaded] = useState<{ context: FinanceApiContext; canReadCheques: boolean; history: Awaited<ReturnType<typeof readBatchHistory>> } | null>(null);
  const [retry, setRetry] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [reversedHere, setReversedHere] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const controller = new AbortController();
    void readBatchHistory({ ...context, signal: controller.signal }, canReadCheques).then((history) => {
      if (!controller.signal.aborted) setLoaded({ context, canReadCheques, history });
    });
    return () => controller.abort();
  }, [context, canReadCheques, retry]);

  if (!loaded || loaded.context !== context || loaded.canReadCheques !== canReadCheques) {
    return <>
      <div className="pat-skel baixa-agrupada__espera" aria-busy="true" aria-label="Carregando as baixas feitas" />
      <p className="baixa-agrupada__nota" role="status">{UNVERIFIED_STATUS}</p>
    </>;
  }
  const { statement, cheques: chequeData } = loaded.history;
  if (statement.total === null) {
    return <StatePanel tone="error" title="Não foi possível carregar as baixas feitas" detail={UNVERIFIED_STATUS} actions={<StatePanelAction label="Tentar novamente" onClick={() => { setLoaded(null); setRetry((current) => current + 1); }} />} />;
  }

  const partialStatement = !statement.complete;
  const partialNotice = partialStatement ? <p className="baixa-agrupada__nota" role="status">Parcial: {statement.items.length} de {statement.total} carregados do extrato.</p> : null;
  const reversedIds = new Set([...reversedHere, ...statement.items.flatMap((entry) => (entry.active && entry.reversalOf ? [entry.reversalOf] : []))]);
  const cheques = chequeData?.items ?? [];
  const fullChequeList = chequeData?.complete === true && cheques.every((cheque) => cheque.settlementBatchId !== undefined);
  const groups = new Map<string, BatchComponents>();
  function groupFor(id: string): BatchComponents {
    const group = groups.get(id) ?? { entries: [], cheques: [] };
    groups.set(id, group);
    return group;
  }
  for (const entry of statement.items) {
    if (entry.settlementBatchId && !entry.reversalOf) groupFor(entry.settlementBatchId).entries.push(entry);
  }
  for (const cheque of cheques) {
    if (cheque.settlementBatchId) groupFor(cheque.settlementBatchId).cheques.push(cheque);
  }
  const batches = [...groups].map(([id, group]) => summarizeBatch(id, group, reversedIds, !partialStatement && fullChequeList, shared.labelOf));
  const chequeNotice = !fullChequeList && <p className="baixa-agrupada__nota">A lista de cheques está incompleta. {UNVERIFIED_STATUS}.</p>;
  if (batches.length === 0) {
    return (
      <>
        {partialNotice}
        {chequeNotice}
        {partialStatement || !fullChequeList ? (
          <StatePanel tone="empty" title="Nenhuma baixa agrupada nos dados carregados" detail={UNVERIFIED_STATUS} />
        ) : (
          <StatePanel tone="empty" title="Nenhuma baixa agrupada recente" detail="As baixas em grupo registradas neste extrato aparecem aqui." />
        )}
      </>
    );
  }

  const columns: readonly DenseColumn<Batch>[] = [
    { key: "data", header: "DATA", width: "12%", tabular: true, render: (batch) => partialStatement ? "—" : formatDueDate(batch.entries[0]?.occurredAt ?? batch.cheques[0].createdAt) },
    { key: "patio", header: "PÁTIO", width: "36%", render: (batch) => yardName(batch.entries[0]?.yardId ?? batch.cheques[0]?.yardId ?? null) },
    {
      key: "tipo", header: "TIPO", width: "16%",
      render: (batch) => {
        const entry = batch.entries[0];
        const received = entry ? entry.direction === "in" : batch.cheques[0].direction === "received";
        return received ? "Recebimento" : "Pagamento";
      },
    },
    { key: "quantos", header: "LANÇAMENTOS", width: "18%", render: (batch) => partialStatement ? "—" : (batch.entries.length === 1 ? "1 lançamento" : `${batch.entries.length} lançamentos`) },
    {
      key: "situacao",
      header: "SITUAÇÃO",
      width: "18%",
      render: (batch) => {
        const registered = batch.status === "Registrada";
        return <StatusPill sm label={batch.status} bg={registered ? "color-mix(in srgb, var(--color-status-success) 12%, transparent)" : "var(--surface-panel-muted)"} fg={registered ? "var(--color-status-success)" : "var(--text-secondary)"} />;
      },
    },
  ];
  return (
    <>
      {partialNotice}
      <div className="baixa-agrupada__lista baixa-agrupada__lista--feitas">
        <DenseTable
          columns={columns}
          rows={batches}
          keyForRow={(batch) => batch.id}
          sort={null}
          onSort={() => undefined}
          onRowClick={(batch) => setOpenId((current) => (current === batch.id ? null : batch.id))}
          expandedKey={openId}
          renderDetail={(batch) => (
            <>
              {batch.entries.length > 0 && <BaixaAgrupadaLancamentos
                {...shared}
                entries={batch.entries}
                reversedIds={reversedIds}
                partialStatement={partialStatement || !fullChequeList}
                onReversed={(entryId) => {
                  setReversedHere((current) => new Set([...current, entryId]));
                  onChanged();
                }}
              />}
              {(batch.status === "Estornada em parte" || batch.cheques.length > 0) && batch.outstanding.length > 0 && (
                <ul className="baixa-agrupada__nota" aria-label="Componentes sem estorno">
                  {batch.outstanding.map((item) => <li key={item.id}>{item.label}</li>)}
                </ul>
              )}
            </>
          )}
        />
      </div>
      {chequeNotice}
    </>
  );
}
