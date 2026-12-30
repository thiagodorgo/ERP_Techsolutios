import { useRef, useState } from "react";

import { Modal } from "../../../../components/ui";
import { formatMoney } from "../auction.adapter";
import { MIN_SALE_AMOUNT, parseSaleAmount, type LaunchReturnInput, type ReturnItem } from "../auction-return.adapter";
import { formatDateTimeBr } from "./views/leiloes.shared";

// B-LEG-M06-07 — as janelas do retorno, em paisagem: lançar o valor, conferir o lançamento de outra pessoa e devolver.

type ModalProps = { readonly item: ReturnItem; readonly busy: boolean; readonly error: string | null; readonly onClose: () => void };

export function Resumo({ rows }: { readonly rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="leiloes-envio__resumo">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Rodape({ busy, onClose, label, disabled }: { readonly busy: boolean; readonly onClose: () => void; readonly label: string; readonly disabled?: boolean }) {
  return (
    <div className="leiloes-form__footer">
      <button type="button" className="pat-btn" onClick={onClose} disabled={busy}>Fechar</button>
      <button type="submit" className="pat-btn pat-btn--primary" disabled={busy || disabled}>{busy ? "Aguarde…" : label}</button>
    </div>
  );
}

export const loteRows = (item: ReturnItem) => [["Lote", item.lotNumber ?? "—"], ["Placa", item.plate ?? "—"], ["Veículo", item.vehicle ?? "—"]] as const;

export function LancarValorModal({ item, busy, error, onClose, onSubmit }: ModalProps & { readonly onSubmit: (input: LaunchReturnInput) => void }) {
  const [amount, setAmount] = useState("");
  const [name, setName] = useState("");
  const [documentType, setDocumentType] = useState("");
  const [documentNumber, setDocumentNumber] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  // A mesma tentativa repetida leva a mesma chave; dado corrigido é outro pedido.
  const attempt = useRef({ data: "", id: "" });
  const value = parseSaleAmount(amount);

  const submit = () => {
    if (value === null) return setLocalError("Informe o valor da venda em reais, como 1.500,00.");
    if (Number(value) < MIN_SALE_AMOUNT) return setLocalError("O valor da venda precisa ser de R$ 100,00 ou mais.");
    const winner = [name.trim(), documentType, documentNumber.trim()];
    if (winner.some(Boolean) && !winner.every(Boolean)) return setLocalError("Preencha nome, tipo e número do documento do arrematante, ou deixe os três em branco.");
    setLocalError(null);
    const data = JSON.stringify([value, winner]);
    if (attempt.current.data !== data) attempt.current = { data, id: crypto.randomUUID() };
    onSubmit({
      client_action_id: attempt.current.id, item_id: item.itemId, sale_amount: value,
      ...(winner[0] ? { winner_name: winner[0], winner_document_type: winner[1], winner_document_number: winner[2] } : {}),
    });
  };

  return (
    <Modal title="Lançar o valor da venda" open onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-envio-janela"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) submit();
        }}
      >
        <div className="leiloes-envio__colunas">
          <section className="leiloes-envio__quadro">
            <h3>Lote enviado</h3>
            <Resumo rows={loteRows(item)} />
          </section>
          <section className="leiloes-form">
            <label className="leiloes-field" htmlFor="retorno-valor">
              <span className="leiloes-field__label">Valor da venda (R$)</span>
              <input id="retorno-valor" value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoComplete="off" placeholder="0,00" disabled={busy} required />
              <span className="leiloes-field__hint">{value === null ? "A partir de R$ 100,00." : `Vai ser lançado ${formatMoney(value)}.`}</span>
            </label>
            <p className="leiloes-form__aviso">Depois de lançar, outra pessoa confere. A venda só é gravada na conferência.</p>
          </section>
          <section className="leiloes-form">
            <label className="leiloes-field" htmlFor="retorno-arrematante">
              <span className="leiloes-field__label">Arrematante (se já souber)</span>
              <input id="retorno-arrematante" value={name} onChange={(event) => setName(event.target.value)} maxLength={200} autoComplete="off" disabled={busy} />
            </label>
            <label className="leiloes-field" htmlFor="retorno-documento-tipo">
              <span className="leiloes-field__label">Documento</span>
              <select id="retorno-documento-tipo" value={documentType} onChange={(event) => setDocumentType(event.target.value)} disabled={busy}>
                <option value="">Escolha</option>
                <option value="CPF">CPF</option>
                <option value="CNPJ">CNPJ</option>
                <option value="OUTRO">Outro documento</option>
              </select>
            </label>
            <label className="leiloes-field" htmlFor="retorno-documento">
              <span className="leiloes-field__label">Número do documento</span>
              <input id="retorno-documento" value={documentNumber} onChange={(event) => setDocumentNumber(event.target.value)} maxLength={40} autoComplete="off" disabled={busy} />
            </label>
          </section>
        </div>
        {localError ?? error ? <p className="leiloes-form__erro" role="alert">{localError ?? error}</p> : null}
        <Rodape busy={busy} onClose={onClose} label="Lançar valor" disabled={amount.trim() === ""} />
      </form>
    </Modal>
  );
}

