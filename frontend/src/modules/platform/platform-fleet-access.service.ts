import { isMockMode } from "../../config/env";
import { ApiError, apiData, apiRequest } from "../../services/api/client";

// B-DEPLOY-ACESSOS-INICIAIS F5 — "Acesso à Frota". Rotas do Admin da Plataforma (§5.3 do plano):
// GET/PUT/DELETE /platform/tenants/:tenantId/fleet-access. O servidor é quem decide; a tela só mostra o que ele
// devolve. Falha de leitura é erro (nunca lista vazia).

/** Telas do controle nominal da plataforma; o padrão de perfil é calculado pelo servidor. */
export const FLEET_ACCESS_SCREENS = [
  { key: "screen:registry.vehicles", label: "Veículos", module: "vehicles" },
  { key: "screen:fleet.fuel", label: "Abastecimento", module: "vehicles" },
  { key: "screen:fleet.maintenance", label: "Manutenção", module: "vehicles" },
  { key: "screen:fleet.purchase-orders", label: "Pedidos de compra", module: "vehicles" },
  { key: "screen:fleet.purchase-quotes", label: "Cotações", module: "vehicles" },
  { key: "screen:fleet.fines", label: "Multas", module: "vehicles" },
  { key: "screen:fleet.insurance", label: "Seguros", module: "vehicles" },
  { key: "screen:fleet.damages", label: "Danos", module: "vehicles" },
  { key: "screen:fleet.statement", label: "Extrato do profissional", module: "vehicles" },
  { key: "screen:fleet.statementDetail", label: "Extrato do profissional: detalhe", module: "vehicles" },
  { key: "screen:telemetry.rastreamento", label: "Rastreamento", module: "telemetry" },
  { key: "screen:telemetry.quilometragem", label: "Quilometragem", module: "telemetry" },
] as const;

export const VEHICLES_SCREEN = "screen:registry.vehicles";
/** Telas que escolhem veículo pela projeção resumida, sem exigir o cadastro completo. */
export const SCREENS_THAT_PICK_VEHICLE: readonly string[] = [
  "screen:fleet.fuel",
  "screen:fleet.maintenance",
  "screen:fleet.fines",
  "screen:fleet.insurance",
  "screen:fleet.damages",
];

export function fleetScreenLabel(key: string): string {
  return FLEET_ACCESS_SCREENS.find((screen) => screen.key === key)?.label ?? "Tela da Frota";
}

export type FleetAccessPerson = {
  readonly userId: string;
  readonly name: string;
  readonly roles: readonly string[];
  readonly grantedScreens: readonly string[];
  readonly revocableScreens: readonly string[];
  readonly deniedScreens: readonly string[];
  readonly inaccessibleScreens: readonly string[];
};

export type FleetAccessData =
  | { readonly status: "ready"; readonly people: readonly FleetAccessPerson[] }
  | { readonly status: "forbidden" | "error" | "mock"; readonly people: readonly never[] };

export type FleetAccessContext = { readonly token?: string; readonly tenantId?: string; readonly role?: string; readonly permissions?: string[] };

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

export function adaptFleetAccess(raw: unknown): FleetAccessPerson[] | null {
  if (!Array.isArray(raw)) return null;
  const people: FleetAccessPerson[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return null;
    const row = entry as Record<string, unknown>;
    if (typeof row.userId !== "string" || typeof row.name !== "string" || !Array.isArray(row.grantedScreens)) return null;
    people.push({
      userId: row.userId,
      name: row.name,
      roles: strings(row.roles),
      grantedScreens: strings(row.grantedScreens),
      revocableScreens: strings(row.revocableScreens ?? row.grantedScreens),
      deniedScreens: strings(row.deniedScreens),
      inaccessibleScreens: strings(row.inaccessibleScreens),
    });
  }
  return people;
}

const base = (tenantId: string) => `/platform/tenants/${encodeURIComponent(tenantId)}/fleet-access`;

export async function getFleetAccess(tenantId: string, context: FleetAccessContext): Promise<FleetAccessData> {
  if (isMockMode()) return { status: "mock", people: [] };
  try {
    const people = adaptFleetAccess(await apiData<unknown>(base(tenantId), context));
    return people ? { status: "ready", people } : { status: "error", people: [] };
  } catch (error) {
    const forbidden = error instanceof ApiError && (error.status === 401 || error.status === 403);
    return { status: forbidden ? "forbidden" : "error", people: [] };
  }
}

export async function changeFleetAccess(
  operation: "grant" | "revoke",
  tenantId: string,
  userId: string,
  body: { readonly screens: readonly string[]; readonly reason: string },
  context: FleetAccessContext,
): Promise<void> {
  await apiRequest<void>(`${base(tenantId)}/${encodeURIComponent(userId)}`, {
    ...context,
    method: operation === "grant" ? "PUT" : "DELETE",
    body,
  });
}

export function fleetAccessErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return "Seu perfil não permite alterar o acesso à Frota.";
    if (error.status === 404) return "Esta pessoa não foi encontrada nesta organização.";
    if (error.status === 422) return "Uma das telas escolhidas não está disponível. Nada foi alterado.";
    if (error.status === 503) return "O acesso à Frota está indisponível agora. Nada foi alterado.";
  }
  return "Não foi possível confirmar a alteração. Confira a lista antes de tentar de novo.";
}
