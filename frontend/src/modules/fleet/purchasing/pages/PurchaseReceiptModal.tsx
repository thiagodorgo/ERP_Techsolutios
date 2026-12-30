import { useRef, useState, type FormEvent } from "react";

import { Alert, Button, Input, Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { canReceiveItem, receivePurchaseOrder, type PurchaseOrderContext, type PurchaseOrderRow, type PurchaseReceipt } from "../purchase-orders.service";

export function PurchaseReceiptModal({ order, context, onClose, onSaved }: {
  readonly order: PurchaseOrderRow;
  readonly context: PurchaseOrderContext;
  readonly onClose: () => void;
  readonly onSaved: (receipt: PurchaseReceipt) => void;
}) {
  const [number, setNumber] = useState("");
  const [series, setSeries] = useState("");
  const [receivedAt, setReceivedAt] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);
  const inFlight = useRef(false);
  const pending = useRef<Parameters<typeof receivePurchaseOrder>[2] | null>(null);
  const items = order.items.filter(canReceiveItem);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setError(null);
    if (!pending.current) {
      const received = [];
      for (const item of items) {
        const text = quantities[item.id]?.trim();
        if (!text) continue;
        const match = /^(\d{1,7})(?:[,.](\d{1,3}))?$/.exec(text);
        if (!match) { setError(`Informe uma quantidade válida para ${item.description}.`); return; }
        const quantity = `${match[1]}.${(match[2] ?? "").padEnd(3, "0")}`;
        if (Number(quantity) === 0 || Number(quantity) > Number(item.remainingQuantity)) {
          setError(`A quantidade de ${item.description} deve ser maior que zero e caber no saldo.`);
          return;
        }
        received.push({ orderItemId: item.id, quantity });
      }
      if (!number.trim() || !receivedAt || !dueDate || !received.length) {
        setError("Informe a nota fiscal, a data do recebimento, o vencimento e o que chegou.");
        return;
      }
      pending.current = {
        clientActionId: crypto.randomUUID(), nf_number: number.trim(), nf_series: series.trim() || null,
        received_at: receivedAt, due_date: dueDate, items: received,
      };
    }

    inFlight.current = true;
    setBusy(true);
    try {
      const receipt = await receivePurchaseOrder(context, order.id, pending.current);
      onSaved(receipt);
    } catch (cause) {
      const rejected = cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408;
      if (rejected) pending.current = null;
      setAwaitingConfirmation(!rejected);
      if (!rejected) setError("Não foi possível confirmar o recebimento. Tente novamente para conferir o mesmo envio.");
      else if (cause.reason === "receipt_quantity_exceeded") setError("O saldo mudou. Feche e abra o recebimento para consultar os valores atuais.");
      else if (cause.status === 403) setError("Seu perfil não pode registrar este recebimento.");
      else setError("O servidor recusou o recebimento. Confira as informações antes de reenviar.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function close() {
    if (!inFlight.current && !awaitingConfirmation) onClose();
  }

  return <Modal open title="Receber pedido" size="lg" onClose={close}>
    <form className="fleet-purchase-receipt" onSubmit={(event) => void submit(event)}>
      {error ? <div role="alert"><Alert tone="danger" title="Recebimento não confirmado">{error}</Alert></div> : null}
      <fieldset disabled={busy || awaitingConfirmation} className="form-grid" style={{ border: 0, margin: 0, minInlineSize: 0, padding: 0, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, max(185px, 22%)), 1fr))" }}>
        <Input id="purchase-receipt-number" label="Número da nota fiscal" required value={number} onChange={(event) => setNumber(event.target.value)} />
        <Input id="purchase-receipt-series" label="Série da nota fiscal" value={series} onChange={(event) => setSeries(event.target.value)} />
        <Input id="purchase-receipt-date" label="Data do recebimento" type="date" required value={receivedAt} onChange={(event) => setReceivedAt(event.target.value)} />
        <Input id="purchase-receipt-due-date" label="Vencimento" type="date" required value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
        {items.map((item) => <Input key={item.id} id={`purchase-receipt-quantity-${item.id}`} label={item.description}
          helper={`Quantidade em aberto: ${Number(item.remainingQuantity).toLocaleString("pt-BR", { maximumFractionDigits: 3 })}`}
          inputMode="decimal" value={quantities[item.id] ?? ""} onChange={(event) => setQuantities((previous) => ({ ...previous, [item.id]: event.target.value }))} />)}
      </fieldset>
      <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end", marginTop: "var(--space-12)" }}>
        <Button type="button" variant="secondary" disabled={busy || awaitingConfirmation} onClick={close}>Fechar</Button>
        <Button type="submit" disabled={busy}>{busy ? "Registrando…" : awaitingConfirmation ? "Tentar novamente" : "Registrar recebimento"}</Button>
      </div>
    </form>
  </Modal>;
}
