import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useSearchParams } from "react-router-dom";

import { GovernedMenuRouteGuard } from "./guards/GovernedMenuRouteGuard";
import { PermissionGuard } from "./guards/PermissionGuard";
import { PersonalDataGate } from "./modules/personal-data/PersonalDataGate";
import { AppProviders } from "./providers/AppProviders";
import { useAuth } from "./providers/AuthProvider";
import { usePermissions } from "./providers/PermissionProvider";
import { FINANCIAL_RESULT_PERMISSIONS } from "./modules/finance/reports/financial-result.service";
import { canAccessExitQueue, canAccessFinancialClassifications, canAccessLeiloes, canAccessProcessReport, canReactivateLegacyAccounts } from "./layouts/appSidebarNav";
import { TariffsRouteGuard } from "./guards/TariffsRouteGuard";
import { ErrorState } from "./components/ui";
import { AppShell } from "./layouts/AppShell";
import { PlatformLayout } from "./layouts/PlatformLayout";
import { ChecklistRuntimePage } from "./modules/checklists/pages/ChecklistRuntimePage";
import { ChecklistEditorRedirect, ChecklistsPage } from "./modules/checklists/pages/ChecklistsPage";
import { NotificationsPage } from "./modules/notifications/pages/NotificationsPage";
import { QrLabelResolvePage } from "./modules/patios/processes/qr-label/QrLabelResolvePage";
import { TenantSettingsPage } from "./modules/settings/pages/TenantSettingsPage";
import { AccountLinkPage } from "./pages/AccountLinkPage";
import { SharedQuotePage } from "./pages/SharedQuotePage";
import { ChangePasswordPage } from "./pages/ChangePasswordPage";
import { ContextSelectionPage } from "./pages/ContextSelectionPage";
import { DashboardPage } from "./pages/DashboardPage";
import { LogisticsPage } from "./pages/LogisticsPage";
import { LoginPage } from "./pages/LoginPage";

const OperationsDispatchesPage = lazy(() =>
  import("./modules/operations/dispatches/pages/OperationsDispatchesPage").then((m) => ({
    default: m.OperationsDispatchesPage,
  })),
);

const OperationsMapPage = lazy(() =>
  import("./modules/operations/map/pages/OperationsMapPage").then((m) => ({
    default: m.OperationsMapPage,
  })),
);

const WorkOrderCreatePage = lazy(() =>
  import("./modules/work-orders/pages/WorkOrderCreatePage").then((m) => ({
    default: m.WorkOrderCreatePage,
  })),
);

const WorkOrderDetailPage = lazy(() =>
  import("./modules/work-orders/pages/WorkOrderDetailPage").then((m) => ({
    default: m.WorkOrderDetailPage,
  })),
);

const ApprovalsPage = lazy(() =>
  import("./modules/work-orders/pages/ApprovalsPage").then((m) => ({
    default: m.ApprovalsPage,
  })),
);
const ApprovalDetailPage = lazy(() =>
  import("./modules/work-orders/pages/ApprovalDetailPage").then((m) => ({
    default: m.ApprovalDetailPage,
  })),
);
const WorkOrdersPage = lazy(() =>
  import("./modules/work-orders/pages/WorkOrdersPage").then((m) => ({
    default: m.WorkOrdersPage,
  })),
);

