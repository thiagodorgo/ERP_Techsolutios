if (typeof window !== "undefined" && import.meta.env?.MODE) void import("./platform-detail.css");
import { Boxes, ChevronLeft, Info, Users, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import { InitialsAvatar, KpiStatCard, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Skeleton } from "../../../components/ui";
import type { PlatformTenantDetailData, PlatformTenantDetailInfo } from "../platform-tenant-detail.types";
import { PLATFORM_SYSTEM_ORG_SLUG } from "../platform-overview.types";
import { usePlatformTenantUsage } from "../usePlatformTenantUsage";
import { usePermissions } from "../../../providers/PermissionProvider";
import { FleetAccessPanel } from "../components/FleetAccessPanel";
import { OrganizationAdminDialog } from "../components/OrganizationAdminDialog";
import { OrganizationActionBar, OrganizationSetupMissing, type OrganizationPanelAction } from "../components/OrganizationDetailPanel";
import { OrganizationEditNameDialog } from "../components/OrganizationEditNameDialog";
import { OrganizationSetupDialog } from "../components/OrganizationSetupDialog";
import { OrganizationStatusDialog } from "../components/OrganizationStatusDialog";
import { usePlatformOrganizationDetail } from "../usePlatformOrganizationDetail";
import type { PlatformOrganization } from "../platform.types";
import { createTenantAdminUser, updatePlatformTenant, updatePlatformTenantStatus } from "../platform.service";

// PR-SCALE-5c — "Detalhe da Organização" (sc tenantDetail). Consome GET
// /api/v1/platform/tenants/:tenantId/detail via usePlatformTenantDetail, lendo o :tenantId REAL da rota
// (antes ignorava o parâmetro e mostrava o MESMO mock de uma organização fixa para qualquer org — violava
// D-007). NENHUM número fabricado: stats, módulos e usuários vêm SÓ do endpoint real. O backend não expõe
// MRR/uptime/saúde do sistema/endereço, então esses blocos são OMITIDOS honestamente — no lugar do par de
// cards MRR/uptime entra um SELO §7. §2.8: o id da organização só alimenta rota/fetch, nunca é exibido;
// e-mail/nome dos usuários são PII by-design desta tela platform-only. §3: "Organização", nunca "Tenant".
// Estados §7 (loading/forbidden/notFound/fallback/vazio) tratados antes da composição rica.

const DATE_FORMAT = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });

function formatCreatedAt(iso: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : DATE_FORMAT.format(date);
}

// Rótulo/cor PT-BR do status REAL da org (active/suspended/pending/blocked do backend). Sem termo técnico
// na UI (§3); status desconhecido → rótulo neutro (nunca exibe a string crua inglesa). Cor só por token.
const tint = (token: string) => `color-mix(in srgb, var(${token}) 12%, var(--surface-panel))`;
const pillColors = (token: string) => ({ bg: tint(token), fg: `var(${token})`, dot: `var(${token})` });

function orgStatusView(status: string): { label: string; token: string } {
  switch (status) {
    case "active":
      return { label: "Ativa", token: "--color-status-success" };
    case "suspended":
      return { label: "Suspensa", token: "--color-status-danger" };
    case "blocked":
      return { label: "Bloqueada", token: "--color-status-danger" };
    case "pending":
      return { label: "Pendente", token: "--color-status-warning" };
    default:
      return { label: "Indefinida", token: "--color-status-draft" };
  }
}

// Status PT-BR do usuário (active/inactive do backend). Desconhecido → rótulo neutro (nunca a string crua).
function userStatusView(status: string): { label: string; token: string } {
  switch (status) {
    case "active":
      return { label: "Ativo", token: "--color-status-success" };
    case "inactive":
      return { label: "Inativo", token: "--color-status-draft" };
    default:
      return { label: "Indefinido", token: "--color-status-draft" };
  }
}

// Barra de topo comum a TODOS os estados: botão voltar honesto → console de organizações.
function DetailTopBar() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <button type="button" className="pat-link platform-detail-1" onClick={() => navigate(`/platform/tenants${location.search}`)}>
      <ChevronLeft size={16} aria-hidden="true" />
      Voltar para organizações
    </button>
  );
}


