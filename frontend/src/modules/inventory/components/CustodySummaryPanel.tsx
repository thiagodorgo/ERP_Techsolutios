import type { CSSProperties } from "react";

import { Alert, Button, EmptyState, Skeleton } from "../../../components/ui";
import { formatQuantity } from "../inventory.adapter";
import type { CustodySummary, InventoryItem } from "../inventory.types";

// Ω4C PR-08 — aba Resumo do modal de item: saldos POR CUSTÓDIA (Base/Profissional/Viatura) do
// custody-summary + saldo GLOBAL do item (Σ tudo — intocado). §2.8/LGPD: profissional só pelo nome
// (nunca CNH); viatura pela placa. Nada é fabricado — sem dado, mostra vazio honesto.

const rowStyle: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 12px", borderBottom: "1px solid var(--border-subtle)", fontSize: "var(--text-sm)" };
const rowLastStyle: CSSProperties = { ...rowStyle, borderBottom: "none" };

export function CustodySummaryPanel({
  item,
  summary,
  loading,
  error,
  onRetry,
}: {
  readonly item: InventoryItem;
  readonly summary: CustodySummary | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRetry?: () => void;
}) {
  if (error) {
    return (
      <Alert title="Não foi possível carregar os saldos por custódia" tone="warning">
        {error}{" "}
        {onRetry ? (
          <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
            Tentar novamente
          </Button>
        ) : null}
      </Alert>
    );
  }

  if (loading && !summary) {
    return <Skeleton lines={5} />;
  }

  const baseQty = summary?.baseQty ?? 0;
  const professionalTotalQty = summary?.professionalTotalQty ?? 0;
  const vehicleTotalQty = summary?.vehicleTotalQty ?? 0;
  const professionals = summary?.professionals ?? [];
  const vehicles = summary?.vehicles ?? [];

  return (
    <div>
      <div className="pat-inventory-grid">
        <Metric value={formatQuantity(baseQty, item.unit)} label="Qtd. Base" />
        <Metric value={formatQuantity(professionalTotalQty, item.unit)} label="Qtd. Profissional" />
        <Metric value={formatQuantity(vehicleTotalQty, item.unit)} label="Qtd. Viatura" />
        <Metric value={formatQuantity(item.saldo, item.unit)} label="Saldo global" />
      </div>

      <h3 className="pat-inventory-section-title">Profissionais</h3>
      <div className="pat-inventory-table-wrap">
        {professionals.length === 0 ? (
          <div className="pat-inventory-empty-row">Nenhum item sob custódia de profissional.</div>
        ) : (
          professionals.map((entry, index) => (
            <div key={entry.operatorProfileId} style={index === professionals.length - 1 ? rowLastStyle : rowStyle}>
              <span>{entry.name ?? "Profissional"}</span>
              <span className="pat-inventory-qty">{formatQuantity(entry.qty, item.unit)}</span>
            </div>
          ))
        )}
      </div>

      <h3 className="pat-inventory-section-title">Viaturas</h3>
      <div className="pat-inventory-table-wrap">
        {vehicles.length === 0 ? (
          <div className="pat-inventory-empty-row">Nenhum item sob custódia de viatura.</div>
        ) : (
          vehicles.map((entry, index) => (
            <div key={entry.vehicleId} style={index === vehicles.length - 1 ? rowLastStyle : rowStyle}>
              <span>{entry.plate ?? "Viatura"}</span>
              <span className="pat-inventory-qty">{formatQuantity(entry.qty, item.unit)}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function Metric({ value, label }: { readonly value: string; readonly label: string }) {
  return (
    <div className="pat-inventory-card">
      <div className="pat-inventory-card-value">{value}</div>
      <div className="pat-inventory-card-label">{label}</div>
    </div>
  );
}

export default CustodySummaryPanel;
