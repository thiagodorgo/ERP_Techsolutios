// B-LEG-M11-06b — a tela Perfis de acesso lê GET /roles pelo MESMO hook da tela Usuários (`useRoleDefinitions`, do
// bloco pai B-LEG-M11-06) e só enriquece cada perfil com o tipo e o nome em português do catálogo fixo.

import { useMemo } from "react";

import type { EnrichedRole, ProfileKind, ProfilesData } from "./access-profiles.types";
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

// Rótulos PT-BR (§3 sem termo técnico na UI). Os dois perfis "Financeiro" levam o lugar no nome, como a maquete
// aprovada (itens t1-15): o do pátio e o geral do ERP fazem coisas diferentes.
const ROLE_LABEL: Record<string, string> = {
  super_admin: "Super Admin",
  platform_admin: "Admin Plataforma",
  tenant_admin: "Administrador",
  manager: "Gestor Operacional",
  field_dispatcher: "Operação de Campo",
  technician: "Operador Logístico",
  viewer: "Visualizador",
  operator: "Operador Logístico",
  finance: "Financeiro · geral",
  inventory: "Estoque",
  field_technician: "Técnico de Campo",
  auditor: "Auditor",
  support: "Suporte",
  legacy_consultation: "Consulta",
  legacy_management_consultation: "Consulta gerencial",
  legacy_yard_operator: "Operador de pátio",
  legacy_release_operator: "Liberação",
  legacy_yard_supervisor: "Supervisor de pátio",
  legacy_unit_manager: "Gestor de unidade",
  legacy_unit_authority_manager: "Gestor de unidade — autoridade",
  legacy_finance: "Financeiro · pátio",
  legacy_complement_void_impound: "Anular lançamento",
  legacy_complement_revert_release: "Estornar liberação",
  legacy_complement_issue_fiscal_document: "Emitir nota do veículo",
  legacy_complement_manage_fiscal_documents: "Documentos fiscais — ver e cancelar",
  legacy_complement_read_fiscal_documents: "Ver documentos fiscais",
  legacy_complement_manage_financial_titles: "Contas a pagar/receber — lançar títulos",
  legacy_complement_manage_users: "Gestão de usuários",
  legacy_complement_notify_presentations: "Notificar e veículos a apresentar",
  legacy_complement_transport_authorizations: "Veículos autorizados a transportar",
  legacy_complement_management_reports: "Relatórios gerenciais",
};

// Perfil que o catálogo ainda não conhece não mostra a chave técnica: aparece como "Perfil sem nome".
export function enrichRole(role: string, permissions: readonly string[]): EnrichedRole {
  const normalized = role.trim().toLowerCase();
  return {
    role: normalized,
    label: ROLE_LABEL[normalized] ?? "Perfil sem nome",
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
