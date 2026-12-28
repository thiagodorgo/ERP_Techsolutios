import { CircleDollarSign, Globe, Scale, Undo2, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp, KpiStatCard, StaleDataBanner, StatePanel, StatusPill } from "../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { formatRefDate } from "../charges/charges.adapter";
import { formatReceiptInstant } from "../release/release.adapter";
import { AplicarRetidoDialog } from "./AplicarRetidoDialog";
import { heldMovementLabel, heldPaymentGroup, heldPaymentGuidance } from "./held-payments.adapter";
import { HELD_PAGE_SIZE } from "./held-payments.service";
import type { HeldPayment, HeldPaymentGroup } from "./held-payments.types";
import { impoundPaymentHeldReasonLabel } from "./impound-payments.adapter";
import { formatCents } from "./impound-payments.format";
import { pendingHeldKey, readPendingHeld, useHeldPayments, useHeldPaymentsAccess } from "./useHeldPayments";

// B-LEG-M03-06b (tela) — aba "Pagamentos pela internet" de Liberações: o que entrou e não quitou o processo sozinho.
// Moldes: a aba Retirados de Leilões e a Conferência do sistema antigo (blocos que filtram, linha de uma altura que abre o
// detalhe). UMA aparência. Os blocos contam pagamentos; valor nenhum é somado aqui.

