import { ArrowLeft, CheckCheck, CircleDollarSign, Clock, FilePenLine, Gavel, PackageX, Undo2, UserCheck, X } from "lucide-react";
import { AuctionPaymentBatchAction } from "../components/AuctionPaymentBatchAction";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { DenseListPagination, DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel } from "../../../../components/patterns";
import { Alert, Chip } from "../../../../components/ui";
import { formatMoney } from "../auction.adapter";
import { isReturnFormRefusal, returnErrorMessage, type LaunchReturnInput, type ResultCorrection, type ReturnItem, type ReturnPage, type ReturnSituation } from "../auction-return.adapter";
import { confirmReturn, decideResultCorrection, launchReturn, requestResultCorrection, ReturnActionError, sendBackReturn } from "../auction-return.service";
import { useAuctionReturn } from "../useAuctionReturn";
import { CorrecoesPendentes, CorrigirResultadoModal, DecidirCorrecaoModal, useResultCorrections, type CorrectionDecision, type CorrectionsState } from "./RetornoLeilaoCorrecoes";
import { ConferirValorModal, DevolverValorModal, LancarValorModal } from "./RetornoLeilaoModais";
import { Field, formatDateBr, formatDateTimeBr, LeiloesSkeleton, statusTint } from "./views/leiloes.shared";

// B-LEG-M06-07 — "Retorno do leilão" (/patios/leiloes?retorno=<leilão>). Tela-modelo: a lista de Leilões (cabeçalho,
// indicadores que filtram, linha densa que abre o detalhe) e as janelas do envio ao leiloeiro. Mostra só os lotes
// ENVIADOS; uma pessoa lança o valor e outra confere. O que cada um pode fazer vem do servidor.

const SITUATIONS = {
  awaiting: { label: "Aguardando valor", row: "Aguardando valor", hint: "enviados, sem valor lançado", icon: Clock, tone: "info", chip: "info" },
  to_review: { label: "Para conferir", row: "Para conferir", hint: "falta outra pessoa conferir", icon: UserCheck, tone: "warning", chip: "warning" },
  sold: { label: "Vendidos", row: "Vendido", hint: "conferidos e gravados", icon: CheckCheck, tone: "success", chip: "success" },
  out: { label: "Fora do retorno", row: "Fora do retorno", hint: "retirados ou com outro desfecho", icon: PackageX, tone: "danger", chip: "pending" },
} as const;
const ORDER = Object.keys(SITUATIONS) as ReturnSituation[];

type Action = { readonly kind: "lancar" | "conferir" | "devolver" | "corrigir"; readonly item: ReturnItem };
type Notice = { readonly tone: "info" | "warning"; readonly title: string; readonly message: string };

const amountOf = (item: ReturnItem): string | null => item.saleAmount ?? (item.entry?.status === "PENDING" ? item.entry.saleAmount : null);
const vehicleOf = (item: ReturnItem): string => item.vehicle ?? "Veículo sem identificação";