export function ConferirValorModal({ item, busy, error, onClose, onSubmit }: ModalProps & { readonly onSubmit: (soleReason?: string) => void }) {
  const entry = item.entry!;
  const alone = entry.isMine && entry.canConfirmAlone;
  const [reason, setReason] = useState("");
  return (
    <Modal title="Conferir o valor lançado" open onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-envio-janela"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && (!alone || reason.trim())) onSubmit(alone ? reason.trim() : undefined);
        }}
      >
        <div className="leiloes-envio__colunas">
          <section className="leiloes-envio__quadro">
            <h3>Lote enviado</h3>
            <Resumo rows={loteRows(item)} />
          </section>
          <section className="leiloes-envio__quadro">
            <h3>Venda lançada</h3>
            <Resumo rows={[
              ["Valor da venda", formatMoney(entry.saleAmount)],
              ["Arrematante", entry.winnerName ?? "Não informado"],
              ["Documento", entry.winnerDocument ? `${entry.winnerDocumentType === "OUTRO" ? "Outro" : entry.winnerDocumentType} ${entry.winnerDocument}` : "Não informado"],
            ]} />
          </section>
          <section className="leiloes-envio__quadro">
            <h3>Quem lançou</h3>
            <Resumo rows={[["Pessoa", entry.createdByName ?? "—"], ["Quando", formatDateTimeBr(entry.createdAt)]]} />
            <p>Compare com o documento do leiloeiro. Ao confirmar, a venda é gravada e as diárias param na data do leilão.</p>
          </section>
        </div>
        {alone ? (
          <label className="leiloes-field" htmlFor="retorno-motivo-sozinho">
            <span className="leiloes-field__label">Motivo para conferir sem outra pessoa</span>
            <textarea id="retorno-motivo-sozinho" rows={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} required />
            <span className="leiloes-field__hint">Não há outra pessoa habilitada neste pátio. O motivo fica registrado.</span>
          </label>
        ) : null}
        {error ? <p className="leiloes-form__erro" role="alert">{error}</p> : null}
        <Rodape busy={busy} onClose={onClose} label="Confirmar venda" disabled={alone && !reason.trim()} />
      </form>
    </Modal>
  );
}

export function DevolverValorModal({ item, busy, error, onClose, onSubmit }: ModalProps & { readonly onSubmit: (reason: string) => void }) {
  const entry = item.entry!;
  const [reason, setReason] = useState("");
  return (
    <Modal title={entry.isMine ? "Retirar o seu lançamento" : "Devolver o lançamento"} open onClose={onClose} size="lg">
      <form
        className="leiloes-form leiloes-envio-janela"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && reason.trim()) onSubmit(reason.trim());
        }}
      >
        <div className="leiloes-form__cols">
          <section className="leiloes-envio__quadro">
            <h3>Lote enviado</h3>
            <Resumo rows={[...loteRows(item), ["Valor lançado", formatMoney(entry.saleAmount)]]} />
          </section>
          <label className="leiloes-field" htmlFor="retorno-motivo">
            <span className="leiloes-field__label">Motivo</span>
            <textarea id="retorno-motivo" rows={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} required />
            <span className="leiloes-field__hint">O lote volta a esperar o valor, e o motivo fica à vista de quem lançar de novo.</span>
          </label>
        </div>
        {error ? <p className="leiloes-form__erro" role="alert">{error}</p> : null}
        <Rodape busy={busy} onClose={onClose} label={entry.isMine ? "Retirar lançamento" : "Devolver lançamento"} disabled={!reason.trim()} />
      </form>
    </Modal>
  );
}
