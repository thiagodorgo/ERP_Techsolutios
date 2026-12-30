import { Activity, Building2, Info, Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { PageHeader, KpiStatCard, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Skeleton } from "../../../components/ui";
import { usePlatformOverview } from "../usePlatformOverview";
import {
  customerOverviewMetrics,
  isPlatformSystemOrg,
  type PlatformOverviewData,
  type PlatformOverviewOrg,
} from "../platform-overview.types";

// PR-SCALE-5a — "Visão Geral da Plataforma" (sc platformDashboard). Consome GET /api/v1/platform/overview
// via usePlatformOverview. D-007: NENHUM número fabricado — KPIs e tabela vêm SÓ do endpoint real. O
// backend não expõe receita/uptime/atividade, então esses blocos são OMITIDOS honestamente: no lugar do
// par de cards de MRR/uptime entra um SELO §7 ("Receita e disponibilidade — após a ativação cloud"), e o
// gráfico de receita + o feed de atividade fabricados foram REMOVIDOS. §2.8: o id da organização só
// alimenta o link de rota, nunca é exibido. §3: "Organização", nunca "Tenant". Estados §7 tratados antes
// da composição rica.

const SUBTITLE = "Governança e saúde das organizações da plataforma";

const NUMBER_FORMAT = new Intl.NumberFormat("pt-BR");
const DATE_FORMAT = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });

function formatCount(value: number): string {
  return NUMBER_FORMAT.format(value);
}

function formatCreatedAt(iso: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : DATE_FORMAT.format(date);
}

// Rótulo/cor PT-BR do status REAL da organização (active/suspended/pending do backend). Sem termo técnico
// na UI (§3); status desconhecido → rótulo neutro (nunca exibe a string crua inglesa). Cor só por token.
const tint = (token: string) => `color-mix(in srgb, var(${token}) 12%, var(--surface-panel))`;

function statusView(status: string): { label: string; token: string } {
  switch (status) {
    case "active":
      return { label: "Ativa", token: "--color-status-success" };
    case "suspended":
      return { label: "Suspensa", token: "--color-status-danger" };
    case "pending":
      return { label: "Pendente", token: "--color-status-warning" };
    default:
      return { label: "Indefinida", token: "--color-status-draft" };
  }
}

// Cabeçalho comum a todos os estados, na composição da referência: título + subtítulo + ações à direita.
// "Atualizar" relê o mesmo endpoint; "Ver organizações" navega ao console real (/platform/tenants).
function PlatformHeader({ onRefresh }: { readonly onRefresh?: () => void }) {
  const navigate = useNavigate();
  return (
    <PageHeader
      kicker="Plataforma"
      title="Visão Geral da Plataforma"
      subtitle={SUBTITLE}
      actions={<>
        {onRefresh ? (
          <button type="button" className="pat-btn" onClick={onRefresh}>
            <Activity size={14} aria-hidden="true" />
            Atualizar
          </button>
        ) : null}
        <button type="button" className="pat-btn pat-btn--primary" onClick={() => navigate("/platform/tenants")}>
          <Building2 size={14} aria-hidden="true" />
          Ver organizações
        </button>
      </>}
    />
  );
}

const ORG_COLUMNS = "minmax(0,2.4fr) minmax(0,1.1fr) minmax(0,.8fr) minmax(0,.8fr) minmax(0,1fr)";

