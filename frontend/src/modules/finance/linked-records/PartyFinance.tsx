import { useState } from "react";
import { Link } from "react-router-dom";

import { DetailProp, StaleDataBanner, TablePager } from "../../../components/patterns";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { listSettlements } from "../settlements/settlements.service";
import { formatBRL, formatDueDate, getTitleStatusLabel } from "../titles/financial-titles.adapter";
import { useServerRead } from "../useServerRead";
import { listAllTitlesOf, listOpenTitlesOf, PARTY_TITLES_SHOWN } from "./party-finance.service";

// B-LEG-M04-07 (07e) — o financeiro da pessoa dentro do detalhe do cadastro: o que está em aberto e o que já andou. Os
// totais são os do servidor. Quem não lê o financeiro não vê o bloco, e a tela não consulta.

const SIDES = {
  customer: { side: "receivable", view: "received", own: "financial_receivables:read", tab: "rec", settledTab: "recebidos", open: "A receber em aberto", settled: "Já recebido", none: "Nada a receber em aberto", all: "Ver recebimentos" },
  supplier: { side: "payable", view: "paid", own: "financial_payables:read", tab: "pag", settledTab: "pagos", open: "A pagar em aberto", settled: "Já pago", none: "Nada a pagar em aberto", all: "Ver pagamentos" },
} as const;

const plural = (count: number, one: string, many: string) => `${count.toLocaleString("pt-BR")} ${count === 1 ? one : many}`;

export function PartyFinance({ party, partyId }: { readonly party: keyof typeof SIDES; readonly partyId: string }) {
  const copy = SIDES[party];
  const { can } = usePermissions();
  const { context } = useFinanceApiContext();
  const readTitles = can("financial_titles:read") || can(copy.own);
  const readSettled = readTitles && can("financial_entries:read");
  const scope = `${context.tenantId}|${party}|${partyId}`;
  const [page, setPage] = useState({ scope, offset: 0 });
  const offset = page.scope === scope ? page.offset : 0;
  const [allOf, setAllOf] = useState<string | null>(null);
  const showAll = allOf === scope;
  const open = useServerRead(`${scope}|${showAll ? 0 : offset}`, () => listOpenTitlesOf(context, copy.side, partyId, showAll ? 0 : offset), readTitles);
  const every = useServerRead(`${scope}|todos|${offset}`, () => listAllTitlesOf(context, copy.side, partyId, offset), readTitles && showAll);
  const settled = useServerRead(scope, () => listSettlements(context, copy.view, { partyId }, { limit: 1, offset: 0 }), readSettled);
  // A rota do Financeiro aceita uma das duas (`App.tsx`).
  const canOpen = can("financial_entries:read") || can("finance:read");
  if (!readTitles || open.status === "forbidden") return null;

  const titles = open.data;
  const list = showAll
    ? every.data && { count: every.data.count, items: every.data.items.map((title) => ({ id: title.id, dueDate: title.dueDate, text: [title.document || "Sem documento", title.installmentLabel, formatBRL(title.amount), getTitleStatusLabel(title.status)].filter(Boolean).join(" · ") })) }
    : titles && { count: titles.count, items: titles.items.map((title) => ({ id: title.id, dueDate: title.dueDate, text: titleText(title.document, title.balance) })) };
  const [singular, pluralLabel] = showAll ? ["título", "títulos"] : ["título em aberto", "títulos em aberto"];
  const failed = open.status === "error" || settled.status === "error" || (showAll && every.status === "error");
  const retry = () => void Promise.all([open.refresh(), settled.refresh(), every.refresh()]);
  // Relido e sem resposta: os números na tela são os da última leitura que deu certo, e a tela diz isso.
  const stale = [open, ...(showAll ? [every] : []), ...(readSettled ? [settled] : [])].filter((read) => read.stale);
  return (
    <section aria-label="Financeiro" className="pat-ab-detail-content">
      {stale.length > 0 ? <StaleDataBanner lastUpdatedAt={stale.map((read) => read.lastUpdatedAt).sort()[0] ?? null} onRetry={retry} /> : null}
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label={copy.open}>
            {titles ? (titles.count === 0 ? copy.none : <strong>{`${formatBRL(titles.balance)} em ${plural(titles.count, "título", "títulos")}`}</strong>) : open.status === "loading" ? "carregando…" : "não foi possível carregar"}
          </DetailProp>
          {readSettled && settled.status !== "forbidden" ? (
            <DetailProp label={copy.settled}>{settled.data ? formatBRL(settled.data.total) : settled.status === "loading" ? "carregando…" : "não foi possível carregar"}</DetailProp>
          ) : null}
        </div>
        <div className="pat-ab-detail-col">
          {showAll && !list ? <DetailProp label="Todos os títulos">{every.status === "loading" ? "carregando…" : "não foi possível carregar"}</DetailProp> : null}
          {showAll && list?.count === 0 ? <DetailProp label="Todos os títulos">Nenhum título lançado</DetailProp> : null}
          {(list?.items ?? []).map((title) => (
            <DetailProp key={title.id} label={`${showAll ? "Vencimento" : "Vence em"} ${formatDueDate(title.dueDate)}`}>
              {canOpen ? <Link to={`/finance?aba=${copy.tab}&filtro=titulo:${encodeURIComponent(title.id)}`}>{title.text}</Link> : title.text}
            </DetailProp>
          ))}
        </div>
      </div>
      {list && (offset > 0 || list.count > list.items.length) ? (
        <TablePager
          pageSize={PARTY_TITLES_SHOWN}
          onPageSize={() => undefined}
          rangeLabel={list.items.length === 0 ? `0 de ${list.count.toLocaleString("pt-BR")}` : `${offset + 1}–${offset + list.items.length} de ${plural(list.count, singular, pluralLabel)}`}
          onPrev={() => setPage({ scope, offset: Math.max(0, offset - PARTY_TITLES_SHOWN) })}
          onNext={() => setPage({ scope, offset: offset + PARTY_TITLES_SHOWN })}
          canPrev={offset > 0}
          canNext={offset + list.items.length < list.count}
        />
      ) : null}
      <div className="pat-ab-detail-actions">
        <button
          type="button"
          className="pat-btn"
          aria-pressed={showAll}
          onClick={() => {
            setAllOf(showAll ? null : scope);
            setPage({ scope, offset: 0 });
          }}
        >
          {showAll ? "Ver só os em aberto" : "Ver todos os títulos"}
        </button>
        {readSettled && canOpen ? (
          <Link className="pat-btn" to={`/finance?aba=${copy.settledTab}&pessoa=${encodeURIComponent(partyId)}`}>
            {copy.all}
          </Link>
        ) : null}
        {failed ? (
          <button type="button" className="pat-btn" onClick={retry}>
            Tentar de novo
          </button>
        ) : null}
      </div>
    </section>
  );
}

const titleText = (document: string | null | undefined, balance: number) => `${document || "Sem documento"} · ${formatBRL(balance)}`;
