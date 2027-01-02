import { AlertTriangle, Scale, Wallet, Warehouse } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";

import { canAccessYardCash } from "../../../../layouts/appSidebarNav";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import { normalizePlate } from "../../../stock-custody/stock-custody.service";
import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Skeleton, Tabs } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { CaixaPatioModal } from "../../release/cash/CaixaPatioModal";
import { cashDay, cashRefusalMessage, isOtherDay } from "../../release/cash/yard-cash-session.adapter";
import type { YardCashLine, YardCashOther } from "../../release/cash/yard-cash-session.types";
import { formatMoney } from "../../charges/charges.adapter";
import { ReciboQuitacao } from "../../release/components/ReciboQuitacao";
import type { ReleaseApiContext } from "../../release/release.types";
import { attemptsKey, readAttempts, type CashAttempt } from "../cash-attempts";
import { cashToday, isSamePerson, pastCashDay } from "../cash-page.adapter";
import { fetchCashDay, cashFiltersFromSearch, searchFromCashFilters } from "../cash-page.service";
import type { CashDayReport, CashDayTotals, CashFilters, CashHistory, CashHistoryFilters, CashMovement, CashSource, CashToReview, DrawerKind, PendingCashOuts } from "../cash-page.types";
import type { CashNotice } from "../../release/cash/useYardCashSession";
import { Aviso } from "../components/CaixaJanela";
import { CaixaAcoes } from "../components/CaixaAcoes";
import { CaixasAnteriores, DEFAULT_CASH_HISTORY } from "../components/CaixasAnteriores";
import { CaixaBlocos, FaixaPorForma, ResumoPorPessoa } from "../components/CaixaBlocos";
import { EstornoSaidaModal } from "../components/EstornoSaidaModal";
import { LimiteSaidaCaixa } from "../components/LimiteSaidaCaixa";
import { MovimentoDoDia, type MovimentoDoDiaProps } from "../components/MovimentoDoDia";
import { MeusPedidos } from "../components/MeusPedidos";
import { CASH_OUT_LABELS, Comprovante, PendenciasAutorizacao } from "../components/PendenciasAutorizacao";
import { PatioPorPatio } from "../components/PatioPorPatio";
import { ReceberPorPlaca } from "../components/ReceberPorPlaca";
import { SaidaCaixaModal } from "../components/SaidaCaixaModal";
import { useCashPage } from "../useCashPage";


// B-PAGINA-DO-CAIXA F2 — "Caixa", no menu Pátios: o dia do caixa do pátio. Telas-modelo: `WorkOrdersPage` (blocos que
// filtram e linha que abre o detalhe) e `StockCustodyPage` (dados do servidor). Abrir e fechar usam a mesma janela de
// Liberações (`CaixaPatioModal`); aqui nada é somado.

export function CaixaPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<ReleaseApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );
  if (!activeContext) return null;
  // Outra organização é outro caixa: a tela nasce de novo, sem dado da anterior.
  return <CaixaViva key={activeContext.tenantId} context={context} />;
}

/** A linha que acabou de nascer no servidor e deve aparecer aberta: a do veículo recebido, a da saída paga ou a da entrada avulsa. */
type CashTab = "hoje" | "anteriores" | "patios";

type Awaited = { readonly since: string; readonly processId?: string; readonly entryId?: string };