// Composição rica com DADO REAL (cabeçalho + stats reais + selo honesto + módulos + usuários). Exportada
// para teste direto (render síncrono com dado real, sem depender do fetch assíncrono do hook).
export function PlatformTenantDetailView({ detail, usage = null, fleet = null, organization, permissions = [], stale = false, onAction = () => undefined, onRetry }: { detail: PlatformTenantDetailInfo; usage?: ReactNode; fleet?: ReactNode; organization?: PlatformOrganization; permissions?: readonly string[]; stale?: boolean; onAction?: (action: OrganizationPanelAction) => void; onRetry?: () => void }) {
  const status = orgStatusView(detail.status);
  const isSystemOrg = organization?.system ?? detail.slug === PLATFORM_SYSTEM_ORG_SLUG;
  const actionsAllowed = organization ? !organization.system && !stale : false;
  const userCount = detail.users.length;
  const [activeOnly, setActiveOnly] = useState(false);
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [openEmail, setOpenEmail] = useState<string | null>(null);
  const users = activeOnly ? detail.users.filter((user) => user.status === "active") : detail.users;
  const modules = enabledOnly ? detail.modules.filter((item) => item.enabled) : detail.modules;

  return (
    <div className="platform-detail-2">
      <DetailTopBar />
      {stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={() => onRetry?.()} /> : null}

      {/* Cabeçalho da referência: iniciais + nome + linha de resumo; ações e situação à direita. */}
      <header className="platform-detail-3">
        <div className="platform-detail-4">
          <InitialsAvatar name={detail.name} size={52} />
          <div className="platform-detail-5">
            <h1 title={detail.name} className="platform-detail-6">{detail.name}</h1>
            <div className="platform-detail-7">
              {organization?.group?.name ? <strong>{organization.group.name}</strong> : null}
              {organization?.group?.name ? " · " : null}
              {detail.subscription === null ? "Sem plano contratado" : detail.subscription.planName}
              {" · "}criada em {formatCreatedAt(detail.createdAt)}
              {" · "}{userCount === 1 ? "1 usuário" : `${userCount} usuários`}
            </div>
            {isSystemOrg ? <div className="platform-detail-8">Organização de sistema</div> : null}
          </div>
        </div>
        <div className="platform-detail-9">
          {organization && actionsAllowed ? <OrganizationActionBar organization={organization} permissions={permissions} actionsAllowed onAction={onAction} /> : null}
          <StatusPill label={status.label} {...pillColors(status.token)} />
        </div>
      </header>

      {/* Organização de sistema: o aviso de proteção; cadastro incompleto: um item por falta. */}
      {organization?.system ? <OrganizationActionBar organization={organization} permissions={permissions} actionsAllowed={false} onAction={onAction} /> : null}
      {organization ? <OrganizationSetupMissing organization={organization} permissions={permissions} actionsAllowed={actionsAllowed} onAction={onAction} /> : null}

      {/* Stats REAIS + SELO HONESTO (MRR/uptime omitidos por não terem fonte — D-007) */}
      <div className="pat-kpi-row pat-kpi-row--4">
        <KpiStatCard
          icon={Users}
          iconBg={tint("--color-status-success")}
          iconColor="var(--color-status-success)"
          value={String(userCount)}
          label="Usuários"
          pressed={activeOnly}
          onClick={() => {
            setActiveOnly((current) => !current);
            setOpenEmail(null);
          }}
          hint={activeOnly ? "Exibindo apenas ativos" : "cadastrados na organização"}
        />
        <KpiStatCard
          icon={Boxes}
          iconBg={tint("--color-status-info")}
          iconColor="var(--color-status-info)"
          value={`${detail.modules.filter((m) => m.enabled).length} de ${detail.modules.length}`}
          label="Módulos habilitados"
          pressed={enabledOnly}
          onClick={() => setEnabledOnly((current) => !current)}
          hint="do catálogo disponível"
        />
        {/* Selo §7: receita e disponibilidade não têm fonte real ainda — sem número fabricado no lugar. */}
        <div className="pat-card platform-detail-10">
          <Info size={18} aria-hidden="true" className="platform-detail-11" />
          <div>
            <h2 className="pat-card__title">Receita e disponibilidade</h2>
            <div className="platform-detail-12">
              Métricas de receita recorrente e disponibilidade ficam disponíveis após a ativação da infraestrutura cloud — nenhuma estimativa é exibida enquanto não houver medição real.
            </div>
          </div>
        </div>
      </div>

      {/* Duas colunas da referência: módulos contratados e, no lugar da saúde do sistema (sem fonte), o uso medido.
          B-ASS-10b (T5, F10) — o uso só entra quando a página o monta (com `platform:cloud-usage:read`). */}
      <div className="platform-detail-13">
        <section className="pat-card">
          <h2 className="pat-card__title platform-detail-14">Módulos contratados</h2>
          {enabledOnly ? <button type="button" className="pat-link" onClick={() => setEnabledOnly(false)}>Mostrar todos os módulos</button> : null}
          {modules.length === 0 ? (
            <div className="platform-detail-15">{enabledOnly ? "Nenhum módulo habilitado." : "Nenhum módulo cadastrado para esta organização."}</div>
          ) : (
            <div className="platform-detail-16">
              {modules.map((module) => (
                <span key={module.key} title={module.enabled ? "Habilitado" : "Não habilitado"} className="platform-detail-17">
                  {module.enabled ? (
                    <StatusPill label={module.label} bg={tint("--color-status-success")} fg="var(--color-status-success)" />
                  ) : (
                    <StatusPill label={module.label} bg="var(--surface-panel-muted)" fg="var(--text-muted)" icon={<X size={12} />} />
                  )}
                </span>
              ))}
            </div>
          )}
        </section>
        {usage}
      </div>

      {fleet}

      {/* Usuários da organização (REAL — PII by-design da tela platform-only, §2.8) */}
      <section className="pat-table" aria-label="Usuários">
        <div className="pat-table__topbar">
          <div className="pat-table__title">Usuários</div>
        </div>
        {activeOnly ? <button type="button" className="pat-link" onClick={() => setActiveOnly(false)}>Mostrar todos os usuários</button> : null}
        {users.length === 0 ? (
          <div className="platform-detail-18">{activeOnly ? "Nenhum usuário ativo." : "Nenhum usuário cadastrado nesta organização."}</div>
        ) : (
          <>
            <div className="pat-table__head platform-detail-19">
              <span>USUÁRIO</span>
              <span>PERFIL</span>
              <span className="platform-detail-20">STATUS</span>
            </div>
            {users.map((user) => {
              const userStatus = userStatusView(user.status);
              const expanded = openEmail === user.email;
              return (
                <div key={user.email}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    className="pat-table__row platform-detail-21"
                    onClick={() => setOpenEmail(expanded ? null : user.email)}
                  >
                    <span className="platform-detail-22">
                      <InitialsAvatar name={user.name} />
                      <span className="platform-detail-5">
                        <span title={user.name} className="platform-detail-23">{user.name}</span>
                        <span title={user.email} className="platform-detail-24">{user.email}</span>
                      </span>
                    </span>
                    <span className="platform-detail-25">{user.roleLabel ?? "—"}</span>
                    <span className="platform-detail-20">
                      <StatusPill sm label={userStatus.label} {...pillColors(userStatus.token)} />
                    </span>
                </button>
                {expanded ? (
                  <div className="pat-ab-detail-grid">
                    <div>Nome completo · {user.name}</div>
                    <div>E-mail · {user.email}</div>
                    <div>Perfil · {user.roleLabel ?? "—"}</div>
                  </div>
                ) : null}
                </div>
              );
            })}
          </>
        )}
      </section>
    </div>
  );
}

