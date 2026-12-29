import { CalendarClock, CircleDollarSign, ClipboardCheck, ReceiptText } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import type { DenseColumn } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { DetailProp, KpiStatCard, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Button, Checkbox, Input, Modal, Skeleton } from "../../../components/ui";
import { launchPayable } from "../../finance/payable-source/payable-source.service";
import {
  REVIEW_BATCH_LIMIT,
  confirmReview,
  loadReview,
  reviewErrorMessage,
  type ExpenseSummary,
  type ReadyExpense,
  type ReviewContext,
  type ReviewData,
  type ReviewOperations,
  type ReviewSource,
} from "./old-expenses-review.service";

type Group = "ready" | "needsDueDate" | "paidNow" | "inactive";
type Row = ExpenseSummary & Partial<ReadyExpense>;

const GROUPS: readonly { readonly key: Group; readonly label: string; readonly icon: typeof ReceiptText; readonly hint: string }[] = [
  { key: "ready", label: "Prontos para lançar", icon: ClipboardCheck, hint: "Marque e confirme" },
  { key: "needsDueDate", label: "Sem vencimento", icon: CalendarClock, hint: "Informe a data para lançar" },
  { key: "paidNow", label: "Pagos na hora", icon: CircleDollarSign, hint: "Só para conferir" },
  { key: "inactive", label: "Desativados com conta", icon: ReceiptText, hint: "Só para conferir" },
];

const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const day = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const contas = (count: number) => (count === 1 ? "1 conta" : `${count} contas`);

