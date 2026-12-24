import { ChevronRight } from "lucide-react";

import { Alert, Badge, Button, Card } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import { formatReceiptInstant, receiptMethodLabel } from "../release.adapter";
import type { SettlementReceiptListItem } from "../release.types";

// B-LEG-M03-04c — os recibos do veículo, do mais novo para o mais antigo, em qualquer etapa da liberação. A linha inteira abre
// o recibo. Sem recibo, o cartão não aparece; leitura que falhou é dita como falha, nunca como "não há recibo".
const ROW_CSS = `
.recibos-lista { display: grid; gap: var(--space-6); margin: 0; padding: 0; list-style: none; }
.recibos-linha { display: flex; align-items: center; gap: var(--space-12); width: 100%; height: 44px; padding: 0 var(--space-12); border: 1px solid var(--border-subtle); border-radius: var(--radius-6); background: var(--surface-panel); color: var(--text-primary); font: inherit; font-size: var(--text-sm); text-align: left; cursor: pointer; }
.recibos-linha:hover { border-color: var(--color-core-accent); }
.recibos-linha:focus-visible { outline: 2px solid var(--color-core-accent); outline-offset: 2px; }
.recibos-linha__meio { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }
.recibos-linha__valor { font-weight: 700; color: var(--text-strong); font-variant-numeric: tabular-nums; }
.recibos-linha svg { flex: none; }`;

export function RecibosQuitacaoPanel({
  items,
  failed,
  onRetry,
  onOpen,
}: {
  readonly items: readonly SettlementReceiptListItem[];
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly onOpen: (receiptId: string) => void;
}) {
  if (items.length === 0 && !failed) return null;
  return (
    <Card title="Recibos de quitação">
      <style>{ROW_CSS}</style>
      {failed ? (
        <div role="alert">
          <Alert title="Não foi possível ler os recibos" tone="warning">
            {items.length > 0 ? "A lista abaixo pode estar desatualizada. " : null}
            <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
              Tentar de novo
            </Button>
          </Alert>
        </div>
      ) : null}
      <ul className="recibos-lista">
        {items.map((item) => {
          const paidOn = formatReceiptInstant(item.paidAt, null);
          const method = receiptMethodLabel(item.paymentMethod);
          const amount = formatMoney(item.amount, item.currency);
          return (
            <li key={item.id}>
              <button type="button" className="recibos-linha" onClick={() => onOpen(item.id)} aria-haspopup="dialog" aria-label={`Abrir o recibo de ${amount}, recebido em ${paidOn}, ${method}${item.reversedAt ? ", estornado" : ""}`}>
                <span>{paidOn}</span>
                <span className="recibos-linha__meio" title={method}>{method}</span>
                {item.reversedAt ? <Badge tone="warning">Estornado</Badge> : null}
                <span className="recibos-linha__valor">{amount}</span>
                <ChevronRight size={16} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export default RecibosQuitacaoPanel;
