import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Menu, X } from "lucide-react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";

import { PATIOSUL_MARCA_CURTA } from "../brand/patiosul";
import { CommandPalette, useCommandPalette } from "../components/command-palette";
import { Sidebar, activeSidebarPath, type SidebarCount } from "../components/shell";
import { AppearanceMenu } from "../modules/appearance";
import { useGroupPanelMenuScope } from "../modules/group-panel/useGroupPanelMenuScope";
import { useNavigationMenu } from "../modules/navigation/useNavigationMenu";
import { getUnreadNotificationCount } from "../modules/notifications/notification.service";
import { listAllPendingApprovals } from "../modules/work-orders/approval.service";
import { useAuth } from "../providers/AuthProvider";
import { usePermissions } from "../providers/PermissionProvider";
import { useTenantContext } from "../providers/TenantProvider";
import { ROLE_SUBTITLE, buildSidebarNav, computeHiddenNavPaths, roleKindFor } from "./appSidebarNav";

// B-MARCA-LOGIN-SIDEBAR (fatia S1) — o shell da organização com a sidebar da marca Pátio Sul ERP (components/shell/Sidebar),
// no modelo aprovado (docs/claude-code-handoff/screen-refs/sidebar-patiosul.reference.html). Sem barra de cima (sb-04): a busca
// e o sino ficam na sidebar. Continuam exatamente como estavam: as três guardas, o cálculo do menu, as leituras dos dois
// contadores, a paleta de comandos e a ação de sair (limpar a organização, sair e ir para /login, nessa ordem).

