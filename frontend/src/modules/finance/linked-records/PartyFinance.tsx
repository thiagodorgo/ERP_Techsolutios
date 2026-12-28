import { useState } from "react";
import { Link } from "react-router-dom";

import { DetailProp, TablePager } from "../../../components/patterns";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { listSettlements } from "../settlements/settlements.service";
import { formatBRL, formatDueDate } from "../titles/financial-titles.adapter";
import { useServerRead } from "../useServerRead";
import { listOpenTitlesOf, PARTY_TITLES_SHOWN } from "./party-finance.service";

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
  const open = useServerRead(`${scope}|${offset}`, () => listOpenTitlesOf(context, copy.side, partyId, offset), readTitles);
  const settled = useServerRead(scope, () => listSettlements(context, copy.view, { partyId }, { limit: 1, offset: 0 }), readSettled);
  // A rota do Financeiro aceita uma das duas (`App.tsx`).
  const canOpen = can("financial_entries:read") || can("finance:read");
  if (!readTitles || open.status === "forbidden") return null;

  const titles = open.data;
  return (
    <section aria-label="Financeiro" className="pat-ab-detail-content">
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
          {(titles?.items ?? []).map((title) => (
            <DetailProp key={title.id} label={`Vence em ${formatDueDate(title.dueDate)}`}>
              {canOpen ? <Link to={`/finance?aba=${copy.tab}&filtro=titulo:${encodeURIComponent(title.id)}`}>{titleText(title.document, title.balance)}</Link> : titleText(title.document, title.balance)}
            </DetailProp>
          ))}
        </div>
      </div>
      {titles && (offset > 0 || titles.count > titles.items.length) ? (
        <TablePager
          pageSize={PARTY_TITLES_SHOWN}
          onPageSize={() => undefined}
          rangeLabel={titles.items.length === 0 ? `0 de ${titles.count.toLocaleString("pt-BR")}` : `${offset + 1}–${offset + titles.items.length} de ${plural(titles.count, "título em aberto", "títulos em aberto")}`}
          onPrev={() => setPage({ scope, offset: Math.max(0, offset - PARTY_TITLES_SHOWN) })}
          onNext={() => setPage({ scope, offset: offset + PARTY_TITLES_SHOWN })}
          canPrev={offset > 0}
          canNext={offset + titles.items.length < titles.count}
        />
      ) : null}
      {open.status === "error" || settled.status === "error" || (readSettled && canOpen) ? (
        <div className="pat-ab-detail-actions">
          {readSettled && canOpen ? (
            <Link className="pat-btn" to={`/finance?aba=${copy.settledTab}&pessoa=${encodeURIComponent(partyId)}`}>
              {copy.all}
            </Link>
          ) : null}
          {open.status === "error" || settled.status === "error" ? (
            <button type="button" className="pat-btn" onClick={() => void Promise.all([open.refresh(), settled.refresh()])}>
              Tentar de novo
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const titleText = (document: string | null | undefined, balance: number) => `${document || "Sem documento"} · ${formatBRL(balance)}`;
