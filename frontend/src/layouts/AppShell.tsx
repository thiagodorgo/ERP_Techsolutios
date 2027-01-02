import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";

import { CommandPalette, openableNav, useCommandPalette } from "../components/command-palette";
import { ScreenRefusalBanner } from "../components/patterns";
import { RecordBoundary, Sidebar, activeSidebarPath, type SidebarCount } from "../components/shell";
import { ACCOUNT_PATH, TextSizeFrame, useAccountShell } from "../modules/account";
import type { ReportNavigationOutletContext } from "../modules/navigation/report-navigation.access";
import { useGroupPanelMenuScope } from "../modules/group-panel/useGroupPanelMenuScope";
import { PermissionGuard } from "../guards/PermissionGuard";
import { useSidebarPlaceName } from "../modules/context/useSidebarPlaceName";
import { hasOrganizationNavigation, navigationScreenAllows } from "../modules/navigation/navigation-screen.access";
import { getUnreadNotificationCount } from "../modules/notifications/notification.service";
import { useReportSessionKey } from "../modules/report-common/useReportSessionKey";
import { listAllPendingApprovals } from "../modules/work-orders/approval.service";
import { useAuth } from "../providers/AuthProvider";
import { usePermissions } from "../providers/PermissionProvider";
import { useTenantContext } from "../providers/TenantProvider";
import { MODULE_NAV, buildSidebarNav, computeHiddenNavPaths, roleSubtitleFor } from "./appSidebarNav";

// B-MARCA-LOGIN-SIDEBAR (fatia S1) — o shell da organização com a sidebar da marca Pátio Sul ERP (components/shell/Sidebar),
// no modelo aprovado (docs/claude-code-handoff/screen-refs/sidebar-patiosul.reference.html). Sem barra de cima (sb-04): a busca
// e o sino ficam na sidebar. Continuam exatamente como estavam: as três guardas, o cálculo do menu, as leituras dos dois
// contadores, a paleta de comandos e a ação de sair (limpar a organização, sair e ir para /login, nessa ordem).