// Decisão de estados §7 → tela (pura; exportada para teste direto de cada estado sem o fetch do hook).
export function PlatformTenantDetailContent({ data, loading, usage = null, onRetry }: { data: PlatformTenantDetailData; loading: boolean; usage?: ReactNode; onRetry?: () => void }) {
  const { detail, forbidden, notFound, source } = data;
  const frame = (body: ReactNode) => (
    <div className="platform-detail-2">
      <DetailTopBar />
      {body}
    </div>
  );

  // §7 — carregando: skeleton (sem inventar número enquanto a resposta não chega).
  if (loading) {
    return frame(
      <div className="pat-card">
        <Skeleton lines={6} />
      </div>,
    );
  }

  // §7 — acesso não permitido: o servidor recusou (401/403). Não é erro de sistema.
  if (forbidden) {
    return frame(<StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar o detalhe desta organização. Fale com um administrador se precisar deste acesso." />);
  }

  // §7 — não encontrada: backend respondeu 404 (organização inexistente) ou a rota veio sem id.
  if (notFound) {
    return frame(<StatePanel tone="not-found" title="Organização não encontrada" detail="Não localizamos esta organização. Ela pode ter sido removida ou o endereço acessado está incorreto." />);
  }

  // §7 — falha de carregamento (5xx/rede): aviso honesto, sem dado fabricado. O auto-refresh tenta de novo.
  if (source === "fallback") {
    return frame(
      <StatePanel
        tone="error"
        title="Não foi possível carregar a organização"
        detail="Houve uma falha ao buscar os dados desta organização. A tela volta a tentar automaticamente em alguns instantes — nenhum número é exibido enquanto isso."
        actions={onRetry ? <StatePanelAction label="Tentar de novo" onClick={onRetry} /> : undefined}
      />,
    );
  }

  // §7 — sem detalhe (inclui o modo demonstração/mock, sem dado real de plataforma).
  if (!detail) {
    return frame(<StatePanel tone="empty" title="Detalhe indisponível no modo demonstração" detail="O detalhe real da organização aparece aqui quando a plataforma está conectada aos dados de produção." />);
  }

  // Populado: dado REAL → composição rica (stats reais + selo honesto + módulos + usuários).
  return <PlatformTenantDetailView key={detail.id} detail={detail} usage={usage} />;
}

// B-ASS-10b (T5, F10) — "Uso medido" no detalhe da organização. Rótulos das métricas e das unidades vieram da tela de
// custos de hoje (que deixa de mostrar o uso). Quantidade é contagem de uso, não dinheiro: formatada aqui, sem conta.
const USAGE_NUMBER = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const USAGE_MONTH = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });

