import { CheckCircle2, Server, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Card, Skeleton } from "../../../components/ui";
import type { HealthCheck, PlatformHealthData } from "../platform-health.types";
import { usePlatformHealth } from "../usePlatformHealth";

type ServiceRow = {
  readonly key: string;
  readonly name: string;
  readonly operational: boolean;
  readonly latencyMs: number | null;
  readonly detailLabel: string;
  readonly detail: string;
};

type Filter = { readonly kind: "up" } | { readonly kind: "down" } | { readonly kind: "service"; readonly key: string } | null;

const tint = (token: string) => `color-mix(in srgb, var(${token}) 12%, var(--surface-panel))`;
const INFO = "var(--color-status-info)";

function latency(check: HealthCheck): string {
  return check.latencyMs === undefined ? "latência não informada" : `${check.latencyMs} ms`;
}

function serviceRows(data: PlatformHealthData): readonly ServiceRow[] {
  const { postgres, redis, worker } = data.checks;
  const dependency = (key: string, name: string, check: HealthCheck): ServiceRow => ({
    key,
    name,
    operational: check.status === "up",
    latencyMs: check.latencyMs ?? null,
    detailLabel: "Tempo de resposta",
    detail: latency(check),
  });
  return [
    dependency("postgres", "Banco de dados", postgres),
    dependency("redis", "Memória rápida", redis),
    {
      key: "worker",
      name: "Tarefas em segundo plano",
      operational: worker.status === "healthy" || worker.status === "up",
      latencyMs: null,
      detailLabel: "Último sinal",
      detail: worker.ageSeconds === null ? "sinal não informado" : `último sinal há ${worker.ageSeconds} s`,
    },
  ];
}

function statusToken(row: ServiceRow): string {
  return row.operational ? "--color-status-success" : "--color-status-danger";
}

function Header() {
  return <PageHeader kicker="Plataforma" title="Saúde do Sistema" subtitle="Disponibilidade dos serviços e tempo de resposta" />;
}

