
import { Button, Modal } from "../../../../components/ui";
import {
  formatBRL,
  formatCommissionDate,
  getCommissionSourceLabel,
  getSettlementLabel,
  isCalculationSettled,
} from "../commissions.adapter";
import type { CommissionCalculation } from "../commissions.types";

// Ω4C PR-10 (D-Ω4C-REM-PRINT) — imprimir a conferência de remunerações. 100% client-side (window.print()),
// espelhando PrintFineModal/PrintDamageModal: não há rota/endpoint de impressão nem PDF no backend. Imprime
// SOMENTE as linhas já carregadas — nada é fabricado (D-007). §2.8: o profissional sai só como NOME/rótulo,
// nunca CNH nem id técnico.

const PRINT_CSS = `
.rem-print-root { display: none; }
@media print {
  body * { visibility: hidden !important; }
  .rem-print-hide { display: none !important; }
  .rem-print-root, .rem-print-root * { visibility: visible !important; }
  .rem-print-root { display: block !important; position: absolute !important; left: 0; top: 0; width: 100%; color: #000; }
  .ui-overlay { position: static !important; background: none !important; display: block !important; padding: 0 !important; }
  .ui-modal { position: static !important; overflow: visible !important; max-height: none !important; width: auto !important; border: none !important; box-shadow: none !important; background: none !important; }
  .rem-print-section { page-break-inside: avoid; }
}
`;


export function PrintRemuneracoesModal({
  professionalName,
  periodLabel,
  calculations,
  total,
  onClose,
}: {
  readonly professionalName: string;
  readonly periodLabel: string;
  readonly calculations: readonly CommissionCalculation[];
  readonly total: number;
  readonly onClose: () => void;
}) {
  function handlePrint() {
    if (typeof window !== "undefined" && typeof window.print === "function") window.print();
  }

  return (
    <Modal title="Imprimir remunerações" open onClose={onClose}>
      <style>{PRINT_CSS}</style>

      <div className="rem-print-hide">
        <p className="remuneracao-impressao__introducao">Confira as remunerações antes de imprimir.</p>
        <footer className="remuneracao-impressao__rodape">
          <Button type="button" variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button type="button" onClick={handlePrint}>
            Imprimir
          </Button>
        </footer>
      </div>

      {/* Área imprimível: invisível na tela, é o que sai no papel. */}
      <div className="rem-print-root">
        <h1 style={{ fontSize: 16, margin: "0 0 2px" }}>Remunerações · {professionalName}</h1>
        <div style={{ fontSize: 11, marginBottom: 12 }}>
          Período {periodLabel} · Impresso em {formatCommissionDate(new Date().toISOString())}
        </div>

        <section className="rem-print-section">
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #000" }}>
                <th className="remuneracao-impressao__celula">Data</th>
                <th className="remuneracao-impressao__celula">Origem</th>
                <th className="remuneracao-impressao__valor">Valor</th>
                <th className="remuneracao-impressao__celula">Situação</th>
              </tr>
            </thead>
            <tbody>
              {calculations.map((calc) => (
                <tr key={calc.id} style={{ borderBottom: "1px solid #CBD5E1" }}>
                  <td className="remuneracao-impressao__celula">{formatCommissionDate(calc.createdAt)}</td>
                  <td className="remuneracao-impressao__celula">{getCommissionSourceLabel(calc.sourceType)}</td>
                  <td className="remuneracao-impressao__valor">{formatBRL(calc.amount)}</td>
                  <td className="remuneracao-impressao__celula">{getSettlementLabel(isCalculationSettled(calc))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{ borderTop: "1px solid #000", fontWeight: 700 }}>
                <td className="remuneracao-impressao__celula" colSpan={2}>
                  Total a pagar
                </td>
                <td className="remuneracao-impressao__valor">{formatBRL(total)}</td>
                <td className="remuneracao-impressao__celula" />
              </tr>
            </tfoot>
          </table>
        </section>
      </div>
    </Modal>
  );
}

export default PrintRemuneracoesModal;
