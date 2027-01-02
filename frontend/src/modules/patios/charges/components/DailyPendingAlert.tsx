import { Alert } from "../../../../components/ui";
import type { ChargeStatementView } from "../charges.types";

/** B-69 — ao lado do saldo: quantas diárias estão fora da conta. Sem serviço de diária, a frase do servidor já diz que o carro não sai. */
export function DailyPendingAlert({ pending }: { readonly pending: ChargeStatementView["dailyPending"] }) {
  if (!pending) return null;
  return (
    <Alert title={pending.message} tone="warning">
      {pending.code === "NO_CURRENT_TARIFF" ? "O carro não sai enquanto a tarifa não for cadastrada." : null}
    </Alert>
  );
}
