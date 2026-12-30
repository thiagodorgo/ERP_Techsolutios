
import { PrintHoldBanner, type PrintReading } from "../../../../components/patterns";
import { Button, Modal } from "../../../../components/ui";
import {
  formatCost,
  formatMaintenanceDate,
  formatQuantity,
  getMaintenanceItemTypeLabel,
  getMaintenanceStatusLabel,
  getMaintenanceTypeLabel,
} from "../maintenance-orders.adapter";
import type { MaintenanceOrder, MaintenanceOrderItem, MaintenanceOrderTotals } from "../maintenance-orders.types";

// Ω4C PR-06 — Imprimir a manutenção. 100% client-side (window.print()), espelhando PrintWorkOrderModal: não há
// rota/endpoint de impressão nem PDF no backend. Imprime cabeçalho + itens + totais com os dados JÁ carregados
// (itens/totais DERIVADOS do backend) — nada é fabricado aqui; sem itens, imprime "Nenhum item…" honesto.

const PRINT_CSS = `
.mo-print-root { display: none; }
@media print {
  body * { visibility: hidden !important; }
  .mo-print-hide { display: none !important; }
  .mo-print-root, .mo-print-root * { visibility: visible !important; }
  .mo-print-root { display: block !important; position: absolute !important; left: 0; top: 0; width: 100%; color: #000; }
  .mo-print-anchor { position: static !important; }
  .ui-overlay { position: static !important; background: none !important; display: block !important; padding: 0 !important; }
  .ui-modal { position: static !important; overflow: visible !important; max-height: none !important; width: auto !important; border: none !important; box-shadow: none !important; background: none !important; }
  .mo-print-section { page-break-inside: avoid; }
}
`;

export function PrintMaintenanceOrderModal({
  order,
  items,
  totals,
  vehicleLabel,
  reading = { state: "read" },
  onClose,
}: {
  readonly order: MaintenanceOrder;
  readonly items: readonly MaintenanceOrderItem[];
  readonly totals: MaintenanceOrderTotals;
  readonly vehicleLabel: string;
  /** Leitura do detalhe: sem ela concluída, a folha nem é montada. */
  readonly reading?: PrintReading;
  readonly onClose: () => void;
}) {
  function handlePrint() {
    if (typeof window !== "undefined" && typeof window.print === "function") window.print();
  }

  return (
    <Modal title="Imprimir manutenção" open onClose={onClose}>
      <style>{PRINT_CSS}</style>

      <div className="mo-print-hide">
        <PrintHoldBanner reading={reading} />
        <p className="pat-maintenance-style-aaa9ab6d">Confira os dados antes de imprimir a manutenção.</p>
        <footer className="pat-maintenance-footer">
          <Button type="button" variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button type="button" onClick={handlePrint} disabled={reading.state !== "read"}>
            Imprimir
          </Button>
        </footer>
      </div>

      {/* Área imprimível: invisível na tela, é o que sai no papel. */}
      {reading.state === "read" ? <div className="mo-print-root">
        <h1 className="pat-maintenance-style-48b47bd9">Manutenção · {vehicleLabel}</h1>
        <div className="pat-maintenance-style-92dd82cc">Impressa em {formatMaintenanceDate(new Date().toISOString())}</div>

        <section className="mo-print-section pat-maintenance-style-8d16d0ba" >
          <h2 className="pat-maintenance-style-0ddcc1ee">Informações gerais</h2>
          <PrintRow label="Viatura" value={vehicleLabel} />
          <PrintRow label="Tipo" value={getMaintenanceTypeLabel(order.type)} />
          <PrintRow label="Situação" value={getMaintenanceStatusLabel(order.status)} />
          <PrintRow label="Agendada para" value={formatMaintenanceDate(order.scheduledFor)} />
          <PrintRow label="Concluída em" value={formatMaintenanceDate(order.completedAt)} />
          <PrintRow label="Próxima manutenção" value={formatMaintenanceDate(order.nextDueAt)} />
          {order.supplier ? <PrintRow label="Fornecedor" value={order.supplier} /> : null}
          {order.description ? <PrintRow label="Descrição" value={order.description} /> : null}
        </section>

        <section className="mo-print-section pat-maintenance-style-8d16d0ba" >
          <h2 className="pat-maintenance-style-0ddcc1ee">Itens</h2>
          {items.length === 0 ? (
            <div className="pat-maintenance-style-55f56057">Nenhum item cadastrado nesta manutenção.</div>
          ) : (
            <table className="pat-maintenance-style-57761fd3">
              <thead>
                <tr>
                  <th className="pat-maintenance-style-953f5aab">Descrição</th>
                  <th className="pat-maintenance-style-953f5aab">Tipo</th>
                  <th className="pat-maintenance-style-646f89d5">Qtd</th>
                  <th className="pat-maintenance-style-646f89d5">Valor unit.</th>
                  <th className="pat-maintenance-style-646f89d5">Total</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="pat-maintenance-style-0dcf05f4">{item.description}</td>
                    <td className="pat-maintenance-style-0dcf05f4">{getMaintenanceItemTypeLabel(item.itemType)}</td>
                    <td className="pat-maintenance-style-66a9d23d">{formatQuantity(item.quantity)}</td>
                    <td className="pat-maintenance-style-66a9d23d">{formatCost(item.unitValue)}</td>
                    <td className="pat-maintenance-style-66a9d23d">{formatCost(item.lineTotal)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="pat-maintenance-style-7686ee64" colSpan={4}>
                    Total Serviços
                  </td>
                  <td className="pat-maintenance-style-f0ba55b7">{formatCost(totals.totalServices)}</td>
                </tr>
                <tr>
                  <td className="pat-maintenance-style-7686ee64" colSpan={4}>
                    Total Produtos
                  </td>
                  <td className="pat-maintenance-style-f0ba55b7">{formatCost(totals.totalProducts)}</td>
                </tr>
                <tr>
                  <td className="pat-maintenance-style-7686ee64" colSpan={4}>
                    Total
                  </td>
                  <td className="pat-maintenance-style-f0ba55b7">{formatCost(totals.total)}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </section>
      </div> : null}
    </Modal>
  );
}

function PrintRow({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="pat-maintenance-style-c4928af7">
      <span className="pat-maintenance-style-6439a1ab">{label}:</span>
      <span>{value}</span>
    </div>
  );
}

export default PrintMaintenanceOrderModal;
