import {
  canAccessExitQueue,
  canAccessFinancialClassifications,
  canAccessLeiloes,
  canAccessProcessReport,
  canAccessTariffs,
  canReactivateLegacyAccounts,
  EXIT_QUEUE_ACCESS,
} from "../../layouts/appSidebarNav";
import { navigationScreenAllows } from "../../modules/navigation/navigation-screen.access";
import { platformAccessAllows, type PlatformAccess } from "../../navigation/platformNavigation";
import { canAccessGovernedMenuPath, isReportNavigationVisible, reportNavigationItem, type ReportNavigationSession } from "../../modules/navigation/report-navigation.access";

// D-DONO-2912-BUSCA-SO-O-QUE-ENXERGA — o que a pessoa não abre não aparece na busca. Este é o espelho das guardas das
// rotas de `App.tsx` (o teste `busca-so-o-que-enxerga` lê o App.tsx e acusa qualquer diferença). Destino sem regra aqui
// NÃO é oferecido (fail-closed).
export type DestinationAccess = {
  readonly can: (permission: string) => boolean;
  /** Sessão com as permissões e os papéis técnicos; sem ela, as guardas próprias negam. */
  readonly session?: ReportNavigationSession;
};
type Rule = (access: DestinationAccess) => boolean;

/** Como o `PermissionGuard`: basta uma chave de cada grupo, e todos os grupos (guardas aninhadas). */
const guard = (...groups: readonly (readonly string[])[]): Rule => ({ can }) => groups.every((keys) => keys.some(can));
const one = (key: string): Rule => guard([key]);
/** A leitura e a chave da tela. */
const screen = (read: string, screenKey: string): Rule => guard([read], [screenKey]);
const withSession = (predicate: (session: ReportNavigationSession) => boolean): Rule => ({ session }) =>
  session ? predicate(session) : false;
const governed = (path: string, rule: Rule): Rule => (access) =>
  access.session !== undefined && canAccessGovernedMenuPath(access.session.menu, path) && rule(access);
const exitQueue = (queue: keyof typeof EXIT_QUEUE_ACCESS): Rule =>
  withSession((session) =>
    canAccessExitQueue(session.permissions, session.backendRoles, EXIT_QUEUE_ACCESS[queue].permissions, EXIT_QUEUE_ACCESS[queue].screenPermission),
  );
const audit: Rule = one("audit.read");
const money: Rule = guard(["reports:read"], ["reports:money:read"]);
const telemetry: Rule = one("telemetry:read");