export function RetornoLeilaoPage({ eventId }: { readonly eventId: string }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const situation = ORDER.find((key) => key === searchParams.get("situacao")) ?? null;
  const page = Math.max(1, Number.parseInt(searchParams.get("pagina") ?? "1", 10) || 1);
  const { status, data, stale, updatedAt, context, refresh } = useAuctionReturn(eventId, situation, page);
  const corrections = useResultCorrections(context, eventId, updatedAt);
  const [deciding, setDeciding] = useState<{ readonly decision: CorrectionDecision; readonly item: ResultCorrection } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const go = (next: ReturnSituation | null, nextPage = 1) => {
    setOpenId(null);
    setSearchParams((current) => {
      const params = new URLSearchParams(current);
      if (next) params.set("situacao", next); else params.delete("situacao");
      if (nextPage > 1) params.set("pagina", String(nextPage)); else params.delete("pagina");
      return params;
    });
  };
  const start = (kind: Action["kind"], item: ReturnItem) => {
    setNotice(null);
    setError(null);
    setAction({ kind, item });
  };
  const run = async (work: () => Promise<void>, done: Notice) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setAction(null);
      setDeciding(null);
      setNotice(done);
      await refresh(true);
    } catch (failure) {
      const { reason, status: code } = failure instanceof ReturnActionError ? failure : { reason: null, status: null };
      const message = returnErrorMessage(reason, code);
      // Sem resposta do servidor a janela fica aberta: repetir manda o mesmo pedido e não duplica.
      if (isReturnFormRefusal(reason) || code === null || code >= 500) {
        setError(message);
      } else {
        setAction(null);
        setDeciding(null);
        setNotice({ tone: "warning", title: "Nada foi gravado", message });
        await refresh(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const back = new URLSearchParams(searchParams);
  for (const key of ["retorno", "situacao", "pagina"]) back.delete(key);
  const subtitle = data ? `${data.event.name} · leilão em ${formatDateBr(data.event.auctionOn)}` : "Os lotes enviados ao leiloeiro e o valor de venda de cada um.";

  return (
    <div className="pat-page leiloes-page">
      <PageHeader
        kicker="PÁTIOS · LEILÕES"
        title="Retorno do leilão"
        subtitle={subtitle}
        actions={<Link className="pat-btn" to={{ pathname: "/patios/leiloes", search: back.toString() }}><ArrowLeft size={14} aria-hidden="true" /> Voltar aos leilões</Link>}
      />
      {stale ? <StaleDataBanner lastUpdatedAt={updatedAt} onRetry={() => void refresh(true)} /> : null}
      {notice ? <div role={notice.tone === "warning" ? "alert" : "status"} className="leiloes-envio__aviso"><Alert title={notice.title} tone={notice.tone}>{notice.message}</Alert></div> : null}
      {data && !data.held && !data.event.cancelled ? (
        <div className="leiloes-envio__aviso"><Alert title="O leilão ainda não aconteceu" tone="info">O valor pode ser lançado a partir de {formatDateBr(data.event.auctionOn)}.</Alert></div>
      ) : null}
      {data?.event.cancelled ? <div className="leiloes-envio__aviso"><Alert title="Leilão cancelado" tone="warning">O retorno fica só para consulta.</Alert></div> : null}
      {status === "loading" || status === "ready" ? (
        <div className="pat-kpi-row pat-kpi-row--4" aria-live="polite">
          {ORDER.map((key) => {
            const spec = SITUATIONS[key];
            const tint = statusTint(spec.tone);
            const value = data ? String(data.counts[key]) : "—";
            return (
              <KpiStatCard
                key={key} icon={spec.icon} iconColor={tint.fg} iconBg={tint.bg} value={value} label={spec.label} hint={spec.hint}
                pressed={situation === key} onClick={() => go(situation === key ? null : key)}
                ariaLabel={`${spec.label}: ${value} — ${situation === key ? "mostrar todos os lotes" : "filtrar a lista"}`}
              />
            );
          })}
        </div>
      ) : null}
      {data ? <CorrecoesPendentes state={corrections} onDecide={(decision, item) => { setNotice(null); setError(null); setDeciding({ decision, item }); }} /> : null}
      {data && data.held && !data.event.cancelled ? <AuctionPaymentBatchAction key={`${context.tenantId}:${context.branchId}:${eventId}:${page}:${situation}`} context={context} eventId={eventId} items={data.items} onChanged={() => refresh(true)} /> : null}
      <div className="pat-table" data-retorno-leilao={status}>
        <Corpo status={status} data={data} corrections={corrections} situation={situation} openId={openId} onOpen={setOpenId} onGo={go} onAction={start} onRetry={() => void refresh()} />
      </div>
      {action?.kind === "lancar" ? (
        <LancarValorModal
          key={action.item.itemId}
          item={action.item} busy={busy} error={error} onClose={() => { if (!busy) setAction(null); }}
          onSubmit={(input: LaunchReturnInput) => void run(() => launchReturn(context, eventId, input), { tone: "info", title: "Valor lançado", message: "Falta outra pessoa conferir. A venda ainda não foi gravada." })}
        />
      ) : null}
      {action?.kind === "conferir" ? (
        <ConferirValorModal
          key={action.item.itemId}
          item={action.item} busy={busy} error={error} onClose={() => { if (!busy) setAction(null); }}
          onSubmit={(soleReason) => void run(() => confirmReturn(context, eventId, action.item.entry!.id, soleReason), { tone: "info", title: "Venda gravada", message: `Lote ${action.item.lotNumber ?? "sem número"} conferido.` })}
        />
      ) : null}
      {action?.kind === "corrigir" ? (
        <CorrigirResultadoModal
          key={action.item.itemId}
          item={action.item} busy={busy} error={error} onClose={() => { if (!busy) setAction(null); }}
          onSubmit={(input) => void run(() => requestResultCorrection(context, eventId, input), { tone: "info", title: "Correção pedida", message: "Falta outra pessoa decidir. A venda continua como estava." })}
        />
      ) : null}
      {deciding ? (
        <DecidirCorrecaoModal
          key={deciding.item.id}
          item={deciding.item} decision={deciding.decision} busy={busy} error={error} onClose={() => { if (!busy) setDeciding(null); }}
          onSubmit={(reason) => void run(() => decideResultCorrection(context, eventId, deciding.item.id, deciding.decision, reason), deciding.decision === "confirm"
            ? { tone: "info", title: "Correção confirmada", message: "O resultado foi atualizado e o anterior ficou no histórico." }
            : { tone: "info", title: "Correção recusada", message: "A venda continua como estava." })}
        />
      ) : null}
      {action?.kind === "devolver" ? (
        <DevolverValorModal
          key={action.item.itemId}
          item={action.item} busy={busy} error={error} onClose={() => { if (!busy) setAction(null); }}
          onSubmit={(reason) => void run(() => sendBackReturn(context, eventId, action.item.entry!.id, reason), { tone: "info", title: "Lançamento devolvido", message: "O lote voltou a esperar o valor." })}
        />
      ) : null}
    </div>
  );
}

function Corpo({ status, data, corrections, situation, openId, onOpen, onGo, onAction, onRetry }: {
  readonly status: string;
  readonly data: ReturnPage | null;
  readonly corrections: CorrectionsState;
  readonly situation: ReturnSituation | null;
  readonly openId: string | null;
  readonly onOpen: (id: string | null) => void;
  readonly onGo: (situation: ReturnSituation | null, page?: number) => void;
  readonly onAction: (kind: Action["kind"], item: ReturnItem) => void;
  readonly onRetry: () => void;
}) {
  if (status === "forbidden") return <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="O seu perfil não vê o retorno do leilão. Peça acesso ao administrador da organização." />;
  if (status === "missing") return <StatePanel tone="empty" embedded title="Leilão não encontrado" detail="Ele pode ser de uma filial que você não acompanha. Volte aos leilões e escolha outro." />;
  if (status === "error") {
    return (
      <StatePanel
        tone="error" embedded title="Não foi possível carregar o retorno do leilão" detail="Verifique a conexão e tente novamente. Nada foi alterado."
        actions={<button type="button" className="pat-btn pat-btn--primary" onClick={onRetry}>Tentar novamente</button>}
      />
    );
  }
  if (!data) return <LeiloesSkeleton label="Carregando os lotes enviados…" />;

  const filterChip = situation ? (
    <div className="pat-table__topbar">
      <button type="button" className="pat-btn" onClick={() => onGo(null)} aria-label={`Tirar o filtro ${SITUATIONS[situation].label}`}>{SITUATIONS[situation].label} <X size={14} aria-hidden="true" /></button>
    </div>
  ) : null;
  if (data.items.length === 0) {
    return (
      <>
        {filterChip}
        {data.total > 0 ? (
          <StatePanel tone="empty" embedded title="Esta página ficou vazia" detail="A lista mudou desde a última leitura." actions={<button type="button" className="pat-btn" onClick={() => onGo(situation)}>Ir para a primeira página</button>} />
        ) : situation ? (
          <StatePanel tone="empty" embedded title="Nenhum lote nesta situação" detail="Tire o filtro para ver todos os lotes enviados." />
        ) : (
          <StatePanel tone="empty" embedded title="Nenhum lote enviado neste leilão" detail="Aqui aparecem os lotes que já saíram para o leiloeiro. O envio, ou a marca de enviado por fora, é feito no detalhe do leilão." />
        )}
      </>
    );
  }
  const columns: DenseColumn<ReturnItem>[] = [
    { key: "lote", header: "Lote", width: "8%", tabular: true, render: (item) => item.lotNumber ?? "—" },
    { key: "placa", header: "Placa", width: "13%", tabular: true, render: (item) => item.plate ?? "—" },
    { key: "veiculo", header: "Veículo", render: vehicleOf },
    { key: "situacao", header: "Situação", width: "25%", render: (item) => <Chip tone={SITUATIONS[item.situation].chip}>{SITUATIONS[item.situation].row}</Chip> },
    { key: "lancado", header: "Lançado por", width: "17%", render: (item) => (item.entry && item.entry.status !== "RETURNED" ? item.entry.createdByName ?? "—" : "—") },
    { key: "valor", header: "Valor", width: "15%", align: "right", tabular: true, render: (item) => formatMoney(amountOf(item)) },
  ];
  const titles: Record<string, (item: ReturnItem) => string | undefined> = { veiculo: vehicleOf, lancado: (item) => item.entry?.createdByName ?? undefined };
  const first = (data.page - 1) * data.limit + 1;
  return (
    <>
      {filterChip}
      <DenseTable
        columns={columns} rows={data.items} keyForRow={(item) => item.itemId} sort={null} onSort={() => undefined}
        expandedKey={openId} onRowClick={(item) => onOpen(openId === item.itemId ? null : item.itemId)}
        cellTitle={(item, key) => titles[key]?.(item)}
        renderDetail={(item) => <Detalhe item={item} data={data} corrections={corrections} onAction={onAction} />}
      />
      <DenseListPagination
        page={data.page} pageSize={data.limit} pageSizeOptions={[data.limit]} total={data.total} totalPages={Math.max(1, Math.ceil(data.total / data.limit))}
        pageStart={first} pageEnd={first + data.items.length - 1} onPageChange={(next) => onGo(situation, next)} onPageSizeChange={() => undefined}
      />
    </>
  );
}

function Detalhe({ item, data, corrections, onAction }: { readonly item: ReturnItem; readonly data: ReturnPage; readonly corrections: CorrectionsState; readonly onAction: (kind: Action["kind"], item: ReturnItem) => void }) {
  const { entry } = item;
  const pending = item.situation === "to_review" && entry?.status === "PENDING";
  const open = data.held && !data.event.cancelled;
  const canLaunch = item.situation === "awaiting" && data.canLaunch && open;
  const alone = pending && entry.isMine && entry.canConfirmAlone;
  const canReview = pending && data.canReview && (!entry.isMine || alone) && open;
  const canWithdraw = pending && data.canLaunch && entry.isMine;
  const returned = entry?.status === "RETURNED";
  const correcting = corrections.data.items.some((row) => row.processId === item.processId);
  const canCorrect = item.situation === "sold" && item.saleAmount !== null && corrections.data.canCorrect && !correcting && open;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <div className="dcol-tit"><Gavel size={14} aria-hidden="true" /> Venda</div>
          <Field label={returned ? "Valor devolvido" : "Valor"}>{formatMoney(returned ? entry.saleAmount : amountOf(item))}</Field>
          <Field label="Arrematante">{entry?.winnerName ?? "Não informado"}</Field>
          <Field label="Documento">{entry?.winnerDocument ?? "Não informado"}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <div className="dcol-tit"><UserCheck size={14} aria-hidden="true" /> Quem fez</div>
          <Field label="Lançado">{entry ? `${entry.createdByName ?? "—"}, ${formatDateTimeBr(entry.createdAt)}` : "Ninguém lançou ainda"}</Field>
          <Field label={returned ? "Devolvido" : "Conferido"}>{entry?.reviewedAt ? `${entry.reviewedByName ?? "—"}, ${formatDateTimeBr(entry.reviewedAt)}` : "Ainda não"}</Field>
          {entry?.reviewReason ? <Field label="Motivo">{entry.reviewReason}</Field> : null}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {canLaunch ? <button type="button" className="pat-btn pat-btn--primary" onClick={() => onAction("lancar", item)}><CircleDollarSign size={14} aria-hidden="true" /> Lançar valor</button> : null}
        {canReview ? <button type="button" className="pat-btn pat-btn--primary" onClick={() => onAction("conferir", item)}><CheckCheck size={14} aria-hidden="true" /> Conferir</button> : null}
        {(canReview && !alone) || canWithdraw ? <button type="button" className="pat-btn" onClick={() => onAction("devolver", item)}><Undo2 size={14} aria-hidden="true" /> {canWithdraw ? "Retirar lançamento" : "Devolver"}</button> : null}
        {canCorrect ? <button type="button" className="pat-btn" onClick={() => onAction("corrigir", item)}><FilePenLine size={14} aria-hidden="true" /> Corrigir resultado</button> : null}
        <Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(item.processId)}`}>Abrir o processo</Link>
        {correcting ? <span className="acao-dica">Há uma correção deste resultado à espera de decisão, no alto da página.</span> : null}
        {pending && entry.isMine && !alone ? <span className="acao-dica">Você lançou este valor. Outra pessoa precisa conferir.</span> : null}
        {alone ? <span className="acao-dica">Não há outra pessoa habilitada neste pátio. Você pode conferir, escrevendo o motivo.</span> : null}
        {pending && !entry.isMine && !data.canReview ? <span className="acao-dica">A conferência fica com quem lança o retorno e vê os valores do leilão.</span> : null}
      </div>
    </div>
  );
}