const ClientesPage = lazy(() => import("./modules/registry/customers/pages/ClientesPage").then((m) => ({ default: m.ClientesPage })));
const PessoasPage = lazy(() => import("./modules/registry/parties/pages/PessoasPage").then((m) => ({ default: m.PessoasPage })));
const ViaturasPage = lazy(() => import("./modules/registry/vehicles/pages/ViaturasPage").then((m) => ({ default: m.ViaturasPage })));
const ReboquesPage = lazy(() => import("./modules/fleet/reboques/pages/ReboquesPage").then((m) => ({ default: m.ReboquesPage })));
const GuincheirosPage = lazy(() => import("./modules/fleet/guincheiros/pages/GuincheirosPage").then((m) => ({ default: m.GuincheirosPage })));
const EquipesPage = lazy(() => import("./modules/registry/teams/pages/EquipesPage").then((m) => ({ default: m.EquipesPage })));
const ServicosPage = lazy(() => import("./modules/registry/service-catalog/pages/ServicosPage").then((m) => ({ default: m.ServicosPage })));
const TabelasValoresPage = lazy(() => import("./modules/registry/price-tables/pages/TabelasValoresPage").then((m) => ({ default: m.TabelasValoresPage })));
const TarifasPage = lazy(() => import("./modules/registry/tariffs/pages/TarifasPage").then((m) => ({ default: m.TarifasPage })));
const OrcamentosPage = lazy(() => import("./modules/registry/service-quotes/pages/OrcamentosPage").then((m) => ({ default: m.OrcamentosPage })));
const FiliaisPage = lazy(() => import("./modules/registry/branches/pages/FiliaisPage").then((m) => ({ default: m.FiliaisPage })));
const FinancialInstitutionsPage = lazy(() => import("./modules/registry/financial-institutions/pages/FinancialInstitutionsPage").then((m) => ({ default: m.FinancialInstitutionsPage })));
const AuthorityCredentialsPage = lazy(() => import("./modules/registry/authority-credentials/pages/AuthorityCredentialsPage").then((m) => ({ default: m.AuthorityCredentialsPage })));
const FornecedoresPage = lazy(() => import("./modules/registry/suppliers/pages/FornecedoresPage").then((m) => ({ default: m.FornecedoresPage })));
const AuthorityUnitsPage = lazy(() => import("./modules/registry/authority-units/pages/AuthorityUnitsPage").then((m) => ({ default: m.AuthorityUnitsPage })));
const AuthorityUnitYardsPage = lazy(() => import("./modules/registry/authority-units/pages/AuthorityUnitsPage").then((m) => ({ default: m.AuthorityUnitYardsRoute })));
const TagsPage = lazy(() => import("./modules/registry/tags/pages/TagsPage").then((m) => ({ default: m.TagsPage })));
const FinancialClassificationsPage = lazy(() => import("./modules/registry/financial-classifications/pages/FinancialClassificationsPage").then((m) => ({ default: m.FinancialClassificationsPage })));
const ProcessMovementsPage = lazy(() => import("./modules/process-reports/pages/ProcessMovementsPage").then((m) => ({ default: m.ProcessMovementsPage })));
const StockCustodyPage = lazy(() => import("./modules/stock-custody/pages/StockCustodyPage").then((m) => ({ default: m.StockCustodyPage })));
const NotificationEdictPage = lazy(() => import("./modules/notification-edict/pages/NotificationEdictPage").then((m) => ({ default: m.NotificationEdictPage })));
const BillingReportPage = lazy(() => import("./modules/billing-report/BillingReportPage").then((m) => ({ default: m.BillingReportPage })));
const RemovalsPage = lazy(() => import("./modules/process-reports/pages/RemovalsPage").then((m) => ({ default: m.RemovalsPage })));
const PaymentReceiptsPage = lazy(() => import("./modules/payment-receipts/PaymentReceiptsPage").then((m) => ({ default: m.PaymentReceiptsPage })));
const FinancialReportPage = lazy(() => import("./modules/financial-reports/FinancialReportPage").then((m) => ({ default: m.FinancialReportPage })));
const MonthlyAuthorityPage = lazy(() => import("./modules/monthly-authority/MonthlyAuthorityPage").then((m) => ({ default: m.MonthlyAuthorityPage })));
const VehicleTypesPage = lazy(() => import("./modules/registry/vehicle-types/pages/VehicleTypesPage").then((m) => ({ default: m.VehicleTypesPage })));
const CitiesPage = lazy(() => import("./modules/registry/cities/pages/CitiesPage").then((m) => ({ default: m.CitiesPage })));
const PontosInteressePage = lazy(() => import("./modules/registry/pois/pages/PontosInteressePage").then((m) => ({ default: m.PontosInteressePage })));
const ProfissionaisPage = lazy(() => import("./modules/registry/operator-profiles/pages/ProfissionaisPage").then((m) => ({ default: m.ProfissionaisPage })));
// Ω5P PR-04 — módulo Pátios (console do operador): pátios/áreas/vagas + perfis normativos. Tarifas reusa a
// TabelasValoresPage estendida (alias /patios/tarifas, sem fork).
const PatiosPage = lazy(() => import("./modules/patios/yards/pages/PatiosPage").then((m) => ({ default: m.PatiosPage })));
const PatioDetailPage = lazy(() => import("./modules/patios/yards/pages/PatioDetailPage").then((m) => ({ default: m.PatioDetailPage })));
const PerfisPage = lazy(() => import("./modules/patios/profiles/pages/PerfisPage").then((m) => ({ default: m.PerfisPage })));
// Ω5P PR-08a — console de operação: Processos de custódia (lista + dossiê). Gate impound:read (rota); dossiê é
// gated pelo route-guard (não é item de menu → não é governed).
const ProcessosPage = lazy(() => import("./modules/patios/processes/pages/ProcessosPage").then((m) => ({ default: m.ProcessosPage })));
// B-LEG-M02-09 — Conferência de vistorias e fotos (impound:read; o envio de foto exige impound:inspect no servidor).
const ConferenciaVistoriasPage = lazy(() =>
  import("./modules/patios/inspection-review/pages/ConferenciaVistoriasPage").then((m) => ({ default: m.ConferenciaVistoriasPage })),
);
const ProcessoDossiePage = lazy(() => import("./modules/patios/processes/pages/ProcessoDossiePage").then((m) => ({ default: m.ProcessoDossiePage })));
// Ω5P PR-11 — fila de Liberações (governada por impound:read; o dossiê /patios/processos/:id hospeda o painel).
const LiberacoesPage = lazy(() => import("./modules/patios/release/pages/LiberacoesPage").then((m) => ({ default: m.LiberacoesPage })));
// B-PAGINA-DO-CAIXA F2 — o dia do caixa do pátio.
const CaixaPage = lazy(() => import("./modules/patios/cash/pages/CaixaPage").then((m) => ({ default: m.CaixaPage })));
// B-LEG-M01-08 — Notificações ao proprietário (governada por impound:read; registrar emissão/dispensa: impound:notify).
const NotificacoesPage = lazy(() => import("./modules/patios/notifications/pages/NotificacoesPage").then((m) => ({ default: m.NotificacoesPage })));
const ApresentacoesPage = lazy(() => import("./modules/patios/presentations/pages/ApresentacoesPage").then((m) => ({ default: m.ApresentacoesPage })));
// Ω5P PR-15a — funil de Leilões (governado por impound:read; o dossiê hospeda o painel de leilão).
// B-LEG-M01-01 (fatia 01c) — filas das saídas sem retirada pelo proprietário: Outros destinos e Ordens judiciais.
const OtherDestinationsPage = lazy(() => import("./modules/patios/processes/pages/OtherDestinationsPage").then((m) => ({ default: m.OtherDestinationsPage })));
const JudicialRemovalsPage = lazy(() => import("./modules/patios/processes/pages/JudicialRemovalsPage").then((m) => ({ default: m.JudicialRemovalsPage })));
const LeiloesPage = lazy(() => import("./modules/patios/auction/pages/LeiloesPage").then((m) => ({ default: m.LeiloesPage })));
// Ω5P PR-20 — Painel gerencial dos Pátios (dashboard consolidado; governado por impound:read, REUSADA).
const PedidosAutoridadePage = lazy(() =>
  import("./modules/patios/requests/pages/PedidosAutoridadePage").then((m) => ({ default: m.PedidosAutoridadePage })),
);
const PainelPatiosPage = lazy(() => import("./modules/patios/dashboard/pages/PainelPatiosPage").then((m) => ({ default: m.PainelPatiosPage })));
const AbastecimentoPage = lazy(() => import("./modules/fleet/fuel/pages/AbastecimentoPage").then((m) => ({ default: m.AbastecimentoPage })));
const ManutencaoPage = lazy(() => import("./modules/fleet/maintenance/pages/ManutencaoPage").then((m) => ({ default: m.ManutencaoPage })));
const PurchaseOrdersPage = lazy(() => import("./modules/fleet/purchasing/pages/PurchaseOrdersPage").then((m) => ({ default: m.PurchaseOrdersPage })));
const PurchaseQuotesPage = lazy(() => import("./modules/fleet/purchasing/pages/PurchaseQuotesPage").then((m) => ({ default: m.PurchaseQuotesPage })));
const MultasPage = lazy(() => import("./modules/fleet/fines/pages/MultasPage").then((m) => ({ default: m.MultasPage })));
const SegurosPage = lazy(() => import("./modules/fleet/insurance/pages/SegurosPage").then((m) => ({ default: m.SegurosPage })));
const DanosPage = lazy(() => import("./modules/fleet/damages/pages/DanosPage").then((m) => ({ default: m.DanosPage })));
const ExtratoProfissionalPage = lazy(() => import("./modules/fleet/statement/pages/ExtratoProfissionalPage").then((m) => ({ default: m.ExtratoProfissionalPage })));
const EstoquePage = lazy(() => import("./modules/inventory/pages/EstoquePage").then((m) => ({ default: m.EstoquePage })));
const EstoqueDetailPage = lazy(() => import("./modules/inventory/pages/EstoqueDetailPage").then((m) => ({ default: m.EstoqueDetailPage })));
const UsersPage = lazy(() => import("./modules/users/pages/UsersPage").then((m) => ({ default: m.UsersPage })));
const AccessProfilesPage = lazy(() => import("./modules/users/pages/AccessProfilesPage").then((m) => ({ default: m.AccessProfilesPage })));
const AuditTenantPage = lazy(() => import("./modules/audit/pages/AuditTenantPage").then((m) => ({ default: m.AuditTenantPage })));
const CentralNotificacoesPage = lazy(() =>
  import("./modules/notifications/pages/CentralNotificacoesPage").then((m) => ({ default: m.CentralNotificacoesPage })),
);
const AcessosPage = lazy(() => import("./modules/sessions/pages/AcessosPage").then((m) => ({ default: m.AcessosPage })));
const SessoesPage = lazy(() => import("./modules/sessions/pages/SessoesPage").then((m) => ({ default: m.SessoesPage })));
const QuilometragemPage = lazy(() => import("./modules/telemetry/pages/QuilometragemPage").then((m) => ({ default: m.QuilometragemPage })));
const AcessosTelemetriaPage = lazy(() => import("./modules/telemetry/pages/AcessosTelemetriaPage").then((m) => ({ default: m.AcessosTelemetriaPage })));
const RecusasPage = lazy(() => import("./modules/telemetry/pages/RecusasPage").then((m) => ({ default: m.RecusasPage })));
const DispositivosPage = lazy(() => import("./modules/telemetry/pages/DispositivosPage").then((m) => ({ default: m.DispositivosPage })));
const RastreamentoPage = lazy(() => import("./modules/telemetry/pages/RastreamentoPage").then((m) => ({ default: m.RastreamentoPage })));
const FieldOperatorsPage = lazy(() => import("./modules/dispatch/pages/FieldOperatorsPage").then((m) => ({ default: m.FieldOperatorsPage })));
const DispatchConsolePage = lazy(() => import("./modules/dispatch/pages/DispatchConsolePage").then((m) => ({ default: m.DispatchConsolePage })));
const FinanceiroPage = lazy(() => import("./modules/finance/pages/FinanceiroPage").then((m) => ({ default: m.FinanceiroPage })));
// B-GRUPO-GESTOR-1b — o Painel do gestor do grupo (`/group`), só de leitura; a porta real é a marca de gestor, no servidor.
const GroupPanelPage = lazy(() => import("./modules/group-panel/pages/GroupPanelPage").then((m) => ({ default: m.GroupPanelPage })));
const FiscalDocumentsPage = lazy(() => import("./modules/finance/pages/InvoicesPage").then((m) => ({ default: m.FiscalDocumentsPage })));
const RemuneracoesPage = lazy(() => import("./modules/finance/commissions/pages/RemuneracoesPage").then((m) => ({ default: m.RemuneracoesPage })));
const ChequesPage = lazy(() => import("./modules/finance/cheques/ChequesPage").then((m) => ({ default: m.ChequesPage })));
const FechamentoPage = lazy(() => import("./modules/finance/period-closes/FechamentoPage").then((m) => ({ default: m.FechamentoPage })));
const PayoutsPage = lazy(() => import("./modules/finance/payouts/pages/PayoutsPage").then((m) => ({ default: m.PayoutsPage })));
const IntegrationsPage = lazy(() => import("./modules/settings/integrations/IntegrationsPage").then((m) => ({ default: m.IntegrationsPage })));
const FiscalConfigurationPage = lazy(() => import("./modules/finance/fiscal-configuration/pages/FiscalConfigurationPage"));
const MySubscriptionPage = lazy(() => import("./modules/settings/subscription/MySubscriptionPage").then((m) => ({ default: m.MySubscriptionPage })));
const LegacyArchivePage = lazy(() => import("./modules/legacy-archive/pages/LegacyArchivePage").then((m) => ({ default: m.LegacyArchivePage })));
const LegacyHoldsPage = lazy(() => import("./modules/legacy-archive/pages/LegacyHoldsPage").then((m) => ({ default: m.LegacyHoldsPage })));
const LegacyRollbackPage = lazy(() => import("./modules/legacy-rollback/LegacyRollbackPage").then((m) => ({ default: m.LegacyRollbackPage })));
const LegacyReconciliationPage = lazy(() => import("./modules/legacy-archive/pages/LegacyReconciliationPage").then((m) => ({ default: m.LegacyReconciliationPage })));
const LegacyReactivationPage = lazy(() => import("./modules/legacy-reactivation/LegacyReactivationPage").then((m) => ({ default: m.LegacyReactivationPage })));

