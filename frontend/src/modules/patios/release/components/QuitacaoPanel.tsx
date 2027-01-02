import { StatePanel } from "../../../../components/patterns";
import { BadgeCheck, Coins, Landmark, ReceiptText } from "lucide-react";
import type { CSSProperties } from "react";
import { Link } from "react-router-dom";

import { Alert, Badge, Button, Card } from "../../../../components/ui";
import { accountDayHref, titleFocusHref } from "../../../finance/pages/financeiro.state";
import { formatMoney } from "../../charges/charges.adapter";
import type { ChargeStatementView } from "../../charges/charges.types";
import { DailyPendingAlert } from "../../charges/components/DailyPendingAlert";
import { AMOUNT_NOT_AVAILABLE_MESSAGE, hasEarlierPayments } from "../release.adapter";
import type { RegisteredSettlement } from "../release.types";
// §11 + honestidade de dinheiro — a quitação registra o ATO DE DINHEIRO (charging:settle, SEM PSP/PIX — D-Ω5P-07).
// A UI EXIBE o total apurado do backend e, após a quitação, o que ELA recebeu (o total do veículo tem linha própria). NUNCA afirma
// "quitado" enquanto há débito em aberto (o rótulo do total segue a reconciliação, igual à Guia de débitos).


export function QuitacaoPanel({
  statement,
  settleResult,
  canSettle,
  canViewReceipt = false,
  canOpenStatement = false,
  canSeeAmounts = true,
  unanswered = false,
  busy,
  onSettle,
}: {
  readonly statement: ChargeStatementView | null;
  readonly settleResult: RegisteredSettlement | null;
  readonly canSettle: boolean;
  /** B-LEG-M04-10 — a sessão pode abrir o destino (`/finance`, aba A receber). Sem isso, nenhuma ação de abrir o recebimento. */
  readonly canViewReceipt?: boolean;
  /** B-LEG-M04-05 — a sessão pode abrir o extrato na aparência atual do Financeiro. */
  readonly canOpenStatement?: boolean;
  /** Sem `charging:read` o servidor não manda valor: a tela diz isso, nunca R$ 0,00. */
  readonly canSeeAmounts?: boolean;
  /** Há um envio desta pessoa ainda sem resposta: abrir a janela confere no servidor antes de qualquer outro. */
  readonly unanswered?: boolean;
  readonly busy: boolean;
  readonly onSettle: () => void;
}) {
  const currency = statement?.currency ?? "BRL";
  const underReconciliation = Boolean(statement && (statement.reconciliationPending || statement.overAccruedDailies > 0));
  // Nada a receber nem a acertar: o botão trava com o motivo. O isento nunca trava aqui, e o envio sem resposta segue conferível.
  const settled =
    statement !== null &&
    !underReconciliation &&
    !statement.exemption &&
    !statement.dailyPending &&
    statement.balance !== null && !/[1-9]/.test(statement.balance) &&
    /[1-9]/.test(statement.paidTotal) &&
    !statement.lines.some((line) => line.kind !== "ADJUSTMENT" && !line.settledAt);
  const nothingToSettle = settled && !unanswered;
  // B-LEG-M04-10 — o recebimento que a quitação criou, aberto no Financeiro já reduzido a ele. Só existe com o id do
  // recebimento (a conciliação não cria) E com a leitura do destino; o predicado é o mesmo da rota e da aba.
  const receiptHref = settleResult && canViewReceipt ? titleFocusHref(settleResult.titleId) : null;
  const statementHref = settleResult && canOpenStatement ? accountDayHref(settleResult.accountId, settleResult.paidOn, settleResult.entryId) : null;

  return (
    <Card title="Quitação">
      {unanswered && canSettle ? (
        <Alert title="Há um envio sem confirmação" tone="warning">
          A resposta do servidor não chegou. Abra para conferir se a quitação entrou, antes de receber de novo.
        </Alert>
      ) : null}

      {statement ? (
        <>
          <div className="ondas-quitacaopanel-1" >
            {/* Honestidade: sob reconciliação pendente o total é "apurado" (memória de cálculo), não "devido" — o
                ledger append-only ainda inclui diárias que o estorno da quitação corrige. */}
            <span>{underReconciliation ? "Total apurado (memória de cálculo)" : "Total devido"}</span>
            <span>{formatMoney(statement.balance, currency)}</span>
          </div>
          <DailyPendingAlert pending={statement.dailyPending} />
          {/[1-9]/.test(statement.paidTotal) ? <p className="ondas-quitacaopanel-2" >{`Já pago: ${formatMoney(statement.paidTotal, currency)}.`}</p> : null}
          <p className="ondas-quitacaopanel-2" >
            A quitação registra o pagamento presencial que já entrou na conta do pátio e acerta as diárias lançadas além do
            início da liberação. A cobrança on-line, quando existir, aparece no cartão abaixo.
          </p>
        </>
      ) : !canSeeAmounts ? (
        <p className="ondas-quitacaopanel-3" >{AMOUNT_NOT_AVAILABLE_MESSAGE}</p>
      ) : (
        <StatePanel tone="empty" title="Guia de débitos indisponível"
          detail="Não foi possível ler a guia de débitos deste processo agora." />
      )}

      {settleResult ? (
        <div className="ondas-quitacaopanel-4" >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <BadgeCheck size={16} aria-hidden color="var(--tela-ok-medio)" />
            <strong style={{ fontSize: 14, color: "var(--tela-ok-forte)" }}>Quitação registrada</strong>
            {settleResult.amount !== null ? <Badge tone="success">{`${settleResult.chargeCount} ${settleResult.chargeCount === 1 ? "encargo" : "encargos"}`}</Badge> : null}
          </div>
          {settleResult.amount !== null ? (
            <div className="ondas-quitacaopanel-5" >
              <span>Recebido nesta quitação</span>
              <span>{formatMoney(settleResult.amount, currency)}</span>
            </div>
          ) : (
            <p className="ondas-quitacaopanel-2" >Foi um acerto, sem valor recebido.</p>
          )}
          {hasEarlierPayments(settleResult) ? (
            <p className="ondas-quitacaopanel-2" >{`${settleResult.amount !== null ? "Total pago neste veículo, com esta quitação" : "Já pago antes neste veículo"}: ${formatMoney(settleResult.settledTotal, currency)}.`}</p>
          ) : null}
          {settleResult.estornoCount > 0 ? (
            <p className="ondas-quitacaopanel-2" >
              {`${settleResult.estornoCount} ${settleResult.estornoCount === 1 ? "estorno de reconciliação lançado" : "estornos de reconciliação lançados"} (diárias lançadas depois do início da liberação).`}
            </p>
          ) : null}
          {receiptHref || statementHref ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
              {receiptHref ? (
                <Link to={receiptHref} className="ui-button ui-button--secondary ui-button--sm" style={{ textDecoration: "none" }} aria-label="Ver o recebimento desta quitação no Financeiro">
                  <ReceiptText size={14} aria-hidden /> Ver recebimento
                </Link>
              ) : null}
              {statementHref ? (
                <Link to={statementHref} className="ui-button ui-button--secondary ui-button--sm" style={{ textDecoration: "none" }} aria-label="Ver no extrato da conta, no dia do pagamento">
                  <Landmark size={14} aria-hidden /> Ver no extrato
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {canSettle ? (
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 12, marginTop: 12 }}>
          {nothingToSettle ? <span id="quitacao-ja-quitado" style={{ fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>Este veículo já está quitado. Não há valor a receber.</span> : null}
          <Button type="button" variant={settleResult ? "secondary" : "primary"} onClick={onSettle} disabled={busy || nothingToSettle} aria-describedby={nothingToSettle ? "quitacao-ja-quitado" : undefined} aria-label={unanswered ? "Conferir envio da quitação" : "Registrar quitação"} aria-haspopup="dialog">
            <Coins size={15} aria-hidden /> {unanswered ? "Conferir envio" : "Registrar quitação"}
          </Button>
        </div>
      ) : (
        <p className="ondas-quitacaopanel-6" >Você não tem permissão para registrar a quitação.</p>
      )}
    </Card>
  );
}

export default QuitacaoPanel;