// Composição rica com DADO REAL (KPIs + selo honesto de omissão + tabela de organizações). Exportada para
// teste direto (render síncrono com dado real, sem depender do fetch assíncrono do hook).
export function PlatformOverviewView({ data, onRefresh }: { data: PlatformOverviewData; onRefresh?: () => void }) {
  const navigate = useNavigate();
  const { activeOrgs, totalOrgs, totalUsers, systemOrg } = customerOverviewMetrics(data);
  const [activeOnly, setActiveOnly] = useState(false);
  const orgs = activeOnly ? data.orgs.filter((org) => org.status === "active" && !isPlatformSystemOrg(org)) : data.orgs;
  const open = (id: string) => navigate(`/platform/tenants/${id}`);

  return (
    <div style={{ color: "var(--text-strong)" }}>
      <PlatformHeader onRefresh={onRefresh} />

      {data.stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={() => onRefresh?.()} /> : null}

      {/* KPIs REAIS + SELO HONESTO (receita/uptime omitidos por não terem fonte — D-007) */}
      <div className="pat-kpi-row pat-kpi-row--4 pat-kpi-row--patios">
        <KpiStatCard
          icon={Building2}
          iconBg={tint("--color-status-info")}
          iconColor="var(--color-status-info)"
          tag={{ label: "Ativas", bg: tint("--color-status-success"), fg: "var(--color-status-success)" }}
          value={formatCount(activeOrgs)}
          label="Organizações ativas"
          pressed={activeOnly}
          onClick={() => setActiveOnly((selected) => !selected)}
          hint={`de ${formatCount(totalOrgs)} organizações${systemOrg ? ", sem a organização de sistema" : ""}`}
        />
        <KpiStatCard
          icon={Users}
          iconBg={tint("--color-status-success")}
          iconColor="var(--color-status-success)"
          tag={{ label: "Total", bg: tint("--color-status-success"), fg: "var(--color-status-success)" }}
          value={formatCount(totalUsers)}
          label="Usuários totais"
          onClick={() => navigate("/platform/tenants?ordem=usuarios")}
          hint={systemOrg ? "sem usuários da organização de sistema" : "somando todas as organizações"}
        />
        {/* Selo §7: receita e disponibilidade não têm fonte real ainda — dito com honestidade, sem número
            fabricado no lugar. Ocupa as duas colunas do antigo par MRR/uptime. */}
        <div className="pat-card" style={{ gridColumn: "span 2", display: "flex", alignItems: "center", gap: 13, borderStyle: "dashed" }}>
          <Info size={18} aria-hidden="true" style={{ color: "var(--color-status-info)", flexShrink: 0 }} />
          <div>
            <h2 className="pat-card__title">Receita e disponibilidade</h2>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 3, lineHeight: 1.45 }}>
              Métricas de receita recorrente e disponibilidade ficam disponíveis após a ativação da infraestrutura cloud — nenhuma estimativa é exibida enquanto não houver medição real.
            </div>
          </div>
        </div>
      </div>

      {/* ORGANIZAÇÕES (dado REAL do endpoint) */}
      <section className="pat-table" aria-label="Organizações">
        <div className="pat-table__topbar">
          <div>
            <div className="pat-table__title">Organizações</div>
            {activeOnly ? <button type="button" className="pat-link" onClick={() => setActiveOnly(false)}>Limpar filtro de ativas</button> : data.totalOrgs > orgs.length ? <div className="pat-table__subtitle">{`Mostrando as primeiras ${formatCount(orgs.length)} de ${formatCount(data.totalOrgs)}`}</div> : null}
          </div>
          <button type="button" className="pat-link" onClick={() => navigate("/platform/tenants")}>
            Ver todas
          </button>
        </div>
        <div className="pat-table__head" style={{ gridTemplateColumns: ORG_COLUMNS }}>
          <span>NOME</span>
          <span>STATUS</span>
          <span style={{ textAlign: "right" }}>USUÁRIOS</span>
          <span style={{ textAlign: "right" }}>MÓDULOS</span>
          <span style={{ textAlign: "right" }}>CRIADA EM</span>
        </div>
        {activeOnly && !orgs.length ? <StatePanel tone="empty" title="Nenhuma organização ativa nesta lista" detail="Limpe o filtro para consultar as demais organizações." /> : null}
        {orgs.map((org: PlatformOverviewOrg) => {
          const status = statusView(org.status);
          const isSystemOrg = isPlatformSystemOrg(org);
          return (
            <div
              key={org.id}
              className="pat-table__row"
              onClick={isSystemOrg ? undefined : () => open(org.id)}
              role={isSystemOrg ? undefined : "button"}
              tabIndex={isSystemOrg ? undefined : 0}
              onKeyDown={(event) => {
                if (!isSystemOrg && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  open(org.id);
                }
              }}
              style={{ gridTemplateColumns: ORG_COLUMNS, padding: "4px 18px", minHeight: 44, boxSizing: "border-box", cursor: isSystemOrg ? "default" : "pointer" }}
            >
              <span title={org.name} style={{ fontSize: 13.5, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {org.name}
                {isSystemOrg ? <span style={{ marginLeft: 8, fontSize: 10.5, color: "var(--color-status-info)" }}>Organização de sistema</span> : null}
              </span>
              <span>
                <StatusPill sm label={status.label} bg={tint(status.token)} fg={`var(${status.token})`} dot={`var(${status.token})`} />
              </span>
              <span style={{ fontSize: 13, color: "var(--text-secondary)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{formatCount(org.userCount)}</span>
              <span style={{ fontSize: 13, color: "var(--text-secondary)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{formatCount(org.moduleCount)}</span>
              <span style={{ fontSize: 12.5, color: "var(--text-secondary)", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{formatCreatedAt(org.createdAt)}</span>
            </div>
          );
        })}
      </section>
    </div>
  );
}

export function PlatformOverviewPage() {
  const { data, loading, refresh } = usePlatformOverview();
  const { orgs, forbidden, source } = data;
  const reload = () => void refresh();
  const frame = (body: ReactNode) => (
    <div style={{ color: "var(--text-strong)" }}>
      <PlatformHeader />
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
    return frame(<StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar a visão geral da plataforma. Fale com um administrador se precisar deste acesso." />);
  }

  // §7 — falha de carregamento (5xx/rede): aviso honesto, sem dado fabricado. O auto-refresh tenta de novo.
  if (source === "fallback") {
    return frame(
      <StatePanel
        tone="error"
        title="Não foi possível carregar a visão geral"
        detail="Houve uma falha ao buscar os dados da plataforma. A tela volta a tentar automaticamente em alguns instantes — nenhum número é exibido enquanto isso."
        actions={<StatePanelAction label="Tentar de novo" onClick={reload} />}
      />,
    );
  }

  // §7 — vazio: nenhuma organização (inclui o modo demonstração/mock, sem dado real de plataforma).
  if (orgs.length === 0) {
    return frame(<StatePanel tone="empty" title="Nenhuma organização" detail="Ainda não há organizações cadastradas na plataforma. Assim que uma for criada, ela aparecerá aqui com seus indicadores reais." />);
  }

  // Populado: dado REAL → composição rica (KPIs reais + selo honesto + tabela de organizações).
  return <PlatformOverviewView data={data} onRefresh={() => void refresh(true)} />;
}

export default PlatformOverviewPage;
