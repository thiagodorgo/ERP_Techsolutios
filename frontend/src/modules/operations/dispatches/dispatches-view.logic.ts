import { ApiError } from "../../../services/api/client";
import type { DispatchListItem, DispatchStatus } from "./dispatches.types";

// Núcleo da tela de Despachos (referência `screen-refs/web/despachos.png`): os grupos dos cartões e as etapas da linha do
// tempo. Só lê o que a lista já traz; nenhum número, hora ou parada nasce aqui.

export type DispatchGroup = "all" | "assigned" | "inRoute" | "inService" | "completed" | "cancelled" | "urgent";

/** Os mesmos recortes de `calculateDispatchesSummary` (o teste confere as somas uma a uma). */
const GROUP_STATUSES: Record<Exclude<DispatchGroup, "all" | "urgent">, readonly DispatchStatus[]> = {
  assigned: ["assigned", "accepted", "reassigned"],
  inRoute: ["on_route", "arrived"],
  inService: ["in_service"],
  completed: ["completed"],
  cancelled: ["cancelled", "failed"],
};

export const DISPATCH_GROUPS: readonly { readonly key: DispatchGroup; readonly label: string }[] = [
  { key: "all", label: "Todos" },
  { key: "assigned", label: "Aguardando saída" },
  { key: "inRoute", label: "Em trânsito" },
  { key: "inService", label: "Em atendimento" },
  { key: "completed", label: "Concluídos" },
  { key: "cancelled", label: "Cancelados" },
  { key: "urgent", label: "Urgentes" },
];

export function groupLabel(group: DispatchGroup): string {
  return DISPATCH_GROUPS.find((entry) => entry.key === group)!.label;
}

export function inDispatchGroup(item: Pick<DispatchListItem, "status" | "priority">, group: DispatchGroup): boolean {
  if (group === "all") return true;
  if (group === "urgent") return item.priority === "urgent";
  return GROUP_STATUSES[group].includes(item.status);
}

export type DispatchStage = {
  readonly status: DispatchStatus;
  readonly label: string;
  readonly timeOf: (item: DispatchListItem) => string | null | undefined;
};

export const DISPATCH_STAGES: readonly DispatchStage[] = [
  { status: "assigned", label: "Atribuído", timeOf: (item) => item.createdAt },
  { status: "accepted", label: "Aceito", timeOf: (item) => item.acceptedAt },
  { status: "on_route", label: "Deslocamento", timeOf: (item) => item.onRouteAt },
  { status: "arrived", label: "No local", timeOf: (item) => item.arrivedAt },
  { status: "in_service", label: "Atendimento", timeOf: (item) => item.inServiceAt },
  { status: "completed", label: "Concluído", timeOf: (item) => item.completedAt },
];

/** Quantas etapas o despacho alcançou; `null` = encerrado sem conclusão (cancelado ou falhou). */
export function stagesReached(status: DispatchStatus): number | null {
  if (status === "cancelled" || status === "failed") return null;
  if (status === "draft") return 0;
  if (status === "reassigned") return 1;
  return DISPATCH_STAGES.findIndex((stage) => stage.status === status) + 1;
}

/** O motivo da recusa em português de negócio; o corpo do servidor nunca vai para a tela. */
export function describeDispatchWriteError(error: unknown): string {
  const status = error instanceof ApiError ? error.status : null;
  if (status === 401 || status === 403) return "O seu perfil não permite esta alteração neste despacho. Nada foi gravado.";
  if (status === 404) return "A ordem de serviço, o técnico ou o despacho não foi encontrado. Nada foi gravado.";
  if (status === 409) return "A situação da ordem de serviço ou do despacho não permite esta alteração. Confira a situação atual e tente de novo.";
  if (status === 400 || status === 422) return "Confira os dados informados e tente de novo. Nada foi gravado.";
  return "Não foi possível confirmar a alteração. Veja na lista se ela já aparece antes de tentar de novo.";
}
