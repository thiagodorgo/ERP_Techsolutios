import type { WorkOrderListItem, WorkOrdersData } from "./work-orders.types";

// D-BUSCA-PADRAO — o que a tela de Ordens de Serviço entrega à busca da barra lateral: a procura do servidor (código,
// título, cliente, endereço) mais a placa nas OS já carregadas, que a procura da rota não cobre.

const plain = (value: string | null | undefined) => (value ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const plateOf = (value: string | null | undefined) => plain(value).replace(/[^a-z0-9]/g, "");

export function workOrderPaletteLabel(order: WorkOrderListItem): string {
  return [order.code, order.vehiclePlate, order.title].filter(Boolean).join(" · ");
}

export async function findWorkOrdersForPalette(
  query: string,
  loaded: readonly WorkOrderListItem[],
  search: (term: string) => Promise<WorkOrdersData>,
): Promise<WorkOrderListItem[]> {
  const term = plain(query).trim();
  const plate = plateOf(query);
  const local = loaded.filter(
    (order) =>
      (plate.length >= 3 && plateOf(order.vehiclePlate).includes(plate)) ||
      [order.code, order.title, order.customerName].some((value) => plain(value).includes(term)),
  );
  // Leitura que falha não apaga o que já está na tela (e a busca de telas segue).
  const remote = await search(query).then(
    (data) => (data.source === "api" ? data.items : []),
    () => [],
  );
  return [...new Map([...local, ...remote].map((order) => [order.id, order])).values()];
}