export function AppShell() {
  const { isAuthenticated, isLoading, session, signOut } = useAuth();
  const { activeContext, clearContext } = useTenantContext();
  const { permissions, can, navigation: menu } = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();
  const sessionKey = useReportSessionKey();
  const [collapsed, setCollapsed] = useState(false);
  const openedScreen = useRef<string | null>(null);
  const { nickname, photoUrl, textSize, listDensity } = useAccountShell(setCollapsed);
  // Paleta de comandos (Ctrl+K / ⌘K) — destinos filtrados pela permissão do papel.
  const { open: paletteOpen, openPalette, closePalette } = useCommandPalette();

  // A busca recomeça na troca de pessoa, organização, permissão da sessão ou endereço. O menu que chega com ela aberta
  // só troca os destinos e as fontes: o que a pessoa já digitou fica.
  const paletteKey = JSON.stringify([sessionKey, location.pathname]);
  // B-GRUPO-GESTOR-1b (Emenda 1b §2.3) — o Painel do grupo só entra no menu com 2 ou mais pátios no /group-panel/scope.
  // Mesmo molde do `approvalContext`: sem `financial_entries:read` na organização ativa, nem lê. O servidor é a autoridade.
  const groupPanelContext = useMemo(() => {
    if (!activeContext || !permissions.includes("financial_entries:read")) return null;
    return {
      token: session?.accessToken,
      tenantId: activeContext.tenantId,
      branchId: activeContext.branchId,
      role: activeContext.role,
      permissions: activeContext.permissions,
    };
  }, [activeContext, permissions, session?.accessToken]);
  const groupPanelOrganizations = useGroupPanelMenuScope(groupPanelContext);
  const reportSession = useMemo(() => ({
    backendRoles: session?.user.backendRoles,
    permissions,
    menu: {
      items: menu.items ?? [],
      governedPaths: menu.governedPaths ?? [],
      enabledModules: menu.enabledModules ?? [],
      allowedScreenIds: menu.allowedScreenIds,
      screenRoutes: menu.screenRoutes,
      hasMetadata: menu.hasMetadata,
    },
  }), [session?.user.backendRoles, permissions, menu]);
  const noOrganizationNavigation = !menu.loading && !menu.error && !hasOrganizationNavigation(reportSession.menu);
  const nav = useMemo(() => {
    // A lista por papel só entra depois de ler o menu da sessão atual.
    if (menu.loading || menu.error) return [];
    // Ω-ACESSO — esconde "planned" + gating dinâmico por provisionamento (governedPaths não visíveis).
    // B-LEG-M06-01 01c-R — Leilões usa o predicado único alimentado pelos papéis técnicos da sessão.
    const hidden = computeHiddenNavPaths(reportSession.menu.items, reportSession.menu.governedPaths, permissions, session?.user?.backendRoles);
    // Quem não abre a rota não vê o item: a mesma decisão da busca (`route-access.ts`).
    return openableNav(buildSidebarNav(session?.user?.roles ?? [], hidden, groupPanelOrganizations, Object.keys(MODULE_NAV), reportSession), can, reportSession);
  }, [session?.user?.roles, session?.user?.backendRoles, menu.loading, menu.error, permissions, can, groupPanelOrganizations, reportSession]);

  const notificationContext = useMemo(() => {
    if (!activeContext || !permissions.includes("notifications:read")) return null;
    return {
      token: session?.accessToken,
      tenantId: activeContext.tenantId,
      branchId: activeContext.branchId,
      role: activeContext.role,
      permissions: activeContext.permissions,
    };
  }, [activeContext, permissions, session?.accessToken]);

  // Badge de Aprovações = contagem real de pendências do tenant (GET /approvals/pending).
  // Mesmo padrão do sino de notificações; 0 pendências → sem badge (nunca número fixo).
  const approvalContext = useMemo(() => {
    if (!activeContext || !permissions.includes("work_orders:read")) return null;
    return {
      token: session?.accessToken,
      tenantId: activeContext.tenantId,
      branchId: activeContext.branchId,
      role: activeContext.role,
      permissions: activeContext.permissions,
    };
  }, [activeContext, permissions, session?.accessToken]);

  const counterOwner = JSON.stringify([session?.user.id, activeContext?.tenantId, activeContext?.branchId]);
  // B-SIDEBAR-NOME-PATIO — o nome ao lado da caminhonete: organização ou pátio (ver o hook).
  const placeContext = useMemo(() => {
    if (!activeContext || !session) return null;
    return {
      token: session.accessToken,
      tenantId: activeContext.tenantId,
      branchId: activeContext.branchId,
      role: activeContext.role,
      permissions: activeContext.permissions,
    };
  }, [activeContext, session?.accessToken]);
  const placeName = useSidebarPlaceName({
    owner: counterOwner,
    context: placeContext,
    organizationName: activeContext?.tenantName?.trim() || null,
    pathname: location.pathname,
  });
  const unread = useSidebarCount(counterOwner, notificationContext, "notifications:changed", readUnread);
  const pendingApprovals = useSidebarCount(counterOwner, approvalContext, "approvals:changed", readPendingApprovals);

  if (isLoading) return null;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!activeContext) return <Navigate to="/select-context" replace />;

  // Contadores REAIS por rota: Notificações = não lidas (F10); Aprovações = pendências da organização (F11). Zero não aparece.
  const counts: Record<string, SidebarCount> = {
    "/notifications": { value: unread, unit: "não lidas", unitOne: "não lida" },
    "/approvals": { value: pendingApprovals, unit: "pendentes", unitOne: "pendente" },
  };

  // Telas sem item próprio no menu acendem o item de onde se chega a elas.
  const menuPath = location.pathname === "/dispatch/console" ? "/operations/dispatches"
    : /^\/legacy-import\/batches\/[^/]+\/reconciliation\/?$/.test(location.pathname) ? "/legacy-archive"
      : location.pathname;

  // Menu relido com a tela aberta (a sessão renovou): o que a pessoa digitou fica. Troca de organização, de usuário ou de
  // endereço recomeça do zero, e a resposta nova do menu volta a decidir (mesma regra do GovernedMenuRouteGuard).
  const navigationAllowed = !noOrganizationNavigation && location.pathname === ACCOUNT_PATH
    ? undefined
    : navigationScreenAllows(reportSession.menu, location.pathname + location.search);
  const screen = `${activeContext?.tenantId}|${session?.user.id}|${location.pathname}`;
  if (!menu.loading) openedScreen.current = !menu.error && navigationAllowed !== false ? screen : null;
  const keepScreen = menu.loading && openedScreen.current === screen;

  return (
    <TextSizeFrame textSize={textSize} listDensity={listDensity}>
      <div className="ps-shell">
        <Sidebar
          navLabel="Menu principal"
          placeName={placeName}
          groups={nav}
          activePath={location.pathname === ACCOUNT_PATH ? ACCOUNT_PATH : activeSidebarPath(nav, menuPath, location.search)}
          counts={counts}
          userName={nickname ?? session?.user?.name}
          photoUrl={photoUrl}
          settingsHref={noOrganizationNavigation ? undefined : ACCOUNT_PATH}
          roleLabel={roleSubtitleFor(session?.user?.roles ?? [], session?.user?.backendRoles)}
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed((value) => !value)}
          onSignOut={() => {
            clearContext();
            signOut();
            navigate("/login", { replace: true });
          }}
          onOpenSearch={openPalette}
          searchPanel={<CommandPalette key={paletteKey} open={paletteOpen} onClose={closePalette} destinations={menu.loading || menu.error ? [] : undefined} reportSession={reportSession} groupPanelOrganizations={groupPanelOrganizations} />}
          bell={notificationContext && !menu.loading && !menu.error && navigationScreenAllows(reportSession.menu, "/notifications")
            ? { href: "/notifications", unread }
            : null}
        />
        <div className="ps-conteudo">
          <div className="scrl ps-conteudo__rolagem">
            <ScreenRefusalBanner page={location.pathname} />
            <PermissionGuard navigationAllowed={keepScreen ? undefined : navigationAllowed}>
              <RecordBoundary><Outlet context={{ reportSession, navigationLoading: menu.loading, identity: `${activeContext?.tenantId}|${session?.user.id}` } satisfies ReportNavigationOutletContext} /></RecordBoundary>
            </PermissionGuard>
          </div>
        </div>
      </div>
    </TextSizeFrame>
  );
}

async function readUnread(context: Parameters<typeof getUnreadNotificationCount>[0]): Promise<number> {
  return (await getUnreadNotificationCount(context)).count;
}

async function readPendingApprovals(context: Parameters<typeof listAllPendingApprovals>[0]): Promise<number> {
  return (await listAllPendingApprovals(context)).length;
}

function useSidebarCount<Context>(
  owner: string,
  context: Context | null,
  changedEvent: string,
  read: (context: Context) => Promise<number>,
): number {
  const [count, setCount] = useState<{ owner: string; value: number } | null>(null);

  useEffect(() => {
    setCount((current) => context && current?.owner === owner ? current : null);
    if (!context) return;

    let latestRequest = 0;
    const refresh = async () => {
      const request = ++latestRequest;
      const value = await read(context).catch(() => 0);
      if (request === latestRequest) setCount({ owner, value });
    };
    void refresh();
    window.addEventListener(changedEvent, refresh);
    return () => {
      latestRequest += 1;
      window.removeEventListener(changedEvent, refresh);
    };
  }, [owner, context, changedEvent, read]);

  return context && count?.owner === owner ? count.value : 0;
}
