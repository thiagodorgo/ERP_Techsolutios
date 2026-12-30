import { CheckCircle2, Download, HelpCircle, Key, Layers, Shield, Tag, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { DenseExpandableRow } from "../../../components/dense-list/DenseExpandableRow";
import { KpiStatCard, PageHeader, StatusPill } from "../../../components/patterns";
import { Select } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { StaleDataBanner } from "../../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../../components/patterns/StatePanel";
import type {
  EnrichedRole,
  PermissionArea,
  ProfileFilter,
  ProfileKind,
  ProfilesTab,
  ProfilesView,
  ScreenMatrix,
} from "../access-profiles.types";
import { hasOrganizationView } from "../users.adapter";
import { UsersFilterChips } from "../components/UsersAccessPanels";
import { enrichRole, useAccessProfiles } from "../useAccessProfiles";
import type { LegacyProfileUsage, RoleUsage } from "../users.types";

// B-LEG-M11-06b — Perfis de acesso (/controle/usuarios/perfis), só leitura sobre GET /roles. Parte da tela-modelo
// de lista (WorkOrdersPage) e do padrão de blocos clicáveis (D-PADRAO-BLOCOS-CLICAVEIS): KpiStatCard que filtra com
// aria-pressed e chip removível, linha de uma altura que abre o detalhe embaixo (DenseExpandableRow), abas
// .pat-os-tab, busca no menu lateral, Exportar no cabeçalho e estados §7 com StatePanel e StaleDataBanner. Nenhuma chave técnica de
// permissão chega à tela: o que não tem nome em português vira contagem por área (§3; Q29 = A).

export const TAB_LABELS: Record<ProfilesTab, string> = {
  todos: "Todos",
  principais: "Perfis principais",
  complementos: "Complementos",
  gerais: "Gerais do ERP",
};

const KIND_TAB: Record<ProfilesTab, readonly ProfileKind[]> = {
  todos: ["principal", "complement", "standard"],
  principais: ["principal"],
  complementos: ["complement"],
  gerais: ["standard"],
};

export const KIND_LABEL: Record<ProfileKind, string> = {
  principal: "Principal",
  complement: "Complemento",
  standard: "Geral do ERP",
  platform: "Plataforma",
};

const VIEW_LABELS: readonly (readonly [ProfilesView, string])[] = [
  ["painel", "Painel"],
  ["matriz", "Matriz por tela"],
  ["comparar", "Comparar dois perfis"],
  ["antigo", "Do sistema antigo"],
];

const FILTER_LABEL: Record<Exclude<ProfileFilter, "todos">, string> = {
  amplo: "Dão acesso amplo",
  "em-uso": "Perfis em uso",
  "sem-ninguem": "Perfis sem ninguém",
  ajustes: "Com ajuste individual",
  "legado-sem-par": "Do sistema antigo sem par",
};

// Nome em português de cada ação que a tela mostra. Só chaves que EXISTEM no catálogo do servidor (o teste da tela
// confere cada uma contra PERMISSION_CATALOG).
export const PERMISSION_LABELS: Readonly<Record<string, string>> = {
  "impound:read": "Ver processos",
  "impound:create": "Registrar a entrada",
  "impound:update": "Alterar o processo",
  "impound:inspect": "Fazer a vistoria",
  "impound:transition": "Mudar a etapa do processo",
  "impound:notify": "Notificar o proprietário",
  "impound:void": "Anular lançamento",
  "impound:correct_entry_date": "Corrigir a data de entrada",
  "release:process": "Liberar o veículo",
  "release:approve": "Aprovar a liberação",
  "release:revert": "Estornar a liberação",
  "yard:read": "Ver pátios",
  "yard:create": "Cadastrar pátio",
  "yard:update": "Alterar pátio",
  "charging:read": "Ver os débitos do veículo",
  "charging:settle": "Quitar débitos",
  "charging:reverse_settlement": "Estornar quitação",
  "charging:online_payment": "Cobrança on-line",
  "users.read": "Ver usuários",
  "users:read": "Ver usuários",
  "users.manage": "Gerenciar usuários",
  "roles.manage": "Gerenciar perfis",
  "audit.read": "Ver auditoria",
  "audit:read": "Ver auditoria",
  "sessions:read": "Ver sessões",
  "sessions:revoke": "Encerrar sessões",
  "dashboard:read": "Ver o painel",
  "notifications:read": "Ver notificações",
  "notifications:update": "Atualizar notificações",
  "legacy_archive:read": "Ver o acervo",
  "inventory_items:read": "Ver estoque",
  "inventory_items:create": "Cadastrar item de estoque",
  "inventory_items:update": "Alterar estoque",
  "finance:read": "Ver o financeiro",
  "financial_titles:read": "Ver contas a pagar e a receber",
  "financial_titles:create": "Lançar contas a pagar e a receber",
  "financial_titles:update": "Alterar contas a pagar e a receber",
  "financial_entries:read": "Ver lançamentos",
  "fiscal_documents:read": "Ver documentos fiscais",
  "fiscal_documents:issue": "Emitir nota do veículo",
  "fiscal_documents:cancel": "Cancelar documento fiscal",
  "jurisdiction:read": "Ver jurisdição",
  "jurisdiction:create": "Cadastrar jurisdição",
  "jurisdiction:update": "Alterar jurisdição",
  "telemetry:read": "Ver telemetria",
  "checklist_runs:read": "Ver checklists",
  "checklist_runs:create": "Abrir checklist",
  "checklist_runs:update": "Preencher checklist",
  "checklist_runs:complete": "Concluir checklist",
  "checklist_runs:acknowledge": "Dar ciência no checklist",
  "checklist_runs:reopen": "Reabrir checklist",
  "tenant_checklists:read": "Ver modelos de checklist",
  "work_orders:read": "Ver ordens de serviço",
  "work_orders:create": "Abrir ordem de serviço",
  "work_orders:assign": "Atribuir ordem de serviço",
  "professional_statements:read": "Ver extrato do profissional",
  "fuel_logs:read": "Ver abastecimentos",
  "maintenance_orders:read": "Ver manutenções",
  "fines:read": "Ver multas",
  "insurance_policies:read": "Ver seguros",
  "damages:read": "Ver danos",
  "customers:read": "Ver clientes",
  "parties:read": "Ver pessoas",
  "tariffs:read": "Ver tarifas",
  "reports:read": "Ver relatórios",
};

// Área de negócio de cada domínio de permissão (as 6 da maquete aprovada e as do menu do sistema).
const AREA_BY_DOMAIN: Readonly<Record<string, string>> = {
  impound: "Pátio", release: "Pátio", yard: "Pátio", late_entry: "Pátio", auction: "Pátio", vehicle_identity: "Pátio",
  charging: "Cobrança", impound_payments: "Cobrança", payments: "Cobrança", billing: "Cobrança", invoices: "Cobrança",
  customers: "Cadastros", parties: "Cadastros", suppliers: "Cadastros", tariffs: "Cadastros", price_tables: "Cadastros",
  service_catalog: "Cadastros", branches: "Cadastros", teams: "Cadastros", tags: "Cadastros", document_types: "Cadastros",
  holidays: "Cadastros", jurisdiction: "Cadastros", authority_units: "Cadastros", authority_credentials: "Cadastros",
  organization_legal: "Cadastros", geographic: "Cadastros", pois: "Cadastros", vehicle_types: "Cadastros",
  finance: "Financeiro", financial_accounts: "Financeiro", financial_categories: "Financeiro", financial_entries: "Financeiro",
  financial_institutions: "Financeiro", financial_period: "Financeiro", financial_titles: "Financeiro", cheques: "Financeiro",
  cost_centers: "Financeiro", fiscal_documents: "Financeiro", fiscal_config: "Financeiro", work_order_financials: "Financeiro",
  commissions: "Financeiro",
  work_orders: "Operação", os: "Operação", field_dispatch: "Operação", field_location: "Operação", field_operator: "Operação",
  checklist_runs: "Operação", tenant_checklists: "Operação", service_quotes: "Operação", logistics: "Operação",
  logistics_routes: "Operação",
  vehicles: "Frota", provider_vehicles: "Frota", fuel_logs: "Frota", maintenance_orders: "Frota", fines: "Frota",
  insurance_policies: "Frota", damages: "Frota", tow_drivers: "Frota", operator_profiles: "Frota",
  professional_statements: "Frota", telemetry: "Frota",
  inventory: "Estoque", inventory_items: "Estoque", stock_movements: "Estoque", cycle_counts: "Estoque",
  purchase_orders: "Estoque",
  expense_audit: "Despesas", expense_policy: "Despesas", expense_receipt: "Despesas", expense_report: "Despesas",
  expense_sync: "Despesas",
  reports: "Relatórios", dashboard: "Relatórios",
  users: "Administração", roles: "Administração", sessions: "Administração", audit: "Administração", tenant: "Administração",
  tenant_settings: "Administração", notifications: "Administração", faq: "Administração", help_articles: "Administração",
  legacy_archive: "Acervo do sistema antigo", legacy_import: "Acervo do sistema antigo",
};

const AREA_ORDER = [
  "Pátio", "Cobrança", "Cadastros", "Financeiro", "Operação", "Frota", "Estoque", "Despesas", "Relatórios",
  "Administração", "Acervo do sistema antigo", "Outras ações",
] as const;

const OTHER_AREA = "Outras ações";

export function isScreenPermission(permission: string): boolean {
  return permission.startsWith("screen:");
}

export function permissionLabel(permission: string): string | null {
  return PERMISSION_LABELS[permission] ?? null;
}

export function permissionArea(permission: string): string {
  const domain = permission.split(/[:.]/)[0] ?? "";
  return AREA_BY_DOMAIN[domain] ?? OTHER_AREA;
}

// As ações do perfil (fora as chaves de tela) agrupadas por área PT-BR, na ordem fixa das áreas.
export function groupPermissionsByArea(permissions: readonly string[]): PermissionArea[] {
  const byArea = new Map<string, { labeled: Set<string>; unlabeled: number; total: number }>();
  for (const permission of permissions) {
    if (isScreenPermission(permission)) continue;
    const area = permissionArea(permission);
    const bucket = byArea.get(area) ?? { labeled: new Set<string>(), unlabeled: 0, total: 0 };
    const label = permissionLabel(permission);
    if (label) bucket.labeled.add(label);
    else bucket.unlabeled += 1;
    bucket.total += 1;
    byArea.set(area, bucket);
  }
  return AREA_ORDER.filter((area) => byArea.has(area)).map((area) => {
    const bucket = byArea.get(area)!;
    return { area, labeled: [...bucket.labeled], unlabeledCount: bucket.unlabeled, total: bucket.total };
  });
}

export function actionCount(role: EnrichedRole): number {
  return role.permissions.filter((permission) => !isScreenPermission(permission)).length;
}

export function screenCount(role: EnrichedRole): number {
  return role.permissions.filter(isScreenPermission).length;
}

// "Dão acesso amplo" = gerem usuários ou perfis (maquete aprovada, linhas 1074 e 1108).
export function isBroadAccess(role: EnrichedRole): boolean {
  return role.kind !== "platform" && (role.permissions.includes("users.manage") || role.permissions.includes("roles.manage"));
}

// A "Visão da organização" é concessão da ficha da pessoa, não perfil: fica fora desta tela.
export function visibleProfiles(roles: readonly EnrichedRole[]): EnrichedRole[] {
  return roles.filter((role) => role.kind !== "platform" && !hasOrganizationView([role.role]));
}

export function filterProfiles(
  roles: readonly EnrichedRole[],
  { tab, filter, search }: { readonly tab: ProfilesTab; readonly filter: ProfileFilter; readonly search: string },
): EnrichedRole[] {
  const q = search.trim().toLowerCase();
  return roles.filter((role) => {
    if (!KIND_TAB[tab].includes(role.kind)) return false;
    if (filter === "amplo" && !isBroadAccess(role)) return false;
    if (filter === "em-uso" && (role.userCount ?? 0) === 0) return false;
    if (filter === "sem-ninguem" && role.userCount !== 0) return false;
    if (filter === "ajustes" && (role.adjustedUserCount ?? 0) === 0) return false;
    if (!q) return true;
    return (
      role.label.toLowerCase().includes(q) ||
      role.permissions.some((permission) => {
        const label = permissionLabel(permission);
        return label ? label.toLowerCase().includes(q) : false;
      }) ||
      groupPermissionsByArea(role.permissions).some((area) => area.area.toLowerCase().includes(q))
    );
  });
}

// O número de telas do menu vem dos dados (as chaves de tela que GET /roles devolve), nunca de um número cravado:
// é quantas telas TODA categoria principal tem em comum.
export function principalScreenCount(roles: readonly EnrichedRole[]): number | null {
  const principals = roles.filter((role) => role.kind === "principal");
  if (principals.length === 0) return null;
  const [first, ...rest] = principals.map((role) => new Set(role.permissions.filter(isScreenPermission)));
  return [...first!].filter((screen) => rest.every((set) => set.has(screen))).length;
}

export function toggleFilter(current: ProfileFilter, clicked: Exclude<ProfileFilter, "todos">): ProfileFilter {
  return current === clicked ? "todos" : clicked;
}

// Matriz por tela: só chaves que existem no catálogo (Frota e Checklists pelas chaves reais dos seus domínios).
export const MATRIX_SCREENS: readonly { readonly key: string; readonly label: string; readonly perms: readonly string[] }[] = [
  { key: "painel", label: "Painel", perms: ["dashboard:read"] },
  { key: "processos", label: "Processos do pátio", perms: ["impound:read", "impound:create", "impound:update", "impound:inspect", "impound:transition", "impound:notify"] },
  { key: "liberacao", label: "Liberação", perms: ["release:process", "release:approve", "release:revert"] },
  { key: "cobranca", label: "Cobrança", perms: ["charging:read", "charging:settle", "charging:reverse_settlement", "charging:online_payment"] },
  { key: "patios", label: "Pátios", perms: ["yard:read", "yard:create", "yard:update"] },
  { key: "usuarios", label: "Usuários", perms: ["users.read", "users:read", "users.manage", "roles.manage"] },
  { key: "auditoria", label: "Auditoria", perms: ["audit.read", "audit:read"] },
  { key: "sessoes", label: "Sessões", perms: ["sessions:read", "sessions:revoke"] },
  { key: "estoque", label: "Estoque", perms: ["inventory_items:read", "inventory_items:create", "inventory_items:update"] },
  { key: "financeiro", label: "Financeiro", perms: ["finance:read", "financial_titles:read", "financial_titles:create", "financial_titles:update", "financial_entries:read"] },
  { key: "fiscal", label: "Documentos fiscais", perms: ["fiscal_documents:read", "fiscal_documents:issue", "fiscal_documents:cancel"] },
  { key: "jurisdicao", label: "Jurisdição", perms: ["jurisdiction:read", "jurisdiction:create", "jurisdiction:update"] },
  { key: "frota", label: "Frota", perms: ["professional_statements:read", "fuel_logs:read", "maintenance_orders:read", "fines:read", "insurance_policies:read", "damages:read"] },
  { key: "telemetria", label: "Telemetria", perms: ["telemetry:read"] },
  { key: "checklists", label: "Checklists", perms: ["checklist_runs:read", "checklist_runs:create", "checklist_runs:update", "checklist_runs:complete", "checklist_runs:acknowledge", "checklist_runs:reopen", "tenant_checklists:read"] },
  { key: "notificacoes", label: "Notificações", perms: ["notifications:read", "notifications:update"] },
  { key: "acervo", label: "Acervo do sistema antigo", perms: ["legacy_archive:read"] },
];

export function buildScreenMatrix(roles: readonly EnrichedRole[]): ScreenMatrix[] {
  return MATRIX_SCREENS.map((screen) => {
    const roleMap: Record<string, readonly string[]> = {};
    for (const role of roles) {
      const has = role.permissions.filter((permission) => screen.perms.includes(permission));
      if (has.length > 0) roleMap[role.role] = has;
    }
    return { screen: screen.key, label: screen.label, actions: screen.perms, roleMap };
  });
}

function labelsText(permissions: readonly string[]): string {
  const labels = [...new Set(permissions.map(permissionLabel).filter((label): label is string => Boolean(label)))];
  const others = permissions.filter((permission) => !permissionLabel(permission)).length;
  return [...labels, ...(others > 0 ? [`mais ${others} ${others === 1 ? "ação" : "ações"}`] : [])].join(", ");
}

function AreaList({ areas }: { readonly areas: readonly PermissionArea[] }) {
  if (areas.length === 0) return <span style={{ color: "var(--text-muted)" }}>nenhuma ação</span>;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "var(--space-12)" }}>
      {areas.map((area) => (
        <div key={area.area} className="pat-ab-detail-col" data-area={area.area}>
          <span className="pat-ab-detail-label">{`${area.area} · ${area.total}`}</span>
          <ul style={{ margin: 0, paddingLeft: "var(--space-16)", fontSize: 12.5, lineHeight: 1.6 }}>
            {area.labeled.map((label) => (
              <li key={label}>{label}</li>
            ))}
            {area.unlabeledCount > 0 ? (
              <li style={{ color: "var(--text-muted)" }}>{`+${area.unlabeledCount} ${area.unlabeledCount === 1 ? "outra ação" : "outras ações"} de ${area.area}`}</li>
            ) : null}
          </ul>
        </div>
      ))}
    </div>
  );
}

