import { Coffee, Download, PowerOff, Truck, UserCheck } from "lucide-react";
import { useCallback, useRef, useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../components/command-palette/sources";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";
import { summarizeFieldOperatorStatuses } from "../field-operators.adapter";
import { useFieldOperators } from "../useFieldOperators";
import type { FieldOperatorRow, FieldOperatorStatusTone } from "../field-operators.types";

// PR-SCALE-4 — "Operadores de Campo" (sc fieldOperators). Consome useFieldOperators, que REUSA a camada
// de dados do Mapa (getLatestFieldLocations). D-007: NENHUM operador/número fabricado — cartões e linhas
// vêm só da lista REAL; sem operador → estado honesto. LGPD §12: a tela NUNCA renderiza/exporta
// latitude/longitude — só nome, equipe, OS, frescor ("há X min") e status.
// Não há botão "Convidar operador": não existe endpoint real de convite.

const SUBTITLE = "disponibilidade, atendimento e última atualização de posição da equipe de campo";

// Situação → token (mesma semântica de cor do Mapa via getFieldLocationStatusTone).
const TONES: Record<FieldOperatorStatusTone, { readonly bg: string; readonly fg: string }> = {
  success: { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  info: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" },
  warning: { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" },
  danger: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-danger)" },
  pending: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-audit)" },
  default: { bg: "var(--ps-superficie-2)", fg: "var(--ps-texto-mudo)" },
};

// Um cartão por categoria REAL do enum (a mesma conta de summarizeFieldOperatorStatuses); clicado, filtra a lista.
const CARDS = [
  { key: "available", label: "Disponíveis", icon: UserCheck, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" },
  { key: "engaged", label: "Em atendimento", icon: Truck, color: "var(--color-status-info)", bg: "var(--surface-panel-muted)" },
  { key: "paused", label: "Em pausa", icon: Coffee, color: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" },
  { key: "offDuty", label: "Fora de operação", icon: PowerOff, color: "var(--ps-texto-mudo)", bg: "var(--ps-superficie-2)" },
] as const;

type CardKey = (typeof CARDS)[number]["key"];
const countOf = (rows: readonly FieldOperatorRow[], key: CardKey) => summarizeFieldOperatorStatuses(rows)[key];

function csvCell(value: string): string {
  return /[";\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

// Exporta SOMENTE os operadores reais carregados (nunca dado fabricado). LGPD §12: o CSV NÃO tem coluna
// de coordenada — só nome, equipe, OS atual, frescor e status. §2.8: sem tenant_id/token.
function exportFieldOperatorsCsv(operators: readonly FieldOperatorRow[]): void {
  const header = ["Operador", "Equipe", "OS atual", "Última posição", "Status"];
  const lines = [header, ...operators.map((operator) => [operator.name, operator.team, operator.currentOs, operator.lastSeen, operator.statusLabel])];
  const csv = lines.map((cells) => cells.map(csvCell).join(";")).join("\r\n");
  const blob = new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "operadores-de-campo.csv";
  anchor.click();
  URL.revokeObjectURL(url);
}

export function FieldOperatorsPage() {
  const { permissions } = usePermissions();
  const { data, loading, refresh } = useFieldOperators();
  const { source, fallbackReason } = data;
  const [filter, setFilter] = useState<CardKey | null>(null);
  const [query, setQuery] = useState("");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const tight = useNarrowScreen("(max-width: 800px)");

  // §7 — a releitura em segundo plano falhou depois de uma leitura boa: a lista continua, com o aviso de atraso.
  // A leitura é a das posições (`field_location:read`): sem ela, o que falha é o acesso, e nada antigo é reaproveitado.
  const denied = !permissions.includes("field_dispatch:read") || !permissions.includes("field_location:read");
  const lastGood = useRef<{ readonly operators: readonly FieldOperatorRow[]; readonly at: string } | null>(null);
  if (source === "api" && lastGood.current?.operators !== data.operators) lastGood.current = { operators: data.operators, at: new Date().toISOString() };
  const kept = source === "fallback" && !denied ? lastGood.current : null;
  const stale = !loading && kept !== null && kept.operators.length > 0;
  const operators = stale ? kept.operators : data.operators;
  const failed = !loading && source === "fallback" && !stale && !denied;
  const ready = !loading && !failed && !denied;

  const findInSidebar = useCallback((search: string) => {
    const sought = search.trim().toLocaleLowerCase("pt-BR");
    return operators.filter((operator) => [operator.name, operator.team, operator.currentOs].join(" ").toLocaleLowerCase("pt-BR").includes(sought)).map((operator) => ({
      id: operator.id,
      label: [operator.name, operator.team, operator.currentOs === "—" ? null : operator.currentOs].filter(Boolean).join(" · "),
      open: () => { setFilter(null); setQuery(operator.name); setOpenKey(operator.id); },
    }));
  }, [operators]);
  usePaletteSource(permissions.includes("field_dispatch:read") && permissions.includes("field_location:read") && source === "api" && !loading ? findInSidebar : null);

  const term = query.trim().toLocaleLowerCase("pt-BR");
  const rows = operators.filter(
    (operator) =>
      (!filter || countOf([operator], filter) === 1) &&
      (!term || `${operator.name} ${operator.team} ${operator.currentOs}`.toLocaleLowerCase("pt-BR").includes(term)),
  );

  const exportDisabledReason = loading ? "Carregando operadores de campo…" : ready && operators.length > 0 ? undefined : "Nenhum operador carregado para exportar.";

  const columns: DenseColumn<FieldOperatorRow>[] = [
    { key: "name", header: "Operador", width: "28%", render: (operator) => <strong>{operator.name}</strong> },
    { key: "team", header: "Equipe", render: (operator) => operator.team },
    { key: "currentOs", header: "OS atual", render: (operator) => operator.currentOs },
    { key: "lastSeen", header: "Última posição", render: (operator) => operator.lastSeen },
    { key: "status", header: "Situação", render: (operator) => <StatusPill sm label={operator.statusLabel} {...TONES[operator.statusTone]} /> },
  ];

  return (
    <section className="page-stack">
      <PageHeader
        kicker="OPERAÇÃO"
        title="Operadores de Campo"
        subtitle={SUBTITLE}
        actions={
          !denied ? <button type="button" className="pat-btn" disabled={Boolean(exportDisabledReason)} title={exportDisabledReason} onClick={() => exportFieldOperatorsCsv(operators)}>
            <Download size={14} aria-hidden="true" /> Exportar CSV
          </button> : undefined
        }
      />

      {stale ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {!denied ? (
        <div className="pat-kpi-row pat-kpi-row--4 pat-kpi-row--patios">
          {CARDS.map((card) => (
            <KpiStatCard
              key={card.key}
              icon={card.icon}
              iconColor={card.color}
              iconBg={card.bg}
              value={ready ? countOf(operators, card.key).toLocaleString("pt-BR") : "—"}
              label={card.label}
              pressed={filter === card.key}
              onClick={() => {
                setFilter((current) => (current === card.key ? null : card.key));
                setOpenKey(null);
              }}
            />
          ))}
        </div>
      ) : null}

      {ready && operators.length > 0 ? (
        <section className="pat-an-card" aria-label="Operadores por situação">
          <div className="pat-an-card__title"><span>Operadores por situação</span></div>
          <ProportionBars
            ariaLabel="Quantidade de operadores por situação"
            pressedKey={filter}
            onSelect={(key) => {
              const card = CARDS.find((item) => item.key === key);
              if (card) { setFilter((current) => current === card.key ? null : card.key); setOpenKey(null); }
            }}
            items={CARDS.map((card) => ({ key: card.key, label: card.label, value: countOf(operators, card.key), displayValue: countOf(operators, card.key).toLocaleString("pt-BR"), color: card.color }))}
          />
        </section>
      ) : null}

      {loading ? <Skeleton lines={6} /> : null}

      {!loading && denied ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar a localização da equipe de campo. Fale com o administrador da sua organização." />
      ) : null}

      {failed ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar os operadores de campo"
          detail={`${fallbackReason ?? "Houve uma falha ao consultar a localização da equipe de campo."} A tela volta a tentar automaticamente.`}
          actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />}
        />
      ) : null}

      {ready && operators.length === 0 ? (
        <StatePanel
          tone="empty"
          title="Sem operadores em campo"
          detail="Ainda não há operadores com posição registrada nesta organização. Assim que a equipe de campo enviar localização, os operadores aparecerão aqui."
        />
      ) : null}

      {ready && operators.length > 0 ? (
        <>
          <FilterChip label={CARDS.find((card) => card.key === filter)?.label ?? null} onClear={() => setFilter(null)} />
          <FilterChip label={query.trim() ? `Busca: ${query.trim()}` : null} onClear={() => { setQuery(""); setOpenKey(null); }} />
          {rows.length === 0 ? (
            <StatePanel tone="empty" title="Nenhum operador neste recorte" detail="Ajuste a busca ou o filtro para ver os operadores." />
          ) : (
            <DenseTable
              columns={tight ? columns.filter((column) => !["team", "lastSeen"].includes(column.key)) : columns}
              rows={rows}
              keyForRow={(operator) => operator.id}
              sort={null}
              onSort={() => {}}
              expandedKey={openKey}
              onRowClick={(operator) => setOpenKey((current) => (current === operator.id ? null : operator.id))}
              renderDetail={(operator) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Operador">{operator.name}</DetailProp>
                      <DetailProp label="Equipe">{operator.team}</DetailProp>
                      <DetailProp label="Situação">{operator.statusLabel}</DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="OS atual">{operator.currentOs}</DetailProp>
                      <DetailProp label="Última posição">{operator.lastSeen}</DetailProp>
                    </div>
                  </div>
                </div>
              )}
            />
          )}
        </>
      ) : null}
    </section>
  );
}

export default FieldOperatorsPage;
