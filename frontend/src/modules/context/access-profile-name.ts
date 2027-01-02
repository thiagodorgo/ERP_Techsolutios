import { ACCESS_PROFILE_LABELS } from "../users/access-profile-labels";

// Quem tem mais de um perfil aparece com o principal, na mesma precedência do menu (`roleKindFor`); depois os perfis de
// pátio, do maior para o menor. Complementos e acessos por módulo só somam permissões: nunca dão nome à pessoa.
const MAIN_PROFILES = [
  "finance", "legacy_finance", "inventory", "support", "field_dispatcher", "operator", "field_technician", "technician",
  "super_admin", "platform_admin", "manager", "tenant_admin", "auditor", "viewer",
  "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_yard_supervisor", "legacy_release_operator",
  "legacy_yard_operator", "legacy_management_consultation", "legacy_consultation",
] as const;

/** O nome do perfil principal, como no cadastro de usuários. `undefined` quando nenhum perfil conhecido veio. */
export function accessProfileName(backendRoles: readonly string[]): string | undefined {
  const keys = new Set(backendRoles.map((role) => role.trim().toLowerCase()));
  const main = MAIN_PROFILES.find((key) => keys.has(key));
  return main && ACCESS_PROFILE_LABELS[main];
}