function ProfileDetail({ role }: { readonly role: EnrichedRole }) {
  const areas = useMemo(() => groupPermissionsByArea(role.permissions), [role.permissions]);
  const screens = screenCount(role);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <div className="pat-ab-detail-field">
            <span className="pat-ab-detail-label">Perfil</span>
            <span className="pat-ab-detail-val">{`${role.label} · ${KIND_LABEL[role.kind]}`}</span>
          </div>
          <div className="pat-ab-detail-field">
            <span className="pat-ab-detail-label">Ações</span>
            <span className="pat-ab-detail-val">{actionCount(role)}</span>
          </div>
          <div className="pat-ab-detail-field">
            <span className="pat-ab-detail-label">Telas do menu</span>
            <span className="pat-ab-detail-val">
              {screens > 0 ? screens : role.kind === "complement" ? "nenhuma: soma ações ao perfil principal" : "nenhuma"}
            </span>
          </div>
        </div>
        <div className="pat-ab-detail-col">
          {isBroadAccess(role) ? (
            <div className="pat-banner pat-banner--warning" style={{ marginBottom: 0 }}>
              <Shield size={14} aria-hidden="true" />
              <span>Acesso amplo: este perfil gere usuários ou perfis da organização.</span>
            </div>
          ) : null}
        </div>
      </div>
      <AreaList areas={areas} />
    </div>
  );
}

