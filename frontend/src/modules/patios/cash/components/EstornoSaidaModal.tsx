import { useState } from "react";

import { formatMoney } from "../../charges/charges.adapter";
import type { ReleaseApiContext } from "../../release/release.types";
import { reverseCashIn, reverseCashOut } from "../cash-page.service";
import type { CashMovement } from "../cash-page.types";
import { useCashAct } from "../useCashOut";
import { Fato, JanelaDecisao } from "./CaixaJanela";
import { CASH_OUT_LABELS } from "./PendenciasAutorizacao";

/** Estorno de despesa, retirada ou entrada avulsa, pelo detalhe da linha. Repetir é seguro: a segunda vez o servidor diz que já foi. */
export function EstornoSaidaModal({ row, context, onChanged, onClose }: { readonly row: CashMovement; readonly context: ReleaseApiContext; readonly onChanged: () => void; readonly onClose: () => void }) {
  const { busy, notice, run } = useCashAct(onChanged, row.cashIn ? "undo-enter" : "out");
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const { cashIn, cashOut } = row;
  async function confirm(): Promise<void> {
    if (reason.trim().length < 3) return setMissing(true);
    const why = reason.trim();
    if (!(await run(async () => (cashIn ? reverseCashIn(context, cashIn.id, why) : cashOut ? reverseCashOut(context, cashOut.requestId, why) : null)))) return;
    onChanged();
    onClose();
  }
  const common = {
    reasonLabel: "Por que está estornando?", reason, missing, onReason: (value: string) => { setMissing(false); setReason(value); },
    confirm: "Estornar", danger: true, busy, notice, onConfirm: () => void confirm(), onClose,
  };
  if (cashIn) {
    return (
      <JanelaDecisao
        title="Estornar entrada" subtitle={<>Registrada por <strong>{cashIn.registeredBy}</strong></>}
        facts={<><Fato label="Entrada avulsa" strong>{formatMoney(row.amount)}</Fato><Fato label="De quem veio">{cashIn.broughtBy}</Fato></>}
        effect="O dinheiro sai da gaveta. A entrada continua no movimento, com o estorno em outra linha."
        {...common}
      />
    );
  }
  if (!cashOut) return null;
  return (
    <JanelaDecisao
      title="Estornar saída" subtitle={<>Registrada por <strong>{cashOut.registeredBy ?? "outra pessoa"}</strong></>}
      facts={<><Fato label={CASH_OUT_LABELS[cashOut.kind]} strong>{formatMoney(row.amount.replace("-", ""))}</Fato><Fato label={cashOut.kind === "expense" ? "Para quem" : "Para onde"}>{cashOut.destination}</Fato></>}
      effect="O dinheiro volta para a gaveta. A saída continua no movimento, com o estorno em outra linha."
      {...common}
    />
  );
}
