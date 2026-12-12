import type { ImpoundStatus } from "../impound/impound.types.js";

export const ROW_ACTIONS_VERSION = "2026-12-05.m10-01c";

export type YardVehicleRowAction = {
  readonly id: string;
  readonly channel: "web" | "portal";
  readonly permission: string | null;
  readonly states: "any" | readonly ImpoundStatus[];
  readonly route: string | null;
  readonly owner: string | null;
};

// B-LEG-M10-01c (§4.2) — tabela única "ação do menu ⋮ × perfil × estado do veículo", declarativa.
// `route` de "web" é relativo a `/api/v1`; `route` de "portal" é relativo a `/portal/v1/authority`.
// `states: "any"` para leitura; escrita aponta para a constante do serviço quando ela existe. Sem
// constante exportada, a escrita fica "any" e o servidor garante o estado (409) — pendência
// `P-M10-01-ESTADO-SEM-CONSTANTE`; nenhuma regra é inventada aqui.
export const YARD_VEHICLE_ROW_ACTIONS: readonly YardVehicleRowAction[] = [
  { id: "impound.details", channel: "web", permission: "impound:read", states: "any", route: "/impound-processes/:processId", owner: null },
  { id: "impound.qr-label", channel: "web", permission: "impound:read", states: "any", route: "/impound-processes/:processId/qr-label", owner: null },
  { id: "impound.inspection", channel: "web", permission: "impound:read", states: "any", route: "/impound-processes/:processId/inspection", owner: null },
  { id: "impound.received-documents", channel: "web", permission: "impound:read", states: "any", route: "/impound-processes/:processId/received-documents", owner: null },
  { id: "impound.issue-notification", channel: "web", permission: "impound:notify", states: "any", route: "/impound-processes/:processId/notifications/:notificationId/issue", owner: null },
  { id: "party.owner-personal-data", channel: "web", permission: "parties:read_personal", states: "any", route: "/parties/:partyId/personal-data", owner: null },
  { id: "authority.release-decision", channel: "portal", permission: null, states: "any", route: "/approvals/:processId/decide", owner: null },
  { id: "authority.bin-lookup", channel: "portal", permission: null, states: "any", route: null, owner: "B-LEG-M10-06" },
  { id: "authority.qr-print", channel: "portal", permission: null, states: "any", route: null, owner: "B-LEG-M10-06" },
  { id: "authority.transport-authorization", channel: "portal", permission: null, states: "any", route: null, owner: "B-LEG-M10-05" },
];

export function resolveRowActions(
  channel: "web" | "portal",
  permissions: readonly string[],
  status: ImpoundStatus,
): readonly YardVehicleRowAction[] {
  return YARD_VEHICLE_ROW_ACTIONS.filter(
    (entry) =>
      entry.channel === channel &&
      (entry.permission === null || permissions.includes(entry.permission)) &&
      (entry.states === "any" || entry.states.includes(status)),
  );
}