function usageMetricLabel(key: string): string {
  const labels: Record<string, string> = { api_requests_count: "Requisições da API", storage_gb_month: "Armazenamento", database_storage_gb_month: "Armazenamento do banco", active_users_count: "Usuários ativos" };
  return labels[key] ?? "Métrica medida";
}

function usageUnitLabel(unit: string): string {
  if (unit === "count") return "unid.";
  if (unit === "gb_month") return "GB·mês";
  if (unit === "bytes") return "bytes";
  return "unidade não identificada";
}

function usageMonthLabel(month: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  if (!year || !monthNumber) return "mês corrente";
  return USAGE_MONTH.format(new Date(Date.UTC(year, monthNumber - 1, 15)));
}

export function TenantUsageBlock({ tenantId }: { readonly tenantId: string }) {
  const { data, loading, retry } = usePlatformTenantUsage(tenantId, true);
  const head = (
    <div className="pat-table__topbar">
      <span className="pat-table__title">Uso medido</span>
      <span className="pat-table__count">{data ? usageMonthLabel(data.month) : "mês corrente"}</span>
    </div>
  );
  let body: ReactNode;
  if (loading || !data) {
    body = (
      <div className="platform-detail-26">
        <Skeleton lines={3} />
      </div>
    );
  } else if (data.status === "forbidden") {
    body = <div className="platform-detail-27">Seu perfil não consulta o uso medido desta organização.</div>;
  } else if (data.status === "error") {
    body = (
      <div className="platform-detail-28">
        <span>Não foi possível carregar o uso medido. Nenhum número é exibido enquanto isso.</span>
        <button type="button" className="pat-btn" onClick={retry}>
          Tentar de novo
        </button>
      </div>
    );
  } else if (data.status === "mock") {
    body = <div className="platform-detail-29">O uso medido aparece quando a plataforma está conectada aos dados de produção.</div>;
  } else if (!data.summary || data.summary.metrics.length === 0) {
    body = <div className="platform-detail-29">Nenhuma métrica de uso neste mês.</div>;
  } else {
    body = data.summary.metrics.map((metric, index) => (
      <div key={`${metric.metricKey}-${metric.unit}-${index}`} data-uso={metric.metricKey} className="platform-detail-30">
        <span className="platform-detail-25">{usageMetricLabel(metric.metricKey)}</span>
        <span className="platform-detail-31">{`${USAGE_NUMBER.format(metric.quantity)} ${usageUnitLabel(metric.unit)}`}</span>
      </div>
    ));
  }
  return (
    <section aria-label="Uso medido da organização" data-bloco="uso-medido" className="pat-table">
      {head}
      {body}
    </section>
  );
}