export function ProfileList({
  roles,
  expandedId,
  onToggle,
  onClearSearch,
  search,
}: {
  readonly roles: readonly EnrichedRole[];
  readonly expandedId: string | null;
  readonly onToggle: (role: string) => void;
  readonly onClearSearch: () => void;
  readonly search: string;
}) {
  if (roles.length === 0) {
    return (
      <StatePanel
        tone="empty"
        embedded
        title="Nenhum perfil neste filtro"
        detail={search.trim() ? `A busca "${search.trim()}" não achou perfil nem ação.` : "Tire o filtro ou troque a aba para ver todos."}
        actions={search.trim() ? <StatePanelAction label="Limpar a busca" onClick={onClearSearch} variant="secondary" /> : undefined}
      />
    );
  }
  const showUserCounts = roles.some(({ userCount }) => userCount !== undefined);
  return (
    <table className="pat-ab-table access-profiles-table" aria-label="Perfis de acesso">
      <thead>
        <tr>
          <th style={{ width: showUserCounts ? "30%" : "38%" }}>Perfil</th>
          <th style={{ width: showUserCounts ? "18%" : "20%" }}>Tipo</th>
          <th style={{ width: showUserCounts ? "12%" : "16%" }} className="dense-col-right">Ações</th>
          <th style={{ width: showUserCounts ? "16%" : "18%" }} className="dense-col-right">Telas do menu</th>
          {showUserCounts ? <th style={{ width: "15%" }} className="dense-col-right">Usuários por perfil</th> : null}
          <th style={{ width: 40 }} aria-label="Abrir" />
        </tr>
      </thead>
      <tbody>
        {roles.map((role) => (
          <DenseExpandableRow
            key={role.role}
            rowKey={role.role}
            expanded={expandedId === role.role}
            colSpan={showUserCounts ? 6 : 5}
            onToggle={() => onToggle(role.role)}
            cells={[
              {
                key: "perfil",
                title: role.label,
                content: (
                  <>
                    <span style={{ color: "var(--text-strong)" }}>{role.label}</span>
                    {isBroadAccess(role) ? (
                      <span className="access-profiles-table__badge">
                        {" "}
                        <StatusPill sm label="acesso amplo" bg="var(--tela-perigo-fundo)" fg="var(--tela-perigo)" />
                      </span>
                    ) : null}
                  </>
                ),
              },
              { key: "tipo", content: KIND_LABEL[role.kind] },
              { key: "acoes", className: "dense-col-right dense-col-tabular", content: actionCount(role) },
              { key: "telas", className: "dense-col-right dense-col-tabular", content: screenCount(role) },
              ...(showUserCounts ? [{ key: "usuarios", className: "dense-col-right dense-col-tabular", content: role.userCount ?? "—" }] : []),
            ]}
            detail={<ProfileDetail role={role} />}
          />
        ))}
      </tbody>
    </table>
  );
}

