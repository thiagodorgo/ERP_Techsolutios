import { Activity, Bell, ChevronDown, Search, Server } from "lucide-react";
import { useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";

import { PATIOSUL_MARCA_CURTA } from "../brand/patiosul";
import { RecordBoundary, Sidebar, activeSidebarPath, type SidebarGroup } from "../components/shell";
import { PlatformGuard } from "../guards/PlatformGuard";
import { AppearanceMenu } from "../modules/appearance";
import { useAuth } from "../providers/AuthProvider";
import { PlatformPermissionScope, usePermissions } from "../providers/PermissionProvider";
import { useTenantContext } from "../providers/TenantProvider";
import { platformMenuGroups, type PlatformMenuGroup } from "../navigation/platformNavigation";

// B-PLAT-SIDEBAR-NOVA (F1) — o console da plataforma monta a MESMA sidebar do ERP (components/shell/Sidebar), com os itens,
// as permissões e os rótulos próprios dele (`platformMenuGroups`). Marca só da fonte única (`PATIOSUL_MARCA_CURTA`).
// Modelo: layouts/AppShell.tsx. Nenhuma segunda sidebar nasce aqui (guarda: tests/b-plat-sidebar-nova.test.ts).

function currentTitle(pathname: string, navigation: readonly PlatformMenuGroup[]): string {
  for (const group of navigation) {
    for (const item of group.items) {
      if (pathname.startsWith(item.path)) return item.label;
    }
  }
  return "Plataforma";
}

export function PlatformLayout() {
  const { session, signOut } = useAuth();
  const { roles, permissions } = usePermissions();
  const { clearContext } = useTenantContext();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const PLATFORM_NAV = platformMenuGroups({ roles, permissions });
  const groups: readonly SidebarGroup[] = PLATFORM_NAV.map((group) => ({
    label: group.label,
    items: group.items.map((item) => ({ label: item.label, path: item.path, icon: item.iconComponent ?? Activity })),
  }));

  return (
    <PlatformGuard>
      <div className="ps-palco">
        <div className="ps-shell">
          {/* Sem busca e sem sino na sidebar do console: a paleta de comandos lista só destinos da organização e o console não tem central de notificações. */}
          <Sidebar
            navLabel="Menu principal"
            brand={PATIOSUL_MARCA_CURTA}
            groups={groups}
            activePath={activeSidebarPath(groups, location.pathname, location.search)}
            userName={session?.user?.name}
            roleLabel="Admin Plataforma"
            collapsed={collapsed}
            onToggleCollapsed={() => setCollapsed((value) => !value)}
            onSignOut={() => {
              clearContext();
              signOut();
              navigate("/login", { replace: true });
            }}
            appearance={<AppearanceMenu scope="platform" />}
          />
          <div className="ps-conteudo">
            <header
              style={{
                flexShrink: 0,
                height: 60,
                background: "#fff",
                borderBottom: "1px solid #E2E8F0",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 24px",
              }}
            >
              <div style={{ fontSize: 17, fontWeight: 800, color: "#0F172A" }}>{currentTitle(location.pathname, PLATFORM_NAV)}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 9, width: 280, padding: "8px 13px", background: "#F1F5F9", borderRadius: 10 }}>
                  <Search size={16} style={{ color: "#94A3B8" }} />
                  <span style={{ fontSize: 13, color: "#94A3B8" }}>Buscar organização, recurso, serviço…</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 7, padding: "7px 11px", border: "1px solid #E2E8F0", borderRadius: 10, cursor: "pointer" }}>
                  <Server size={15} style={{ color: "#64748B" }} />
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: "#334155" }}>Todas as organizações</span>
                  <ChevronDown size={14} style={{ color: "#94A3B8" }} />
                </div>
                <div style={{ position: "relative", width: 38, height: 38, borderRadius: 10, background: "#F1F5F9", display: "flex", alignItems: "center", justifyContent: "center", color: "#475569", cursor: "pointer" }}>
                  <Bell size={18} />
                  <span style={{ position: "absolute", top: 6, right: 7, width: 8, height: 8, borderRadius: "50%", background: "#EF4444", border: "1.5px solid #fff" }} />
                </div>
              </div>
            </header>

            <div className="scrl ps-conteudo__rolagem">
              <PlatformPermissionScope><RecordBoundary><Outlet /></RecordBoundary></PlatformPermissionScope>
            </div>
          </div>
        </div>
      </div>
    </PlatformGuard>
  );
}
