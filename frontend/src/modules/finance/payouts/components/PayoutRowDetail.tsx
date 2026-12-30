import React from "react";
import { Link } from "react-router-dom";

import { DetailProp, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Chip, Skeleton } from "../../../../components/ui";
import { formatMoney } from "../../../patios/charges/charges.adapter";
import { formatPayoutPercentage } from "../../../patios/yards/payout-rules.service";
import { HOLD_LABEL, methodLabel, paidDay, recipientLabel, STATUS_LABEL, STATUS_TONE } from "../payouts.labels";
import type { PayoutDetail, PayoutDetailState, PayoutRow } from "../payouts.types";

/** O detalhe da linha: por que está retida, a memória de cálculo do pagamento e todas as partes dele. */
export function PayoutRowDetail({ row, state, permissions, onRetry }: {
  readonly row: PayoutRow; readonly state: PayoutDetailState; readonly permissions: readonly string[]; readonly onRetry: () => void;
}) {
  const hold = row.holdReason ? HOLD_LABEL[row.holdReason] : null;
  const canOpenYard = permissions.includes("yard:read");
  const canFixRule = canOpenYard && permissions.includes("payouts:manage_rules") && permissions.includes("screen:patios.yardPayoutRules");
  return (
    <div className="pat-ab-detail-content" data-payout-detail="">
      {hold ? (
        <div role="note" className="pat-banner pat-banner--warning" style={{ marginBottom: 12 }}>
          <span><b>{formatMoney(row.amount)} retidos.</b> {hold.reason}. {hold.next}</span>
        </div>
      ) : null}
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
        <div className="pat-ab-detail-col">
          <DetailProp label="Placa">{row.plate ?? "—"}</DetailProp>
          <DetailProp label="Processo">{row.processNumber ?? "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Pátio">{row.yardName}</DetailProp>
          <DetailProp label="Recebedor">{recipientLabel(row)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Pago em">{paidDay(row.paidAt, row.timezone)}</DetailProp>
          <DetailProp label="Meio de pagamento">{methodLabel(row.paymentMethod)}</DetailProp>
          <DetailProp label="Tarifa">{formatMoney(row.gatewayFee)}</DetailProp>
          <DetailProp label="Impostos">{formatMoney(row.taxes)}</DetailProp>
          <DetailProp label="Percentual da parte">{row.percentage === null ? "—" : formatPayoutPercentage(row.percentage)}</DetailProp>
        </div>
      </div>
      {state?.status === "ready" ? <Memory detail={state.detail} currentId={row.id} /> : null}
      {state?.status === "error" ? (
        <StatePanel embedded tone="error" title="Não foi possível abrir a memória de cálculo" detail="A linha continua valendo. Tente de novo para ver a conta." actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />} />
      ) : null}
      {state === null || state.status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={4} /></div> : null}
      {canOpenYard ? (
        <div className="pat-ab-detail-actions">
          <Link className="pat-btn" to={`/patios/patios/${encodeURIComponent(row.yardId)}`}>{canFixRule && row.holdReason === "NO_RULE" ? "Definir percentual do pátio" : "Abrir o pátio"}</Link>
        </div>
      ) : null}
    </div>
  );
}

function Memory({ detail, currentId }: { readonly detail: PayoutDetail; readonly currentId: string }) {
  const { calculation } = detail;
  const lines: readonly (readonly [string, string])[] = [
    ["Valor cobrado", calculation.gross],
    ["Margem da plataforma", calculation.platformMargin],
    ["Serviço devido", calculation.serviceDue],
    ["Tarifa do pagamento", calculation.gatewayFee],
    ["Imposto da nota", calculation.invoiceTax],
    ["Imposto do município", calculation.municipalTax],
    ["Base do repasse", calculation.distributableBase],
    ["Fica com a organização", calculation.organizationNet],
  ];
  return (
    <>
      <h3 style={{ margin: "14px 0 8px", fontSize: 13 }}>Memória de cálculo do pagamento</h3>
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))" }} data-memoria="">
        {lines.map(([label, value]) => <DetailProp key={label} label={label}>{formatMoney(value)}</DetailProp>)}
        {calculation.yardPercentage !== null ? (
          <DetailProp label="Percentual do pátio">{formatPayoutPercentage(calculation.yardPercentage)}</DetailProp>
        ) : null}
      </div>
      <div style={{ overflowX: "auto", marginTop: 12 }}>
        <table className="ui-table" aria-label="Partes deste pagamento">
          <thead><tr><th scope="col">Recebedor</th><th scope="col">Percentual</th><th scope="col">Versão da regra</th><th scope="col">Situação</th><th scope="col">Motivo</th><th scope="col" style={{ textAlign: "right" }}>Parte</th></tr></thead>
          <tbody>
            {detail.parts.map((part) => (
              <tr key={part.id} aria-current={part.id === currentId ? "true" : undefined}>
                <td>{part.id === currentId ? <b>{recipientLabel(part)}</b> : recipientLabel(part)}</td>
                <td>{part.percentage === null ? "—" : formatPayoutPercentage(part.percentage)}</td>
                <td>{part.ruleVersion ?? "—"}</td>
                <td><Chip tone={STATUS_TONE[part.status]}>{STATUS_LABEL[part.status]}</Chip></td>
                <td>{part.holdReason ? HOLD_LABEL[part.holdReason].reason : "—"}</td>
                <td style={{ textAlign: "right" }}><b>{formatMoney(part.amount)}</b>{part.amount === part.originalAmount ? null : <small> de {formatMoney(part.originalAmount)}</small>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
