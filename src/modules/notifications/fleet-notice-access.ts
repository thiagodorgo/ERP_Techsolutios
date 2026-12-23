import type { Permission } from "../core-saas/permissions/catalog.js";

/**
 * Origem do aviso → tela da Frota que libera o conteúdo dele.
 *
 * A tela da Frota é liberada por pessoa. O aviso leva número de apólice, prazo de multa e revisão de viatura, então
 * só chega e só aparece para quem tem a tela correspondente. Origem nova da Frota entra aqui, e só aqui: a leitura e
 * o disparo usam este mapa. `maintenance_item` é o lembrete da próxima revisão, criado pela própria manutenção.
 */
export const FLEET_NOTICE_SCREENS = {
  fine: "screen:fleet.fines",
  insurance_policy: "screen:fleet.insurance",
  maintenance_order: "screen:fleet.maintenance",
  maintenance_item: "screen:fleet.maintenance",
} as const satisfies Readonly<Record<string, Permission>>;

/** Origens de aviso que a pessoa NÃO pode ver, pelas permissões efetivas dela. Vazio = vê todas. */
export function hiddenFleetSources(permissions: readonly Permission[]): readonly string[] {
  return Object.entries(FLEET_NOTICE_SCREENS)
    .filter(([, screen]) => !permissions.includes(screen))
    .map(([sourceType]) => sourceType);
}