function CaixaViva({ context }: { readonly context: ReleaseApiContext }) {
  const { session } = useAuth();
  const { can } = usePermissions();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => cashFiltersFromSearch(params), [params]);
  const tabParam = params.get("aba");
  const tab = tabParam === "anteriores" || tabParam === "patios" ? tabParam : "hoje";
  const [historyState, setHistoryState] = useState<{ readonly yardId: string | undefined; readonly filters: CashHistoryFilters } | null>(null);
  const historyFilters = historyState && historyState.yardId === filters.yardId ? historyState.filters : DEFAULT_CASH_HISTORY;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [opened, setOpened] = useState<YardCashLine | null>(null);
  const [receipt, setReceipt] = useState<{ readonly processId: string; readonly receiptId: string } | null>(null);
  const [openedNotice, setOpenedNotice] = useState<CashNotice | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [drawer, setDrawer] = useState<{ readonly kind: DrawerKind; readonly line: YardCashLine; readonly attempt: CashAttempt | null } | null>(null);
  const attemptsAt = attemptsKey(context.tenantId, session?.user.id);
  const [attempts, setAttempts] = useState(() => readAttempts(attemptsAt));
  useEffect(() => setAttempts(readAttempts(attemptsAt)), [attemptsAt]);
  const [reversing, setReversing] = useState<CashMovement | null>(null);
  const [awaited, setAwaited] = useState<Awaited | null>(null);
  const compact = useNarrowScreen("(max-width: 1180px)");
  const mobile = useNarrowScreen("(max-width: 600px)");
  useDayTurn();
  const canPayOut = can("charging:cash_out"); // CASH_OUT_GATE
  const canSeePhoto = can("charging:settle") && can("screen:impound_settlement"); // ATTACHMENT_READ_GATE
  const canCashIn = canPayOut && can("charging:settle") && can("screen:impound_settlement"); // CASH_IN_GATE
  const canApprove = can("charging:cash_out_approve");
  // Conferir a diferença (F4): o MESMO predicado da rota POST /yard-cash-sessions/:id/review; sem ele a ação não aparece.
  const canReview = can("charging:settle") && can("screen:impound_settlement") && can("screen:patios.cash") && can("charging:reverse_settlement"); // REVIEW_GATE
  const { board, day, history, review, reviewUpdatedAt, pending, limit, totals, refresh, refreshBoard, refreshDay, refreshHistory } = useCashPage(context, filters, historyFilters, canApprove);

  const go = useCallback((next: CashFilters, nextTab: CashTab = tab) => {
    if (next.yardId !== filters.yardId) setHistoryState(null);
    setExpandedId(null);
    const search = searchFromCashFilters(next);
    if (nextTab !== "hoje") search.set("aba", nextTab);
    setParams(search, { replace: true });
  }, [filters.yardId, setParams, tab]);
  const paletteSource = useCallback(async (term: string) => {
    const plate = normalizePlate(term);
    if (!plate) return [];
    const found = await fetchCashDay(context, { ...filters, plate, offset: 0 });
    return found.items.slice(0, 8).map((row) => ({
      id: row.id, label: `${row.vehicle?.plate ?? "Sem placa"} · ${formatMoney(row.amount)}`,
      open: () => { go({ ...filters, plate, offset: 0 }, "hoje"); setExpandedId(row.id); },
    }));
  }, [context, filters, go]);
  usePaletteSource(canAccessYardCash(context.permissions ?? []) && tab === "hoje" && board.data !== null && day.data !== null && !board.forbidden && !day.forbidden ? paletteSource : null);

  // O pátio do endereço saiu do alcance (link antigo, outra organização): volta a todos.
  const unknownYard = board.data !== null && filters.yardId !== undefined && !board.data.some((line) => line.yardId === filters.yardId);
  useEffect(() => { if (unknownYard) go({ ...filters, yardId: undefined, offset: 0 }); }, [unknownYard, filters, go]);

  const showNewRow = useCallback((row: Omit<Awaited, "since">) => {
    setAwaited({ ...row, since: new Date().toISOString() });
    // A linha nova está no começo do dia, sem filtro: um filtro de antes a esconderia.
    if (tab !== "hoje" || filters.method !== undefined || filters.plate !== undefined || filters.offset > 0) go({ ...filters, method: undefined, plate: undefined, offset: 0 }, "hoje");
    void refresh();
  }, [filters, go, refresh, tab]);
  // Só uma leitura feita depois do registro serve: a de antes pode trazer outro pagamento do mesmo veículo.
  useEffect(() => {
    if (!awaited || !day.data || day.updatedAt === null || day.updatedAt < awaited.since) return;
    const row = day.data.items.find((item) => (awaited.entryId ? item.id === awaited.entryId : item.kind === "settlement" && item.processId === awaited.processId));
    if (row) setExpandedId(row.id);
    setAwaited(null);
  }, [awaited, day.data, day.updatedAt]);
  const yardNames = useMemo(() => new Map((board.data ?? []).map((item) => [item.yardId, item.yardName])), [board.data]);
  /** Um envio sem resposta do mesmo tipo e pátio vem antes de qualquer envio novo, mesmo que o caixa já seja outro. */
  const openDrawer = (kind: DrawerKind, line: YardCashLine) => {
    const attempt = readAttempts(attemptsAt).find((item) => item.kind === kind && item.yardId === line.yardId) ?? null; // UNRESOLVED_FIRST
    setDrawer({ kind, line: attempt ? lineOfAttempt(attempt) : line, attempt });
  };
  const resolveAttempt = (attempt: CashAttempt) => setDrawer({ kind: attempt.kind, line: lineOfAttempt(attempt), attempt });
  const isLive = (line: YardCashLine) => board.data?.some((item) => item.yardId === line.yardId && item.current?.id === line.current?.id) ?? false;
  /** O pátio como o servidor diz agora, enquanto for o mesmo caixa: "deve ter na gaveta" acompanha. */
  const liveLine = (line: YardCashLine) => board.data?.find((item) => item.yardId === line.yardId && item.current?.id === line.current?.id) ?? line;
  const reverseOf = (row: CashMovement) => {
    // Na entrada avulsa o servidor já diz se esta pessoa pode estornar agora.
    if (row.cashIn) return !board.failed && row.cashIn.canReverse ? () => setReversing(row) : null;
    const current = board.data?.find((item) => item.yardId === row.yardId)?.current ?? null;
    // A saída é do caixa aberto agora se foi registrada depois da abertura dele.
    if (!canApprove && !isSamePerson(row.cashOut?.registeredBy ?? null, session?.user.name)) return "not-yours"; // REVERSE_OWN_OR_MANAGER
    return !board.failed && current && new Date(row.at) >= new Date(current.openedAt) ? () => setReversing(row) : null;
  };

  return (
    <>
      <CaixaContent
        canReceive={can("impound:read")} canPayOut={canPayOut} canCashIn={canCashIn} onReceive={() => setReceiving(true)} onDrawer={openDrawer} attempts={canPayOut ? attempts : []} onResolve={resolveAttempt} userName={session?.user.name} reverseOf={canPayOut ? reverseOf : undefined}
        pending={canApprove ? pending : null} limit={canApprove ? limit : null} context={context} onDecided={(entryId) => (entryId ? showNewRow({ entryId }) : void refresh())}
        board={board} day={day} review={review} reviewUpdatedAt={reviewUpdatedAt} totals={totals} filters={filters} expandedId={expandedId} compact={compact} mobile={mobile} now={new Date()}
        tab={tab} history={history} historyFilters={historyFilters} canReview={canReview} onReviewed={() => void refreshHistory()}
        onTab={(next) => go(filters, next)} onHistoryFilters={(next) => setHistoryState({ yardId: filters.yardId, filters: next })}
        onRetryBoard={() => void refreshBoard()} onRetryDay={() => void refreshDay()} onRetryHistory={() => void refreshHistory()}
        onSelectYard={(yardId) => go({ ...filters, yardId, offset: 0 }, "hoje")}
        onMethod={(method) => go({ ...filters, method, offset: 0 }, "hoje")}
        canSeeReceipt={can("screen:financial_receipt_detail")} canOpenProcess={can("impound:read")}
        onFilters={(change) => go({ ...filters, ...change, offset: 0 })} onPage={(offset) => go({ ...filters, offset })}
        onExpand={(id) => setExpandedId((current) => (current === id ? null : id))} onRetry={() => void refresh()} onOpenCash={(line) => { setOpenedNotice(null); setOpened(line); }} openedNotice={openedNotice}
        onCashOutReceipt={canSeePhoto ? setPhoto : undefined}
        onReceipt={(row) => { if (row.processId && row.receiptId) setReceipt({ processId: row.processId, receiptId: row.receiptId }); }}
      />
      {opened ? <CaixaPatioModal key={`${opened.yardId}:${opened.current?.id ?? ""}`} context={context} line={opened} onChanged={() => void refresh()} onOpened={(notice) => { setOpened(null); setOpenedNotice(notice); }} onClose={() => setOpened(null)} /> : null}
      {receiving ? <ReceberPorPlaca context={context} yardId={filters.yardId} yardNames={yardNames} onRegistered={(processId, registered) => (registered ? showNewRow({ processId }) : void refresh())} onClose={() => setReceiving(false)} /> : null}
      {drawer ? (
        <SaidaCaixaModal
          key={`${drawer.kind}:${drawer.line.current?.id ?? ""}:${drawer.attempt?.body.client_action_id ?? ""}`} kind={drawer.kind} line={liveLine(drawer.line)} live={isLive(drawer.line)} stored={drawer.attempt?.body ?? null} context={context} userId={session?.user.id} limit={limit.data}
          onChanged={(answer) => { setAttempts(readAttempts(attemptsAt)); if (answer?.entryId) showNewRow({ entryId: answer.entryId }); else void refresh(); }} onClose={() => setDrawer(null)}
        />
      ) : null}
      {reversing ? <EstornoSaidaModal key={reversing.id} row={reversing} context={context} onChanged={() => void refresh()} onClose={() => setReversing(null)} /> : null}
      {photo ? <Comprovante key={photo} context={context} receiptId={photo} onClose={() => setPhoto(null)} /> : null}
      {receipt ? <ReciboQuitacao key={receipt.receiptId} processId={receipt.processId} receiptId={receipt.receiptId} context={context} onClose={() => setReceipt(null)} /> : null}
    </>
  );
}

