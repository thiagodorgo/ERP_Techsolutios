import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  HelpCircle,
  Key,
  Layers,
  Lock,
  Search,
  Shield,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";

import { PageHeader } from "../../../components/patterns";
import { Button } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import type {
  EnrichedRole,
  ProfileFilter,
  ProfileKind,
  ProfilesTab,
  ProfilesView,
  ScreenMatrix,
} from "../access-profiles.types";
import { useAccessProfiles } from "../useAccessProfiles";

const TAB_LABELS: Record<ProfilesTab, string> = {
  todos: "Todos",
  principais: "Perfis principais",
  complementos: "Complementos",
  gerais: "Gerais do ERP",
};

const FILTER_LABELS: Record<ProfileFilter, { label: string; icon: typeof Users }> = {
  todos: { label: "Todos os perfis", icon: Users },
  "em-uso": { label: "Em uso", icon: CheckCircle2 },
  "sem-ninguem": { label: "Sem ninguém", icon: Users },
  amplo: { label: "Acesso amplo", icon: Shield },
  ajuste: { label: "Com ajuste individual", icon: Key },
  pend: { label: "Do sistema antigo", icon: Layers },
};

const KIND_TAB: Record<ProfilesTab, ProfileKind[]> = {
  todos: ["principal", "complement", "standard"],
  principais: ["principal"],
  complementos: ["complement"],
  gerais: ["standard"],
};

const KIND_LABEL: Record<ProfileKind, string> = {
  principal: "Principal",
  complement: "Complemento",
  standard: "Geral do ERP",
  platform: "Plataforma",
};

const PERMISSION_LABELS: Record<string, string> = {
  "impound:read": "Ver processos",
  "impound:write": "Editar processos",
  "impound:create": "Criar processos",
  "impound:delete": "Excluir processos",
  "impound:release": "Liberar veículo",
  "impound:notify": "Notificar",
  "users.read": "Ver usuários",
  "users:read": "Ver usuários",
  "users.manage": "Gerenciar usuários",
  "roles.manage": "Gerenciar perfis",
  "audit.read": "Ver auditoria",
  "audit:read": "Ver auditoria",
  "sessions:read": "Ver sessões",
  "dashboard:read": "Ver dashboard",
  "notifications:read": "Ver notificações",
  "notifications:update": "Atualizar notificações",
  "legacy_archive:read": "Ver acervo",
  "inventory_items:read": "Ver estoque",
  "inventory_items:write": "Editar estoque",
  "finance:read": "Ver financeiro",
  "finance:write": "Editar financeiro",
  "charging:read": "Ver cobrança",
  "charging:write": "Editar cobrança",
  "charging:settle": "Quitar débitos",
  "jurisdiction:read": "Ver jurisdição",
  "jurisdiction:write": "Editar jurisdição",
  "yard:read": "Ver pátios",
  "yard:write": "Editar pátios",
  "fleet:read": "Ver frota",
  "fleet:write": "Editar frota",
  "telemetry:read": "Ver telemetria",
  "checklists:read": "Ver checklists",
  "checklists:write": "Editar checklists",
};

function permissionLabel(perm: string): string {
  return PERMISSION_LABELS[perm] ?? perm;
}

function groupPermissions(permissions: readonly string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const perm of permissions) {
    const module = perm.includes(":") ? perm.split(":")[0] : perm.includes(".") ? perm.split(".")[0] : "outros";
    const existing = groups.get(module);
    if (existing) {
      existing.push(perm);
    } else {
      groups.set(module, [perm]);
    }
  }
  return groups;
}

function Skeleton({ count = 6 }: { readonly count?: number }) {
  return (
    <div aria-busy="true" style={{ display: "flex", flexDirection: "column", gap: "var(--space-8)" }}>
      <div style={{ display: "flex", gap: "var(--space-8)", flexWrap: "wrap" }}>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="pat-skel" style={{ width: 140, height: 80, borderRadius: 8 }} />
        ))}
      </div>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="pat-skel" style={{ width: "100%", height: 44, borderRadius: 6 }} />
      ))}
    </div>
  );
}

