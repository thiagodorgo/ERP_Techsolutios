import type { CSSProperties, ReactNode } from "react";
import { StatePanel } from "../../../components/patterns";

import { canAccessTab, type WorkOrderTabDef, type WorkOrderTabSlug } from "../tabs.config";

// Ω3F-1 — shell de abas do Hub da OS: menu lateral interno PRÓPRIO (não toca a navegação global) +
// área de conteúdo. Prop-driven (a página resolve `?aba=` e injeta activeTab/tabs) → SSR-testável.
// `tabs` recebe as abas disponíveis na aparência. As permissões definem as entradas do menu
// e o acesso ao conteúdo de links diretos.

const menuItem = (active: boolean): CSSProperties => ({
  display: "block",
  textAlign: "left",
  padding: "10px 14px",
  borderRadius: 10,
  border: "none",
  background: active ? "var(--tela-acao)" : "transparent",
  color: active ? "var(--tela-sobre-cor)" : "var(--tela-texto)",
  fontSize: 13.5,
  fontWeight: active ? 700 : 600,
  cursor: "pointer",
  fontFamily: "inherit",
  marginBottom: 2,
});

export function WorkOrderTabsShell({
  tabs,
  activeTab,
  permissions,
  onSelect,
  children,
}: {
  tabs: readonly WorkOrderTabDef[];
  activeTab: WorkOrderTabSlug;
  permissions: readonly string[];
  onSelect: (slug: WorkOrderTabSlug) => void;
  children: ReactNode;
}) {
  const accessibleTabs = tabs.filter((tab) => canAccessTab(tab, permissions));
  const accessAllowed = accessibleTabs.some((tab) => tab.slug === activeTab);
  return (
    <div className="wo-detail-layout">
      <nav className="wo-detail-tabs" aria-label="Seções da ordem de serviço">
        {accessibleTabs.map((tab) => (
          <button
            key={tab.slug}
            type="button"
            aria-current={tab.slug === activeTab ? "page" : undefined}
            onClick={() => onSelect(tab.slug)}
            style={menuItem(tab.slug === activeTab)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <div className="wo-detail-content work-order-tabs-content">
        {accessAllowed ? (
          children
        ) : (
          <StatePanel tone="forbidden" title="Acesso não permitido" detail="Você não tem permissão para ver esta seção da ordem de serviço." />
        )}
      </div>
    </div>
  );
}

export default WorkOrderTabsShell;
