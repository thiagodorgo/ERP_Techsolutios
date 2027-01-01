import { Activity, Bell, ChevronDown, Server } from "lucide-react";
import { useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";

import { PATIOSUL_MARCA_CURTA } from "../brand/patiosul";
import { CommandPalette, openableNav, useCommandPalette, type CommandDestination } from "../components/command-palette";
import { RecordBoundary, Sidebar, activeSidebarPath, type SidebarGroup } from "../components/shell";
import { PlatformGuard } from "../guards/PlatformGuard";
import { ACCOUNT_PAGE_TITLE, PLATFORM_ACCOUNT_PATH, TextSizeFrame, useAccountShell } from "../modules/account";
import { useAuth } from "../providers/AuthProvider";
import { platformDestinations } from "../components/command-palette/route-access";
import { PlatformPermissionScope, usePermissions } from "../providers/PermissionProvider";
import { useTenantContext } from "../providers/TenantProvider";
import { platformAccessAllows, platformMenuGroups, type PlatformMenuGroup } from "../navigation/platformNavigation";
import { canOpenAppMapSettings } from "../modules/platform/navigation-settings.service";

// B-PLAT-SIDEBAR-NOVA (F1) — o console da plataforma monta a MESMA sidebar do ERP (components/shell/Sidebar), com os itens,
// as permissões e os rótulos próprios dele (`platformMenuGroups`). Marca só da fonte única (`PATIOSUL_MARCA_CURTA`).
// Modelo: layouts/AppShell.tsx. Nenhuma segunda sidebar nasce aqui (guarda: tests/b-plat-sidebar-nova.test.ts).

function currentTitle(pathname: string, navigation: readonly PlatformMenuGroup[]): string {
  for (const group of navigation) {
    for (const item of group.items) {
      if (pathname.startsWith(item.path)) return item.label;
    }
  }
  return pathname === PLATFORM_ACCOUNT_PATH ? ACCOUNT_PAGE_TITLE : "Plataforma";
}

export function PlatformLayout() {
  const { session, signOut } = useAuth();
  const { roles, permissions } = usePermissions();
  const { clearContext } = useTenantContext();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const { open: paletteOpen, openPalette, closePalette } = useCommandPalette();
  const { nickname, photoUrl, textSize, listDensity } = useAccountShell(setCollapsed, "platform");
  const PLATFORM_NAV = platformMenuGroups({ roles, permissions });
  const groups: readonly SidebarGroup[] = openableNav(
    PLATFORM_NAV.map((group) => ({
      label: group.label,
      items: group.items.map((item) => ({ label: item.label, path: item.path, icon: item.iconComponent ?? Activity })),
    })),
    (permission) => platformAccessAllows({ roles, permissions }, [permission]),
  );

  // Destinos da busca = os itens que o menu mostra E cuja rota abre (mesma régua das rotas do console).
  const destinations: CommandDestination[] = platformDestinations(groups, { roles, permissions });

  return (
    <PlatformGuard>
      <TextSizeFrame textSize={textSize} listDensity={listDensity}>
        <div className="ps-shell">
          {/* Sem sino na sidebar do console: ele não tem central de notificações. A busca abre a paleta com os destinos do console. */}
          <Sidebar
            navLabel="Menu principal"
            brand={PATIOSUL_MARCA_CURTA}
            groups={groups}
            activePath={location.pathname === PLATFORM_ACCOUNT_PATH ? PLATFORM_ACCOUNT_PATH : activeSidebarPath(groups, location.pathname, location.search)}
            userName={nickname ?? session?.user?.name}
            photoUrl={photoUrl}
            settingsHref={PLATFORM_ACCOUNT_PATH}
            roleLabel="Admin Plataforma"
            collapsed={collapsed}
            onToggleCollapsed={() => setCollapsed((value) => !value)}
            onOpenSearch={openPalette}
            searchPanel={<CommandPalette open={paletteOpen} onClose={closePalette} destinations={destinations} />}
            onSignOut={() => {
              clearContext();
              signOut();
              navigate("/login", { replace: true });
            }}
          />
          <div className="ps-conteudo">
            <header
              style={{
                flexShrink: 0,
                height: 60,
                background: "var(--surface-panel)",
                borderBottom: "1px solid var(--border-subtle)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 24px",
              }}
            >
              <div style={{ fontSize: 17, fontWeight: 800, color: "var(--text-strong)" }}>{currentTitle(location.pathname, PLATFORM_NAV)}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                {canOpenAppMapSettings(session?.user.backendRoles ?? [], permissions) ? <button type="button" className="pat-btn" onClick={() => navigate("/platform/settings")}>Mapa do app</button> : null}
                <div style={{ display: "flex", alignItems: "center", gap: 7, padding: "7px 11px", border: "1px solid var(--border-subtle)", borderRadius: 10, cursor: "pointer" }}>
                  <Server size={15} style={{ color: "var(--text-secondary)" }} />
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--color-neutral-700)" }}>Todas as organizações</span>
                  <ChevronDown size={14} style={{ color: "var(--text-muted)" }} />
                </div>
                <div style={{ position: "relative", width: 38, height: 38, borderRadius: 10, background: "var(--color-neutral-50)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-secondary)", cursor: "pointer" }}>
                  <Bell size={18} />
                  <span style={{ position: "absolute", top: 6, right: 7, width: 8, height: 8, borderRadius: "50%", background: "var(--color-status-danger)", border: "1.5px solid var(--surface-panel)" }} />
                </div>
              </div>
            </header>

            <div className="scrl ps-conteudo__rolagem">
              <PlatformPermissionScope><RecordBoundary><Outlet /></RecordBoundary></PlatformPermissionScope>
            </div>
          </div>
        </div>
      </TextSizeFrame>
    </PlatformGuard>
  );
}
