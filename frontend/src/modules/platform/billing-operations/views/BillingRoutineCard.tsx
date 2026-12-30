import { AlertTriangle, CheckCircle2, Clock, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { capitalize, monthLabel, monthShort } from "../billing-ops.labels";
import { FILTERS, type Row } from "../billing-ops.state";
import { BillingSection, type BillingOpsViewProps } from "./billingOps.shared";

// B-ASS-10c-OPERACAO / B-CONFIGURACOES-USUARIO (F7) — a rotina do mês (cada passo filtra a lista) e os meses de uma
// organização, no detalhe da linha. O desenho da tela é o `BillingOpsViewA`.

function Step({ target, ok, title, sub, right, pressed, onTarget }: { readonly target: string; readonly ok: boolean; readonly title: string; readonly sub: string; readonly right: ReactNode; readonly pressed: boolean; readonly onTarget: (key: string) => void }) {
  const Icon: LucideIcon = ok ? CheckCircle2 : AlertTriangle;
  return (
    <button type="button" className="cb-check" data-alvo={target} aria-pressed={pressed} onClick={() => onTarget(target)}>
      <span className={`cb-check__icon cb-check__icon--${ok ? "ok" : "atencao"}`} aria-hidden="true">
        <Icon size={15} />
      </span>
      <span className="cb-check__text">
        {title}
        <small>{sub}</small>
      </span>
      <span className="cb-check__count">{right}</span>
    </button>
  );
}

const MONTH_STATE = (row: Row) =>
  row.statement.status === "open" || row.statement.status === "reopened"
    ? "em aberto"
    : row.statement.status === "paid"
      ? "pago"
      : row.statement.status === "cancelled"
        ? "cancelado"
        : row.partiallyPaid
          ? "pago em parte"
          : "fechado";

export function OrgMonths({ row, model }: { readonly row: Row; readonly model: BillingOpsViewProps["model"] }) {
  const months = model.allRows.filter((item) => item.org.id === row.org.id && model.months.some((bar) => bar.month === item.statement.period)).sort((a, b) => a.statement.period.localeCompare(b.statement.period));
  return (
    <div className="pat-ab-detail-actions" style={{ flexWrap: "wrap" }} data-meses-org="">
      <span className="pat-ab-detail-label">Meses de {row.org.name}</span>
      {months.map((item) => {
        const current = item.statement.period === model.month;
        const Icon = item.statement.status === "paid" ? CheckCircle2 : item.statement.status === "open" || item.statement.status === "reopened" ? Clock : AlertTriangle;
        return (
          <span key={item.key} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, fontWeight: current ? 800 : 600, padding: "3px 8px", borderRadius: 99, background: current ? "var(--tela-info-fundo)" : "var(--surface-panel-muted)", color: current ? "var(--tela-info-forte)" : "var(--tela-texto-2)", border: "1px solid var(--tela-fio)" }}>
            <Icon size={11} aria-hidden="true" />
            {capitalize(monthShort(item.statement.period))} · {MONTH_STATE(item)}
          </span>
        );
      })}
    </div>
  );
}

export function BillingRoutineCard({ model, onTarget, canOpenChannel }: Pick<BillingOpsViewProps, "model" | "onTarget"> & { readonly canOpenChannel: boolean }) {
  const rows = model.monthRows;
  const value = (text: string) => (model.partial ? "—" : text);
  const closed = rows.filter((row) => row.statement.status !== "open" && row.statement.status !== "reopened").length;
  const profileMissing = rows.filter(FILTERS.perfil).length;
  const toCharge = rows.filter(FILTERS.acobrar).length;
  const charged = rows.filter(FILTERS.emitidas).length;
  const overdue = rows.filter(FILTERS.atraso).length;
  const queue = rows.reduce((acc, row) => acc + row.review.length + row.failed.length, 0);
  const notes = rows.filter(FILTERS.notas).length;
  const liveOnUnpaid = rows.filter((row) => row.backlog === "live_on_unpaid").length;
  const alvo = model.ui.alvo;
  return (
    <BillingSection title={`Rotina de ${monthLabel(model.month)}`} hint="Cada passo filtra a lista de organizações">
      <div className="cb-checks">
        <Step target="todos" ok={rows.length > 0 && closed === rows.length} title="Demonstrativos fechados" sub={model.month === model.currentMonth ? "o mês ainda está em aberto" : "fechamento do mês"} right={value(`${closed} de ${rows.length}`)} pressed={alvo === null} onTarget={onTarget} />
        <Step target="perfil" ok={profileMissing === 0} title="Perfis de cobrança completos" sub={profileMissing ? "sem perfil a cobrança não sai" : "todas podem ser cobradas"} right={value(`${rows.length - profileMissing} de ${rows.length}`)} pressed={alvo === "perfil"} onTarget={onTarget} />
        <Step target="acobrar" ok={toCharge === 0} title="Cobranças emitidas" sub={`falta emitir: ${value(String(toCharge))}`} right={<em style={{ fontStyle: "normal" }}>{value(String(charged))} aguardando</em>} pressed={alvo === "acobrar"} onTarget={onTarget} />
        <Step target="atraso" ok={overdue === 0} title="Pagamentos em dia" sub={overdue ? "vencimento passou, com saldo" : "nenhum em atraso"} right={`${value(String(overdue))} em atraso`} pressed={alvo === "atraso"} onTarget={onTarget} />
        <Step target="fila" ok={queue === 0} title="Fila de envio sem pendência" sub="em revisão ou com falha" right={`${value(String(queue))} ${queue === 1 ? "linha" : "linhas"}`} pressed={alvo === "fila"} onTarget={onTarget} />
        <Step target="notas" ok={notes === 0} title="Notas emitidas" sub={liveOnUnpaid ? `${liveOnUnpaid} ${liveOnUnpaid === 1 ? "emitida" : "emitidas"} sem pagamento` : "a emitir, na fila ou com falha"} right={`${value(String(notes))} pendentes`} pressed={alvo === "notas"} onTarget={onTarget} />
        {canOpenChannel ? (
          <Step target="canal" ok={model.channel.state === "ok" && model.channel.on} title="Canal de cobrança" sub={model.channel.hint} right={model.channel.value} pressed={model.ui.canal} onTarget={onTarget} />
        ) : null}
      </div>
    </BillingSection>
  );
}