/** Redesenha na virada do dia, sem esperar a próxima leitura: o que é de ontem deixa de se chamar "hoje". */
function useDayTurn(): void {
  const [, setToday] = useState(() => cashToday(new Date()));
  useEffect(() => {
    const id = window.setInterval(() => setToday(cashToday(new Date())), 1_000);
    return () => window.clearInterval(id);
  }, []);
}

function useNarrowScreen(media: string): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(media).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia(media);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [media]);
  return narrow;
}

export type CaixaContentProps = {
  readonly board: CashSource<readonly YardCashLine[]>;
  readonly day: CashSource<CashDayReport>;
  readonly review: CashToReview | null;
  readonly reviewUpdatedAt: string | null;
  readonly history: CashSource<CashHistory>;
  readonly historyFilters: CashHistoryFilters;
  /** As permissões da rota de conferência da diferença (F4). */
  readonly canReview: boolean;
  /** A marca mudou ou foi recusada: revalidar pela releitura do histórico. */
  readonly onReviewed: () => void;
  readonly tab: CashTab;
  readonly onTab: (tab: CashTab) => void;
  readonly onHistoryFilters: (filters: CashHistoryFilters) => void;
  readonly onRetryBoard: () => void;
  readonly onRetryDay: () => void;
  readonly onRetryHistory: () => void;
  readonly onSelectYard: (yardId: string) => void;
  readonly onMethod: (method: CashFilters["method"]) => void;
  /** Totais do dia do pátio escolhido; continuam na tela enquanto a lista troca de filtro. */
  readonly totals: CashDayTotals | null;
  readonly filters: CashFilters;
  readonly expandedId: string | null;
  readonly compact?: boolean;
  readonly mobile: boolean;
  readonly now: Date;
  readonly canSeeReceipt: boolean;
  readonly canOpenProcess: boolean;
  readonly onFilters: (change: Partial<Omit<CashFilters, "offset">>) => void;
  readonly onPage: (offset: number) => void;
  readonly onExpand: (id: string) => void;
  readonly onRetry: () => void;
  readonly onOpenCash: (line: YardCashLine) => void;
  /** O caixa que esta pessoa acabou de abrir. */
  readonly openedNotice?: CashNotice | null;
  readonly onReceipt: (movement: CashMovement) => void;
  readonly context: ReleaseApiContext;
  readonly canReceive: boolean;
  readonly canPayOut: boolean;
  readonly canCashIn: boolean;
  readonly onReceive: () => void;
  readonly onDrawer: (kind: DrawerKind, line: YardCashLine) => void;
  readonly reverseOf?: MovimentoDoDiaProps["reverseOf"];
  readonly onCashOutReceipt?: MovimentoDoDiaProps["onCashOutReceipt"];
  /** Envios sem resposta desta pessoa: ficam à vista até o servidor decidir. */
  readonly attempts: readonly CashAttempt[];
  readonly onResolve: (attempt: CashAttempt) => void;
  readonly userName: string | undefined;
  /** Pedidos em espera e limite: null para quem não autoriza. */
  readonly pending: CashSource<PendingCashOuts> | null;
  readonly limit: CashSource<string> | null;
  /** O gestor decidiu; `entryId` é a linha da saída, quando o dinheiro saiu. */
  readonly onDecided: (entryId: string | null) => void;
};

