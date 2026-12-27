import { useState } from "react";

import { formatMoney } from "../../charges/charges.adapter";
import type { ReleaseApiContext } from "../../release/release.types";
import { reverseCashOut } from "../cash-page.service";
import type { CashMovement } from "../cash-page.types";
import { useCashAct } from "../useCashOut";
import { Fato, JanelaDecisao } from "./CaixaJanela";
import { CASH_OUT_LABELS } from "./PendenciasAutorizacao";

/** Estorno de despesa ou retirada, pelo detalhe da linha. Repetir é seguro: a segunda vez o servidor diz que já foi. */
export function EstornoSaidaModal({ row, context, onChanged, onClose }: { readonly row: CashMovement; readonly context: ReleaseApiContext; readonly onChanged: () => void; readonly onClose: () => void }) {
  const { busy, notice, run } = useCashAct(onChanged);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const cashOut = row.cashOut;
  if (!cashOut) return null;
  async function confirm(requestId: string): Promise<void> {
    if (reason.trim().length < 3) return setMissing(true);
    if (!(await run(() => reverseCashOut(context, requestId, reason.trim())))) return;
    onChanged();
    onClose();
  }
  return (
    <JanelaDecisao
      title="Estornar saída" subtitle={<>Registrada por <strong>{cashOut.registeredBy ?? "outra pessoa"}</strong></>}
      facts={<><Fato label={CASH_OUT_LABELS[cashOut.kind]} strong>{formatMoney(row.amount.replace("-", ""))}</Fato><Fato label={cashOut.kind === "expense" ? "Para quem" : "Para onde"}>{cashOut.destination}</Fato></>}
      effect="O dinheiro volta para a gaveta. A saída continua no movimento, com o estorno em outra linha."
      reasonLabel="Por que está estornando?" reason={reason} missing={missing} onReason={(value) => { setMissing(false); setReason(value); }}
      confirm="Estornar" danger busy={busy} notice={notice} onConfirm={() => void confirm(cashOut.requestId)} onClose={onClose}
    />
  );
}