const ERP_RULES: Readonly<Record<string, Rule>> = {
  "/dashboard": guard(["dashboard:read", "dashboard:view"]),
  "/legacy-import/rollback": governed("/legacy-import/rollback", screen("legacy_import:read", "screen:tenant.legacyRollback")),
  "/approvals": one("work_orders:read"),
  "/work-orders": one("work_orders:read"),
  "/group": one("financial_entries:read"),
  "/operations/dispatches": one("field_dispatch:read"),
  "/operations/map": one("field_location:read"),
  "/operations/quotes": one("service_quotes:read"),
  "/operations/checklists": guard(["checklist_runs:read", "checklist_runs:create", "tenant_checklists:read"]),
  "/administrator/checklists": one("tenant_checklists:read"),
  "/cadastros/pessoas": one("parties:read"),
  "/cadastros/clientes": one("customers:read"),
  "/cadastros/viaturas": screen("vehicles:read", "screen:registry.vehicles"),
  "/cadastros/reboques": screen("provider_vehicles:read", "screen:registry.providerVehicles"),
  "/cadastros/guincheiros": one("tow_drivers:read"),
  "/cadastros/equipes": one("teams:read"),
  "/cadastros/servicos": screen("service_catalog:read", "screen:billing_catalog"),
  "/cadastros/tabelas-valores": one("price_tables:read"),
  "/cadastros/tarifas": withSession((session) => canAccessTariffs(session.menu)),
  "/cadastros/filiais": one("branches:read"),
  "/cadastros/financeiras": screen("financial_institutions:read", "screen:registry.financialInstitutions"),
  "/cadastros/credenciais-autoridade": screen("authority_credentials:manage", "screen:registry.authorityCredentials"),
  "/cadastros/fornecedores": one("suppliers:read"),
  "/cadastros/tags": one("tags:read"),
  "/cadastros/classificacoes-financeiras": withSession((session) => canAccessFinancialClassifications(session.permissions)),
  "/cadastros/orgaos-unidades": guard(["authority_units:read", "jurisdiction:read"], ["screen:registry.authorityUnits"]),
  "/cadastros/tipos-veiculo": one("vehicle_types:read"),
  "/cadastros/cidades": one("geographic:read"),
  "/cadastros/pontos-interesse": one("pois:read"),
  "/cadastros/profissionais": one("operator_profiles:read"),
  "/relatorios/entradas-saidas": guard(["reports:read", "reports:yard_in_out"], ["screen:reports.processMovements"]),
  "/relatorios/remocoes": governed("/relatorios/remocoes",
    withSession((session) => canAccessProcessReport(session.permissions, "removals"))),
  "/relatorios/margem-veiculos": withSession(() => true),
  "/relatorios/financeiro": governed("/relatorios/financeiro", money),
  "/relatorios/recebimentos": governed("/relatorios/recebimentos", money),
  "/relatorios/autoridade-mensal": governed("/relatorios/autoridade-mensal", money),
  "/patios/painel": governed("/patios/painel", one("impound:read")),
  "/patios/patios": one("yard:read"),
  "/patios/pedidos": screen("authority_removals:read", "screen:patios.authorityRemovals"),
  "/patios/processos": one("impound:read"),
  "/patios/conferencia-vistorias": governed("/patios/conferencia-vistorias", one("impound:read")),
  "/patios/liberacoes": one("impound:read"),
  "/patios/apresentacoes": one("presentation:read"),
  "/patios/caixa": guard(["charging:settle"], ["screen:impound_settlement"], ["screen:patios.cash"]),
  "/patios/outros-destinos": exitQueue("otherDestinations"),
  "/patios/ordens-judiciais": exitQueue("judicialRemovals"),
  "/patios/notificacoes": governed("/patios/notificacoes", one("impound:read")),
  "/patios/leiloes": governed("/patios/leiloes", withSession((session) => canAccessLeiloes(session.permissions, session.backendRoles))),
  "/patios/perfis": one("jurisdiction:read"),
  "/patios/tarifas": one("price_tables:read"),
  "/fleet/fuel": screen("fuel_logs:read", "screen:fleet.fuel"),
  "/fleet/maintenance": screen("maintenance_orders:read", "screen:fleet.maintenance"),
  "/fleet/purchase-quotes": screen("purchase_quotes:read", "screen:fleet.purchase-quotes"),
  "/fleet/purchase-orders": screen("purchase_orders:read", "screen:fleet.purchase-orders"),
  "/fleet/fines": screen("fines:read", "screen:fleet.fines"),
  "/fleet/insurance": screen("insurance_policies:read", "screen:fleet.insurance"),
  "/fleet/damages": screen("damages:read", "screen:fleet.damages"),
  "/fleet/statement": screen("professional_statements:read", "screen:fleet.statement"),
  "/inventory": one("inventory_items:read"),
  "/finance": guard(["financial_entries:read", "financial_accounts:read", "finance:read", "financial_titles:read", "financial_receivables:read", "financial_payables:read"]),
  "/finance/commissions": guard(["commissions:read", "commissions:read_own"]),
  "/finance/cheques": one("cheques:read"),
  "/finance/fechamento": (access) =>
    access.can("financial_period:read") &&
    withSession((session) => !session.backendRoles?.some((role) => role.startsWith("legacy_")) || session.permissions.includes("screen:finance.period_closes"))(access),
  "/finance/repasses": screen("payouts:read", "screen:finance.payouts"),
  "/finance/documentos-fiscais": screen("fiscal_documents:read", "screen:finance.fiscalDocuments"),
  "/users": guard(["users.read", "users:read"]),
  "/controle/usuarios/perfis": one("roles.manage"),
  "/controle/usuarios/acessos": audit,
  "/controle/usuarios/sessoes": one("sessions:read"),
  "/audit": audit,
  "/legacy-import/holds": (access) => access.can("legacy_import:read") && access.can("legacy_import:read_holds"),
  "/telemetria/quilometragem": telemetry,
  "/telemetria/acessos": telemetry,
  "/telemetria/recusas": telemetry,
  "/telemetria/dispositivos": telemetry,
  "/telemetria/rastreamento": telemetry,
  "/notifications": one("notifications:read"),
  "/controle/notificacoes": one("notifications:create"),
  "/administrator/settings": guard(["tenant_settings:read", "tenant.manage", "tenant:manage"]),
  "/administrator/settings/finance/fiscal": one("fiscal_config:manage"),
  "/administrator/settings/integrations": guard(["provider_connections:read", "provider_connections:manage"]),
  "/administrator/subscription": one("billing:read"),
  "/legacy-archive": ({ can }) =>
    can(can("legacy_archive:read") && can("legacy_archive:read_people") && can("users.read") ? "legacy_archive:read" : "legacy_archive:read_yard"),
};

// Console da plataforma: as guardas das rotas `/platform/*`.
const PLATFORM_RULES: Readonly<Record<string, Rule>> = {
  "/platform/overview": one("platform:health:read"),
  "/platform/tenants": one("platform:tenants:read"),
  "/platform/plans-modules": one("platform:billing:read"),
  "/platform/cloud-billing": guard(["platform:cloud-cost-allocation:read"], ["platform:billing:read"]),
  "/platform/billing": one("platform:billing:read"),
  "/platform/audit": one("platform:audit:read"),
  "/platform/health": one("platform:health:read"),
  "/platform/settings": one("platform:health:read"),
};

/** Destinos da busca do console: os itens do menu dele cuja rota abre (o mesmo predicado das guardas, sem atalho). */
export function platformDestinations(
  groups: readonly { readonly label: string; readonly items: readonly { readonly label: string; readonly path: string }[] }[],
  access: PlatformAccess,
): { label: string; path: string; group: string }[] {
  const can = (permission: string) => platformAccessAllows(access, [permission]);
  return groups.flatMap((group) =>
    group.items
      .filter((item) => canOpenDestination(item.path, { can }))
      .map((item) => ({ label: item.label, path: item.path, group: group.label })),
  );
}

export function canOpenDestination(path: string, access: DestinationAccess): boolean {
  if (access.session && !navigationScreenAllows(access.session.menu, path)) return false;
  const [route = "", query] = path.split("?", 2);
  if (route === "/legacy-import/holds" && new URLSearchParams(query).get("vista") === "contas") {
    return access.session !== undefined &&
      canReactivateLegacyAccounts(access.session.permissions, access.session.backendRoles);
  }
  const report = reportNavigationItem(route);
  if (report) return isReportNavigationVisible(access.session, report);
  const rules = route.startsWith("/platform/") ? PLATFORM_RULES : ERP_RULES;
  return Object.hasOwn(rules, route) ? rules[route]!(access) : false;
}