export function CaixaContent(props: CaixaContentProps) {
  const { board, day, review, totals, filters, now, onFilters, onRetry } = props;
  const lines = board.data;
  const line = lines?.length === 1 ? lines[0]! : (lines?.find((item) => item.yardId === filters.yardId) ?? null);
  const forbidden = board.forbidden || day.forbidden;
  const noYard = lines?.length === 0;
  // Sem confirmação do servidor agora, abrir ou fechar esperaria uma resposta que não vem.
  const offline = board.failed;
  const canUseCash = line !== null && !offline && (line.current !== null || line.problem === null);
  const openCash = canUseCash ? () => props.onOpenCash(line) : undefined;
  const multiYard = (lines?.length ?? 0) > 1;
  const activeTab = props.tab === "patios" && !multiYard ? "hoje" : props.tab;
  const past = pastCashDay(day.data?.totals.day, now);
  const tabs = [
    { id: "hoje", label: past ? `Movimento de ${past}` : "Movimento de hoje" },
    { id: "anteriores", label: "Caixas anteriores" },
  ];
  if (multiYard) tabs.push({ id: "patios", label: "Pátio por pátio" });
  const yardNames = useMemo(() => new Map((lines ?? []).map((item) => [item.yardId, item.yardName])), [lines]);
  const yardsShown = activeTab === "patios";
  const reviewShown = activeTab === "anteriores" && props.historyFilters.onlyToReview;
  // Só com o resumo do servidor à vista e sem recusa: senão não há lista para onde levar.
  const showReview = review && !props.history.forbidden ? () => {
    // O número do bloco conta 30 dias: a lista abre no mesmo período.
    props.onHistoryFilters(reviewShown ? { ...props.historyFilters, onlyToReview: false, offset: 0 } : { ...DEFAULT_CASH_HISTORY, onlyToReview: true });
    if (!reviewShown) props.onTab("anteriores");
  } : undefined;

  const actions = lines && lines.length > 0 && !forbidden ? (
    <>
      {lines.length === 1 ? (
        <span className="cx-patio"><Warehouse size={15} aria-hidden="true" /> {lines[0]!.yardName}</span>
      ) : (
        <label className="cx-patio">
          <span className="sr-only">Pátio</span>
          <select className="pat-btn cx-patio__escolha" value={line?.yardId ?? ""} onChange={(event) => onFilters({ yardId: event.target.value || undefined })}>
            <option value="">Todos os pátios</option>
            {lines.map((item) => <option key={item.yardId} value={item.yardId}>{item.yardName}</option>)}
          </select>
        </label>
      )}
      {line && line.current === null ? <CashButton line={line} offline={offline} onOpen={openCash} /> : null}
      <CaixaAcoes line={line} offline={offline} canReceive={props.canReceive} canPayOut={props.canPayOut} canCashIn={props.canCashIn} onReceive={props.onReceive} onDrawer={props.onDrawer} />
      {line && line.current !== null ? <CashButton line={line} offline={offline} onOpen={openCash} /> : null}
    </>
  ) : undefined;

  return (
    <section className="page-stack cx-pagina" data-screen="patios-caixa">
      <PageHeader kicker="PÁTIOS" title="Caixa" subtitle="O que entrou, quem recebeu e quanto deve ter na gaveta." actions={actions} />
      {forbidden ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu acesso não inclui o caixa do pátio. Peça ao administrador." />
      ) : noYard ? (
        <StatePanel tone="empty" title="Nenhum pátio no seu acesso" detail="Peça ao gestor para incluir o seu pátio." />
      ) : (
        <>
          {board.failed && lines ? <StaleDataBanner lastUpdatedAt={board.updatedAt} onRetry={props.onRetryBoard} /> : null}
          {board.failed && !lines ? (
            <div role="alert" className="pat-banner pat-banner--error">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>Não dá para dizer se há caixa aberto. O servidor não respondeu como esperado.</span>
              <button type="button" className="pat-link" onClick={props.onRetryBoard}>Tentar de novo</button>
            </div>
          ) : null}
          {props.openedNotice ? <Aviso notice={props.openedNotice} /> : null}
          {props.attempts.map((attempt) => (
            <Warning key={attempt.body.client_action_id}>
              {`${attempt.kind === "supply" ? "Entrada" : CASH_OUT_LABELS[attempt.kind]} de ${formatMoney(attempt.body.amount)} em ${attempt.yardName} ficou sem resposta. Confirme antes de enviar outra.`}{" "}
              <button type="button" className="pat-link" onClick={() => props.onResolve(attempt)}>Resolver agora</button>
            </Warning>
          ))}
          <CashWarnings lines={line ? [line] : (lines ?? [])} single={line !== null} offline={offline} now={now} onOpenCash={props.onOpenCash} />
          {!lines && !board.failed ? (
            <div className="cx-blocos" aria-busy="true">{[0, 1, 2, 3].map((item) => <div key={item} className="pat-kpi pat-skel"><Skeleton lines={3} /></div>)}</div>
          ) : (
            <CaixaBlocos lines={lines} line={line} totals={totals} review={review} method={filters.method} now={now} boardAt={board.updatedAt} onOpenCash={openCash} onMethod={props.onMethod}
              onShowYards={line === null && multiYard ? () => props.onTab(yardsShown ? "hoje" : "patios") : undefined} yardsShown={yardsShown}
              onShowReview={showReview} reviewShown={reviewShown} />
          )}
          {props.history.failed && (activeTab !== "anteriores" || (review && !props.history.data)) ? (
            review ? (
              // O cartão acima segue exibindo o resumo da última leitura boa; a faixa avisa que está desatualizado e repete SÓ o histórico.
              <StaleDataBanner lastUpdatedAt={props.reviewUpdatedAt} onRetry={props.onRetryHistory} />
            ) : (
              <p className="cx-falha" role="status">Não foi possível carregar as diferenças a conferir. <button type="button" className="pat-link" onClick={props.onRetryHistory}>Tentar de novo</button></p>
            )
          ) : null}
          {activeTab === "hoje" && totals ? <FaixaPorForma totals={totals} now={now} method={filters.method} onMethod={props.onMethod} /> : null}
          {activeTab === "hoje" && totals?.byPerson ? <ResumoPorPessoa people={totals.byPerson} /> : null}
          {props.pending ? <PendenciasAutorizacao source={props.pending} lines={lines ?? []} yardNames={yardNames} showYard={line === null && (lines?.length ?? 0) > 1} context={props.context} userName={props.userName} now={now} onDecided={(answer) => props.onDecided(answer.entryId)} onRetry={onRetry} /> : null}
          {activeTab === "hoje" && day.data?.myCashOuts ? (
            // Quem autoriza já vê os que esperam no quadro acima.
            <MeusPedidos items={day.data.myCashOuts.filter((item) => item.status === "rejected" || !props.pending)} yardNames={yardNames} showYard={line === null && multiYard} now={now} />
          ) : null}
          <div className="ui-card" style={{ minWidth: 0 }}>
            <div className="cx-movimento__barra">
              <Tabs tabs={tabs} active={activeTab} onChange={(id) => props.onTab(id as CashTab)} />
            </div>
            {activeTab === "anteriores" && (
              <CaixasAnteriores key={filters.yardId ?? ""} source={props.history} filters={props.historyFilters} showYard={line === null} compact={props.compact ?? false} mobile={props.mobile}
                context={props.context} canReview={props.canReview} userName={props.userName} onFilters={props.onHistoryFilters} onRetry={props.onRetryHistory} onReviewed={props.onReviewed} />
            )}
            {(activeTab === "hoje" || (activeTab === "anteriores" && props.history.failed && (!props.history.data || props.history.forbidden))) && (
              <>
                {day.failed && day.data ? <StaleDataBanner lastUpdatedAt={day.updatedAt} onRetry={props.onRetryDay} /> : null}
                <MovimentoDoDia
                  reverseOf={props.reverseOf} onCashOutReceipt={props.onCashOutReceipt}
                  report={day.data} now={now} failed={day.failed} filters={filters} yardNames={yardNames} showYard={line === null && multiYard} compact={props.compact} expandedId={props.expandedId}
                  canSeeReceipt={props.canSeeReceipt} canOpenProcess={props.canOpenProcess} onFilters={onFilters} onPage={props.onPage} onExpand={props.onExpand} onRetry={props.onRetryDay} onReceipt={props.onReceipt}
                />
              </>
            )}
            {activeTab === "patios" && lines ? <PatioPorPatio lines={lines} offline={offline} compact={props.compact ?? false} mobile={props.mobile} now={now} context={props.context}
              onSelect={props.onSelectYard} onOpenCash={props.onOpenCash} /> : null}
          </div>
          {props.limit ? <LimiteSaidaCaixa source={props.limit} context={props.context} onChanged={onRetry} /> : null}
        </>
      )}
    </section>
  );
}

