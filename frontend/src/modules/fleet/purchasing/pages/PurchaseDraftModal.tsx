import { Trash2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import { Alert, Button, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { listInventoryItemsFromApi } from "../../../inventory/inventory.service";
import { listYardsFromApi } from "../../../patios/yards/yards.service";
import { readAllPages } from "../../../../services/api/read-all-pages";
import { listSuppliersFromApi } from "../../../registry/suppliers/suppliers.service";
import { useServerRead } from "../../../finance/useServerRead";
import type { PurchaseOrderContext } from "../purchase-orders.service";
import { orderTotalLabel, purchaseDecimal } from "../total";

import type { DraftPurchase, PurchaseDraftPayload } from "../purchase-draft.types";

type DraftItem = {
  readonly id?: string;
  readonly description: string;
  readonly partNumber: string;
  readonly inventoryItemId: string;
  readonly quantity: string;
  readonly unitValue: string | null;
};

type Option = { readonly id: string; readonly name: string };
const emptyItem = (): DraftItem => ({ description: "", partNumber: "", inventoryItemId: "", quantity: "", unitValue: "" });

function withSelected(options: readonly Option[], id: string | null | undefined, label: string): readonly Option[] {
  return id && !options.some((option) => option.id === id) ? [{ id, name: label }, ...options] : options;
}

export function PurchaseDraftModal({ context, permissions, kind, current, onClose, onSave }: {
  readonly context: PurchaseOrderContext;
  readonly permissions: readonly string[];
  readonly kind: "order" | "quote";
  readonly current: DraftPurchase | null;
  readonly onClose: () => void;
  readonly onSave: (payload: PurchaseDraftPayload) => Promise<void>;
}) {
  const [title, setTitle] = useState(current?.title ?? "");
  const [supplierId, setSupplierId] = useState(current?.supplierId ?? "");
  const [yardId, setYardId] = useState(current?.yardId ?? "");
  const [notes, setNotes] = useState(current?.notes ?? "");
  const [items, setItems] = useState<readonly DraftItem[]>(() => current?.items.map((item) => ({
    ...item, partNumber: item.partNumber ?? "", inventoryItemId: item.inventoryItemId ?? "",
  })) ?? [emptyItem()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  // O servidor devolve as duas listas de escolha a quem cria pedido ou cotação, mesmo sem as telas dos cadastros.
  const creates = permissions.includes("purchase_orders:create") || permissions.includes("purchase_quotes:create");
  const supplierAllowed = creates || permissions.includes("suppliers:read");
  const yardAllowed = creates || permissions.includes("yard:read");
  const inventoryAllowed = permissions.includes("inventory_items:read");
  const scope = `${context.tenantId}|${context.branchId}`;

  const lookups = useServerRead(scope, async () => {
    const [suppliers, yards, inventory] = await Promise.all([
      supplierAllowed ? readAllPages((page) => listSuppliersFromApi(context, { isActive: "active", ...page })) : undefined,
      yardAllowed ? readAllPages((page) => listYardsFromApi(context, { isActive: "active", ...page })) : undefined,
      inventoryAllowed ? readAllPages((page) => listInventoryItemsFromApi(context, { isActive: "active", ...page })) : undefined,
    ]);
    if ([suppliers, yards, inventory].some((data) => data?.source === "fallback")) throw new Error("Falha ao consultar catálogos");
    return { suppliers: suppliers?.items ?? [], yards: yards?.items ?? [], inventory: inventory?.items ?? [] };
  });
  const suppliers = withSelected(lookups.data?.suppliers ?? [], current?.supplierId, current?.supplierName ?? "Fornecedor vinculado");
  const yards = withSelected(lookups.data?.yards ?? [], current?.yardId, "Pátio vinculado");
  const inventory = lookups.data?.inventory ?? [];
  const valuesHidden = current?.items.some((item) => item.unitValue === null) ?? false;

  function setItem(index: number, patch: Partial<DraftItem>) {
    setItems((previous) => previous.map((item, position) => position === index ? { ...item, ...patch } : item));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setError(null);
    if (!title.trim() || !supplierId || (kind === "order" && !yardId)) {
      setError(kind === "order" ? "Informe o título, o fornecedor e o pátio." : "Informe o título e o fornecedor.");
      return;
    }
    const lines: NonNullable<PurchaseDraftPayload["items"]>[number][] = [];
    for (const [index, item] of items.entries()) {
      const quantity = purchaseDecimal(item.quantity, 3);
      const unitValue = item.unitValue === null ? undefined : purchaseDecimal(item.unitValue, 2);
      if (!item.description.trim() || !quantity || quantity === "0.000" || unitValue === null) {
        setError(`Confira a descrição, a quantidade e o valor do item ${index + 1}.`);
        return;
      }
      lines.push({ id: item.id, description: item.description.trim(), partNumber: item.partNumber.trim() || null,
        inventoryItemId: item.inventoryItemId || null, quantity, unitValue });
    }
    const changedItems = !current || lines.length !== current.items.length || lines.some((line, index) => {
      const original = current.items[index]!;
      return line.description !== original.description || line.partNumber !== (original.partNumber ?? null) ||
        line.inventoryItemId !== (original.inventoryItemId ?? null) || line.quantity !== original.quantity ||
        (line.unitValue ?? null) !== original.unitValue || line.id !== original.id;
    });
    const payload: PurchaseDraftPayload = {
      ...(!current || title.trim() !== current.title ? { title: title.trim() } : {}),
      ...(!current || supplierId !== current.supplierId ? { supplierId } : {}),
      ...((yardId || current?.yardId) && yardId !== (current?.yardId ?? "") ? { yardId: yardId || null } : {}),
      ...((notes.trim() || null) !== (current?.notes ?? null) ? { notes: notes.trim() || null } : {}),
      ...(changedItems ? { items: lines } : {}),
    };
    if (Object.keys(payload).length === 0) { onClose(); return; }
    inFlight.current = true;
    setBusy(true);
    try {
      await onSave(payload);
    } catch {
      setError("Não foi possível salvar. Confira os dados e tente novamente.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const totalItems = items.map((item) => ({
    quantity: purchaseDecimal(item.quantity, 3) ?? "0",
    unitValue: item.unitValue === null ? null : purchaseDecimal(item.unitValue, 2),
  }));
  const total = totalItems.every((item) => Number(item.quantity) > 0) ? orderTotalLabel(totalItems) : "—";
  const label = kind === "order" ? (current ? "Editar pedido" : "Novo pedido") : (current ? "Editar cotação" : "Nova cotação");
  const close = () => { if (!inFlight.current) onClose(); };
  const formColumns = { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, max(210px, 30%)), 1fr))" };
  return <Modal open title={label} size="lg" onClose={close}>
    <form className="fleet-purchase-draft" onSubmit={(event) => void submit(event)}>
      {error ? <div role="alert"><Alert tone="danger" title="Não foi possível salvar">{error}</Alert></div> : null}
      {lookups.status === "loading" ? <Skeleton lines={3} /> : null}
      {lookups.status === "error" || lookups.stale ? <Alert title="Não foi possível consultar os cadastros" tone="danger">
        <Button type="button" variant="secondary" onClick={() => void lookups.refresh()}>Tentar novamente</Button>
      </Alert> : null}
      <fieldset disabled={busy} style={{ border: 0, margin: 0, minInlineSize: 0, padding: 0 }}>
        <div className="form-grid" style={formColumns}>
          <Input id="purchase-draft-title" label="Título *" required maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
          {supplierAllowed ? <Select id="purchase-draft-supplier" label="Fornecedor *" required value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
            <option value="">Selecione o fornecedor…</option>
            {suppliers.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
          </Select> : null}
          {yardAllowed ? <Select id="purchase-draft-yard" label={kind === "order" ? "Pátio *" : "Pátio"} required={kind === "order"} value={yardId} onChange={(event) => setYardId(event.target.value)}>
            <option value="">Selecione o pátio…</option>
            {yards.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
          </Select> : null}
          <div style={{ gridColumn: "1 / -1" }}>
            <Input id="purchase-draft-notes" label="Observações" maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </div>
        </div>
        {items.map((item, index) => <fieldset key={item.id ?? `new-${index}`} style={{ border: 0, margin: "var(--space-12) 0", minInlineSize: 0, padding: 0 }}>
          <legend style={{ marginBottom: "var(--space-8)" }}>Item {index + 1}</legend>
          <div className="form-grid fleet-purchase-draft__item">
            <Input id={`purchase-draft-description-${index}`} label="Descrição *" required maxLength={300} value={item.description} onChange={(event) => setItem(index, { description: event.target.value })} />
            <Input id={`purchase-draft-part-${index}`} label="Código" maxLength={80} value={item.partNumber} onChange={(event) => setItem(index, { partNumber: event.target.value })} />
            {inventoryAllowed ? <Select id={`purchase-draft-stock-${index}`} label="Item do estoque" value={item.inventoryItemId} onChange={(event) => setItem(index, { inventoryItemId: event.target.value })}>
              <option value="">Sem vínculo</option>
              {withSelected(inventory, item.inventoryItemId, "Item vinculado").map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </Select> : null}
            <Input id={`purchase-draft-quantity-${index}`} label="Quantidade *" required inputMode="decimal" value={item.quantity} onChange={(event) => setItem(index, { quantity: event.target.value })} />
            {item.unitValue === null ? null : <Input id={`purchase-draft-value-${index}`} label="Valor unitário *" required inputMode="decimal" value={item.unitValue} onChange={(event) => setItem(index, { unitValue: event.target.value })} />}
            {items.length > 1 ? (
              <Button type="button" variant="secondary" aria-label={`Remover item ${index + 1}`}
                onClick={() => setItems((previous) => previous.filter((_, position) => position !== index))}>
                <Trash2 size={16} aria-hidden />
              </Button>
            ) : null}
          </div>
        </fieldset>)}
        {!valuesHidden && items.length < 50 ? <Button type="button" variant="secondary" onClick={() => setItems((previous) => [...previous, emptyItem()])}>Adicionar item</Button> : null}
        <p className="fleet-purchase-draft__total">{kind === "order" ? "Total do pedido" : "Total da cotação"}: <strong>{total}</strong></p>
      </fieldset>
      <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end", position: "sticky", bottom: 0, paddingBlock: "var(--space-8)", background: "var(--surface-panel)" }}>
        <Button type="button" variant="secondary" disabled={busy} onClick={close}>Fechar</Button>
        <Button type="submit" disabled={busy}>{busy ? "Salvando…" : "Salvar"}</Button>
      </div>
    </form>
  </Modal>;
}