const PlatformCloudBillingPage = lazy(() =>
  import("./modules/platform/cloud-billing/pages/PlatformCloudBillingPage").then((m) => ({
    default: m.PlatformCloudBillingPage,
  })),
);

// B-LEG-M14-11 (T5) — console de acompanhamento da volta (`/platform/legacy-cutover`).
const LegacyCutoverPage = lazy(() =>
  import("./modules/platform/legacy-cutover/pages/LegacyCutoverPage").then((m) => ({
    default: m.LegacyCutoverPage,
  })),
);

// B-ASS-10c-OPERACAO — a tela de operação da cobrança das organizações (`/platform/billing`).
const TenantVehicleCollectionPage = lazy(() =>
  import("./modules/platform/billing-operations/pages/VehicleCollectionPage").then((module) => ({ default: module.TenantVehicleCollectionPage })),
);
const PlatformBillingOpsPage = lazy(() =>
  import("./modules/platform/billing-operations/pages/PlatformBillingOpsPage").then((m) => ({
    default: m.PlatformBillingOpsPage,
  })),
);

const PlatformTenantDetailPage = lazy(() =>
  import("./modules/platform/pages/PlatformTenantDetailPage").then((m) => ({
    default: m.PlatformTenantDetailPage,
  })),
);

const PlatformTenantModulesPage = lazy(() =>
  import("./modules/platform/pages/PlatformTenantModulesPage").then((m) => ({
    default: m.PlatformTenantModulesPage,
  })),
);

const PlatformOverviewPage = lazy(() =>
  import("./modules/platform/pages/PlatformOverviewPage").then((m) => ({
    default: m.PlatformOverviewPage,
  })),
);
const PlatformPlansModulesPage = lazy(() =>
  import("./modules/platform/pages/PlatformPlansModulesPage").then((m) => ({
    default: m.PlatformPlansModulesPage,
  })),
);
const PlatformAuditPage = lazy(() =>
  import("./modules/platform/pages/PlatformAuditPage").then((m) => ({
    default: m.PlatformAuditPage,
  })),
);
const PlatformHealthPage = lazy(() =>
  import("./modules/platform/pages/PlatformHealthPage").then((m) => ({
    default: m.PlatformHealthPage,
  })),
);
const PlatformApisPage = lazy(() =>
  import("./modules/platform/pages/PlatformApisPage").then((m) => ({
    default: m.PlatformApisPage,
  })),
);
// B-CONFIGURACOES-USUARIO — "Minhas configurações".
const AccountSettingsPage = lazy(() => import("./modules/account/pages/AccountSettingsPage"));
// A mesma tela no console da plataforma (o nome "Platform…Page" é o que o inventário das telas de plataforma reconhece).
const PlatformAccountSettingsPage = lazy(() => import("./modules/account/pages/AccountSettingsPage"));
const PlatformSettingsPage = lazy(() =>
  import("./modules/platform/pages/PlatformSettingsPage").then((m) => ({
    default: m.PlatformSettingsPage,
  })),
);
const PlatformTenantsPage = lazy(() =>
  import("./modules/platform/pages/PlatformTenantsPage").then((m) => ({
    default: m.PlatformTenantsPage,
  })),
);