function CashButton({ line, offline, onOpen }: { readonly line: YardCashLine; readonly offline: boolean; readonly onOpen?: () => void }) {
  const why = offline ? "Sem conexão com o servidor agora." : line.current === null && line.problem ? (cashRefusalMessage(line.problem, 422) ?? undefined) : undefined;
  return line.current ? (
    <button type="button" className="pat-btn" disabled={!onOpen} title={why} onClick={onOpen}><Scale size={14} aria-hidden="true" /> Conferir e fechar</button>
  ) : (
    <button type="button" className="pat-btn pat-btn--primary" disabled={!onOpen} title={why} onClick={onOpen}><Wallet size={14} aria-hidden="true" /> Abrir caixa</button>
  );
}

/** O que pede atenção antes de receber: conta com problema, caixa de outro dia e caixa aberto em outra conta. */
function CashWarnings({ lines, single, offline, now, onOpenCash }: { readonly lines: readonly YardCashLine[]; readonly single: boolean; readonly offline: boolean; readonly now: Date; readonly onOpenCash: (line: YardCashLine) => void }) {
  return (
    <>
      {lines.map((line) => (
        <div key={line.yardId} className="cx-avisos">
          {line.problem ? <Warning>{single ? "" : `${line.yardName}: `}{cashRefusalMessage(line.problem, 422)}</Warning> : null}
          {single && line.current && isOtherDay(line.current.openedAt, now) ? <Warning>{`Caixa aberto desde ${cashDay(line.current.openedAt)}. Conte a gaveta, feche e abra um novo.`}</Warning> : null}
          {line.others.map((other) => (
            <Warning key={other.id}>
              {`${single ? "" : `${line.yardName}: `}Conta anterior${other.accountName ? ` (${other.accountName})` : ""}: caixa aberto por ${other.openedBy} desde ${cashDay(other.openedAt)}.`}{" "}
              <button type="button" className="pat-link" disabled={offline} onClick={() => onOpenCash(lineOfOther(line, other))}>Conferir e fechar</button>
            </Warning>
          ))}
        </div>
      ))}
    </>
  );
}

function Warning({ children }: { readonly children: ReactNode }) {
  return <div role="status" className="pat-banner pat-banner--warning"><AlertTriangle size={14} aria-hidden="true" /><span>{children}</span></div>;
}

/** O caixa em que o envio nasceu, que pode já ter fechado. A janela só usa o valor da gaveta quando ele é o caixa de agora. */
function lineOfAttempt({ yardId, yardName, cashSessionId, openedAt, openedBy }: CashAttempt): YardCashLine {
  return { yardId, yardName, accountName: null, problem: null, current: { id: cashSessionId, openedAt, openedBy, received: "", expected: "" }, previous: null, others: [] };
}

/** A janela lê do servidor o caixa pelo id e não usa estes dois valores; "" nunca vira número na tela. */
function lineOfOther(line: YardCashLine, other: YardCashOther): YardCashLine {
  return { ...line, accountName: other.accountName, current: { id: other.id, openedAt: other.openedAt, openedBy: other.openedBy, received: "", expected: "" } };
}

export default CaixaPage;