function ProfileKpis({
  roles,
  activeFilter,
  onFilter,
}: {
  readonly roles: readonly EnrichedRole[];
  readonly activeFilter: ProfileFilter;
  readonly onFilter: (f: ProfileFilter) => void;
}) {
  const amplo = roles.filter(
    (r) => r.permissions.length >= 15 && r.kind !== "platform",
  ).length;

  return (
    <div className="pat-kpi-row pat-kpi-row--3" aria-live="polite">
      <button
        type="button"
        className={`pat-kpi ${activeFilter === "em-uso" ? "pat-kpi--on" : ""}`}
        onClick={() => onFilter(activeFilter === "em-uso" ? "todos" : "em-uso")}
        aria-pressed={activeFilter === "em-uso"}
        aria-label={`Perfis em uso — ${roles.length} perfis`}
      >
        <CheckCircle2 size={18} aria-hidden="true" />
        <span className="pat-kpi__v">{roles.length}</span>
        <span className="pat-kpi__l">Perfis em uso</span>
        <span className="pat-kpi__h">no catálogo</span>
      </button>
      <button
        type="button"
        className={`pat-kpi ${activeFilter === "amplo" ? "pat-kpi--on" : ""}`}
        onClick={() => onFilter(activeFilter === "amplo" ? "todos" : "amplo")}
        aria-pressed={activeFilter === "amplo"}
        aria-label={`Dão acesso amplo — ${amplo} perfis`}
      >
        <Shield size={18} aria-hidden="true" />
        <span className="pat-kpi__v">{amplo}</span>
        <span className="pat-kpi__l">Dão acesso amplo</span>
        <span className="pat-kpi__h">15 ou mais permissões</span>
      </button>
      <button
        type="button"
        className={`pat-kpi ${activeFilter === "ajuste" ? "pat-kpi--on" : ""}`}
        onClick={() => onFilter(activeFilter === "ajuste" ? "todos" : "ajuste")}
        aria-pressed={activeFilter === "ajuste"}
        aria-label="Com ajuste individual"
        style={{ opacity: 0.55, cursor: "not-allowed" }}
        disabled
      >
        <Key size={18} aria-hidden="true" />
        <span className="pat-kpi__v">—</span>
        <span className="pat-kpi__l">Com ajuste individual</span>
        <span className="pat-kpi__h">leitura indisponível</span>
      </button>
    </div>
  );
}

