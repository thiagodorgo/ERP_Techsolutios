import type { Prisma } from "@prisma/client";

import { PrismaWorkOrderRepository } from "./work-order-prisma.repository.js";
import type { ConfirmCreationYardInput, WorkOrderCreateUnit } from "./work-order-create-unit.js";
import type { WorkOrderRepository } from "./work-order.repository.js";

// B-O6R-09 · fatia 6 (item fundido pelo dono, `D-PORTAO-3-RECOMENDACOES-1111` Q1 (c); emenda 1 §1.4 e emenda 1.1 EM1-07) —
// o ESCOPO DE ESCRITA de uma OS criada dentro de uma transação de outro módulo (a aprovação do orçamento). No Prisma, o
// escopo é o `tx` da transação de quem chama: a OS, as vistorias e o evento `work_order_created` são gravados nele, junto
// da reserva e do vínculo do orçamento. Na memória, é um repositório que delega ao armazém compartilhado e sabe desfazer
// o que gravou (`discardStaged`), de forma síncrona.
//
// Só o que `WorkOrderService.persistPreparedCreate` precisa: a confirmação do pátio, `nextCode`, `create` e `createEvent`.

export type WorkOrderWriteRepository = Pick<WorkOrderCreateUnit, "confirmCreationYard" | "nextCode" | "create" | "createEvent">;

export type MemoryWorkOrderScope = {
  readonly kind: "memory";
  readonly repository: WorkOrderWriteRepository;
  /** Confirma o que foi gravado (só limpa o registro de desfazer). */
  commitStaged(): void;
  /** Desfaz, de forma síncrona, a OS, os eventos, as atribuições e as vistorias gravados por este escopo. */
  discardStaged(): void;
};

export type WorkOrderWriteScope = { readonly kind: "prisma"; readonly tx: Prisma.TransactionClient } | MemoryWorkOrderScope;

// B-O6R-09 · Emenda 4 (`D-B-O6R-09-ATRIBUICAO-NA-MAE`) — o repositório de OS preso ao `tx` da MÃE do despacho. A
// atribuição da OS (a leitura, o UPDATE, a linha de `work_order_assignments` e o `work_order_assigned`) é gravada na
// transação do despacho: ou ficam os três, ou nenhum. `assignFromDispatch` chama `this.client.$transaction`
// (work-order-prisma.repository.ts); num `tx`, isso vira um SAVEPOINT dentro da mãe (adapter-pg; C4E-05): o erro
// atravessa até a mãe, que volta inteira. Único chamador: `PrismaFieldDispatchRepository.txScope` (guarda (vii)).
export type WorkOrderAssignRepository = Pick<
  WorkOrderRepository,
  "findById" | "findActorOperatorProfileId" | "assignFromDispatch" | "freezeChecklistSnapshot" | "freezeChecklistLinkSnapshots" | "changeStatus" | "createEvent"
>;

export function workOrderAssignRepositoryForTx(tx: Prisma.TransactionClient): WorkOrderAssignRepository {
  return new PrismaWorkOrderRepository(tx);
}

export function workOrderRepositoryForScope(scope: WorkOrderWriteScope): WorkOrderWriteRepository {
  if (scope.kind === "prisma") {
    return new PrismaWorkOrderRepository(scope.tx);
  }

  return scope.repository;
}

export function confirmYardInTx(tx: Prisma.TransactionClient, input: ConfirmCreationYardInput): Promise<void> {
  return new PrismaWorkOrderRepository(tx).confirmCreationYard(input);
}
