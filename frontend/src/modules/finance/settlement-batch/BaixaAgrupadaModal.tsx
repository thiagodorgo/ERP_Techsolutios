import { CheckCircle2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { StatePanel } from "../../../components/patterns/StatePanel";
import { Modal } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { readAllPages } from "../../../services/api/read-all-pages";
import type { FinancialAccount } from "../accounts/financial-accounts.types";
import { CHEQUE_STATUS_LABELS } from "../cheques/cheque-actions";
import type { Cheque } from "../cheques/cheques.types";
import type { FinanceApiContext, FinancialEntry } from "../entries/financial-entries.types";
import { newClientActionId } from "../entries/useFinanceActions";
import { localIsoDate } from "../pages/financeiro.state";
import { titleMatchesSearch } from "../pages/views/FinanceiroViewA";
import { FilterBlock, PagedRows } from "../pages/views/financeiro.shared";
import { formatBRL, formatDueDate } from "../titles/financial-titles.adapter";
import type { FinancialTitle, FinancialTitleDirection } from "../titles/financial-titles.types";
import { BaixaAgrupadaDistribuir, type HistoryOptions } from "./BaixaAgrupadaDistribuir";
import { BaixaAgrupadaLancamentos, BaixasAgrupadasFeitas, UNVERIFIED_STATUS, type ReverseEntry } from "./BaixaAgrupadaLancamentos";
import type { FinanceCashBoard } from "./FinanceiroAtalhos";
import {
  BATCH_SIDES, MAX_BATCH_PAYMENTS, attemptKey, batchTitleDirection, canConsultBatchTitles, canOpenBatch,
  canResendBatch, canReverseBatchEntry, canSendBatch, canSettle, canViewCompletedBatches, EMPTY_LINE,
  clearAttempt, keepAttempt, partsFor, readAttempts, titleBalance, titleLabel, type BatchAccess,
} from "./settlement-batch.logic";
import { batchEntryStatus, batchErrorMessage, hasClosedCashAccount, readBatchCheques, readBatchEntries, rereadTitles, submitSettlementBatch } from "./settlement-batch.service";
import type { BatchAttempt, CommonDraft, LineDraft, SettlementBatchPart, SettlementBatchResult } from "./settlement-batch.types";

// B-J4-BAIXA-AGRUPADA-CAIXA (F4) — a janela da baixa agrupada: marcar parcelas do mesmo pátio e tipo → dizer como cada
// uma é paga → registrar → o lote relido. Dinheiro: a tela mostra o saldo de cada parcela e NÃO soma o grupo; quem
// confere o total é o servidor, que recusa se as partes não fecharem com o saldo. O corpo e a identificação do envio
// ficam congelados enquanto não houver resposta, e toda recusa relê as parcelas antes de liberar outro envio.

type TitleList = {
  readonly items: readonly FinancialTitle[];
  readonly loading: boolean;
  readonly source: string;
  readonly total: number;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly loadMore: () => Promise<void>;
};

type Phase = "idle" | "reading" | "sending" | "uncertain" | "locked";
type Filter = "todas" | "vencidas" | "avencer" | "marcadas";
type Done = {
  readonly result: SettlementBatchResult;
  readonly attempt: BatchAttempt;
  readonly verifyCurrent: boolean;
  readonly cheques: readonly (Cheque | null)[] | null;
  readonly statement: Awaited<ReturnType<typeof readBatchEntries>> | null;
  readonly failed: boolean;
};

/** A janela já aberta com um grupo pronto (ex.: as contas de uma fatura do cartão da frota), que a pessoa ainda pode mudar. */
export type BatchPreset = {
  readonly direction: FinancialTitleDirection;
  readonly yardId: string;
  readonly titleIds: readonly string[];
  readonly note: string;
};

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export function BaixaAgrupadaModal({
  context,
  accounts,
  history,
  lists,
  access,
  listsFiltered,
  preset,
  cashBoard,
  onCash,
  reverseEntry,
  onChanged,
  onClose,
}: {
  readonly context: FinanceApiContext;
  readonly accounts: readonly FinancialAccount[];
  readonly history: HistoryOptions;
  readonly lists: Readonly<Record<FinancialTitleDirection, TitleList>>;
  readonly access: BatchAccess;
  /** A lista do Financeiro está com filtro de classificação: a janela mostra só o que passou por ele. */
  readonly listsFiltered: boolean;
  readonly preset?: BatchPreset;
  readonly cashBoard: FinanceCashBoard;
  readonly onCash: (yardId?: string) => void;
  readonly reverseEntry?: ReverseEntry;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const { session } = useAuth();
  const { can } = usePermissions();
  const canReadYards = can("yard:read");
  const storageKey = attemptKey(context.tenantId, session?.user.id);

  const [pending, setPending] = useState(() => readAttempts(storageKey));
  const [phase, setPhase] = useState<Phase>(pending.length > 0 ? "uncertain" : "idle");
  const [view, setView] = useState<"nova" | "feitas">("nova");
  const [step, setStep] = useState<"marcar" | "pagar">("marcar");
  const [direction, setDirection] = useState<FinancialTitleDirection>(() => preset?.direction ?? BATCH_SIDES.find((side) => canOpenBatch(access, side)) ?? "receivable");
  const [pickedYardId, setPickedYardId] = useState(preset?.yardId ?? "");
  const [filter, setFilter] = useState<Filter>("todas");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [selected, setSelected] = useState<readonly string[]>(() => preset?.titleIds.slice(0, MAX_BATCH_PAYMENTS) ?? []);
  const [fresh, setFresh] = useState<readonly FinancialTitle[]>([]);
  const [lines, setLines] = useState<Readonly<Record<string, LineDraft>>>({});
  const [common, setCommon] = useState<CommonDraft>(() => ({ method: "pix", accountId: "", categoryId: "", date: localIsoDate() }));
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cashClosed, setCashClosed] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [reversed, setReversed] = useState<ReadonlySet<string>>(new Set());
  const [yardNames, setYardNames] = useState<Readonly<Record<string, string>>>({});
  const actionId = useRef(newClientActionId());
  // Trava síncrona: dois cliques no mesmo instante não viram dois envios.
  const busy = useRef(false);
  const latestAccess = useRef(access);
  const latestCan = useRef(can);
  useLayoutEffect(() => {
    latestAccess.current = access;
    latestCan.current = can;
  }, [access, can]);

  useEffect(() => {
    if (!canReadYards) return;
    let current = true;
    void readAllPages((page) => listYardsFromApi(context, page)).then((data) => {
      if (current) setYardNames(Object.fromEntries(data.items.map((yard) => [yard.id, yard.name])));
    });
    return () => {
      current = false;
    };
  }, [context, canReadYards]);

  const list = lists[direction];
  const canStart = canOpenBatch(access, direction);
  const canCheque = canSendBatch(access, direction, true);
  const open = useMemo(() => list.items.filter(canSettle), [list.items]);
  const yardIds = useMemo(() => [...new Set(open.flatMap((title) => (title.yardId ? [title.yardId] : [])))], [open]);
  const yardName = (yardId: string | null): string => {
    if (!yardId) return "Sem pátio";
    const known = yardNames[yardId] ?? cashBoard.lines.find((line) => line.yardId === yardId)?.yardName;
    if (known) return known;
    const position = yardIds.indexOf(yardId);
    return yardIds.length > 1 && position >= 0 ? `Pátio ${position + 1} (nome indisponível)` : "Pátio (nome indisponível)";
  };
  const yardId = yardIds.includes(pickedYardId) ? pickedYardId : yardIds.length === 1 ? yardIds[0] : "";
  const inYard = open.filter((title) => yardId !== "" && title.yardId === yardId);
  const marked = selected.filter((id) => inYard.some((title) => title.id === id));
  const withoutYard = open.filter((title) => !title.yardId).length;
  const byFilter: Readonly<Record<Filter, readonly FinancialTitle[]>> = {
    todas: inYard,
    vencidas: inYard.filter((title) => title.overdue),
    avencer: inYard.filter((title) => !title.overdue),
    marcadas: inYard.filter((title) => marked.includes(title.id)),
  };
  const visible = byFilter[filter].filter((title) => titleMatchesSearch(title, search));

  const activeAccounts = accounts.filter((account) => account.active);
  const accountName = (accountId: string) => accounts.find((account) => account.id === accountId)?.name ?? "Conta não listada";
  const labels = Object.fromEntries(BATCH_SIDES.flatMap((side) =>
    canConsultBatchTitles(access, side) ? lists[side].items.map((title) => [title.id, titleLabel(title)] as const) : [],
  ));

  const prepared = fresh.map((title) => ({ title, parts: partsFor(title, lines[title.id] ?? EMPTY_LINE, common) }));
  const payments = prepared.flatMap((item) => (typeof item.parts === "string" ? [] : item.parts));
  const incomplete = prepared.some((item) => typeof item.parts === "string");
  const tooMany = payments.length > MAX_BATCH_PAYMENTS;
  const cashAccountKey = direction === "receivable" && step === "pagar" && view === "nova"
    ? [...new Set(payments.filter((part) => part.payment_method === "cash").map((part) => part.account_id))].sort().join(",")
    : "";
  const canReadCash = can("financial_entries:read");
  const [cashCheck, setCashCheck] = useState<{
    context: FinanceApiContext; yardId: string; accounts: string; closed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!canReadCash || !yardId || !cashAccountKey) return;
    const request = new AbortController();
    setCashCheck(null);
    void hasClosedCashAccount(context, yardId, cashAccountKey.split(","), request.signal).then((closed) => {
      if (!request.signal.aborted) setCashCheck({ context, yardId, accounts: cashAccountKey, closed });
    }, () => {
      // Sem leitura confirmada, a resposta da baixa continua sendo a autoridade.
    });
    return () => request.abort();
  }, [context, yardId, cashAccountKey, canReadCash]);
  const hasCheque = fresh.some((title) => lines[title.id]?.mode === "cheque");
  const canConfirm = canSendBatch(access, direction, hasCheque);
  const checkedClosed = canReadCash && cashCheck?.context === context && cashCheck.yardId === yardId
    && cashCheck.accounts === cashAccountKey && cashCheck.closed;
  const cashWarning = cashClosed || checkedClosed;

  function restart() {
    setSelected([]);
    setOpenId(null);
    setFresh([]);
    setLines({});
    setMessage(null);
    setNotice(null);
    setCashClosed(false);
    setStep("marcar");
  }

  function toggle(titleId: string, on: boolean) {
    setMessage(null);
    if (on && marked.length >= MAX_BATCH_PAYMENTS) {
      setMessage(`Cada baixa leva no máximo ${MAX_BATCH_PAYMENTS} pagamentos. Registre estas e faça outra em seguida.`);
      return;
    }
    setSelected(on ? [...marked, titleId] : marked.filter((id) => id !== titleId));
  }

  /** Relê as parcelas marcadas; só com a resposta a distribuição volta a valer. */
  async function reread(before: readonly FinancialTitle[]): Promise<boolean> {
    if (!canConsultBatchTitles(latestAccess.current, direction)) return false;
    setPhase("reading");
    try {
      const titles = (await rereadTitles(context, marked)).filter((title) => canSettle(title) && title.yardId === yardId && title.direction === direction);
      if (!canConsultBatchTitles(latestAccess.current, direction)) {
        setPhase("idle");
        return false;
      }
      const changed = titles.filter((title) => before.some((old) => old.id === title.id && titleBalance(old) !== titleBalance(title)));
      const gone = marked.length - titles.length;
      setFresh(titles);
      setSelected(titles.map((title) => title.id));
      setLines((current) => Object.fromEntries(titles.flatMap((title) => (current[title.id] ? [[title.id, changed.includes(title) ? { ...current[title.id], firstText: "" } : current[title.id]]] : []))));
      const news = [
        ...(gone > 0 ? [`${plural(gone, "parcela saiu", "parcelas saíram")} do grupo: já não ${gone === 1 ? "está" : "estão"} em aberto neste pátio.`] : []),
        ...(changed.length > 0 ? [`O saldo mudou em ${changed.map(titleLabel).join(", ")}. Confira a distribuição.`] : []),
      ];
      setNotice(news.length > 0 ? news.join(" ") : null);
      setStep(titles.length > 0 ? "pagar" : "marcar");
      setPhase("idle");
      return true;
    } catch {
      setPhase("locked");
      return false;
    }
  }

  async function goToPay() {
    if (busy.current || marked.length === 0 || !canOpenBatch(latestAccess.current, direction)) return;
    busy.current = true;
    setMessage(null);
    const read = await reread([]);
    if (!read) {
      setPhase("idle");
      setMessage("Não foi possível conferir os saldos agora. Tente de novo.");
    }
    busy.current = false;
  }

  async function showResult(result: SettlementBatchResult, sent: BatchAttempt, verifyCurrent: boolean) {
    const canReadEntries = canViewCompletedBatches(latestAccess.current, batchTitleDirection(sent.body.direction));
    const canReadCheques = verifyCurrent && latestCan.current("cheques:read");
    const summary: Done = { result, attempt: sent, verifyCurrent, cheques: null, statement: null, failed: !canReadEntries };
    setDone(summary);

    await Promise.all([
      (canReadEntries ? readBatchEntries(context, result.entryIds, sent.body.direction) : Promise.resolve(null))
        .then((statement) => setDone((current) => current?.result === result ? { ...current, statement } : current))
        .catch(() => setDone((current) => current?.result === result ? { ...current, failed: true } : current)),
      (canReadCheques ? readBatchCheques(context, result.chequeIds) : Promise.resolve(result.chequeIds.map(() => null)))
        .then((cheques) => setDone((current) => current?.result === result ? { ...current, cheques } : current)),
    ]);
  }

  async function send(sent: BatchAttempt, resending: boolean) {
    const side = batchTitleDirection(sent.body.direction);
    const allowed = resending ? canResendBatch(latestAccess.current, side, sent.body) : canSendBatch(latestAccess.current, side, hasCheque);
    if (busy.current || !allowed) return;
    if (!keepAttempt(storageKey, sent)) {
      setMessage(resending
        ? "A conferência não foi enviada. O navegador não conseguiu guardar os dados do envio."
        : "A baixa não foi feita porque o navegador não conseguiu guardar os dados necessários para o envio.");
      return;
    }
    busy.current = true;
    setMessage(null);
    setNotice(null);
    setCashClosed(false);
    setPhase("sending");
    try {
      const submission = await submitSettlementBatch(context, sent.body, resending);
      if (submission.outcome === "uncertain") {
        const saved = readAttempts(storageKey);
        setPending(saved.some((attempt) => attempt.body.client_action_id === sent.body.client_action_id) ? saved : [...saved, sent]);
        setPhase("uncertain");
        if (submission.error?.reason === "direction_forbidden") onChanged();
        return;
      }

      clearAttempt(storageKey, sent.body.client_action_id);
      setPending(readAttempts(storageKey));
      if (submission.outcome === "recorded") {
        setPhase("idle");
        actionId.current = newClientActionId();
        onChanged();
        await showResult(submission.result, sent, resending || submission.result.replayed);
        return;
      }

      const reason = submission.error.reason;
      const invalidCategory = reason === "invalid_financial_category_reference" && submission.error.status === 400;
      const hasDraft = fresh.length > 0 && actionId.current === sent.body.client_action_id;
      if (resending && !hasDraft) restart();
      setMessage(batchErrorMessage(submission.error));
      setCashClosed(reason === "cash_session_required");
      actionId.current = reason === "client_action_collision" || invalidCategory ? newClientActionId() : sent.body.client_action_id;
      if (invalidCategory) setCommon((current) => ({ ...current, categoryId: "" }));
      if (hasDraft && canConsultBatchTitles(latestAccess.current, side)) {
        if (reason === "direction_forbidden") onChanged();
        await reread(fresh);
      } else {
        setPhase("idle");
        onChanged();
      }
    } finally {
      busy.current = false;
    }
  }

  function confirm() {
    if (!canSendBatch(latestAccess.current, direction, hasCheque) || phase !== "idle" || incomplete || tooMany || prepared.length === 0 || !common.date) return;
    void send(
      {
        body: {
          yard_id: yardId,
          client_action_id: actionId.current,
          occurred_at: common.date,
          direction: direction === "receivable" ? "in" : "out",
          titles: prepared.map((item) => ({ financial_title_id: item.title.id, parts: item.parts as readonly SettlementBatchPart[] })),
        },
        yardName: yardName(yardId),
        labels: Object.fromEntries(fresh.map((title) => [title.id, titleLabel(title)])),
      },
      false,
    );
  }

  const shell = (children: ReactNode) => (
    <Modal title="Baixa agrupada" open size="lg" onClose={phase === "sending" ? undefined : onClose}>
      <div className="baixa-agrupada">{children}</div>
    </Modal>
  );

  const reverseFor = (entry: FinancialEntry): ReverseEntry | undefined => {
    const side = batchTitleDirection(entry.direction);
    const hasTitle = entry.titleId != null;
    if (!reverseEntry || !canReverseBatchEntry(access, side, hasTitle)) return undefined;
    return (entryId, reason) => {
      if (!canReverseBatchEntry(latestAccess.current, side, hasTitle)) {
        return Promise.reject(new Error("Seu perfil não tem mais acesso para estornar este lançamento."));
      }
      return reverseEntry(entryId, reason);
    };
  };

  if (done) {
    const { result, statement } = done;
    const cheques = result.chequeIds.length;
    const canReadCheques = can("cheques:read");
    const side = batchTitleDirection(done.attempt.body.direction);
    const canReadEntries = canViewCompletedBatches(access, side);
    const canReadTitles = canConsultBatchTitles(access, side);
    return shell(
      <>
        <div className="ui-alert" role="status">
          <CheckCircle2 size={16} aria-hidden="true" /> {result.replayed ? "Esta baixa já estava registrada. Nada foi lançado em dobro." : `Baixa registrada em ${done.attempt.yardName}.`}
          {!done.verifyCurrent && cheques > 0 ? ` ${plural(cheques, "cheque", "cheques")} aguardando compensação: ${cheques === 1 ? "a parcela dele" : "as parcelas deles"} só baixa${cheques === 1 ? " quando compensar" : "m quando compensarem"}.` : ""}
        </div>
        {done.verifyCurrent && cheques > 0 && (canReadCheques && done.cheques === null ? (
          <div className="pat-skel baixa-agrupada__espera" aria-busy="true" aria-label="Conferindo a situação dos cheques" />
        ) : (
          <ul aria-label="Situação dos cheques">
            {result.chequeIds.map((id, index) => {
              const cheque = canReadCheques ? done.cheques?.[index] : null;
              return <li key={id} className="baixa-agrupada__nota">
                {cheque ? "Cheque " + cheque.chequeNumber + ": " + CHEQUE_STATUS_LABELS[cheque.status] : "Situação do cheque não conferida"}
              </li>;
            })}
          </ul>
        ))}
        {canReadEntries && (done.failed ? (
          <p className="ui-alert ui-alert--warning" role="alert">
            A baixa está registrada, mas não foi possível mostrar os lançamentos agora. {UNVERIFIED_STATUS}.{" "}
            <button type="button" className="pat-link" onClick={() => void showResult(result, done.attempt, done.verifyCurrent)}>
              Tentar de novo
            </button>
          </p>
        ) : statement === null ? (
          <>
            <div className="pat-skel baixa-agrupada__espera" aria-busy="true" aria-label="Lendo a baixa registrada" />
            <p className="baixa-agrupada__nota" role="status">{UNVERIFIED_STATUS}</p>
          </>
        ) : statement.entries.length > 0 ? (
          <BaixaAgrupadaLancamentos
            entries={statement.entries}
            statusOf={batchEntryStatus(statement.reversals, reversed)}
            labelOf={(id) => (id && canReadTitles ? (done.attempt.labels[id] ?? labels[id]) : undefined) ?? "Parcela"}
            accountName={accountName}
            reverseFor={reverseFor}
            onReversed={(entryId) => {
              setReversed((current) => new Set([...current, entryId]));
              onChanged();
            }}
          />
        ) : null)}
        <div className="baixa-agrupada__pe">
          <div className="baixa-agrupada__acoes">
            {(pending.length > 0 || BATCH_SIDES.some((side) => canOpenBatch(access, side))) ? <button
              type="button"
              className="pat-btn"
              onClick={() => {
                const saved = readAttempts(storageKey);
                setPending(saved);
                setPhase(saved.length > 0 ? "uncertain" : "idle");
                setDone(null);
                restart();
              }}
            >
              {pending.length > 0 ? "Conferir baixas pendentes" : "Fazer outra baixa"}
            </button> : null}
            <button type="button" className="pat-btn pat-btn--primary" onClick={onClose}>
              Fechar
            </button>
          </div>
        </div>
      </>,
    );
  }

  if (pending.length > 0) {
    const canCheck = (attempt: BatchAttempt) => canResendBatch(access, batchTitleDirection(attempt.body.direction), attempt.body);
    const checkButton = (attempt: BatchAttempt) => (
      <button type="button" className="pat-btn pat-btn--primary" disabled={phase === "sending"} onClick={() => void send(attempt, true)}>
        {phase === "sending" ? "Conferindo…" : "Conferir e concluir"}
      </button>
    );
    const describe = (attempt: BatchAttempt) => {
      const names = attempt.body.titles.map((item) => attempt.labels[item.financial_title_id] ?? "Parcela");
      const operation = attempt.body.direction === "in" ? "recebimento" : "pagamento";
      return attempt.yardName + " · " + operation + " de " + formatDueDate(attempt.body.occurred_at)
        + " · " + plural(names.length, "parcela", "parcelas") + ": " + names.join(", ");
    };
    const only = pending.length === 1 ? pending[0] : undefined;
    const noAccess = "Seu perfil não tem acesso para conferir esta baixa. O envio continua guardado.";
    return shell(
      <>
        {only && !canCheck(only) ? (
          <p className="ui-alert ui-alert--warning" role="alert">{noAccess}</p>
        ) : (
          <div className="ui-alert ui-alert--warning" role="alert">
            <strong>{only ? "Não deu para confirmar se a baixa foi gravada." : "Não deu para confirmar se estas baixas foram gravadas."}</strong>
            <p>Ao continuar, o mesmo envio é repetido: se ele já foi gravado, a tela mostra a baixa que existe. Nada é lançado em dobro.</p>
          </div>
        )}
        {message && <p className="ui-alert ui-alert--warning" role="alert">{message}</p>}
        {only ? (canCheck(only) && <p className="baixa-agrupada__nota">{describe(only)}</p>) : (
          <ul aria-label="Baixas pendentes de conferência">
            {pending.map((attempt) => (
              <li key={attempt.body.client_action_id} className="baixa-agrupada__nota">
                {canCheck(attempt) ? <>{describe(attempt)} {checkButton(attempt)}</> : noAccess}
              </li>
            ))}
          </ul>
        )}
        <div className="baixa-agrupada__pe">
          <div className="baixa-agrupada__acoes">
            <button type="button" className="pat-btn" disabled={phase === "sending"} onClick={onClose}>
              Deixar para depois
            </button>
            {only && canCheck(only) && checkButton(only)}
          </div>
        </div>
      </>,
    );
  }

  const canReadEntries = canViewCompletedBatches(access, direction);
  const availableSides = BATCH_SIDES.filter((side) => canOpenBatch(access, side));
  const tabs = (
    <div className="pat-os-tabs" role="group" aria-label="Baixa agrupada">
      {(["nova", "feitas"] as const).filter((key) => key === "nova" ? availableSides.length > 0 : canReadEntries).map((key) => (
        <button key={key} type="button" aria-pressed={view === key} className={view === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => setView(key)}>
          {key === "nova" ? "Nova baixa" : "Baixas feitas"}
        </button>
      ))}
    </div>
  );

  if (view === "feitas" && canReadEntries) {
    return shell(
      <>
        {tabs}
        <BaixasAgrupadasFeitas context={context} canReadCheques={can("cheques:read")} yardName={yardName} labelOf={(id) => (id ? labels[id] : undefined) ?? "Parcela fora da lista carregada"} accountName={accountName} reverseFor={reverseFor} onChanged={onChanged} />
      </>,
    );
  }

  const directionTabs = (
    <div className="pat-os-tabs" role="group" aria-label="Tipo de parcela">
      {availableSides.map((side) => (
        <button
          key={side}
          type="button"
          aria-pressed={direction === side}
          className={direction === side ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
          onClick={() => {
            if (direction === side || !canOpenBatch(latestAccess.current, side) || busy.current) return;
            setDirection(side);
            restart();
            setPhase("idle");
          }}
        >
          {side === "receivable" ? "A receber" : "A pagar"}
        </button>
      ))}
    </div>
  );

  if (!canStart) {
    return shell(
      <>
        {tabs}
        {directionTabs}
        <p className="ui-alert ui-alert--warning" role="alert">Seu perfil não tem acesso para registrar baixa deste tipo.</p>
      </>,
    );
  }

  if (step === "pagar") {
    const locked = phase !== "idle";
    return shell(
      <>
        {notice ? (
          <p className="ui-alert ui-alert--info" role="status">
            {notice}
          </p>
        ) : null}
        <fieldset disabled={locked} aria-label={`${yardName(yardId)} · ${direction === "receivable" ? "a receber" : "a pagar"}`} style={{ display: "contents" }}>
          <BaixaAgrupadaDistribuir
            key={fresh.map((title) => title.id).join("|")}
            titles={fresh}
            lines={lines}
            common={common}
            accounts={activeAccounts}
            history={history}
            canCheque={canCheque}
            incoming={direction === "receivable"}
            onCommon={(next) => {
              setCommon(next);
              setCashClosed(false);
            }}
            onLine={(titleId, next) => {
              setLines((current) => ({ ...current, [titleId]: next }));
              setCashClosed(false);
            }}
          />
        </fieldset>
        <div className="baixa-agrupada__pe">
          {message ? (
            <div className="ui-alert ui-alert--danger" role="alert">
              {message}
            </div>
          ) : null}
          {phase === "locked" ? (
            <p className="ui-alert ui-alert--warning" role="alert">
              Não foi possível reler os saldos. O registro fica travado até a conferência.
            </p>
          ) : null}
          {cashWarning && !message ? <p className="ui-alert ui-alert--warning">Há conta selecionada sem caixa aberto. Confira o caixa da conta que vai receber em dinheiro.</p> : null}
          <div className="baixa-agrupada__acoes">
            <span className="baixa-agrupada__nota">
              {tooMany ? `São ${payments.length} pagamentos; o máximo é ${MAX_BATCH_PAYMENTS}. Volte e marque menos parcelas.` : `${plural(fresh.length, "parcela", "parcelas")} · ${yardName(yardId)}. O sistema confere o total antes de gravar.`}
            </span>
            {cashWarning && cashBoard.enabled ? (
              <button type="button" className="pat-btn" disabled={locked} onClick={() => onCash(yardId)}>
                Abrir o Caixa
              </button>
            ) : null}
            <button
              type="button"
              className="pat-btn"
              disabled={locked}
              onClick={() => {
                setStep("marcar");
                setMessage(null);
                setNotice(null);
                setCashClosed(false);
              }}
            >
              Voltar
            </button>
            {phase === "locked" ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => void reread(fresh)}>
                Conferir de novo
              </button>
            ) : canConfirm ? (
              <button type="button" className="pat-btn pat-btn--primary" disabled={locked || incomplete || tooMany || !common.date} onClick={confirm}>
                {phase === "sending" ? "Registrando…" : phase === "reading" ? "Conferindo…" : "Confirmar baixa"}
              </button>
            ) : <p className="ui-alert ui-alert--warning" role="alert">Seu perfil não tem acesso para registrar cheques. Escolha outro meio de pagamento.</p>}
          </div>
        </div>
      </>,
    );
  }

  const columns: readonly DenseColumn<FinancialTitle>[] = [
    {
      key: "marca",
      header: "",
      width: 48,
      render: (title) => (
        <label className="baixa-agrupada__marca" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <input type="checkbox" aria-label={`Marcar ${titleLabel(title)}`} checked={marked.includes(title.id)} onChange={(event) => toggle(title.id, event.target.checked)} />
        </label>
      ),
    },
    { key: "parcela", header: "Parcela", width: "50%", render: titleLabel },
    { key: "vencimento", header: "Vencimento", width: "18%", tabular: true, render: (title) => `${formatDueDate(title.dueDate)}${title.overdue ? " · vencida" : ""}` },
    { key: "saldo", header: "Saldo", width: "20%", align: "right", tabular: true, render: (title) => formatBRL(title.openBalance) },
  ];
  const failed = list.source === "fallback" && list.items.length === 0;

  return shell(
    <>
      {tabs}
      {preset ? <p className="baixa-agrupada__nota">{preset.note}</p> : null}
      <div className="baixa-agrupada__barra">
        {directionTabs}
        <label className="ui-field">
          <span>Pátio</span>
          <select
            className="ui-input"
            name="patio"
            value={yardId}
            onChange={(event) => {
              setPickedYardId(event.target.value);
              restart();
            }}
          >
            <option value="">{yardIds.length === 0 ? "Nenhum pátio com parcela em aberto" : "Escolha o pátio"}</option>
            {yardIds.map((id) => (
              <option key={id} value={id}>
                {yardName(id)}
              </option>
            ))}
          </select>
        </label>
        <label className="ui-field">
          <span>Buscar</span>
          <input className="ui-input" type="search" name="busca" placeholder="Documento ou cliente" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      </div>
      {yardId ? (
        <div className="baixa-agrupada__barra">
          <div className="financeiro-bc__blocks" role="group" aria-label="Filtrar as parcelas">
            {(
              [
                ["todas", "Em aberto"],
                ["vencidas", "Vencidas"],
                ["avencer", "A vencer"],
                ["marcadas", "Marcadas"],
              ] as const
            ).map(([key, label]) => (
              <FilterBlock
                key={key}
                label={label}
                count={byFilter[key].length}
                pressed={filter === key}
                onClick={() => {
                  setFilter(filter === key ? "todas" : key);
                  setOpenId(null);
                }}
              />
            ))}
          </div>
        </div>
      ) : null}
      {list.loading && list.items.length === 0 ? (
        <div className="pat-skel baixa-agrupada__espera" aria-busy="true" aria-label="Carregando as parcelas" />
      ) : failed ? (
        <StatePanel tone="error" title="Não foi possível carregar as parcelas" detail="A consulta falhou. Nada foi alterado. Feche a janela e tente de novo." />
      ) : !yardId ? (
        <StatePanel tone="empty" title={yardIds.length === 0 ? "Nenhuma parcela em aberto com pátio" : "Escolha o pátio"} detail="Cada baixa agrupada reúne parcelas do mesmo pátio e do mesmo tipo." />
      ) : visible.length === 0 ? (
        <StatePanel tone="empty" title="Nenhuma parcela para este filtro" detail="Troque o filtro ou a busca para ver outras parcelas em aberto." />
      ) : (
        <PagedRows rows={visible} resetKey={`${direction}|${yardId}|${filter}|${search}`} onPageChange={() => setOpenId(null)} rangeLabel={(start, end, total) => `${start}–${end} de ${plural(total, "parcela", "parcelas")}`}>
          {(rows) => (
            <div className="baixa-agrupada__lista baixa-agrupada__lista--marcar">
              <DenseTable
                columns={columns}
                rows={rows}
                keyForRow={(title) => title.id}
                sort={null}
                onSort={() => undefined}
                onRowClick={(title) => setOpenId((current) => (current === title.id ? null : title.id))}
                expandedKey={openId}
                cellTitle={(title, key) => (key === "parcela" ? titleLabel(title) : undefined)}
                renderDetail={(title) => <ParcelaDetalhe title={title} />}
              />
            </div>
          )}
        </PagedRows>
      )}
      <div className="baixa-agrupada__pe">
        {message ? (
          <div className="ui-alert ui-alert--danger" role="alert">
            {message}
          </div>
        ) : null}
        {notice ? (
          <p className="ui-alert ui-alert--info" role="status">
            {notice}
          </p>
        ) : null}
        {withoutYard > 0 || listsFiltered || list.hasMore ? (
          <p className="baixa-agrupada__nota">
            {withoutYard > 0 ? `${plural(withoutYard, "parcela em aberto sem pátio não entra", "parcelas em aberto sem pátio não entram")} na baixa agrupada. ` : ""}
            {listsFiltered ? "A lista segue o filtro de classificação do Financeiro. " : ""}
            {list.hasMore ? (
              <button type="button" className="pat-link" disabled={list.loadingMore} onClick={() => {
                if (canConsultBatchTitles(latestAccess.current, direction)) void list.loadMore();
              }}>
                {list.loadingMore ? "Carregando…" : `Carregar mais (${list.items.length} de ${list.total} títulos lidos)`}
              </button>
            ) : null}
          </p>
        ) : null}
        <div className="baixa-agrupada__acoes">
          <span className="baixa-agrupada__nota" role="status">
            {marked.length === 0 ? "Nenhuma parcela marcada" : plural(marked.length, "parcela marcada", "parcelas marcadas")}
          </span>
          <button type="button" className="pat-btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="pat-btn pat-btn--primary" disabled={marked.length === 0 || phase !== "idle"} onClick={() => void goToPay()}>
            {phase === "reading" ? "Conferindo saldos…" : "Continuar"}
          </button>
        </div>
      </div>
    </>,
  );
}

function ParcelaDetalhe({ title }: { readonly title: FinancialTitle }) {
  const fields: readonly (readonly [string, string])[] = [
    ["Parcela", titleLabel(title)],
    ["Vencimento", formatDueDate(title.dueDate)],
    ["Valor", formatBRL(title.amount)],
    ["Já pago", formatBRL(title.paidAmount)],
    ["Abatimento", formatBRL(title.abatementAmount ?? 0)],
    ...(title.legacyDifferenceAmount ? ([["Diferença do sistema antigo", formatBRL(title.legacyDifferenceAmount)]] as const) : []),
    ["Saldo", formatBRL(title.openBalance)],
    ...(title.description ? ([["Descrição", title.description]] as const) : []),
  ];
  return (
    <div className="pat-ab-detail-actions">
      {fields.map(([label, value]) => (
        <span key={label} className="pat-ab-detail-field">
          <span className="pat-ab-detail-label">{label}</span>
          <span className="pat-ab-detail-val">{value}</span>
        </span>
      ))}
    </div>
  );
}