function ProfileRow({
  role,
  expanded,
  onToggle,
}: {
  readonly role: EnrichedRole;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const groups = useMemo(() => groupPermissions(role.permissions), [role.permissions]);

  return (
    <>
      <tr
        className={`pat-ab-row ${expanded ? "pat-ab-row--open" : ""}`}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        tabIndex={0}
        role="button"
        aria-expanded={expanded}
        style={{ cursor: "pointer", height: 44 }}
      >
        <td>
          <span style={{ fontWeight: 600 }}>{role.label}</span>
          {role.kind === "platform" ? (
            <span className="pat-pill pat-pill--roxo" style={{ marginLeft: 8, fontSize: 11 }}>
              plataforma
            </span>
          ) : null}
        </td>
        <td>
          <span className="pat-pill pat-pill--info" style={{ fontSize: 11 }}>
            {KIND_LABEL[role.kind]}
          </span>
        </td>
        <td style={{ textAlign: "right", color: "var(--text-muted)", fontSize: 13 }}>
          {role.permissions.length} permissões
        </td>
        <td style={{ width: 32, textAlign: "center" }}>
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </td>
      </tr>
      {expanded ? (
        <tr className="pat-ab-detail-row">
          <td colSpan={4} className="pat-ab-detail-cell">
            <div className="pat-ab-detail-content">
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: "var(--space-12)" }}>
                {[...groups.entries()].map(([mod, perms]) => (
                  <div key={mod}>
                    <span className="pat-ab-detail-label" style={{ textTransform: "uppercase", fontSize: 11 }}>
                      {mod}
                    </span>
                    <ul style={{ margin: "4px 0 0", padding: "0 0 0 16px", fontSize: 13, lineHeight: 1.7 }}>
                      {perms.map((p) => (
                        <li key={p}>{permissionLabel(p)}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

function ProfileList({
  roles,
  activeFilter,
  tab,
  search,
}: {
  readonly roles: readonly EnrichedRole[];
  readonly activeFilter: ProfileFilter;
  readonly tab: ProfilesTab;
  readonly search: string;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    let result = roles.filter((r) => {
      if (!KIND_TAB[tab].includes(r.kind)) return false;
      if (activeFilter === "amplo" && r.permissions.length < 15) return false;
      return true;
    });

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      result = result.filter(
        (r) =>
          r.label.toLowerCase().includes(q) ||
          r.role.toLowerCase().includes(q) ||
          r.permissions.some((p) => p.toLowerCase().includes(q)),
      );
    }
    return result;
  }, [roles, tab, activeFilter, search]);

  if (filtered.length === 0) {
    return (
      <div style={{ textAlign: "center", padding: "var(--space-32) 0", color: "var(--text-muted)" }}>
        <Search size={32} style={{ marginBottom: 8 }} aria-hidden="true" />
        <p style={{ fontWeight: 600 }}>Nenhum perfil nesta busca</p>
        <p style={{ fontSize: 13 }}>
          {search.trim()
            ? `A busca "${search.trim()}" não achou perfil nem ação. Tente o nome do perfil ou da ação.`
            : "Nenhum perfil neste grupo."}
        </p>
        {search.trim() ? (
          <Button variant="ghost" onClick={() => window.location.reload()} style={{ marginTop: 12 }}>
            Limpar a busca
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <table className="pat-ab-table" style={{ width: "100%" }}>
      <thead>
        <tr>
          <th style={{ width: "40%" }}>Perfil</th>
          <th style={{ width: "20%" }}>Tipo</th>
          <th style={{ width: "30%", textAlign: "right" }}>Permissões</th>
          <th style={{ width: 32 }} />
        </tr>
      </thead>
      <tbody>
        {filtered.map((role) => (
          <ProfileRow
            key={role.role}
            role={role}
            expanded={expandedId === role.role}
            onToggle={() => setExpandedId(expandedId === role.role ? null : role.role)}
          />
        ))}
      </tbody>
    </table>
  );
}

const SCREENS: readonly { key: string; label: string; perms: readonly string[] }[] = [
  { key: "dashboard", label: "Dashboard", perms: ["dashboard:read"] },
  { key: "impound", label: "Processos de custódia", perms: ["impound:read", "impound:write", "impound:create", "impound:release", "impound:notify"] },
  { key: "users", label: "Usuários", perms: ["users.read", "users:read", "users.manage", "roles.manage"] },
  { key: "audit", label: "Auditoria", perms: ["audit.read", "audit:read"] },
  { key: "sessions", label: "Sessões", perms: ["sessions:read"] },
  { key: "inventory", label: "Estoque", perms: ["inventory_items:read", "inventory_items:write"] },
  { key: "finance", label: "Financeiro", perms: ["finance:read", "finance:write"] },
  { key: "charging", label: "Cobrança", perms: ["charging:read", "charging:write", "charging:settle"] },
  { key: "yard", label: "Pátios", perms: ["yard:read", "yard:write"] },
  { key: "jurisdiction", label: "Jurisdição", perms: ["jurisdiction:read", "jurisdiction:write"] },
  { key: "fleet", label: "Frota", perms: ["fleet:read", "fleet:write"] },
  { key: "telemetry", label: "Telemetria", perms: ["telemetry:read"] },
  { key: "checklists", label: "Checklists", perms: ["checklists:read", "checklists:write"] },
  { key: "notifications", label: "Notificações", perms: ["notifications:read", "notifications:update"] },
  { key: "legacy", label: "Acervo", perms: ["legacy_archive:read"] },
];

function buildScreenMatrix(roles: readonly EnrichedRole[]): ScreenMatrix[] {
  return SCREENS.map((screen) => {
    const roleMap: Record<string, readonly string[]> = {};
    for (const role of roles) {
      const has = role.permissions.filter((p) => screen.perms.includes(p));
      if (has.length > 0) {
        roleMap[role.role] = has;
      }
    }
    return {
      screen: screen.key,
      label: screen.label,
      actions: screen.perms as unknown as readonly string[],
      roleMap,
    };
  });
}

function MatrixView({ roles }: { readonly roles: readonly EnrichedRole[] }) {
  const matrix = useMemo(() => buildScreenMatrix(roles), [roles]);
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [screenFilter, setScreenFilter] = useState("");

  const filtered = useMemo(() => {
    let result = matrix;
    if (screenFilter.trim()) {
      const q = screenFilter.trim().toLowerCase();
      result = result.filter((s) => s.label.toLowerCase().includes(q) || s.screen.includes(q));
    }
    return result;
  }, [matrix, screenFilter]);

  const nonPlatformRoles = useMemo(
    () => roles.filter((r) => r.kind !== "platform"),
    [roles],
  );

  return (
    <div>
      <div style={{ display: "flex", gap: "var(--space-8)", marginBottom: "var(--space-12)", flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ position: "relative", flex: 1, maxWidth: 320 }}>
          <Search size={14} style={{ position: "absolute", left: 10, top: 10, color: "var(--text-muted)" }} />
          <input
            type="search"
            placeholder="Filtrar telas…"
            value={screenFilter}
            onChange={(e) => setScreenFilter(e.target.value)}
            className="pat-input"
            style={{ paddingLeft: 30, width: "100%" }}
          />
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
          <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
          Só o que muda
        </label>
      </div>

      <div style={{ overflowX: "auto" }}>
        <table className="pat-ab-table" style={{ minWidth: 600 }}>
          <thead>
            <tr>
              <th style={{ position: "sticky", left: 0, background: "var(--panel)", zIndex: 1 }}>Tela</th>
              {nonPlatformRoles.map((r) => (
                <th key={r.role} style={{ fontSize: 11, whiteSpace: "nowrap", maxWidth: 100, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {r.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map((screen) => (
              <tr key={screen.screen}>
                <td style={{ fontWeight: 600, position: "sticky", left: 0, background: "var(--panel)" }}>
                  {screen.label}
                </td>
                {nonPlatformRoles.map((role) => {
                  const perms = screen.roleMap[role.role];
                  const hasAny = perms && perms.length > 0;
                  if (onlyDiff && !hasAny) return <td key={role.role} />;
                  return (
                    <td key={role.role} style={{ textAlign: "center" }}>
                      {hasAny ? (
                        <span title={perms.map(permissionLabel).join(", ")}>
                          <CheckCircle2 size={14} style={{ color: "var(--success-text)" }} />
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

function CompareView({ roles }: { readonly roles: readonly EnrichedRole[] }) {
  const [a, setA] = useState<string>("");
  const [b, setB] = useState<string>("");

  const roleA = useMemo(() => roles.find((r) => r.role === a) ?? null, [roles, a]);
  const roleB = useMemo(() => roles.find((r) => r.role === b) ?? null, [roles, b]);

  const onlyA = useMemo(() => {
    if (!roleA || !roleB) return [];
    return roleA.permissions.filter((p) => !roleB.permissions.includes(p));
  }, [roleA, roleB]);

  const onlyB = useMemo(() => {
    if (!roleA || !roleB) return [];
    return roleB.permissions.filter((p) => !roleA.permissions.includes(p));
  }, [roleA, roleB]);

  const both = useMemo(() => {
    if (!roleA || !roleB) return [];
    return roleA.permissions.filter((p) => roleB.permissions.includes(p));
  }, [roleA, roleB]);

  const options = useMemo(
    () => roles.filter((r) => r.kind !== "platform").map((r) => ({ value: r.role, label: r.label })),
    [roles],
  );

  return (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-12)", marginBottom: "var(--space-16)" }}>
        <div>
          <label className="pat-ab-detail-label" style={{ display: "block", marginBottom: 4 }}>
            Perfil A
          </label>
          <select
            value={a}
            onChange={(e) => setA(e.target.value)}
            className="pat-input"
            style={{ width: "100%" }}
          >
            <option value="">Escolha um perfil…</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="pat-ab-detail-label" style={{ display: "block", marginBottom: 4 }}>
            Perfil B
          </label>
          <select
            value={b}
            onChange={(e) => setB(e.target.value)}
            className="pat-input"
            style={{ width: "100%" }}
          >
            <option value="">Escolha um perfil…</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!roleA || !roleB ? (
        <p style={{ color: "var(--text-muted)", textAlign: "center", padding: "var(--space-16) 0" }}>
          Escolha dois perfis para comparar as permissões.
        </p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "var(--space-12)" }}>
          <div>
            <span className="pat-ab-detail-label" style={{ color: "var(--success-text)" }}>
              Só {roleA.label} ({onlyA.length})
            </span>
            <ul style={{ margin: "4px 0 0", padding: "0 0 0 16px", fontSize: 13, lineHeight: 1.7 }}>
              {onlyA.map((p) => (
                <li key={p}>{permissionLabel(p)}</li>
              ))}
              {onlyA.length === 0 ? <li style={{ color: "var(--text-muted)" }}>—</li> : null}
            </ul>
          </div>
          <div>
            <span className="pat-ab-detail-label">
              Ambos ({both.length})
            </span>
            <ul style={{ margin: "4px 0 0", padding: "0 0 0 16px", fontSize: 13, lineHeight: 1.7 }}>
              {both.map((p) => (
                <li key={p}>{permissionLabel(p)}</li>
              ))}
              {both.length === 0 ? <li style={{ color: "var(--text-muted)" }}>—</li> : null}
            </ul>
          </div>
          <div>
            <span className="pat-ab-detail-label" style={{ color: "var(--danger-text)" }}>
              Só {roleB.label} ({onlyB.length})
            </span>
            <ul style={{ margin: "4px 0 0", padding: "0 0 0 16px", fontSize: 13, lineHeight: 1.7 }}>
              {onlyB.map((p) => (
                <li key={p}>{permissionLabel(p)}</li>
              ))}
              {onlyB.length === 0 ? <li style={{ color: "var(--text-muted)" }}>—</li> : null}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

function exportCsv(roles: readonly EnrichedRole[]) {
  const header = "Perfil,Tipo,Permissões";
  const rows = roles.map((r) => `"${r.label}","${KIND_LABEL[r.kind]}","${r.permissions.join("; ")}"`);
  const csv = [header, ...rows].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "perfis-de-acesso.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function AccessProfilesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { data, loading, refresh } = useAccessProfiles();
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const canSeeRoles = can("roles.manage");

  const [tab, setTab] = useState<ProfilesTab>("todos");
  const [activeFilter, setActiveFilter] = useState<ProfileFilter>("todos");
  const [view, setView] = useState<ProfilesView>("painel");
  const [search, setSearch] = useState("");

  const visibleRoles = useMemo(
    () => data.roles.filter((r) => r.kind !== "platform"),
    [data.roles],
  );

  if (!canSeeRoles) {
    return (
      <div style={{ textAlign: "center", padding: "var(--space-48) var(--space-16)", color: "var(--text-muted)" }}>
        <Lock size={40} style={{ marginBottom: 12 }} aria-hidden="true" />
        <h2 style={{ fontWeight: 600, fontSize: 18, margin: "0 0 8px" }}>Sem permissão</h2>
        <p style={{ maxWidth: 400, margin: "0 auto", fontSize: 14 }}>
          Seu perfil não tem acesso aos perfis de acesso. Quem gere os perfis é o administrador da organização e o gestor da unidade.
        </p>
      </div>
    );
  }

  if (loading) {
    return (
      <>
        <PageHeader title="Perfis de acesso" kicker="ADMINISTRAÇÃO" />
        <Skeleton />
      </>
    );
  }

  if (data.forbidden) {
    return (
      <div style={{ textAlign: "center", padding: "var(--space-48) var(--space-16)", color: "var(--text-muted)" }}>
        <Lock size={40} style={{ marginBottom: 12 }} aria-hidden="true" />
        <h2 style={{ fontWeight: 600, fontSize: 18, margin: "0 0 8px" }}>Sem permissão</h2>
        <p style={{ maxWidth: 400, margin: "0 auto", fontSize: 14 }}>
          Seu perfil não tem acesso aos perfis de acesso.
        </p>
      </div>
    );
  }

  if (data.source === "fallback") {
    return (
      <div style={{ textAlign: "center", padding: "var(--space-48) var(--space-16)", color: "var(--text-muted)" }}>
        <AlertTriangle size={40} style={{ marginBottom: 12, color: "var(--warning-dot)" }} aria-hidden="true" />
        <h2 style={{ fontWeight: 600, fontSize: 18, margin: "0 0 8px" }}>Não foi possível carregar os perfis</h2>
        <p style={{ maxWidth: 400, margin: "0 auto", fontSize: 14 }}>
          A conexão com o servidor falhou. Tente de novo.
        </p>
        <Button variant="ghost" onClick={refresh} style={{ marginTop: 12 }}>
          Tentar de novo
        </Button>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Perfis de acesso"
        kicker="ADMINISTRAÇÃO"
        subtitle="O que cada perfil faz, quem tem cada um e a comparação entre dois perfis — sobre o catálogo fixo de perfis da organização."
      />

      <div className="pat-tabs" style={{ marginBottom: "var(--space-12)" }} role="tablist">
        {(Object.keys(TAB_LABELS) as ProfilesTab[]).map((key) => (
          <button
            key={key}
            type="button"
            className={`pat-tab ${tab === key ? "pat-tab--on" : ""}`}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {TAB_LABELS[key]}
          </button>
        ))}
      </div>

      <ProfileKpis roles={visibleRoles} activeFilter={activeFilter} onFilter={setActiveFilter} />

      <div style={{ display: "flex", gap: "var(--space-8)", margin: "var(--space-12) 0", flexWrap: "wrap", alignItems: "center" }}>
        <div className="pat-tabs" role="tablist" style={{ marginBottom: 0 }}>
          {([
            ["painel", "Painel"],
            ["matriz", "Matriz por tela"],
            ["comparar", "Comparar dois perfis"],
            ["antigo", "Do sistema antigo"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`pat-tab ${view === key ? "pat-tab--on" : ""}`}
              role="tab"
              aria-selected={view === key}
              onClick={() => setView(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        {view === "painel" ? (
          <div style={{ position: "relative", maxWidth: 260 }}>
            <Search size={14} style={{ position: "absolute", left: 10, top: 10, color: "var(--text-muted)" }} />
            <input
              type="search"
              placeholder="Buscar perfil ou ação…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pat-input"
              style={{ paddingLeft: 30 }}
            />
          </div>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => exportCsv(visibleRoles)}
          title="Exportar a matriz em CSV"
        >
          <Download size={14} style={{ marginRight: 4 }} />
          Exportar
        </Button>
      </div>

      {view === "painel" ? (
        <>
          <ProfileList roles={visibleRoles} activeFilter={activeFilter} tab={tab} search={search} />
          <div
            style={{
              marginTop: "var(--space-16)",
              padding: "var(--space-12)",
              background: "var(--panel-muted)",
              borderRadius: 8,
              fontSize: 13,
              color: "var(--text-2)",
              lineHeight: 1.6,
            }}
          >
            <HelpCircle size={14} style={{ verticalAlign: -2, marginRight: 4 }} aria-hidden="true" />
            <strong>Perfil fixo, complemento e ajuste:</strong> o catálogo de perfis é fixo — não se cria, edita nem exclui perfil.
            Para dar uma ação a mais a uma pessoa, use um <strong>complemento</strong> (ex.: "Emitir nota do veículo") ou um{" "}
            <strong>ajuste individual</strong> (permitir ou negar uma ação, com prazo). Ajustes vencem sozinhos e aparecem na Auditoria.
          </div>
          <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: "var(--space-8)" }}>
            Toda categoria principal recebe as 80 telas do menu; o que separa os perfis é a ação que cada um pode executar.
            Esta tela é só de leitura.
          </p>
        </>
      ) : view === "matriz" ? (
        <MatrixView roles={visibleRoles} />
      ) : view === "comparar" ? (
        <CompareView roles={visibleRoles} />
      ) : (
        <div style={{ textAlign: "center", padding: "var(--space-32) 0", color: "var(--text-muted)" }}>
          <Layers size={32} style={{ marginBottom: 8 }} aria-hidden="true" />
          <p style={{ fontWeight: 600 }}>Do sistema antigo</p>
          <p style={{ fontSize: 13, maxWidth: 400, margin: "0 auto" }}>
            O mapa perfil antigo → categoria e complementos (carga B-LEG-M11-02/M14) ainda não tem leitura para a tela.
            Disponível em breve.
          </p>
        </div>
      )}
    </>
  );
}

export default AccessProfilesPage;
