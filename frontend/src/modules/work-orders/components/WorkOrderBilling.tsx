import { useServerRead } from "../../finance/useServerRead";
import { listWorkOrderFinancials } from "../financials.service";
import { invoiceActionState } from "../work-order-invoice.model";
import type { WorkOrderListItem, WorkOrdersApiContext } from "../work-orders.types";

// B-LEG-M04-07 (07e) — no resumo da OS concluída, se ela já foi faturada. A resposta é dos itens que o servidor guarda;
// faturar continua na aba Financeiro da OS, onde o botão "Abrir o financeiro" leva.

export function WorkOrderBilling({ context, order }: { readonly context: WorkOrdersApiContext; readonly order: WorkOrderListItem }) {
  const read = useServerRead(`${context.tenantId}|${order.id}|${order.updatedAt}`, () => listWorkOrderFinancials(context, order.id));
  if (read.status === "forbidden") return <>Seu perfil não vê os valores desta OS</>;
  if (!read.data) return <>{read.status === "loading" ? "carregando…" : "não foi possível carregar"}</>;
  if (read.data.items.length === 0) return <b>Sem valores lançados</b>;
  const { pendingItems } = invoiceActionState(read.data, [], order.status);
  const pending = pendingItems.filter((item) => item.totalAmount > 0).length;
  const nothingInvoiced = pendingItems.length === read.data.items.length;
  if (pending === 0) return <>{nothingInvoiced ? "Sem valor a faturar" : "Faturada"}</>;
  return <b>{nothingInvoiced ? "Sem faturar" : `Faturada em parte: ${pending === 1 ? "falta 1 item" : `faltam ${pending} itens`}`}</b>;
}
