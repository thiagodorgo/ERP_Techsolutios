// B-LEG-M11-06b — hook que carrega GET /roles e enriquece com tipo e nome PT-BR do catálogo.

import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listRoleDefinitions } from "./users.service";
import type { EnrichedRole, ProfileKind, ProfilesData } from "./access-profiles.types";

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

// Rótulos PT-BR, mesma fonte única do adaptador de Usuários (§3 sem termo técnico na UI).
const ROLE_LABEL: Record<string, string> = {
  super_admin: "Super Admin",
  platform_admin: "Admin Plataforma",
  tenant_admin: "Administrador",
  manager: "Gestor Operacional",
  field_dispatcher: "Operação de Campo",
  technician: "Operador Logístico",
  viewer: "Visualizador",
  operator: "Operador Logístico",
  finance: "Financeiro",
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
  legacy_finance: "Financeiro",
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

function enrichRole(role: string, permissions: readonly string[]): EnrichedRole {
  const normalized = role.trim().toLowerCase();
  return {
    role: normalized,
    label: ROLE_LABEL[normalized] ?? role,
    kind: ROLE_KIND[normalized] ?? "standard",
    permissions,
  };
}

function enrichRoles(raw: readonly { role: string; permissions: readonly string[] }[]): EnrichedRole[] {
  return raw.map((r) => enrichRole(r.role, r.permissions));
}

export function useAccessProfiles() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<ProfilesData>({ roles: [], source: "api" });
  const [loading, setLoading] = useState(false);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const refresh = useCallback(async () => {
    if (!activeContext) return;
    setLoading(true);
    try {
      const result = await listRoleDefinitions(context);
      if (result.source === "forbidden") {
        setData({ roles: [], source: "forbidden", forbidden: true });
      } else if (result.source === "fallback") {
        setData({ roles: [], source: "fallback" });
      } else {
        setData({ roles: enrichRoles(result.roles), source: result.source });
      }
    } catch {
      setData({ roles: [], source: "fallback" });
    } finally {
      setLoading(false);
    }
  }, [activeContext, context]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, refresh };
}
