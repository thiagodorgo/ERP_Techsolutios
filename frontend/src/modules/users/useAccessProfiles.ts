// B-LEG-M11-06b — a tela Perfis de acesso lê GET /roles pelo MESMO hook da tela Usuários (`useRoleDefinitions`, do
// bloco pai B-LEG-M11-06) e só enriquece cada perfil com o tipo e o nome em português do catálogo fixo.

import { useMemo } from "react";

import type { EnrichedRole, ProfileKind, ProfilesData } from "./access-profiles.types";
import { ACCESS_PROFILE_LABELS } from "./access-profile-labels";
import { useRoleDefinitions } from "./useRoleDefinitions";

// Mapeamento de chave → tipo, espelhando o catálogo do servidor (legacy-access.catalog.ts + catalog.ts).
// Sem invenção: só o que está no código do servidor.
const ROLE_KIND: Record<string, ProfileKind> = {
  // Plataforma
  super_admin: "platform",
  platform_admin: "platform",
  // Padrão
  tenant_admin: "standard",
  manager: "standard",
  field_dispatcher: "standard",
  technician: "standard",
  viewer: "standard",
  operator: "standard",
  finance: "standard",
  inventory: "standard",
  field_technician: "standard",
  auditor: "standard",
  support: "standard",
  // Principais
  legacy_consultation: "principal",
  legacy_management_consultation: "principal",
  legacy_yard_operator: "principal",
  legacy_release_operator: "principal",
  legacy_yard_supervisor: "principal",
  legacy_unit_manager: "principal",
  legacy_unit_authority_manager: "principal",
  legacy_finance: "principal",
  // Complementos
  legacy_complement_void_impound: "complement",
  legacy_complement_revert_release: "complement",
  legacy_complement_issue_fiscal_document: "complement",
  legacy_complement_manage_fiscal_documents: "complement",
  legacy_complement_read_fiscal_documents: "complement",
  legacy_complement_manage_financial_titles: "complement",
  legacy_complement_manage_users: "complement",
  legacy_complement_notify_presentations: "complement",
  legacy_complement_transport_authorizations: "complement",
  legacy_complement_management_reports: "complement",
};

// Perfil que o catálogo ainda não conhece não mostra a chave técnica: aparece como "Perfil sem nome".
export function enrichRole(role: string, permissions: readonly string[]): EnrichedRole {
  const normalized = role.trim().toLowerCase();
  return {
    role: normalized,
    label: ACCESS_PROFILE_LABELS[normalized] ?? "Perfil sem nome",
    kind: ROLE_KIND[normalized] ?? "standard",
    permissions,
  };
}

export function enrichRoles(raw: readonly {
  role: string;
  permissions: readonly string[];
  userCount?: number;
  adjustedUserCount?: number;
}[]): EnrichedRole[] {
  return raw.map(({ role, permissions, userCount, adjustedUserCount }) => ({
    ...enrichRole(role, permissions),
    ...(userCount === undefined ? {} : { userCount }),
    ...(adjustedUserCount === undefined ? {} : { adjustedUserCount }),
  }));
}

export function useAccessProfiles(enabled: boolean) {
  const { data: raw, loading, refresh, stale, lastUpdatedAt } = useRoleDefinitions(enabled, true);

  const data = useMemo<ProfilesData>(() => {
    if (raw.source === "forbidden") return { roles: [], source: "forbidden", forbidden: true };
    if (raw.source === "fallback") return { roles: [], source: "fallback" };
    return { roles: enrichRoles(raw.roles), usage: raw.usage, source: raw.source };
  }, [raw]);

  // Antes da primeira resposta o hook ainda está em { source: "api", roles: [] } sem hora: é carregamento, não vazio.
  const settled = lastUpdatedAt !== null || raw.source !== "api";

  return { data, loading: loading || (enabled && !settled), refresh, stale, lastUpdatedAt };
}