export function MatrixView({ roles, initialOnlyDiff = false }: { readonly roles: readonly EnrichedRole[]; readonly initialOnlyDiff?: boolean }) {
  const matrix = useMemo(() => buildScreenMatrix(roles), [roles]);
  const [onlyDiff, setOnlyDiff] = useState(initialOnlyDiff);
  const rows = onlyDiff
    ? matrix.filter((screen) => {
        const count = Object.keys(screen.roleMap).length;
        return count > 0 && count < roles.length;
      })
    : matrix;
  return (
    <div>
      <label style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-6)", fontSize: 12.5, margin: "0 0 var(--space-12)", cursor: "pointer" }}>
        <input type="checkbox" checked={onlyDiff} onChange={(event) => setOnlyDiff(event.target.checked)} />
        Só o que muda entre os perfis
      </label>
      <div style={{ overflowX: "auto" }}>
        <table className="pat-ab-table" aria-label="Matriz por tela" style={{ tableLayout: "auto", width: "auto", minWidth: 220 + roles.length * 104 }}>
          <thead>
            <tr>
              <th style={{ position: "sticky", left: 0, zIndex: 2, minWidth: 220, width: 220, background: "var(--surface-panel-muted)", boxShadow: "1px 0 0 var(--border-subtle)" }}>Tela</th>
              {roles.map((role) => (
                <th
                  key={role.role}
                  title={role.label}
                  style={{ minWidth: 104, width: 104, whiteSpace: "normal", lineHeight: 1.25, verticalAlign: "bottom", textAlign: "center", letterSpacing: 0 }}
                >
                  {role.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((screen) => (
              <tr key={screen.screen} className="pat-ab-row pat-ab-row--static">
                <td style={{ position: "sticky", left: 0, zIndex: 1, background: "var(--surface-panel)", fontWeight: 600, color: "var(--text-strong)", boxShadow: "1px 0 0 var(--border-subtle)" }}>
                  {screen.label}
                </td>
                {roles.map((role) => {
                  const perms = screen.roleMap[role.role];
                  return (
                    <td key={role.role} style={{ textAlign: "center" }}>
                      {perms ? (
                        <span title={labelsText(perms)} aria-label={`${role.label}: ${labelsText(perms)}`}>
                          <CheckCircle2 size={14} style={{ color: "var(--color-status-success)", verticalAlign: "middle" }} aria-hidden="true" />
                        </span>
                      ) : (
                        <span style={{ color: "var(--text-muted)" }}>—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CompareColumn({ title, permissions }: { readonly title: string; readonly permissions: readonly string[] }) {
  return (
    <div className="pat-ab-detail-col">
      <span className="pat-ab-detail-label">{`${title} (${permissions.length})`}</span>
      <AreaList areas={groupPermissionsByArea(permissions)} />
    </div>
  );
}

export function CompareView({
  roles,
  initialA = "",
  initialB = "",
}: {
  readonly roles: readonly EnrichedRole[];
  readonly initialA?: string;
  readonly initialB?: string;
}) {
  const [a, setA] = useState(initialA);
  const [b, setB] = useState(initialB);
  const roleA = roles.find((role) => role.role === a) ?? null;
  const roleB = roles.find((role) => role.role === b) ?? null;
  const actionsA = roleA ? roleA.permissions.filter((p) => !isScreenPermission(p)) : [];
  const actionsB = roleB ? roleB.permissions.filter((p) => !isScreenPermission(p)) : [];
  return (
    <div>
      <div style={{ display: "flex", gap: "var(--space-12)", flexWrap: "wrap", marginBottom: "var(--space-16)" }}>
        {([["Perfil A", a, setA], ["Perfil B", b, setB]] as const).map(([label, value, setValue]) => (
          <select key={label} className="pat-select" aria-label={label} value={value} onChange={(event) => setValue(event.target.value)}>
            <option value="">{`${label}: escolha um perfil`}</option>
            {roles.map((role) => (
              <option key={role.role} value={role.role}>
                {role.label}
              </option>
            ))}
          </select>
        ))}
      </div>
      {!roleA || !roleB ? (
        <p style={{ color: "var(--text-muted)", textAlign: "center", padding: "var(--space-16) 0" }}>Escolha dois perfis para comparar as ações.</p>
      ) : (
        <div className="pat-ab-detail-grid">
          <CompareColumn title={`Só ${roleA.label}`} permissions={actionsA.filter((p) => !actionsB.includes(p))} />
          <CompareColumn title="Os dois" permissions={actionsA.filter((p) => actionsB.includes(p))} />
          <CompareColumn title={`Só ${roleB.label}`} permissions={actionsB.filter((p) => !actionsA.includes(p))} />
        </div>
      )}
    </div>
  );
}

function csvCell(value: string | number): string {
  return `"${String(value).replace(/"/g, '""')}"`;
}

// Exporta a matriz em linguagem de negócio: perfil, tipo e a contagem de ações por área (nenhuma chave técnica).
export function buildProfilesCsv(roles: readonly EnrichedRole[]): string {
  const header = ["Perfil", "Tipo", "Acesso amplo", "Telas do menu", ...AREA_ORDER].map(csvCell).join(";");
  const rows = roles.map((role) => {
    const areas = new Map(groupPermissionsByArea(role.permissions).map((area) => [area.area, area.total]));
    return [role.label, KIND_LABEL[role.kind], isBroadAccess(role) ? "Sim" : "Não", screenCount(role), ...AREA_ORDER.map((area) => areas.get(area) ?? 0)]
      .map(csvCell)
      .join(";");
  });
  return [header, ...rows].join("\n");
}

function exportCsv(roles: readonly EnrichedRole[]) {
  const blob = new Blob([buildProfilesCsv(roles)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "perfis-de-acesso.csv";
  link.click();
  URL.revokeObjectURL(url);
}

export type AccessProfilesViewState =
  | { readonly kind: "loading" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "error" }
  | {
    readonly kind: "data";
    readonly roles: readonly EnrichedRole[];
    readonly stale: boolean;
    readonly lastUpdatedAt: string | null;
    readonly usage?: RoleUsage;
  };

export type AccessProfilesViewModel = {
  readonly state: AccessProfilesViewState;
  readonly tab: ProfilesTab;
  readonly filter: ProfileFilter;
  readonly view: ProfilesView;
  readonly search: string;
  readonly expandedId: string | null;
  readonly onTab: (tab: ProfilesTab) => void;
  readonly onFilter: (filter: ProfileFilter) => void;
  readonly onView: (view: ProfilesView) => void;
  readonly onSearch: (search: string) => void;
  readonly onToggle: (role: string) => void;
  readonly onRetry: () => void;
  readonly onExport: () => void;
};

const SUBTITLE =
  "O que cada perfil faz, por área, e a comparação entre dois perfis — sobre o catálogo fixo de perfis da organização.";

function HeaderActions({ model, disabled }: { readonly model: AccessProfilesViewModel; readonly disabled: boolean }) {
  return (
    <button type="button" className="pat-btn" onClick={model.onExport} disabled={disabled} title="Exportar a matriz em planilha">
      <Download size={15} aria-hidden="true" />
      Exportar
    </button>
  );
}

function LegacyProfiles({ items, onlyUnmatched }: { readonly items: readonly LegacyProfileUsage[]; readonly onlyUnmatched: boolean }) {
  const visible = onlyUnmatched ? items.filter(({ status }) => status === "unmatched") : items;
  if (visible.length === 0) {
    return <StatePanel tone="empty" title="Nenhum perfil antigo neste filtro" detail="Escolha outro filtro para ver mais perfis." />;
  }
  return (
    <table className="pat-ab-table" aria-label="Perfis do sistema antigo">
      <thead>
        <tr><th>Perfil antigo</th><th>Correspondência atual</th><th className="dense-col-right">Contas</th></tr>
      </thead>
      <tbody>
        {visible.map(({ label, roles, status, accounts }) => (
          <tr key={JSON.stringify([label, roles, status])} className="pat-ab-row pat-ab-row--static">
            <td>{label === "Perfil não informado" ? label : `Perfil antigo ${label}`}</td>
            <td>{status === "mapped" ? roles.map((role) => enrichRole(role, []).label).join(", ")
              : status === "unmatched" ? "Sem correspondência" : "Em análise"}</td>
            <td className="dense-col-right dense-col-tabular">{accounts}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AccessProfilesView({ model }: { readonly model: AccessProfilesViewModel }) {
  const { state } = model;
  const header = (
    <PageHeader kicker="Administração · Usuários" title="Perfis de acesso" subtitle={SUBTITLE} actions={<HeaderActions model={model} disabled={state.kind !== "data"} />} />
  );

  if (state.kind === "forbidden") {
    return (
      <>
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos perfis de acesso. Quem gere os perfis é o administrador da organização e o gestor da unidade." />
      </>
    );
  }
  if (state.kind === "loading") {
    return (
      <>
        {header}
        <div aria-busy="true" data-state="loading">
          <div className="pat-kpi-row pat-kpi-row--4">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="pat-skel" style={{ height: 96, borderRadius: 13 }} />
            ))}
          </div>
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="pat-skel" style={{ height: 40, borderRadius: 6, marginBottom: "var(--space-6)" }} />
          ))}
        </div>
      </>
    );
  }
  if (state.kind === "error") {
    return (
      <>
        {header}
        <StatePanel
          tone="error"
          title="Não foi possível carregar os perfis"
          detail="A conexão com o servidor falhou. Tente de novo."
          actions={<StatePanelAction label="Tentar de novo" onClick={model.onRetry} />}
        />
      </>
    );
  }

  const roles = visibleProfiles(state.roles);
  const showUserCounts = roles.every(({ userCount }) => userCount !== undefined);
  const broad = roles.filter(isBroadAccess).length;
  const { adjustedUsers, legacyProfiles } = state.usage ?? {};
  const unmatchedAccounts = legacyProfiles?.reduce((total, row) => row.status === "unmatched" ? total + row.accounts : total, 0);
  const missingCount = !showUserCounts && (model.filter === "em-uso" || model.filter === "sem-ninguem");
  const missingAdjustments = model.filter === "ajustes" && adjustedUsers === undefined;
  const missingLegacy = model.filter === "legado-sem-par" && legacyProfiles === undefined;
  const activeFilter = missingCount || missingAdjustments || missingLegacy ? "todos" : model.filter;
  const rows = filterProfiles(roles, { tab: model.tab, filter: activeFilter, search: model.search });
  const screens = principalScreenCount(roles);
  const twoFinance = roles.some((role) => role.role === "finance") && roles.some((role) => role.role === "legacy_finance");
  const chips =
    activeFilter === "todos" ? [] : [{ id: activeFilter, label: FILTER_LABEL[activeFilter], onClear: () => model.onFilter("todos") }];

  return (
    <>
      {header}
      {state.stale ? <StaleDataBanner lastUpdatedAt={state.lastUpdatedAt} onRetry={model.onRetry} /> : null}

      {roles.length === 0 ? (
        <StatePanel tone="empty" title="Nenhum perfil para mostrar" detail="O servidor não devolveu perfis para esta organização." />
      ) : (
        <>
          <div className="pat-kpi-row pat-kpi-row--4" aria-live="polite">
            <KpiStatCard
              icon={Users}
              iconColor="var(--tela-info)"
              iconBg="var(--tela-info-fundo)"
              value={roles.length}
              label="Perfis no catálogo"
              hint="perfis fixos da organização"
              onClick={() => {
                model.onFilter("todos");
                model.onTab("todos");
              }}
              ariaLabel={`Perfis no catálogo — ${roles.length}. Mostrar todos`}
            />
            <KpiStatCard
              icon={Shield}
              iconColor="var(--tela-perigo)"
              iconBg="var(--tela-perigo-fundo)"
              value={broad}
              label="Dão acesso amplo"
              hint="gerem usuários ou perfis"
              onClick={() => model.onFilter(toggleFilter(model.filter, "amplo"))}
              pressed={model.filter === "amplo"}
              ariaLabel={`Dão acesso amplo — ${broad} perfis. Filtrar a lista`}
            />
            <KpiStatCard
              icon={Key} iconColor="var(--tela-violeta)" iconBg="var(--tela-violeta-fundo)"
              value={adjustedUsers ?? "—"} label="Com ajuste individual"
              hint={adjustedUsers === undefined ? "leitura ainda indisponível" : "pessoas com ajustes ativos"}
              onClick={adjustedUsers === undefined ? undefined : () => {
                model.onView("painel");
                model.onFilter(toggleFilter(model.filter, "ajustes"));
              }}
              pressed={model.filter === "ajustes"}
            />
            <KpiStatCard
              icon={Layers} iconColor="var(--tela-aviso)" iconBg="var(--tela-aviso-fundo)"
              value={unmatchedAccounts ?? "—"} label="Do sistema antigo sem par"
              hint={unmatchedAccounts === undefined ? "leitura ainda indisponível" : "contas com perfil sem correspondência"}
              onClick={unmatchedAccounts === undefined ? undefined : () => {
                model.onView("antigo");
                model.onFilter(toggleFilter(model.filter, "legado-sem-par"));
              }}
              pressed={model.filter === "legado-sem-par"}
            />
          </div>

          {twoFinance ? (
            <div className="pat-banner pat-banner--info" role="note">
              <Tag size={14} aria-hidden="true" />
              <span>Dois perfis com o nome Financeiro: o do pátio e o geral do ERP fazem coisas diferentes. A tela os mostra como “Financeiro · pátio” e “Financeiro · geral”.</span>
            </div>
          ) : null}

          <div style={{ display: "flex", gap: "var(--space-12)", flexWrap: "wrap", alignItems: "flex-end", margin: "0 0 var(--space-12)" }}>
            <div className="pat-os-tabs" role="tablist" aria-label="Visão">
              {VIEW_LABELS.map(([key, label]) => (
                <button key={key} type="button" role="tab" aria-selected={model.view === key} className={`pat-os-tab${model.view === key ? " pat-os-tab--active" : ""}`} onClick={() => model.onView(key)}>
                  {label}
                </button>
              ))}
            </div>
            {model.view === "painel" && showUserCounts ? (
              <div role="group" aria-label="Uso dos perfis" style={{ display: "flex", gap: "var(--space-8)", flexWrap: "wrap" }}>
                {(["em-uso", "sem-ninguem"] as const).map((filter) => (
                  <button
                    key={filter}
                    type="button"
                    className="pat-btn"
                    onClick={() => model.onFilter(toggleFilter(model.filter, filter))}
                    aria-pressed={model.filter === filter}
                  >
                    {FILTER_LABEL[filter]} {roles.filter(({ userCount }) => filter === "em-uso" ? (userCount ?? 0) > 0 : userCount === 0).length}
                  </button>
                ))}
              </div>
            ) : null}
            {model.view === "painel" ? (
              <Select label="Tipo de perfil" value={model.tab} onChange={(event) => model.onTab(event.target.value as ProfilesTab)}>
                {(Object.keys(TAB_LABELS) as ProfilesTab[]).map((key) => (
                  <option key={key} value={key}>
                    {`${TAB_LABELS[key]} ${roles.filter((role) => KIND_TAB[key].includes(role.kind)).length}`}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>

          {model.view === "painel" ? (
            <>
              <UsersFilterChips chips={chips} />
              <ProfileList roles={rows} expandedId={model.expandedId} onToggle={model.onToggle} onClearSearch={() => model.onSearch("")} search={model.search} />
              <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "var(--space-12) 0 0", lineHeight: 1.6 }}>
                <HelpCircle size={13} style={{ verticalAlign: -2, marginRight: 4 }} aria-hidden="true" />
                Os perfis são fixos: não se cria, edita nem exclui perfil. Para dar uma ação a mais a uma pessoa, use um complemento ou o
                ajuste individual no cadastro dela.
                {screens !== null ? ` Toda categoria principal recebe as ${screens} telas do menu; o que separa os perfis é a ação.` : ""} Esta tela é só de leitura.
              </p>
            </>
          ) : model.view === "matriz" ? (
            <MatrixView roles={roles} />
          ) : model.view === "comparar" ? (
            <CompareView roles={roles} />
          ) : legacyProfiles ? (
            <>
              <UsersFilterChips chips={model.filter === "legado-sem-par" ? chips : []} />
              <LegacyProfiles items={legacyProfiles} onlyUnmatched={model.filter === "legado-sem-par"} />
            </>
          ) : (
            <StatePanel
              tone="empty"
              title="Do sistema antigo"
              detail="O mapa entre o perfil do sistema antigo e a categoria e os complementos de hoje ainda não tem leitura para esta tela."
            />
          )}
        </>
      )}
    </>
  );
}

export function AccessProfilesPage() {
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const canSeeRoles = can("roles.manage");
  const { data, loading, refresh, stale, lastUpdatedAt } = useAccessProfiles(canSeeRoles);
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) && canSeeRoles });

  const [tab, setTab] = useState<ProfilesTab>("todos");
  const [filter, setFilter] = useState<ProfileFilter>("todos");
  const [view, setView] = useState<ProfilesView>("painel");
  const [searchParams, setSearchParams] = useSearchParams();
  const search = searchParams.get("q") ?? "";

  function changeSearch(value: string) {
    const next = new URLSearchParams(searchParams);
    if (value.trim()) next.set("q", value);
    else next.delete("q");
    setSearchParams(next, { replace: true });
  }
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const state: AccessProfilesViewState = !canSeeRoles || data.forbidden
    ? { kind: "forbidden" }
    : loading
      ? { kind: "loading" }
      : data.source === "fallback"
        ? { kind: "error" }
        : { kind: "data", roles: data.roles, usage: data.usage, stale, lastUpdatedAt };

  return (
    <AccessProfilesView
      model={{
        state,
        tab,
        filter,
        view,
        search,
        expandedId,
        onTab: setTab,
        onFilter: setFilter,
        onView: (next) => {
          setView(next);
          if (next !== "antigo" && filter === "legado-sem-par") setFilter("todos");
        },
        onSearch: changeSearch,
        onToggle: (role) => setExpandedId((current) => (current === role ? null : role)),
        onRetry: () => void refresh(state.kind === "data"),
        onExport: () => exportCsv(state.kind === "data" ? visibleProfiles(state.roles) : []),
      }}
    />
  );
}

export default AccessProfilesPage;