function ObservabilityNote({ detail }: { readonly detail: string }) {
  return (
    <div className="pat-card" style={{ borderStyle: "dashed" }}>
      <h2 className="pat-card__title">Monitoramento em preparação</h2>
      <p style={{ margin: "var(--space-4) 0 0", fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>{detail}</p>
    </div>
  );
}

export function PlatformHealthView({ data, onRetry }: { readonly data: PlatformHealthData; readonly onRetry?: () => void }) {
  // Colunas dentro do componente: definição de tela, não dado (o censo de fabricação olha listas soltas no módulo).
  const columns: readonly DenseColumn<ServiceRow>[] = [
    { key: "name", header: "Serviço", width: "34%", render: (row) => <strong>{row.name}</strong> },
    {
      key: "status",
      header: "Situação",
      width: "26%",
      render: (row) => (
        <StatusPill
          sm
          label={row.operational ? "Operacional" : "Indisponível"}
          bg={tint(statusToken(row))}
          fg={`var(${statusToken(row)})`}
          dot={`var(${statusToken(row)})`}
        />
      ),
    },
    { key: "detail", header: "Resposta ou sinal", render: (row) => row.detail },
  ];

  const [filter, setFilter] = useState<Filter>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const rows = serviceRows(data);
  const up = rows.filter((row) => row.operational).length;
  const visible = rows.filter((row) => {
    if (!filter) return true;
    if (filter.kind === "service") return row.key === filter.key;
    return row.operational === (filter.kind === "up");
  });
  const filterLabel = !filter
    ? null
    : filter.kind === "service"
      ? `Serviço ${rows.find((row) => row.key === filter.key)?.name ?? ""}`
      : filter.kind === "up"
        ? "Serviços operacionais"
        : "Serviços indisponíveis";

  function apply(next: Filter) {
    setOpenKey(null);
    setFilter(next);
  }
  const toggle = (kind: "up" | "down") => apply(filter?.kind === kind ? null : { kind });
  const ready = data.status === "ready";
  const timed = rows.filter((row) => row.key !== "worker");

  return (
    <section className="page-stack">
      <Header />
      {data.stale ? <StaleDataBanner lastUpdatedAt={data.timestamp ?? null} onRetry={() => onRetry?.()} /> : null}

      <div className="pat-card">
        <h2 className="pat-card__title" style={{ color: ready ? "var(--color-status-success)" : "var(--color-status-danger)" }}>
          {ready ? "Sistema pronto" : "Sistema não pronto"}
        </h2>
        <p style={{ margin: "var(--space-4) 0 0", fontSize: "var(--text-sm)", color: "var(--text-secondary)" }}>
          versão {data.version ?? "não informada"} · revisão {data.commit ?? "não informada"}
        </p>
      </div>

      <div className="pat-kpi-row pat-kpi-row--3">
        <KpiStatCard
          icon={Server}
          iconBg={tint("--color-status-info")}
          iconColor={INFO}
          value={rows.length}
          label="Serviços monitorados"
          pressed={!filter}
          onClick={() => apply(null)}
        />
        <KpiStatCard
          icon={CheckCircle2}
          iconBg={tint("--color-status-success")}
          iconColor="var(--color-status-success)"
          value={up}
          label="Serviços operacionais"
          pressed={filter?.kind === "up"}
          border={filter?.kind === "up" ? INFO : undefined}
          onClick={() => toggle("up")}
        />
        <KpiStatCard
          icon={TriangleAlert}
          iconBg={tint("--color-status-danger")}
          iconColor="var(--color-status-danger)"
          value={rows.length - up}
          label="Serviços indisponíveis"
          pressed={filter?.kind === "down"}
          border={filter?.kind === "down" ? INFO : undefined}
          onClick={() => toggle("down")}
        />
      </div>

      {timed.some((row) => row.latencyMs !== null) ? (
        <Card title="Tempo de resposta por serviço">
          <ProportionBars
            ariaLabel="Tempo de resposta por serviço"
            pressedKey={filter?.kind === "service" ? filter.key : null}
            onSelect={(key) => apply(filter?.kind === "service" && filter.key === key ? null : { kind: "service", key })}
            items={timed.map((row) => ({ key: row.key, label: row.name, value: row.latencyMs, displayValue: row.detail, color: INFO }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => apply(null)} />

      <Card title="Serviços">
        {visible.length === 0 ? (
          <StatePanel tone="empty" embedded title="Nenhum serviço neste filtro" detail="Limpe o filtro para voltar a ver todos os serviços monitorados." />
        ) : (
          <DenseTable
            rows={visible}
            keyForRow={(row) => row.key}
            columns={columns}
            sort={null}
            onSort={() => undefined}
            onRowClick={(row) => setOpenKey((current) => (current === row.key ? null : row.key))}
            expandedKey={openKey}
            renderDetail={(row) => (
              <div className="pat-ab-detail-grid">
                <DetailProp label="Serviço">{row.name}</DetailProp>
                <DetailProp label="Situação">{row.operational ? "Operacional" : "Indisponível"}</DetailProp>
                <DetailProp label={row.detailLabel}>{row.detail}</DetailProp>
              </div>
            )}
          />
        )}
      </Card>

      <ObservabilityNote detail="O tempo em operação, a velocidade de resposta, os erros, o tamanho da fila, as integrações e o último backup aguardam dados de observabilidade." />
    </section>
  );
}

// Estados §7 da tela, separados do hook para serem renderizáveis no teste (B-SAN3-06b E8).
export function PlatformHealthScreen({
  data,
  loading,
  onRetry,
}: {
  readonly data: PlatformHealthData;
  readonly loading: boolean;
  readonly onRetry?: () => void;
}) {
  if (loading) {
    return (
      <section className="page-stack">
        <Header />
        <div className="pat-card">
          <Skeleton lines={5} />
        </div>
        <ObservabilityNote detail="A plataforma ainda não recebe os dados adicionais de observabilidade." />
      </section>
    );
  }
  if (data.forbidden) {
    return (
      <section className="page-stack">
        <Header />
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar a saúde do sistema." />
      </section>
    );
  }
  if (data.source === "mock") {
    return (
      <section className="page-stack">
        <Header />
        <StatePanel tone="empty" title="Nenhuma leitura de prontidão" detail="Ainda não há leitura dos serviços para mostrar. Nenhum estado é presumido." />
      </section>
    );
  }
  if (data.source !== "api") {
    return (
      <section className="page-stack">
        <Header />
        <StatePanel
          tone="error"
          title="Não foi possível consultar a prontidão"
          detail="A verificação será repetida automaticamente. Nenhum estado de serviço é presumido."
          actions={onRetry ? <StatePanelAction label="Tentar de novo" onClick={onRetry} /> : undefined}
        />
      </section>
    );
  }
  return <PlatformHealthView data={data} onRetry={onRetry} />;
}

export function PlatformHealthPage() {
  const { data, loading, refresh } = usePlatformHealth();
  return <PlatformHealthScreen data={data} loading={loading} onRetry={() => void refresh(data.source !== "fallback")} />;
}

export default PlatformHealthPage;
