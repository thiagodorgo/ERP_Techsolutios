import { Plus, Printer, Trash2 } from "lucide-react";
import { useState, type CSSProperties } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, PrintHoldBanner, type PrintReading } from "../../../../components/patterns";
import { Alert, Button, Chip, Skeleton } from "../../../../components/ui";
import { formatCost, formatQuantity, getMaintenanceItemTypeLabel, getMaintenanceItemTypeTone } from "../maintenance-orders.adapter";
import type { MaintenanceOrderItem, MaintenanceOrderTotals } from "../maintenance-orders.types";

// Ω4C PR-06 — grade de itens da manutenção + totalizadores. TODOS os valores (lineTotal por linha e os totais)
// são DERIVADOS server-side e exibidos como vêm (D-Ω4C-MANUT-TOTALS-DERIVED) — o cliente NUNCA fabrica total.

const sectionStyle: CSSProperties = { marginTop: "var(--space-16)" };
const headRowStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-8)", marginBottom: "var(--space-8)" };
const titleStyle: CSSProperties = { margin: 0, fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--text-secondary)" };
const toolbarStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-6)" };
const emptyStyle: CSSProperties = { padding: "var(--space-16)", textAlign: "center", color: "var(--text-secondary)", fontSize: "var(--text-sm)" };
const totalsRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: "var(--space-16)", marginTop: "var(--space-12)" };
const totalCellStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const totalGrandStyle: CSSProperties = { fontSize: "var(--text-md)", color: "var(--text-primary)", fontWeight: 700 };

// Valor total DERIVADO do backend (unit × qty) — exibido como veio, nunca recalculado aqui.
const COLUMNS: readonly DenseColumn<MaintenanceOrderItem>[] = [
  { key: "description", header: "Descrição", render: (item) => item.description || "—" },
  { key: "type", header: "Tipo", width: 104, render: (item) => <Chip tone={getMaintenanceItemTypeTone(item.itemType)}>{getMaintenanceItemTypeLabel(item.itemType)}</Chip> },
  { key: "lineTotal", header: "Valor total", width: 112, align: "right", render: (item) => formatCost(item.lineTotal) },
];

export function MaintenanceItemsSection({
  items,
  totals,
  loading = false,
  error = null,
  canEdit = false,
  busyItemId = null,
  onAdd,
  onEditItem,
  onRemoveItem,
  onPrint,
  printReading = { state: "read" },
}: {
  readonly items: readonly MaintenanceOrderItem[];
  readonly totals: MaintenanceOrderTotals;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly canEdit?: boolean;
  readonly busyItemId?: string | null;
  readonly onAdd: () => void;
  readonly onEditItem: (item: MaintenanceOrderItem) => void;
  readonly onRemoveItem: (item: MaintenanceOrderItem) => void;
  readonly onPrint: () => void;
  readonly printReading?: PrintReading;
}) {
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <section style={sectionStyle} aria-label="Itens da manutenção">
      <div style={headRowStyle}>
        <h3 style={titleStyle}>Itens</h3>
        <div style={toolbarStyle}>
          <Button type="button" size="sm" variant="ghost" aria-label="Imprimir manutenção" onClick={onPrint} disabled={printReading.state !== "read"}>
            <Printer size={14} aria-hidden /> Imprimir
          </Button>
          {canEdit ? (
            <Button type="button" size="sm" aria-label="Adicionar item" onClick={onAdd}>
              <Plus size={14} aria-hidden /> Adicionar item
            </Button>
          ) : null}
        </div>
      </div>

      <PrintHoldBanner reading={printReading} />

      {error ? (
        <Alert title="Não foi possível carregar os itens" tone="warning">
          {error}
        </Alert>
      ) : null}

      {loading && items.length === 0 ? <Skeleton lines={3} /> : null}

      {items.length > 0 || (!loading && !error && printReading.state === "read") ? (
        items.length === 0 ? (
          <p style={emptyStyle}>Nenhum item cadastrado nesta manutenção.</p>
        ) : (
          <DenseTable
            columns={COLUMNS}
            rows={items}
            keyForRow={(item) => item.id}
            sort={null}
            detailColumnWidth={32}
            onSort={() => undefined}
            expandedKey={openId}
            onRowClick={(item) => setOpenId(openId === item.id ? null : item.id)}
            isRowExpandable={() => canEdit}
            cellTitle={(item, column) => (column === "description" ? item.description : undefined)}
            renderDetail={(item) => (
              <div className="pat-ab-detail-content">
                <DetailProp label="Quantidade">{formatQuantity(item.quantity)}</DetailProp>
                <DetailProp label="Valor unitário">{formatCost(item.unitValue)}</DetailProp>
                <div className="pat-ab-detail-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label={`Editar item ${item.description}`}
                    disabled={busyItemId === item.id}
                    onClick={() => onEditItem(item)}
                  >
                    Editar
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Excluir item ${item.description}`}
                    disabled={busyItemId === item.id}
                    onClick={() => onRemoveItem(item)}
                  >
                    <Trash2 size={14} aria-hidden /> Excluir
                  </Button>
                </div>
              </div>
            )}
          />
        )
      ) : null}

      {/* Totalizadores DERIVADOS do backend (D-Ω4C-MANUT-TOTALS-DERIVED). ESTOQUE cai no bucket Produtos. */}
      <div style={totalsRowStyle}>
        <span style={totalCellStyle}>
          Total Serviços: <strong>{formatCost(totals.totalServices)}</strong>
        </span>
        <span style={totalCellStyle}>
          Total Produtos: <strong>{formatCost(totals.totalProducts)}</strong>
        </span>
        <span style={totalGrandStyle}>Total: {formatCost(totals.total)}</span>
      </div>
    </section>
  );
}

export default MaintenanceItemsSection;
