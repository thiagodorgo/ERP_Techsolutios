import type { Prisma } from "@prisma/client";

import { assignedToActorOperatorIds, type WorkOrderListReadScope, type WorkOrderYardReadScope } from "./work-order.types.js";
import { isWorkOrderUuid } from "./work-order.validators.js";

/**
 * B-SEG-OS-PATIO — o filtro de quem lê OS sem ver a empresa inteira, num lugar só: a lista, a porta do detalhe e a lista
 * de despachos usam este mesmo objeto, então não divergem.
 *
 * O pátio da OS é o gravado nela. Só as OS de antes não têm um: nelas vale o pátio padrão da unidade do órgão, a mesma
 * regra da alocação, e sem esse também não casam com pátio nenhum. A OS atribuída à própria pessoa entra sempre.
 *
 * O `AND` por fora é obrigatório: quem chama pode ter outro `OR` no topo (a busca), e um apagaria o outro. `in: []` é falso.
 */
export function workOrderYardReadWhere(scope: WorkOrderYardReadScope): Prisma.WorkOrderWhereInput {
  return {
    AND: [
      {
        OR: [
          { yard_id: { in: [...scope.yardIds] } }, // OS-PATIO:patio
          { yard_id: null, authority_unit: { default_yard_id: { in: [...scope.yardIds] } } }, // OS-PATIO:patio-antigo
          { assigned_operator_id: { in: assignedToActorOperatorIds(scope.assignedToActor).filter(isWorkOrderUuid) } }, // OS-PATIO:tecnico
        ],
      },
    ],
  };
}

/** B-SEG-OS-PATIO (F2) — o recorte da lista para quem soma OS por fora dela (painel, série e desempenho). */
export function workOrderReadWhere(scope: WorkOrderListReadScope): Prisma.WorkOrderWhereInput {
  if (scope.assignedToActor) {
    return { assigned_operator_id: { in: assignedToActorOperatorIds(scope.assignedToActor).filter(isWorkOrderUuid) } };
  }
  return scope.yardRead ? workOrderYardReadWhere(scope.yardRead) : {}; // OS-PATIO:numeros
}