const TONES = {
  all: { fg: "var(--color-status-info)", bg: "var(--surface-panel-muted)" },
  applicable: { fg: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" },
  short: { fg: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" },
  return: { fg: "var(--ps-perigo)", bg: "var(--ps-perigo-fundo)" },
  unknown: { fg: "var(--text-secondary)", bg: "var(--surface-panel-muted)" },
} as const;
const SITUATION: Readonly<Record<HeldPaymentGroup, string>> = {
  applicable: "Pode ser aplicado",
  short: "Pago a menos",
  return: "A devolver",
  unknown: "A conferir",
};
type Filter = "all" | Exclude<HeldPaymentGroup, "unknown">;
const BLOCKS = [
  { key: "all", label: "Todos os retidos", hint: "pagos pela internet", icon: Globe },
  { key: "applicable", label: "Podem ser aplicados", hint: "se o débito ainda estiver aberto", icon: CircleDollarSign },
  { key: "short", label: "Pagos a menos", hint: "não cobrem o débito", icon: Scale },
  { key: "return", label: "A devolver ou contestados", hint: "não quitam o processo", icon: Undo2 },
] as const satisfies readonly { readonly key: Filter; readonly label: string; readonly hint: string; readonly icon: unknown }[];

const muted: CSSProperties = { margin: 0, color: "var(--text-secondary)", fontSize: "var(--text-sm)", lineHeight: 1.45 };
const columnTitle: CSSProperties = { margin: 0, fontSize: "var(--text-sm)", color: "var(--text-strong)" };
const movementList: CSSProperties = { margin: 0, padding: 0, listStyle: "none", display: "grid", gap: "var(--space-6)", fontSize: "var(--text-sm)", color: "var(--text-primary)" };

const plural = (count: number) => (count === 1 ? "1 pagamento" : `${count} pagamentos`);
const dayOf = (iso: string | null) => (iso ? formatReceiptInstant(iso, null) : "—");
const reasonOf = (payment: HeldPayment) => impoundPaymentHeldReasonLabel(payment.reason) ?? "Motivo não informado";

const COLUMNS: DenseColumn<HeldPayment>[] = [
  { key: "placa", header: "PLACA", width: 120, render: (row) => <strong className="pat-mono">{row.plate ?? "Sem placa"}</strong> },
  { key: "motivo", header: "POR QUE FICOU RETIDO", render: (row) => reasonOf(row) },
  {
    key: "situacao",
    header: "SITUAÇÃO",
    width: 170,
    render: (row) => {
      const group = heldPaymentGroup(row.reason);
      return <StatusPill label={row.reason === "chargeback_disputed" ? "Contestado" : SITUATION[group]} bg={TONES[group].bg} fg={TONES[group].fg} sm />;
    },
  },
  { key: "pago", header: "PAGO EM", width: 120, tabular: true, render: (row) => <span className="pat-mono">{dayOf(row.paidAt)}</span> },
  { key: "valor", header: "VALOR RETIDO", width: 150, align: "right", tabular: true, render: (row) => <strong>{formatCents(row.heldCents)}</strong> },
];

function HeldDetail({ payment, canApply, unanswered, onApply }: {
  readonly payment: HeldPayment;
  readonly canApply: boolean;
  readonly unanswered: boolean;
  readonly onApply: () => void;
}) {
  const applicable = heldPaymentGroup(payment.reason) === "applicable";
  return (
    <div className="pat-ab-detail-content">
      {unanswered && canApply ? <Alert title="Envio sem resposta" tone="warning">Um pedido para aplicar este valor ficou sem resposta. Abra o envio para confirmar.</Alert> : null}
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <h3 style={columnTitle}>Pagamento</h3>
          <DetailProp label="Placa">{payment.plate ?? "Sem placa"}</DetailProp>
          <DetailProp label="Valor retido">{formatCents(payment.heldCents)}</DetailProp>
          <DetailProp label="Pago em">{payment.paidAt ? formatReceiptInstant(payment.paidAt, null, true) : "—"}</DetailProp>
          <DetailProp label="Motivo">{reasonOf(payment)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <h3 style={columnTitle}>Movimentos</h3>
          {payment.movements.length === 0 ? <p style={muted}>Nenhum movimento registrado.</p> : (
            <ul style={movementList}>
              {payment.movements.map((movement) => (
                <li key={movement.id}>
                  <strong>{heldMovementLabel(movement.kind)}</strong> em {dayOf(movement.occurredAt)}
                  {movement.serviceCents === null ? null : ` · ${formatCents(movement.serviceCents)}`}
                  <br />
                  <span style={muted}>{movement.postingDate ? `Lançado no Financeiro em ${formatRefDate(movement.postingDate)}` : "Ainda não lançado no Financeiro"}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="pat-ab-detail-col">
          <h3 style={columnTitle}>O que fazer</h3>
          <p style={muted}>{heldPaymentGuidance(payment.reason)}</p>
          {payment.pending ? <p style={muted}>Este pagamento ainda está sendo lançado. Até terminar, o valor pode ser recusado.</p> : null}
          {applicable && !canApply ? <p style={muted}>Seu perfil não aplica valores retidos. Peça a quem faz a quitação.</p> : null}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {canApply && (applicable || unanswered) ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={onApply}>{unanswered ? "Conferir o envio" : "Aplicar no processo"}</button>
        ) : null}
        <Link to={`/patios/processos/${encodeURIComponent(payment.processId)}`} className="pat-btn">Abrir dossiê</Link>
      </div>
    </div>
  );
}

export function PagamentosRetidosAba() {
  const { session } = useAuth();
  const { canApply } = useHeldPaymentsAccess();
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<Filter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [applying, setApplying] = useState<HeldPayment | null>(null);
  const { context, items, total, status, stale, lastUpdatedAt, refresh } = useHeldPayments(page);
  const keyOf = (payment: HeldPayment) => pendingHeldKey(context.tenantId, session?.user.id, payment.id);

  if (status === "forbidden") {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não vê os pagamentos feitos pela internet. Peça acesso ao administrador da organização." />;
  }

  function choose(next: Filter) {
    setFilter((current) => (current === next ? "all" : next));
    setOpenId(null);
  }
  function goTo(next: number) {
    setPage(next);
    setOpenId(null);
  }

  const ready = status === "ready";
  const wholeList = total <= HELD_PAGE_SIZE;
  const countOf = (key: Filter) => (key === "all" ? total : items.filter((item) => heldPaymentGroup(item.reason) === key).length);
  const shown = filter === "all" ? items : items.filter((item) => heldPaymentGroup(item.reason) === filter);
  const start = (page - 1) * HELD_PAGE_SIZE;
  const activeBlock = BLOCKS.find((block) => block.key === filter);

  return (
    <div className="page-stack" data-screen="pagamentos-retidos">
      <p style={muted}>Estes pagamentos chegaram pela internet, mas não quitaram o processo sozinhos. O dinheiro está guardado até alguém decidir o que fazer.</p>
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={status === "loading" ? true : undefined}>
        {BLOCKS.map((block) => (
          <KpiStatCard
            key={block.key}
            icon={block.icon}
            iconBg={TONES[block.key].bg}
            iconColor={TONES[block.key].fg}
            value={ready ? countOf(block.key) : "—"}
            label={block.label}
            hint={wholeList || block.key === "all" ? block.hint : "nesta página"}
            pressed={filter === block.key}
            onClick={() => choose(block.key)}
          />
        ))}
      </div>

      {filter !== "all" && activeBlock ? (
        <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip" data-filtro-ativo="">
            Filtro: {activeBlock.label}
            <button type="button" aria-label={`Tirar o filtro ${activeBlock.label}`} onClick={() => choose("all")}><X size={11} aria-hidden="true" /></button>
          </span>
        </div>
      ) : null}

      <Card title="Pagamentos retidos" action={ready ? <span style={muted}>{plural(filter === "all" ? total : shown.length)}</span> : undefined}>
        {status === "loading" ? <div role="status" aria-label="Carregando os pagamentos retidos"><Skeleton lines={6} /></div> : null}
        {status === "error" ? (
          <StatePanel tone="error" embedded title="Não foi possível carregar os pagamentos" detail="Verifique a conexão e tente de novo." actions={<button type="button" className="pat-btn pat-btn--primary" onClick={() => void refresh()}>Tentar novamente</button>} />
        ) : null}
        {ready && shown.length === 0 ? (
          filter === "all" && page === 1 ? (
            <StatePanel tone="empty" embedded title="Nenhum pagamento retido" detail="Quando um pagamento pela internet não quitar o processo sozinho, ele aparece aqui." />
          ) : (
            <StatePanel tone="empty" embedded title="Nenhum pagamento neste filtro" detail="Tire o filtro ou volte à primeira página para ver os demais." actions={<button type="button" className="pat-btn" onClick={() => { setFilter("all"); goTo(1); }}>Ver todos</button>} />
          )
        ) : null}
        {ready && shown.length > 0 ? (
          <DenseTable
            rows={shown}
            keyForRow={(row) => row.id}
            columns={COLUMNS}
            sort={null}
            onSort={() => undefined}
            expandedKey={openId}
            onRowClick={(row) => setOpenId((current) => (current === row.id ? null : row.id))}
            cellTitle={(row, key) => (key === "motivo" ? reasonOf(row) : undefined)}
            renderDetail={(row) => <HeldDetail payment={row} canApply={canApply} unanswered={readPendingHeld(keyOf(row)) !== null} onApply={() => setApplying(row)} />}
          />
        ) : null}
        {ready && !wholeList ? (
          <nav className="pat-pager" aria-label="Paginação da lista">
            <span className="pat-pager__range" aria-live="polite">{`${items.length === 0 ? 0 : start + 1}–${start + items.length} de ${total}`}</span>
            <div className="pat-pager__nav">
              <Button type="button" size="sm" variant="secondary" disabled={page === 1} onClick={() => goTo(page - 1)}>Anterior</Button>
              <Button type="button" size="sm" variant="secondary" disabled={start + items.length >= total} onClick={() => goTo(page + 1)}>Próxima</Button>
            </div>
          </nav>
        ) : null}
      </Card>

      {applying ? <AplicarRetidoDialog key={applying.id} payment={applying} context={context} storageKey={keyOf(applying)} onChanged={() => void refresh(true)} onClose={() => setApplying(null)} /> : null}
    </div>
  );
}

export default PagamentosRetidosAba;
