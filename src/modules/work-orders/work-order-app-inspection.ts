import { MOBILE_SCREEN_ACCESS, MOBILE_TOW_APP_PERMISSION } from "../mobile/mobile-access.js";
import type { FieldServiceKind } from "./work-order.field-kind.js";
import type { WorkOrder, WorkOrderActorContext } from "./work-order.types.js";

/**
 * O `checklistId` da LISTA de OS (`GET /work-orders`), a única leitura que o app de campo faz da OS.
 *
 * No app, o id liga a seção de vistorias e TRAVA o "Concluir OS" até haver coleta concluída NAQUELE aparelho. Por
 * isso ele só sai quando abre um caminho que termina; fora disso sai `null` e o app conclui como sem vistoria. O
 * vínculo completo continua no detalhe da OS. A trava do servidor (entrega em aberto → 422) não muda.
 */
export type WorkOrderInspectionRun = {
  readonly workOrderId: string;
  readonly templateId: string;
  readonly role: string | null;
  readonly status: string;
};

const INSPECTION_SCREEN_PERMISSION = MOBILE_SCREEN_ACCESS.find(({ id }) => id === "mobile.towInspection")!.permission;

// O app só oferece a vistoria com a tela liberada; baixar, responder e concluir pedem estas três chaves.
const INSPECTION_PERMISSIONS: readonly string[] = [
  MOBILE_TOW_APP_PERMISSION,
  INSPECTION_SCREEN_PERMISSION,
  "checklist_runs:read",
  "checklist_runs:update",
  "checklist_runs:complete",
];

// A leitura do app (`fromServerRole`): genérica e sem fase contam como coleta.
const COLLECTION_ROLES: readonly (string | null)[] = ["collection", "generic", null];

// O app só baixa e preenche vistoria `in_progress`. Enquanto ela existe, o servidor entrega o formulário mesmo com o
// modelo inativo ou arquivado (`renderChecklist`).
const OPEN_STATUS = "in_progress";

export function actorInspectsInApp(actor: Pick<WorkOrderActorContext, "permissions">): boolean {
  const held: readonly string[] = actor.permissions;
  return INSPECTION_PERMISSIONS.every((permission) => held.includes(permission));
}

/**
 *  · coleta em andamento do modelo vinculado: o técnico a abre, conclui e libera a OS;
 *  · guincho com entrega em andamento: o cartão da entrega precisa aparecer, seja de quem for a coleta. Sem ele o
 *    servidor recusaria a conclusão; concluída a entrega, a leitura seguinte devolve `null` e a OS é liberada.
 */
export function appInspectionChecklistId(
  workOrder: Pick<WorkOrder, "checklistId">,
  runs: readonly WorkOrderInspectionRun[],
  serviceKind: FieldServiceKind,
): string | null {
  const { checklistId } = workOrder;
  if (!checklistId) return null;
  const hasPath = runs.some(
    (run) =>
      run.status === OPEN_STATUS &&
      (run.role === "delivery"
        ? serviceKind === "tow"
        : COLLECTION_ROLES.includes(run.role) && run.templateId === checklistId),
  );
  return hasPath ? checklistId : null;
}