export function AppShell() {
  const { isAuthenticated, isLoading, session, signOut } = useAuth();
  const { activeContext, clearContext } = useTenantContext();
  const { permissions } = usePermissions();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(() => window.matchMedia?.("(max-width: 600px)").matches ?? false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const lastLocation = useRef(`${location.pathname}${location.search}`);
  const [unread, setUnread] = useState(0);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  // Paleta de comandos (Ctrl+K / ⌘K) — destinos filtrados pela permissão do papel.
  const { open: paletteOpen, openPalette, closePalette } = useCommandPalette();

  const roleKind = useMemo(() => roleKindFor(session?.user?.roles ?? []), [session?.user?.roles]);
  // Navegação vem de GET /api/v1/navigation/menu (mock atrás do flag; fallback local),
  // usada para ocultar itens marcados "planned"; a allowlist MVP garante o escopo (§4.3).
  const menu = useNavigationMenu();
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
  const nav = useMemo(() => {
    // Ω-ACESSO — esconde "planned" + gating dinâmico por provisionamento (governedPaths não visíveis).
    const hidden = computeHiddenNavPaths(menu.items, menu.governedPaths);
    return buildSidebarNav(session?.user?.roles ?? [], hidden, groupPanelOrganizations);
  }, [session?.user?.roles, menu.items, menu.governedPaths, groupPanelOrganizations]);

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

  const refreshUnread = useCallback(async () => {
    if (!notificationContext) {
      setUnread(0);
      return;
    }
    try {
      const result = await getUnreadNotificationCount(notificationContext);
      setUnread(result.count);
    } catch {
      setUnread(0);
    }
  }, [notificationContext]);

  const refreshPendingApprovals = useCallback(async () => {
    if (!approvalContext) {
      setPendingApprovals(0);
      return;
    }
    try {
      const items = await listAllPendingApprovals(approvalContext);
      setPendingApprovals(items.length);
    } catch {
      setPendingApprovals(0);
    }
  }, [approvalContext]);

  useEffect(() => {
    void refreshUnread();
    window.addEventListener("notifications:changed", refreshUnread);
    return () => window.removeEventListener("notifications:changed", refreshUnread);
  }, [refreshUnread]);

  useEffect(() => {
    void refreshPendingApprovals();
    window.addEventListener("approvals:changed", refreshPendingApprovals);
    return () => window.removeEventListener("approvals:changed", refreshPendingApprovals);
  }, [refreshPendingApprovals]);

  useEffect(() => {
    const query = window.matchMedia?.("(max-width: 600px)");
    if (!query) return;
    const update = () => {
      setMobile(query.matches);
      setDrawerOpen((open) => {
        if (open) requestAnimationFrame(() => contentRef.current?.focus());
        return false;
      });
    };
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const next = `${location.pathname}${location.search}`;
    if (next !== lastLocation.current) {
      lastLocation.current = next;
      if (drawerOpen) {
        setDrawerOpen(false);
        requestAnimationFrame(() => contentRef.current?.focus());
      }
    }
  }, [location.pathname, location.search, drawerOpen]);

  useEffect(() => {
    if (!mobile || !drawerOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusFrame = requestAnimationFrame(() => drawerRef.current?.querySelector<HTMLElement>("button, a")?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDrawerOpen(false);
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(drawerRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex="0"]') ?? []).filter((node) => node.getClientRects().length > 0);
      const first = controls[0];
      const last = controls.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [mobile, drawerOpen]);

  if (isLoading) return null;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!activeContext) return <Navigate to="/select-context" replace />;

  const orgName = activeContext.tenantName ?? activeContext.tenantId ?? "Organização";
  // Contadores REAIS por rota: Notificações = não lidas (F10); Aprovações = pendências da organização (F11). Zero não aparece.
  const counts: Record<string, SidebarCount> = {
    "/notifications": { value: unread, unit: "não lidas", unitOne: "não lida" },
    "/approvals": { value: pendingApprovals, unit: "pendentes", unitOne: "pendente" },
  };

  return (
    <div className="ps-palco" data-mobile={mobile ? "sim" : "nao"} data-drawer={drawerOpen ? "aberta" : "fechada"}>
      <div className="ps-shell">
        {mobile && drawerOpen ? <button type="button" className="ps-drawer-backdrop" tabIndex={-1} aria-hidden="true" onClick={() => { setDrawerOpen(false); requestAnimationFrame(() => triggerRef.current?.focus()); }} /> : null}
        <div className="ps-drawer" ref={drawerRef} inert={mobile && !drawerOpen} role={mobile && drawerOpen ? "dialog" : undefined} aria-modal={mobile && drawerOpen ? true : undefined} aria-label={mobile && drawerOpen ? "Menu principal" : undefined}>
        {mobile ? <button type="button" className="ps-drawer-close" aria-label="Fechar menu" onClick={() => { setDrawerOpen(false); requestAnimationFrame(() => triggerRef.current?.focus()); }}><X size={20} aria-hidden="true" /></button> : null}
        <Sidebar
          navLabel="Menu principal"
          brand={PATIOSUL_MARCA_CURTA}
          organizationName={orgName}
          groups={nav}
          activePath={activeSidebarPath(nav, location.pathname, location.search)}
          counts={counts}
          userName={session?.user?.name}
          roleLabel={ROLE_SUBTITLE[roleKind]}
          collapsed={mobile ? false : collapsed}
          onToggleCollapsed={() => setCollapsed((value) => !value)}
          onSignOut={() => {
            clearContext();
            signOut();
            navigate("/login", { replace: true });
          }}
          onOpenSearch={() => { setDrawerOpen(false); openPalette(); }}
          bell={notificationContext ? { href: "/notifications", unread } : null}
          appearance={<AppearanceMenu />}
          onNavigate={() => { if (mobile) { setDrawerOpen(false); requestAnimationFrame(() => contentRef.current?.focus()); } }}
        />
        </div>
        <div className="ps-conteudo" inert={mobile && drawerOpen}>
          <div className="ps-mobile-topbar"><button ref={triggerRef} type="button" className="ps-mobile-menu-button" aria-label="Abrir menu" aria-controls="ps-sb" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}><Menu size={22} aria-hidden="true" /></button><span>{orgName}</span></div>
          <div className="scrl ps-conteudo__rolagem" ref={contentRef} tabIndex={-1}>
            <Outlet />
          </div>
        </div>
      </div>

      <CommandPalette open={paletteOpen} onClose={closePalette} />
    </div>
  );
}