// Resultado usa a mesma conjunção do servidor, sem conceder acesso ao dashboard por essas chaves.
export function FinanceiroRouteGuard({ children }: { readonly children: ReactNode }) {
  const [search] = useSearchParams();
  const { can } = usePermissions();
  const tab = search.get("aba");
  const isResult = tab === "resultado" || tab === "res";
  return <PermissionGuard
    permissions={isResult ? [...FINANCIAL_RESULT_PERMISSIONS] : ["financial_entries:read", "financial_accounts:read", "finance:read", "financial_titles:read", "financial_receivables:read", "financial_payables:read"]}
    navigationAllowed={isResult ? FINANCIAL_RESULT_PERMISSIONS.every((permission) => can(permission)) : undefined}
  >{children}</PermissionGuard>;
}

// B-LEG-M11-08b (G1) — a entrada do acervo: `legacy_archive:read_yard` OU a concessão individual das TRÊS chaves de
// pessoas (`legacy_archive:read` E `legacy_archive:read_people` E `users.read`), a mesma interseção que o servidor já
// aceita para o recorte de pessoas. É conjunção, nunca "qualquer uma". O `PermissionGuard` real segue cuidando de
// carregamento, login e do estado "Acesso não autorizado"; o servidor continua sendo a autoridade.
export function LegacyArchiveRouteGuard({ children }: { readonly children: ReactNode }) {
  const { can } = usePermissions();
  const byGrant = can("legacy_archive:read") && can("legacy_archive:read_people") && can("users.read");
  return <PermissionGuard permissions={byGrant ? ["legacy_archive:read"] : ["legacy_archive:read_yard"]}>{children}</PermissionGuard>;
}

// M11-09 — a reativação de contas antigas é uma vista da Área de espera (mesma tela e mesma rota). Só o administrador da
// empresa, com as duas chaves de leitura, pelo papel técnico da sessão; o servidor repete a regra e é a autoridade.
export function LegacyHoldsRoute() {
  const [search] = useSearchParams();
  const { session } = useAuth();
  const { permissions } = usePermissions();

  if (search.get("vista") !== "contas") {
    const batchId = search.get("completar") ?? "";
    return <LegacyHoldsPage completionBatchId={/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(batchId) ? batchId : undefined} />;
  }
  if (!canReactivateLegacyAccounts(permissions, session?.user?.backendRoles)) {
    return <ErrorState title="Acesso não autorizado" detail="Só o administrador da empresa reativa contas do sistema antigo." />;
  }
  return <LegacyReactivationPage />;
}

// B-LEG-M06-01 01c-R (D-DONO-1512-GESTOR-VE-LEILOES) — a rota de Leilões usa o MESMO predicado da Sidebar/do
// fallback (`canAccessLeiloes`), alimentado pelos papéis técnicos (`session.user.backendRoles`): papéis ERP entram
// por impound:read; perfis legacy_* exigem impound:read E screen:patios.auctions. O 403 segue como rede de segurança.
function FinancialSharedReadRoute({ screen, children }: { readonly screen: "classifications" | "removals"; readonly children: ReactNode }) {
  const { permissions } = usePermissions();
  if (screen === "classifications" && canAccessFinancialClassifications(permissions)) return children;
  if (screen === "removals" && canAccessProcessReport(permissions, "removals")) return children;
  return <ErrorState title="Acesso não autorizado" detail="Seu usuário não possui permissão para visualizar esta área." />;
}

function FinancialPeriodRoute({ children }: { readonly children: ReactNode }) {
  const { session } = useAuth();
  const { permissions } = usePermissions();
  const legacy = session?.user.backendRoles?.some((role) => role.startsWith("legacy_"));
  if (legacy && !permissions.includes("screen:finance.period_closes")) {
    return <ErrorState title="Acesso não autorizado" detail="Seu usuário não possui acesso ao fechamento do mês." />;
  }
  return children;
}

export function LeiloesRouteGuard({ children }: { readonly children: ReactNode }) {
  const { isAuthenticated, isLoading, session } = useAuth();
  const { permissions } = usePermissions();

  if (isLoading) return null;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!canAccessLeiloes(permissions, session?.user?.backendRoles)) {
    return (
      <ErrorState
        title="Acesso não autorizado"
        detail="Seu usuário não possui permissão para visualizar esta área."
      />
    );
  }
  return <>{children}</>;
}

// B-LEG-M01-01 (fatia 01c, E-01C-04) — a rota de cada fila de saída usa o MESMO predicado do menu e da ação
// (`canAccessExitQueue`): TODAS as permissões da fila (impound:read E a chave de operação da própria fila) e, para perfil
// legacy_*, também a chave de tela — a mesma regra do servidor. O 403 segue como rede de segurança.
export function ExitQueueRouteGuard({
  permissions: required,
  screenPermission,
  children,
}: {
  readonly permissions: readonly string[];
  readonly screenPermission: string;
  readonly children: ReactNode;
}) {
  const { isAuthenticated, isLoading, session } = useAuth();
  const { permissions } = usePermissions();

  if (isLoading) return null;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!canAccessExitQueue(permissions, session?.user?.backendRoles, required, screenPermission)) {
    return (
      <ErrorState
        title="Acesso não autorizado"
        detail="Seu usuário não possui permissão para visualizar esta área."
      />
    );
  }
  return <>{children}</>;
}

function PageLoader() {
  return <div style={{ padding: "2rem", textAlign: "center" }}>Carregando...</div>;
}

