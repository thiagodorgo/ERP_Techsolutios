import { CheckCheck, FilePenLine, Undo2, UserCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { Alert, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatMoney } from "../auction.adapter";
import { MIN_SALE_AMOUNT, parseSaleAmount, type ResultCorrection, type ResultCorrections, type ReturnItem } from "../auction-return.adapter";
import { getResultCorrections, type ResultCorrectionInput } from "../auction-return.service";
import type { AuctionApiContext } from "../auction.types";
import { loteRows, Resumo, Rodape } from "./RetornoLeilaoModais";
import { Field, formatDateTimeBr } from "./views/leiloes.shared";

// B-LEILAO-ENVIO-E-RETORNO (V2) — correção de um resultado já gravado, dentro do Retorno do leilão. Uma pessoa pede,
// outra decide; até lá a venda continua como está. O que cada um pode fazer vem do servidor.

const EMPTY: ResultCorrections = { items: [], canCorrect: false };
export type CorrectionsState = { readonly data: ResultCorrections; readonly failed: boolean };

/** Relê junto com a lista de lotes (`readAt` muda a cada leitura dela). Falha é avisada, nunca "nenhuma correção". */
export function useResultCorrections(context: AuctionApiContext, eventId: string, readAt: string | null): CorrectionsState {
  const [state, setState] = useState<CorrectionsState>({ data: EMPTY, failed: false });
  useEffect(() => {
    if (!readAt) return setState({ data: EMPTY, failed: false });
    let current = true;
    getResultCorrections(context, eventId).then(
      (data) => { if (current) setState({ data, failed: false }); },
      (error: unknown) => { if (current) setState({ data: EMPTY, failed: !(error instanceof ApiError && error.status === 403) }); },
    );
    return () => { current = false; };
  }, [context, eventId, readAt]);
  return state;
}

export const resultLabel = (result: ResultCorrection["saved"]): string => {
  if (result.outcome === "DESERTED") return "Sem lance";
  if (result.outcome === "NO_PAYMENT") return "Não pago";
  return result.soldAmount ? `Vendido por ${formatMoney(result.soldAmount)}` : "Vendido";
};
const vehicleLabel = (item: ResultCorrection): string => item.vehicle ?? "Veículo sem identificação";

export type CorrectionDecision = "confirm" | "reject";

export function CorrecoesPendentes({ state, onDecide }: { readonly state: CorrectionsState; readonly onDecide: (decision: CorrectionDecision, item: ResultCorrection) => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  if (state.failed) {
    return <div role="alert" className="leiloes-envio__aviso"><Alert title="Não foi possível ler as correções pendentes" tone="warning">Pode haver uma correção à espera de decisão. A leitura se repete com a lista.</Alert></div>;
  }
  const { items, canCorrect } = state.data;
  if (items.length === 0) return null;
  const columns: DenseColumn<ResultCorrection>[] = [
    { key: "placa", header: "Placa", width: "13%", tabular: true, render: (item) => item.plate ?? "—" },
    { key: "veiculo", header: "Veículo", render: vehicleLabel },
    { key: "gravado", header: "Gravado", width: "24%", render: (item) => resultLabel(item.saved) },
    { key: "correcao", header: "Correção pedida", width: "24%", render: (item) => resultLabel(item.proposed) },
    { key: "pedida", header: "Pedida em", width: "17%", tabular: true, render: (item) => formatDateTimeBr(item.proposedAt) },
  ];
  const titles: Record<string, (item: ResultCorrection) => string> = { veiculo: vehicleLabel, gravado: (item) => resultLabel(item.saved), correcao: (item) => resultLabel(item.proposed) };
  return (
    <section className="pat-table" aria-label="Correções para conferir" data-retorno-correcoes={items.length}>
      <div className="pat-table__topbar"><strong>Correções para conferir ({items.length})</strong></div>
      <DenseTable
        columns={columns} rows={items} keyForRow={(item) => item.id} sort={null} onSort={() => undefined}
        expandedKey={openId} onRowClick={(item) => setOpenId(openId === item.id ? null : item.id)}
        cellTitle={(item, key) => titles[key]?.(item)}
        renderDetail={(item) => (
          <div className="pat-ab-detail-content">
            <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
              <div className="pat-ab-detail-col">
                <div className="dcol-tit"><UserCheck size={14} aria-hidden="true" /> Resultado gravado</div>
                <Field label="Resultado">{resultLabel(item.saved)}</Field>
              </div>
              <div className="pat-ab-detail-col">
                <div className="dcol-tit"><FilePenLine size={14} aria-hidden="true" /> Correção pedida</div>
                <Field label="Resultado">{resultLabel(item.proposed)}</Field>
                {item.changesWinner ? <Field label="Arrematante ou nota">Também mudam</Field> : null}
              </div>
            </div>
            <div className="pat-ab-detail-actions">
              {canCorrect && !item.isMine ? (
                <>
                  <button type="button" className="pat-btn pat-btn--primary" onClick={() => onDecide("confirm", item)}><CheckCheck size={14} aria-hidden="true" /> Confirmar correção</button>
                  <button type="button" className="pat-btn" onClick={() => onDecide("reject", item)}><Undo2 size={14} aria-hidden="true" /> Recusar correção</button>
                </>
              ) : null}
              <Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(item.processId)}`}>Abrir o processo</Link>
              {item.isMine ? <span className="acao-dica">Você pediu esta correção. Outra pessoa precisa decidir.</span> : null}
              {!canCorrect && !item.isMine ? <span className="acao-dica">A decisão fica com quem registra resultados e vê os valores do leilão.</span> : null}
            </div>
          </div>
        )}
      />
    </section>
  );
}

type ModalProps = { readonly busy: boolean; readonly error: string | null; readonly onClose: () => void };

export function CorrigirResultadoModal({ item, busy, error, onClose, onSubmit }: ModalProps & { readonly item: ReturnItem; readonly onSubmit: (input: ResultCorrectionInput) => void }) {
  const [outcome, setOutcome] = useState<ResultCorrectionInput["outcome"]>("SOLD");
  const [amount, setAmount] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const value = parseSaleAmount(amount);
  const sold = outcome === "SOLD";
  const submit = () => {
    if (!sold) return onSubmit({ process_id: item.processId, outcome });
    if (value === null) return setLocalError("Informe o valor da venda em reais, como 1.500,00.");
    if (Number(value) < MIN_SALE_AMOUNT) return setLocalError("O valor da venda precisa ser de R$ 100,00 ou mais.");
    if (Number(value) === Number(item.saleAmount)) return setLocalError("Este já é o valor gravado.");
    setLocalError(null);
    onSubmit({ process_id: item.processId, outcome, sold_amount: value });
  };
  return (
    <Modal title="Corrigir o resultado" open onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-envio-janela"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) submit();
        }}
      >
        <div className="leiloes-form__cols">
          <section className="leiloes-envio__quadro">
            <h3>Venda gravada</h3>
            <Resumo rows={[...loteRows(item), ["Valor gravado", formatMoney(item.saleAmount)]]} />
          </section>
          <section className="leiloes-form">
            <label className="leiloes-field" htmlFor="correcao-resultado">
              <span className="leiloes-field__label">Resultado certo</span>
              <select id="correcao-resultado" value={outcome} onChange={(event) => { setOutcome(event.target.value === "DESERTED" ? "DESERTED" : "SOLD"); setLocalError(null); }} disabled={busy}>
                <option value="SOLD">Vendido, com outro valor</option>
                <option value="DESERTED">Sem lance</option>
              </select>
            </label>
            {sold ? (
              <label className="leiloes-field" htmlFor="correcao-valor">
                <span className="leiloes-field__label">Valor certo da venda (R$)</span>
                <input id="correcao-valor" value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoComplete="off" placeholder="0,00" disabled={busy} required />
                <span className="leiloes-field__hint">{value === null ? "A partir de R$ 100,00." : `Vai ser pedido ${formatMoney(value)}.`}</span>
              </label>
            ) : null}
            <p className="leiloes-form__aviso">{sold ? "Outra pessoa decide. Até lá a venda continua como está e o pagamento não pode ser confirmado." : "Outra pessoa decide. Se confirmar, a venda é desfeita, o veículo volta para o lote e as diárias voltam a contar."}</p>
          </section>
        </div>
        {localError ?? error ? <p className="leiloes-form__erro" role="alert">{localError ?? error}</p> : null}
        <Rodape busy={busy} onClose={onClose} label="Pedir correção" disabled={sold && amount.trim() === ""} />
      </form>
    </Modal>
  );
}

export function DecidirCorrecaoModal({ item, decision, busy, error, onClose, onSubmit }: ModalProps & {
  readonly item: ResultCorrection; readonly decision: CorrectionDecision; readonly onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const confirm = decision === "confirm";
  return (
    <Modal title={confirm ? "Confirmar a correção" : "Recusar a correção"} open onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-envio-janela"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && reason.trim()) onSubmit(reason.trim());
        }}
      >
        <div className="leiloes-form__cols">
          <section className="leiloes-envio__quadro">
            <h3>O que muda</h3>
            <Resumo rows={[["Placa", item.plate ?? "—"], ["Veículo", item.vehicle ?? "—"], ["Gravado", resultLabel(item.saved)], ["Correção pedida", resultLabel(item.proposed)]]} />
          </section>
          <label className="leiloes-field" htmlFor="correcao-motivo">
            <span className="leiloes-field__label">Motivo</span>
            <textarea id="correcao-motivo" rows={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} required />
            <span className="leiloes-field__hint">{confirm ? "Compare com o documento do leiloeiro. O resultado antigo fica guardado no histórico." : "A venda continua como está."}</span>
          </label>
        </div>
        {error ? <p className="leiloes-form__erro" role="alert">{error}</p> : null}
        <Rodape busy={busy} onClose={onClose} label={confirm ? "Confirmar correção" : "Recusar correção"} disabled={!reason.trim()} />
      </form>
    </Modal>
  );
}