/** Botão da tela de origem + janela de conferência. A tela só o mostra a quem pode lançar conta a pagar. */
export function ReviewOldExpenses({
  source,
  operations,
  context,
  labelFor,
  onLaunched,
}: {
  readonly source: ReviewSource;
  readonly operations: ReviewOperations;
  readonly context: ReviewContext;
  /** Nome curto do gasto na tela de origem (ex.: placa), para as linhas que o servidor manda sem descrição. */
  readonly labelFor?: (id: string) => string | undefined;
  readonly onLaunched: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="pat-btn" onClick={() => setOpen(true)}>
        <ClipboardCheck size={15} aria-hidden /> Conferir gastos antigos
      </button>
      {open ? <ReviewWindow source={source} operations={operations} context={context} labelFor={labelFor} onLaunched={onLaunched} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ReviewWindow({
  source,
  operations,
  context,
  labelFor,
  onLaunched,
  onClose,
}: {
  readonly source: ReviewSource;
  readonly operations: ReviewOperations;
  readonly context: ReviewContext;
  readonly labelFor?: (id: string) => string | undefined;
  readonly onLaunched: () => void;
  readonly onClose: () => void;
}) {
  const [data, setData] = useState<ReviewData | null>(null);
  const [group, setGroup] = useState<Group>("ready");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set()); // nada vem marcado
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState("");
  const round = useRef(0);

  const load = useCallback(
    async (more?: ReviewData) => {
      const current = ++round.current;
      if (!more) {
        setData(null);
        setSelected(new Set());
        setExpanded(null);
        setConfirming(false);
      }
      const next = await loadReview(context, operations, more?.status === "ready" ? more.groups : undefined);
      if (current === round.current) setData(next);
    },
    [context, operations],
  );

  // Primeira leitura ao abrir a janela (uma vez).
  const started = useRef(false);
  if (!started.current) {
    started.current = true;
    void load();
  }

  const groups = data?.status === "ready" ? data.groups : undefined;
  const visibleGroups = source === "fuel-logs" ? GROUPS : GROUPS.slice(0, 1);
  const rows: readonly Row[] = groups?.[group] ?? [];
  const chosen = groups?.ready.filter((item) => selected.has(item.id)) ?? [];
  const full = chosen.length >= REVIEW_BATCH_LIMIT;

  function toggle(id: string, checked: boolean) {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
    setConfirming(false);
  }

  async function run(action: () => Promise<number>) {
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const count = await action();
      setNotice(`${count === 1 ? "1 conta lançada" : `${count} contas lançadas`} no Financeiro.`);
      onLaunched();
      await load();
    } catch (failure) {
      setError(reviewErrorMessage(failure));
      // Nada se presume depois de uma falha: a lista é lida de novo e a seleção é refeita pela pessoa.
      await load();
    } finally {
      setSending(false);
    }
  }

  function launchWithDate(row: ExpenseSummary) {
    void run(async () => {
      await launchPayable(context, "fuel-logs", row.id, { partyName: "Abastecimento", amount: row.amountCents / 100, dueDate });
      return 1;
    });
  }

  const columns: DenseColumn<Row>[] = [
    ...(group === "ready"
      ? [{
          key: "select",
          header: "Lançar",
          width: "8%",
          render: (row: Row) => (
            // Marcar não abre o detalhe da linha.
            <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
              <Checkbox
                label=""
                aria-label={`Lançar conta de ${money(row.amountCents)} de ${day(row.incurredAt)}`}
                checked={selected.has(row.id)}
                disabled={sending || (full && !selected.has(row.id))}
                onChange={(event) => toggle(row.id, event.target.checked)}
              />
            </span>
          ),
        }]
      : []),
    { key: "incurredAt", header: "Data", width: "14%", tabular: true, render: (row) => day(row.incurredAt) },
    { key: "description", header: "Gasto", render: (row) => row.description ?? labelFor?.(row.id) ?? "Gasto sem descrição" },
    ...(group === "ready" ? [{ key: "dueDate", header: "Vencimento", width: "14%", tabular: true, render: (row: Row) => (row.dueDate ? day(row.dueDate) : "—") }] : []),
    { key: "amount", header: "Valor", width: "14%", align: "right" as const, tabular: true, render: (row) => money(row.amountCents) },
  ];

  let body;
  if (!data) body = <Skeleton lines={5} />;
  else if (data.status === "forbidden") body = <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail={data.message} />;
  else if (data.status === "mock") body = <StatePanel tone="empty" embedded title="Indisponível no modo demonstração" detail="A conferência lê os gastos gravados no sistema." />;
  else if (data.status === "error") body = <StatePanel tone="error" embedded title="Não foi possível ler os gastos antigos" detail="Nada é mostrado enquanto a leitura falha." actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />} />;
  else
    body = (
      <>
        <div className="pat-kpi-row pat-kpi-row--4">
          {visibleGroups.map((entry) => (
            <KpiStatCard
              key={entry.key}
              icon={entry.icon}
              iconColor="var(--color-status-info)"
              iconBg="var(--surface-panel-muted)"
              value={data.groups[entry.key].length}
              label={entry.label}
              hint={entry.hint}
              pressed={group === entry.key}
              onClick={() => {
                setGroup(entry.key);
                setExpanded(null);
              }}
            />
          ))}
        </div>
        {rows.length === 0 ? (
          <StatePanel tone="empty" embedded title="Nenhum gasto neste grupo" detail="Não há gasto antigo para conferir aqui." />
        ) : (
          <DenseTable
            columns={columns}
            rows={rows}
            keyForRow={(row) => row.id}
            sort={null}
            onSort={() => {}}
            expandedKey={expanded}
            onRowClick={(row) => {
              setExpanded(expanded === row.id ? null : row.id);
              setDueDate("");
            }}
            renderDetail={(row) => (
              <div className="frota-janela" style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-end" }}>
                <DetailProp label="Data do gasto">{day(row.incurredAt)}</DetailProp>
                <DetailProp label="Valor">{money(row.amountCents)}</DetailProp>
                {row.partyName ? <DetailProp label="Favorecido">{row.partyName}</DetailProp> : null}
                {row.description ? <DetailProp label="Descrição">{row.description}</DetailProp> : null}
                {row.dueDate ? <DetailProp label="Vencimento">{day(row.dueDate)}</DetailProp> : null}
                {group === "needsDueDate" ? (
                  <>
                    <Input label="Vencimento" type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
                    <Button type="button" size="sm" disabled={!dueDate || sending} onClick={() => launchWithDate(row)}>
                      Lançar conta
                    </Button>
                  </>
                ) : null}
                {group === "paidNow" ? <DetailProp label="Situação">Pago na hora, sem conta no Financeiro. O pagamento precisa ser conferido no caixa.</DetailProp> : null}
                {group === "inactive" ? <DetailProp label="Situação">Abastecimento desativado com conta ainda de pé. Confira a conta no Financeiro.</DetailProp> : null}
              </div>
            )}
          />
        )}
        {data.groups.nextOffset !== null ? (
          <p>
            Há mais gastos antigos. <Button type="button" variant="ghost" size="sm" onClick={() => void load(data)}>Carregar mais</Button>
          </p>
        ) : null}
      </>
    );

  return (
    <Modal title="Conferir gastos antigos" open size="lg" onClose={sending ? undefined : onClose}>
      <p>Gastos lançados antes da ligação com o Financeiro e ainda sem conta. Nada é lançado sem você marcar e confirmar.</p>
      {notice ? <Alert title="Conferência concluída">{notice}</Alert> : null}
      {error ? <Alert title="Não foi possível concluir" tone="danger">{error}</Alert> : null}
      {body}
      {groups && group === "ready" && groups.ready.length > 0 ? (
        <footer className="frota-janela" style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: "var(--space-8)", position: "sticky", bottom: 0, background: "var(--surface-panel)", paddingTop: "var(--space-8)" }}>
          {confirming ? (
            <>
              <span role="status">Lançar {contas(chosen.length)} a pagar, com o valor e o vencimento mostrados?</span>
              <Button type="button" variant="ghost" disabled={sending} onClick={() => setConfirming(false)}>Voltar</Button>
              <Button type="button" disabled={sending || chosen.length === 0} onClick={() => void run(() => confirmReview(context, operations, chosen))}>
                {sending ? "Lançando…" : "Confirmar lançamento"}
              </Button>
            </>
          ) : (
            <>
              <span>{full ? `Máximo de ${REVIEW_BATCH_LIMIT} por vez` : `${chosen.length} de ${groups.ready.length} marcados`}</span>
              <Button type="button" disabled={chosen.length === 0} onClick={() => setConfirming(true)}>Lançar {contas(chosen.length)}</Button>
            </>
          )}
        </footer>
      ) : null}
    </Modal>
  );
}