export function App() {
  return (
    <AppProviders>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          {/* B-USERS-ACESSO-SEG (T1) — troca da senha provisória: a única tela da sessão restrita, fora do shell como o login. */}
          <Route path="/change-password" element={<ChangePasswordPage />} />
          {/* B-USUARIO-CONVITE-EMAIL (F4) — as páginas públicas que recebem o link do e-mail, fora do shell e sem sessão. */}
          <Route path="/accept-invitation" element={<AccountLinkPage kind="invitation" />} />
          <Route path="/reset-password" element={<AccountLinkPage kind="recovery" />} />
          <Route path="/confirm-email-change" element={<AccountLinkPage kind="email-change" />} />
          {/* Página pública do fornecedor, aberta pelo link da cotação: sem sessão e fora do shell. */}
          <Route path="/cotacao" element={<SharedQuotePage />} />
          <Route path="/select-context" element={<ContextSelectionPage />} />
          <Route element={<PlatformLayout />}>
            <Route path="/platform/minhas-configuracoes" element={<PlatformAccountSettingsPage scope="platform" />} />
            <Route
              path="/platform/overview"
              element={
                <PermissionGuard permissions={["platform:health:read"]}>
                  <PlatformOverviewPage />
                </PermissionGuard>
              }
            />
            {/* B-PLAT-MENU-UNICO (F2) — Planos pede a leitura de cobrança, como o servidor (D-DONO-1812-PLANOS-PERMISSAO-COBRANCA). */}
            <Route
              path="/platform/plans-modules"
              element={<PermissionGuard permissions={["platform:billing:read"]}><PlatformPlansModulesPage /></PermissionGuard>}
            />
            <Route
              path="/platform/audit"
              element={
                <PermissionGuard permissions={["platform:audit:read"]}>
                  <PlatformAuditPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/platform/health"
              element={
                <PermissionGuard permissions={["platform:health:read"]}>
                  <PlatformHealthPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/platform/apis"
              element={
                <PermissionGuard permissions={["platform:health:read"]}>
                  <PlatformApisPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/platform/settings"
              element={
                <PermissionGuard permissions={["platform:health:read"]}>
                  <PlatformSettingsPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/platform/tenants"
              element={
                <PermissionGuard permissions={["platform:tenants:read"]}>
                  <PlatformTenantsPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/platform/tenants/:tenantId"
              element={
                <PermissionGuard permissions={["platform:tenants:read"]}>
                  <PlatformTenantDetailPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/platform/tenants/:tenantId/modules"
              element={
                <PermissionGuard permissions={["platform:modules:manage"]}>
                  <PlatformTenantModulesPage />
                </PermissionGuard>
              }
            />
            {/* B-ASS-10b (T5) — "as duas permissões": dois guards aninhados (o PermissionGuard é "qualquer uma"). */}
            <Route
              path="/platform/cloud-billing"
              element={
                <PermissionGuard permissions={["platform:cloud-cost-allocation:read"]}>
                  <PermissionGuard permissions={["platform:billing:read"]}>
                    <PlatformCloudBillingPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            {/* B-LEG-M14-11 (T5) — o acompanhamento da volta: exige as duas chaves que o servidor confere: a leitura e a tela da volta. */}
            <Route
              path="/platform/legacy-cutover"
              element={
                <PermissionGuard permissions={["legacy_import:read"]}>
                  <PermissionGuard permissions={["screen:tenant.legacyRollback"]}>
                    <LegacyCutoverPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            {/* B-ASS-10c-OPERACAO — a cobrança das organizações: a leitura exige `platform:billing:read` (o servidor confere de novo). */}
            <Route
              path="/platform/billing"
              element={
                <PermissionGuard permissions={["platform:billing:read"]}>
                  <PlatformBillingOpsPage />
                </PermissionGuard>
              }
            />
          </Route>
          <Route element={<AppShell />}>
            {/* B-CONFIGURACOES-USUARIO — a conta da própria pessoa: todo usuário autenticado, sem permissão. */}
            <Route path="/minhas-configuracoes" element={<AccountSettingsPage />} />
            <Route path="/relatorios/margem-veiculos" element={<TenantVehicleCollectionPage />} />
            <Route
              path="/dashboard"
              element={
                <PermissionGuard permissions={["dashboard:read", "dashboard:view"]}>
                  <DashboardPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/approvals"
              element={
                <PermissionGuard permissions={["work_orders:read"]}>
                  <ApprovalsPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/approvals/:approvalId"
              element={
                <PermissionGuard permissions={["work_orders:read"]}>
                  <ApprovalDetailPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/pessoas"
              element={
                <PermissionGuard permissions={["parties:read"]}>
                  <PessoasPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/clientes"
              element={
                <PermissionGuard permissions={["customers:read"]}>
                  <ClientesPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/viaturas"
              element={
                <PermissionGuard permissions={["vehicles:read"]}>
                  <PermissionGuard permissions={["screen:registry.vehicles"]}>
                    <ViaturasPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/reboques"
              element={
                <PermissionGuard permissions={["provider_vehicles:read"]}>
                  <PermissionGuard permissions={["screen:registry.providerVehicles"]}>
                    <ReboquesPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/guincheiros"
              element={
                <PermissionGuard permissions={["tow_drivers:read"]}>
                  <GuincheirosPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/equipes"
              element={
                <PermissionGuard permissions={["teams:read"]}>
                  <EquipesPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/servicos"
              element={
                <GovernedMenuRouteGuard path="/cadastros/servicos">
                  <ServicosPage />
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/cadastros/tabelas-valores"
              element={
                <PermissionGuard permissions={["price_tables:read"]}>
                  <TabelasValoresPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/tarifas"
              element={
                <TariffsRouteGuard>
                  <TarifasPage />
                </TariffsRouteGuard>
              }
            />
            <Route
              path="/cadastros/filiais"
              element={
                <PermissionGuard permissions={["branches:read"]}>
                  <FiliaisPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/financeiras"
              element={
                <PermissionGuard permissions={["financial_institutions:read"]}>
                  <PermissionGuard permissions={["screen:registry.financialInstitutions"]}>
                    <FinancialInstitutionsPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            {/* D-DONO-2012-UMA-TELA-CENTRO-DE-CUSTO: Centros de custo vive em Classificações do financeiro. */}
            <Route path="/cadastros/centros-de-custo" element={<Navigate to="/cadastros/classificacoes-financeiras" replace />} />
            <Route
              path="/cadastros/credenciais-autoridade"
              element={
                <PermissionGuard permissions={["authority_credentials:manage"]}>
                  <PermissionGuard permissions={["screen:registry.authorityCredentials"]}>
                    <AuthorityCredentialsPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/fornecedores"
              element={
                <PermissionGuard permissions={["suppliers:read"]}>
                  <FornecedoresPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/tags"
              element={
                <PermissionGuard permissions={["tags:read"]}>
                  <TagsPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/classificacoes-financeiras"
              element={<FinancialSharedReadRoute screen="classifications"><FinancialClassificationsPage /></FinancialSharedReadRoute>}
            />
            <Route
              path="/relatorios/entradas-saidas"
              element={
                <PermissionGuard permissions={["reports:read", "reports:yard_in_out"]}>
                  <PermissionGuard permissions={["screen:reports.processMovements"]}>
                    <ProcessMovementsPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/relatorios/remocoes"
              element={
                <GovernedMenuRouteGuard path="/relatorios/remocoes">
                  <FinancialSharedReadRoute screen="removals"><RemovalsPage /></FinancialSharedReadRoute>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/relatorios/estoque"
              element={<StockCustodyPage />}
            />
            <Route
              path="/relatorios/faturamento"
              element={<BillingReportPage />}
            />
            <Route
              path="/relatorios/financeiro"
              element={
                <GovernedMenuRouteGuard path="/relatorios/financeiro">
                  <PermissionGuard permissions={["reports:read"]}>
                    <PermissionGuard permissions={["reports:money:read"]}>
                      <FinancialReportPage />
                    </PermissionGuard>
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/relatorios/recebimentos"
              element={
                <GovernedMenuRouteGuard path="/relatorios/recebimentos">
                  <PermissionGuard permissions={["reports:read"]}>
                    <PermissionGuard permissions={["reports:money:read"]}>
                      <PaymentReceiptsPage />
                    </PermissionGuard>
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/relatorios/autoridade-mensal"
              element={
                <GovernedMenuRouteGuard path="/relatorios/autoridade-mensal">
                  <PermissionGuard permissions={["reports:read"]}>
                    <PermissionGuard permissions={["reports:money:read"]}>
                      <MonthlyAuthorityPage />
                    </PermissionGuard>
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/relatorios/edital-notificacao"
              element={<NotificationEdictPage />}
            />
            <Route
              path="/cadastros/orgaos-unidades"
              element={
                <PermissionGuard permissions={["authority_units:read", "jurisdiction:read"]}>
                  <PermissionGuard permissions={["screen:registry.authorityUnits"]}>
                    <AuthorityUnitsPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/unidades-autoridade"
              element={
                <GovernedMenuRouteGuard path="/patios/unidades-autoridade">
                  <PermissionGuard permissions={["authority_units:read"]}>
                    <PermissionGuard permissions={["screen:patios.authorityUnitYards"]}>
                      <AuthorityUnitYardsPage />
                    </PermissionGuard>
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/cadastros/tipos-veiculo"
              element={
                <PermissionGuard permissions={["vehicle_types:read"]}>
                  <VehicleTypesPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/cidades"
              element={
                <PermissionGuard permissions={["geographic:read"]}>
                  <CitiesPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/pontos-interesse"
              element={
                <PermissionGuard permissions={["pois:read"]}>
                  <PontosInteressePage />
                </PermissionGuard>
              }
            />
            <Route
              path="/cadastros/profissionais"
              element={
                <PermissionGuard permissions={["operator_profiles:read"]}>
                  <ProfissionaisPage />
                </PermissionGuard>
              }
            />
            {/* Ω5P PR-04 — Pátios (console do operador): administração de pátios/áreas/vagas + perfis normativos +
                tarifas (alias da Tabela de Valores estendida). Backend é a autoridade de RBAC (403 real); os
                governed paths (navigation.registry) fazem o esconde-fino no sidebar por permissão pura. */}
            <Route path="/patios" element={<Navigate to="/patios/patios" replace />} />
            <Route
              path="/patios/patios"
              element={
                <PermissionGuard permissions={["yard:read"]}>
                  <PatiosPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/patios/:yardId"
              element={
                <PermissionGuard permissions={["yard:read"]}>
                  <PatioDetailPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/processos"
              element={
                <PermissionGuard permissions={["impound:read"]}>
                  <ProcessosPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/conferencia-vistorias"
              element={
                <GovernedMenuRouteGuard path="/patios/conferencia-vistorias">
                  <PermissionGuard permissions={["impound:read"]}>
                    <ConferenciaVistoriasPage />
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/patios/processos/qr/:code"
              element={
                <PermissionGuard permissions={["impound:read"]}>
                  <QrLabelResolvePage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/processos/:processId/vistoria-saida/:runId"
              element={
                <PermissionGuard permissions={["impound:yard_exit_checklist_execute"]} requireExplicitPermission>
                  <ChecklistRuntimePage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/processos/:processId"
              element={
                <PermissionGuard permissions={["impound:read"]}>
                  <ProcessoDossiePage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/liberacoes"
              element={
                <PermissionGuard permissions={["impound:read"]}>
                  <LiberacoesPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/caixa"
              element={
                <PermissionGuard permissions={["charging:settle"]}>
                  <PermissionGuard permissions={["screen:impound_settlement"]}>
                    <PermissionGuard permissions={["screen:patios.cash"]}>
                      <CaixaPage />
                    </PermissionGuard>
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/outros-destinos"
              element={
                <ExitQueueRouteGuard
                  permissions={["impound:read", "impound:read_other_destinations"]}
                  screenPermission="screen:patios.otherDestinations"
                >
                  <OtherDestinationsPage />
                </ExitQueueRouteGuard>
              }
            />
            <Route
              path="/patios/ordens-judiciais"
              element={
                <ExitQueueRouteGuard
                  permissions={["impound:read", "impound:read_judicial_removals"]}
                  screenPermission="screen:patios.judicialRemovals"
                >
                  <JudicialRemovalsPage />
                </ExitQueueRouteGuard>
              }
            />
            <Route
              path="/patios/pedidos"
              element={
                <PermissionGuard permissions={["authority_removals:read"]}>
                  <PermissionGuard permissions={["screen:patios.authorityRemovals"]}>
                    <PedidosAutoridadePage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/notificacoes"
              element={
                <GovernedMenuRouteGuard path="/patios/notificacoes">
                  <PermissionGuard permissions={["impound:read"]}>
                    <NotificacoesPage />
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/patios/apresentacoes"
              element={
                <PermissionGuard permissions={["presentation:read"]}>
                  <ApresentacoesPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/leiloes"
              element={
                <GovernedMenuRouteGuard path="/patios/leiloes">
                  <LeiloesRouteGuard>
                    <LeiloesPage />
                  </LeiloesRouteGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/patios/perfis"
              element={
                <PermissionGuard permissions={["jurisdiction:read"]}>
                  <PerfisPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/patios/tarifas"
              element={
                <PermissionGuard permissions={["price_tables:read"]}>
                  <TabelasValoresPage />
                </PermissionGuard>
              }
            />
            {/* Ω5P PR-20 — Painel gerencial (dashboard consolidado): ocupação, processos por fase, fila de
                liberação, alertas de prazo e arrecadação de leilão. Governado por impound:read (REUSADA). */}
            <Route
              path="/patios/painel"
              element={
                <GovernedMenuRouteGuard path="/patios/painel">
                  <PermissionGuard permissions={["impound:read"]}>
                    <PainelPatiosPage />
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/fleet/fuel"
              element={
                <PermissionGuard permissions={["fuel_logs:read"]}>
                  <PermissionGuard permissions={["screen:fleet.fuel"]}>
                    <AbastecimentoPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/fleet/maintenance"
              element={
                <PermissionGuard permissions={["maintenance_orders:read"]}>
                  <PermissionGuard permissions={["screen:fleet.maintenance"]}>
                    <ManutencaoPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/fleet/purchase-orders"
              element={
                <PermissionGuard permissions={["purchase_orders:read"]}>
                  <PermissionGuard permissions={["screen:fleet.purchase-orders"]}>
                    <PurchaseOrdersPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route path="/fleet/purchase-quotes" element={
              <PermissionGuard permissions={["purchase_quotes:read"]}>
                <PermissionGuard permissions={["screen:fleet.purchase-quotes"]}><PurchaseQuotesPage /></PermissionGuard>
              </PermissionGuard>
            } />
            <Route
              path="/fleet/fines"
              element={
                <PermissionGuard permissions={["fines:read"]}>
                  <PermissionGuard permissions={["screen:fleet.fines"]}>
                    <MultasPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/fleet/insurance"
              element={
                <PermissionGuard permissions={["insurance_policies:read"]}>
                  <PermissionGuard permissions={["screen:fleet.insurance"]}>
                    <SegurosPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/fleet/damages"
              element={
                <PermissionGuard permissions={["damages:read"]}>
                  <PermissionGuard permissions={["screen:fleet.damages"]}>
                    <DanosPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/fleet/statement"
              element={
                <PermissionGuard permissions={["professional_statements:read"]}>
                  <PermissionGuard permissions={["screen:fleet.statement"]}>
                    <ExtratoProfissionalPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/fleet/statement/:operatorProfileId"
              element={
                <PermissionGuard permissions={["professional_statements:read"]}>
                  <PermissionGuard permissions={["screen:fleet.statementDetail"]}>
                    <ExtratoProfissionalPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/inventory"
              element={
                <PermissionGuard permissions={["inventory_items:read"]}>
                  <EstoquePage />
                </PermissionGuard>
              }
            />
            {/* F7a: a API busca item por ID (GET /inventory-items/:id) → rota por :id, não :sku. */}
            <Route
              path="/inventory/:id"
              element={
                <PermissionGuard permissions={["inventory_items:read"]}>
                  <EstoqueDetailPage />
                </PermissionGuard>
              }
            />
            {/* B-SAN3-06a (D-TELAS-SAN3-06a) — Pedidos de compra e Relatórios saíram do menu e da rota: eram telas 100%
                literais, sem servidor. Link salvo ou deep-link cai no `path="*"` (→ /login), como toda rota desconhecida. */}
            <Route
              path="/users"
              element={
                <PermissionGuard permissions={["users.read", "users:read"]}>
                  <UsersPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/controle/usuarios/perfis"
              element={
                <PermissionGuard permissions={["roles.manage"]}>
                  <AccessProfilesPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/audit"
              element={
                <PermissionGuard permissions={["audit.read"]}>
                  <AuditTenantPage />
                </PermissionGuard>
              }
            />
            {/* Ω4C PR-11 — Controle > Usuários: Acessos / Logs / Sessões. Logs reusa a Auditoria; gate por
                permissão real (audit.read p/ logs/acessos; sessions:read p/ sessões). Backend é a autoridade. */}
            <Route
              path="/controle/usuarios/logs"
              element={
                <PermissionGuard permissions={["audit.read"]}>
                  <AuditTenantPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/controle/usuarios/acessos"
              element={
                <PermissionGuard permissions={["audit.read"]}>
                  <AcessosPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/controle/usuarios/sessoes"
              element={
                <PermissionGuard permissions={["sessions:read"]}>
                  <SessoesPage />
                </PermissionGuard>
              }
            />
            {/* Ω4C PR-14 — Telemetria WEB (Controle > Telemetria): Quilometragem / Acessos / Recusas /
                Dispositivos. Gate único telemetry:read (PR-12); backend é a autoridade (403 real). O
                Rastreamento/mapa (/telemetry/track, coordenada crua) fica FORA — PR-15 via Junta de Mapas. */}
            <Route
              path="/telemetria/quilometragem"
              element={
                <PermissionGuard permissions={["telemetry:read"]}>
                  <PermissionGuard permissions={["screen:telemetry.quilometragem"]} requireExplicitPermission><QuilometragemPage /></PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/telemetria/acessos"
              element={
                <PermissionGuard permissions={["telemetry:read"]}>
                  <AcessosTelemetriaPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/telemetria/recusas"
              element={
                <PermissionGuard permissions={["telemetry:read"]}>
                  <RecusasPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/telemetria/dispositivos"
              element={
                <PermissionGuard permissions={["telemetry:read"]}>
                  <DispositivosPage />
                </PermissionGuard>
              }
            />
            {/* Ω4C PR-15 (Junta de Mapas J-MAPAS-9) — Rastreamento: mapa do trajeto (GET /telemetry/track,
                ÚNICO endpoint com coordenada crua). Gate único telemetry:read (PR-12); backend é a autoridade
                (403 real, field_technician barrado). Coordenada crua exibida SÓ aqui, consentida na origem. */}
            <Route
              path="/telemetria/rastreamento"
              element={
                <PermissionGuard permissions={["telemetry:read"]}>
                  <PermissionGuard permissions={["screen:telemetry.rastreamento"]} requireExplicitPermission><RastreamentoPage /></PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/field-operators"
              element={
                <PermissionGuard permissions={["field_dispatch:read"]}>
                  <FieldOperatorsPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/dispatch/console"
              element={
                <PermissionGuard permissions={["field_dispatch:read"]}>
                  <DispatchConsolePage />
                </PermissionGuard>
              }
            />
            <Route
              path="/finance"
              element={
                // Resultado exige as duas chaves do relatório; as demais abas conservam o gate financeiro.
                <FinanceiroRouteGuard>
                  <FinanceiroPage />
                </FinanceiroRouteGuard>
              }
            />
            <Route
              path="/group"
              element={
                // B-GRUPO-GESTOR-1b — mesma permissão do item do menu (`group.panel`, financial_entries:read). O servidor é a
                // autoridade: sem a marca de gestor do grupo, o `/group-panel/*` responde 403 e a tela mostra "acesso não permitido".
                <PermissionGuard permissions={["financial_entries:read"]}>
                  <GroupPanelPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/finance/charges"
              // B-SAN3-12b (F13; A1 da crítica v2): uma tela só para o mesmo título — Cobranças é a aba "A receber".
              element={<Navigate to="/finance?aba=rec" replace />}
            />
            {/* B-NFSE-TELA (F2) — a rota antiga de "Faturas" só redireciona para a tela canônica de documentos fiscais. */}
            <Route path="/finance/invoices" element={<Navigate to="/finance/documentos-fiscais" replace />} />
            <Route
              path="/finance/documentos-fiscais"
              element={
                <PermissionGuard permissions={["fiscal_documents:read"]}>
                  <PermissionGuard permissions={["screen:finance.fiscalDocuments"]}>
                    <FiscalDocumentsPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            <Route
              path="/finance/payments"
              // B-SAN3-12b (F13): Pagamentos é a aba "A pagar". As páginas antigas saem do código no B-SAN3-24 (Q4).
              element={<Navigate to="/finance?aba=pag" replace />}
            />
            {/* B-SAN3-24 (24a) — Cheques: o guard é o mesmo gate da rota do servidor (GET /cheques → cheques:read). */}
            <Route
              path="/finance/cheques"
              element={
                <PermissionGuard permissions={["cheques:read"]}>
                  <ChequesPage />
                </PermissionGuard>
              }
            />
            {/* B-SAN3-24 (24b) — Fechamento do mês: o guard é o gate da rota do servidor (GET /financial-periods → financial_period:read). */}
            <Route
              path="/finance/fechamento"
              element={
                <PermissionGuard permissions={["financial_period:read"]}>
                  <FinancialPeriodRoute><FechamentoPage /></FinancialPeriodRoute>
                </PermissionGuard>
              }
            />
            {/* B-LEG-M05-10 (F1) — Repasse: a leitura dos repasses e a chave da tela; o servidor recorta os pátios. */}
            <Route
              path="/finance/repasses"
              element={
                <PermissionGuard permissions={["payouts:read"]}>
                  <PermissionGuard permissions={["screen:finance.payouts"]}>
                    <PayoutsPage />
                  </PermissionGuard>
                </PermissionGuard>
              }
            />
            {/* F8 Remunerações — extrato de comissões (adaptativo por permissão: read → todos; read_own → próprio). */}
            <Route
              path="/finance/commissions"
              element={
                <PermissionGuard permissions={["commissions:read", "commissions:read_own"]}>
                  <RemuneracoesPage />
                </PermissionGuard>
              }
            />
            {/* D-DONO-2912-CHECKLISTS-UMA-TELA — uma tela, duas abas; cada aba com a permissão que tinha. */}
            <Route
              path="/operations/checklists"
              element={
                <PermissionGuard permissions={["checklist_runs:read", "checklist_runs:create", "tenant_checklists:read"]}>
                  <ChecklistsPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/operations/checklists/montagem/:checklistId"
              element={
                <PermissionGuard permissions={["tenant_checklists:read"]}>
                  <ChecklistsPage editor />
                </PermissionGuard>
              }
            />
            <Route
              path="/operations/checklists/:checklistId/run"
              element={
                <GovernedMenuRouteGuard path="/operations/checklists/:checklistId/run">
                  <PermissionGuard permissions={["checklist_runs:create", "checklist_runs:execute_collection_exception"]}>
                    <ChecklistRuntimePage />
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            {/* "Abrir" uma vistoria da lista: a mesma execução, carregada em vez de criada. */}
            <Route
              path="/operations/checklists/vistoria/:runId"
              element={
                <PermissionGuard permissions={["checklist_runs:read"]} requireExplicitPermission>
                  <ChecklistRuntimePage />
                </PermissionGuard>
              }
            />
            <Route
              path="/operations/map"
              element={
                <PermissionGuard permissions={["field_location:read"]}>
                  <OperationsMapPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/operations/dispatches"
              element={
                <PermissionGuard permissions={["field_dispatch:read"]}>
                  <OperationsDispatchesPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/operations/quotes"
              element={
                <PermissionGuard permissions={["service_quotes:read"]}>
                  <OrcamentosPage />
                </PermissionGuard>
              }
            />
            {/* Endereços antigos: mesmo gate de antes, e levam à aba Montagem da tela Checklists. */}
            <Route
              path="/administrator/checklists"
              element={
                <PermissionGuard permissions={["tenant_checklists:read"]}>
                  <Navigate to="/operations/checklists?aba=montagem" replace />
                </PermissionGuard>
              }
            />
            <Route
              path="/administrator/checklists/:checklistId"
              element={
                <PermissionGuard permissions={["tenant_checklists:read"]}>
                  <ChecklistEditorRedirect />{/* destino: ChecklistsPage */}
                </PermissionGuard>
              }
            />
            <Route
              path="/administrator/settings"
              element={
                <PermissionGuard permissions={["tenant_settings:read", "tenant.manage", "tenant:manage"]}>
                  <TenantSettingsPage />
                </PermissionGuard>
              }
            />
            {/* F19 — Configurações → Financeiro → Configuração fiscal: guard próprio, sem a permissão dos parâmetros gerais. */}
            <Route
              path="/administrator/settings/finance/fiscal"
              element={
                <PermissionGuard permissions={["fiscal_config:manage"]}>
                  <FiscalConfigurationPage />
                </PermissionGuard>
              }
            />
            {/* B-PROVEDORES-POR-PATIO F5 — Configurações → Integrações de pagamento e de nota. */}
            <Route
              path="/administrator/settings/integrations"
              element={
                <PermissionGuard permissions={["provider_connections:read", "provider_connections:manage"]}>
                  <IntegrationsPage />
                </PermissionGuard>
              }
            />
            {/* B-ASS-11 — Minha assinatura (item 62): a organização vê o plano, o uso da franquia e a situação pela rota
                isolada GET /billing/subscription. Gate billing:read; o servidor é a autoridade (403 para o papel sem a
                permissão e para o ator de plataforma, que a tela mostra como "Acesso não permitido"). */}
            <Route
              path="/administrator/subscription"
              element={
                <PermissionGuard permissions={["billing:read"]}>
                  <MySubscriptionPage />
                </PermissionGuard>
              }
            />            {/* B-LEG-M14-08 — Arquivo do sistema velho (T1/T4/T8) e Área de espera (T6). O guard da rota usa a
                chave de tela; o backend continua sendo a autoridade (módulo + tela). */}
            <Route
              path="/legacy-archive"
              element={
                <LegacyArchiveRouteGuard>
                  <LegacyArchivePage />
                </LegacyArchiveRouteGuard>
              }
            />
            <Route
              path="/legacy-archive/access-log"
              element={
                <PermissionGuard permissions={["legacy_archive:read_access_log"]}>
                  <LegacyArchivePage fixedScreen="access_log" />
                </PermissionGuard>
              }
            />
            <Route
              path="/legacy-archive/media"
              element={
                <PermissionGuard permissions={["legacy_archive:read_media"]}>
                  <LegacyArchivePage fixedScreen="media" />
                </PermissionGuard>
              }
            />
            <Route
              path="/legacy-import/rollback"
              element={
                <GovernedMenuRouteGuard path="/legacy-import/rollback">
                  <PermissionGuard permissions={["legacy_import:read"]}>
                    <PermissionGuard permissions={["screen:tenant.legacyRollback"]}><LegacyRollbackPage /></PermissionGuard>
                  </PermissionGuard>
                </GovernedMenuRouteGuard>
              }
            />
            <Route
              path="/legacy-import/holds"
              element={
                <PermissionGuard permissions={["legacy_import:read", "legacy_import:read_holds"]}>
                  <LegacyHoldsRoute />
                </PermissionGuard>
              }
            />
            <Route path="/legacy-import/batches/:batchId/reconciliation" element={<LegacyReconciliationPage />} />
            <Route
              path="/work-orders"
              element={
                <PermissionGuard permissions={["work_orders:read"]}>
                  <WorkOrdersPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/work-orders/new"
              element={
                <PermissionGuard permissions={["work_orders:create"]}>
                  <WorkOrderCreatePage />
                </PermissionGuard>
              }
            />
            <Route
              path="/work-orders/:workOrderId"
              element={
                <PermissionGuard permissions={["work_orders:read"]}>
                  <WorkOrderDetailPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/logistics"
              element={
                <PermissionGuard permissions={["logistics:dispatch"]}>
                  <LogisticsPage />
                </PermissionGuard>
              }
            />
            <Route
              path="/notifications"
              element={
                <PermissionGuard permissions={["notifications:read"]}>
                  <NotificationsPage />
                </PermissionGuard>
              }
            />
            {/* Ω4C PR-20 — Central de Notificações (tenant-wide, gestão). Gate notifications:create (NÃO read:
                read é o inbox amplo de todo usuário; gatear a central por read vazaria as agendadas da org).
                Backend é a autoridade → 403 real p/ quem não tem create. */}
            <Route
              path="/controle/notificacoes"
              element={
                <PermissionGuard permissions={["notifications:create"]}>
                  <CentralNotificacoesPage />
                </PermissionGuard>
              }
            />
          </Route>
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
      {/* B-CADASTROS-COMPLETOS F11a — dados pessoais que faltam: por cima de qualquer tela logada. */}
      <PersonalDataGate />
    </AppProviders>
  );
}