export function PlatformTenantDetailPage() {
  const { tenantId } = useParams();
  const detailState = usePlatformOrganizationDetail(tenantId);
  const [action, setAction] = useState<OrganizationPanelAction | null>(null);
  // Conferência ESTRITA da permissão: `can()`/`hasAny()` liberam tudo para o Admin Plataforma (isPlatformAdmin), e o
  // servidor recusaria a leitura sem `platform:cloud-usage:read` (`requirePlatformPermission`). Sem ela, o bloco não existe.
  const { permissions } = usePermissions();
  const has = (permission: string) => permissions.includes(permission);
  const canReadUsage = permissions.includes("platform:cloud-usage:read");
  const usage = canReadUsage && tenantId ? <TenantUsageBlock tenantId={tenantId} /> : null;
  // Acesso à Frota: a mesma conferência estrita, com as permissões das rotas (leitura e mudança).
  const enabledModules = (detailState.data.detail?.modules ?? []).filter((module) => module.enabled).map((module) => module.key);
  const fleet = has("platform:tenants:read") && tenantId && detailState.data.detail && !detailState.organization?.system
    ? <FleetAccessPanel key={tenantId} tenantId={tenantId} canManage={has("platform:modules:manage")} enabledModules={enabledModules} />
    : null;
  if (detailState.loading && !detailState.data.detail) return <PlatformTenantDetailContent data={detailState.data} loading />;
  const retry = () => void detailState.refresh(false);
  if (!detailState.organization) return <PlatformTenantDetailContent data={detailState.data} loading={false} onRetry={retry} />;
  const actionPermissions = ["platform:tenants:update", "platform:tenants:suspend", "platform:users:create_admin", "platform:billing:manage", "platform:billing:read"].filter(has);
  const organization = detailState.organization;
  const detail = detailState.data.detail;
  if (!detail) return <PlatformTenantDetailContent data={detailState.data} loading={false} onRetry={retry} />;
  const close = () => setAction(null);
  const done = async () => { close(); await detailState.refresh(false); };
  const openAction = (next: OrganizationPanelAction) => {
    if (next !== "status") { setAction(next); return; }
    void detailState.refresh(false).then((fresh) => {
      if (fresh.data.source === "api" && fresh.data.detail && !fresh.data.forbidden && !fresh.data.notFound) setAction("status");
    });
  };
  return <div className="platform-organizations page-stack">
    <PlatformTenantDetailView key={detail.id} detail={detail} organization={organization} usage={usage} fleet={fleet} permissions={actionPermissions} stale={detailState.stale} onAction={openAction} onRetry={() => void detailState.refresh(true)} />
    {action === "edit" ? <OrganizationEditNameDialog organization={organization} onClose={close} onConfirm={async (name) => { await updatePlatformTenant(organization.id, { name }); await done(); }} /> : null}
    {action === "status" ? <OrganizationStatusDialog organization={organization} detail={detailState.data} onClose={close} onRefresh={async () => { await detailState.refresh(false); }} onConfirm={async (input) => { await updatePlatformTenantStatus(organization.id, input); await done(); }} /> : null}
    {action === "admin" ? <OrganizationAdminDialog organization={organization} onClose={close} onConfirm={async (input) => createTenantAdminUser(organization.id, input)} onDone={() => void done()} /> : null}
    {action === "setup-plan" ? <OrganizationSetupDialog organization={organization} item="plan" permissions={actionPermissions} onClose={close} onChanged={() => detailState.refresh(false).then(() => undefined)} /> : null}
    {action === "setup-profile" ? <OrganizationSetupDialog organization={organization} item="profile" permissions={actionPermissions} onClose={close} onChanged={() => detailState.refresh(false).then(() => undefined)} /> : null}
  </div>;
}

export default PlatformTenantDetailPage;
