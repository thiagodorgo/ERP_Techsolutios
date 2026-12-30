import { useCompactOperationalTable } from "../../../../hooks/useCompactOperationalTable";
import { AlertTriangle, Archive, ArrowRight, Scale, Send, TrendingDown, TrendingUp, type LucideIcon } from "lucide-react";

import { CategoryDonut, ColumnBars } from "../../../../components/charts";
import { AnalyticCard } from "../../../../components/patterns";
import { legacyMonthShort, legacyUserSituationLabel } from "../../legacy-archive.labels";
import type { LegacyUserSituation } from "../../legacy-archive.types";
import {
  ArchiveBody,
  DESTINATION_COLUMN,
  destinationGroups,
  MigrationSafetyNote,
  PeopleKpis,
  PeopleListCard,
  toggleFilter,
  visibleUserColumns,
} from "./legacy-archive.shared";
import type { DestinationGroupKey, LegacyArchiveViewModel } from "./legacy-archive.view-model";

// B-LEG-M11-08b — "Acervo do sistema velho", aparência única (B, "Lista com painel analítico", referência aprovada
// `screen-refs/acervo-legado-3opcoes.reference.html`): nota de segurança da migração no topo, indicadores, blocos de
// destino no ERP (só quando o servidor manda `people.destination`, nunca desenhados a partir das permissões), três
// cartões — usuários por perfil antigo (8 maiores + "Outros N perfis" + ver todos), acesso ao sistema velho por mês (só
// para quem lê os acessos antigos) e situação — e a lista com a coluna e os grupos de destino. Todo gráfico é botão que
// filtra; todo número vem do resumo do servidor (D-007). VIEW PURA. (B-CONFIGURACOES-USUARIO D1: blocos, destino, nota
// e 8 perfis vieram da aparência C.)

const SITUATIONS: readonly LegacyUserSituation[] = ["ativo", "inativo", "apagado", "oculto"];
const SITUATION_COLOR: Readonly<Record<LegacyUserSituation, string>> = {
  ativo: "var(--color-status-success)",
  inativo: "var(--color-chart-neutral)",
  apagado: "var(--color-status-danger)",
  oculto: "var(--color-status-warning)",
};
const PROFILE_COLOR = "var(--color-status-pending)";

const BLOCK_LOOK: Readonly<Record<DestinationGroupKey, { readonly icon: LucideIcon; readonly color: string; readonly bg: string }>> = {
  convite: { icon: Send, color: "var(--color-status-info)", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))" },
  revisao: { icon: AlertTriangle, color: "var(--color-status-warning)", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))" },
  autoridade: { icon: Scale, color: "var(--color-status-pending)", bg: "color-mix(in srgb, var(--color-status-pending) 12%, var(--surface-panel))" },
  acervo: { icon: Archive, color: "var(--color-status-draft)", bg: "color-mix(in srgb, var(--color-status-draft) 12%, var(--surface-panel))" },
};

function DestinationBlocks({ model }: { readonly model: LegacyArchiveViewModel }) {
  const blocks = model.people.destinationBlocks;
  if (!blocks) return null;
  return (
    <div className="aparos-blocos-c acervo-blocos" aria-live="polite">
      {blocks.map((block) => {
        const look = BLOCK_LOOK[block.key];
        const Icon = look.icon;
        return (
          <button
            key={block.key}
            type="button"
            className="aparos-bloco-c acervo-bloco"
            aria-pressed={block.pressed}
            aria-label={`${block.label}: ${block.value} — filtrar a lista`}
            onClick={() => toggleFilter(model, { destination: block.key })}
          >
            <span className="pat-kpi__tile" style={{ background: look.bg, color: look.color }} aria-hidden="true">
              <Icon size={16} />
            </span>
            <span className="acervo-bloco__t">
              <b style={{ color: look.color }}>{block.value}</b>
              <span>{block.label}</span>
              <small>{block.hint}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function AnalyticStrip({ model }: { readonly model: LegacyArchiveViewModel }) {
  const { people, filter } = model;
  const peak = Math.max(1, ...people.profileBars.map((bar) => bar.users), people.otherProfiles?.users ?? 0);
  const width = (n: number) => `${((n / peak) * 100).toFixed(1)}%`;
  const pressedProfile = filter.profile ? JSON.stringify([filter.profile.company, filter.profile.level]) : null;
  const months = people.accessByMonth;
  const first = months && months.length ? months[0] : null;
  const last = months && months.length ? months[months.length - 1] : null;
  const trend =
    first && last && first !== last
      ? `${last.users < first.users ? "Caiu" : last.users > first.users ? "Subiu" : "Ficou"} de ${first.users} em ${legacyMonthShort(first.month)} para ${last.users} em ${legacyMonthShort(last.month)}`
      : null;

  return (
    <div className="aparos-analitico">
      <AnalyticCard title="Usuários por perfil antigo" hint={people.totalUsers === null ? undefined : `${people.totalUsers} no total`}>
        {people.profileBars.map((bar) => (
          <button
            key={bar.key}
            type="button"
            className="aparos-barra"
            aria-pressed={pressedProfile === bar.key}
            aria-label={`${bar.label}: ${bar.users} usuários — filtrar a lista`}
            disabled={!bar.profile}
            onClick={() => (bar.profile ? toggleFilter(model, { profile: bar.profile }) : undefined)}
          >
            <span className="aparos-barra__rot" title={bar.label}>
              <i style={{ background: PROFILE_COLOR }} aria-hidden="true" />
              {bar.label}
            </span>
            <span className="aparos-barra__trilho" aria-hidden="true">
              <b style={{ width: width(bar.users), background: PROFILE_COLOR }} />
            </span>
            <span className="aparos-barra__n">{bar.users}</span>
          </button>
        ))}
        {people.otherProfiles ? (
          <div className="aparos-barra acervo-barra-fixa">
            <span className="aparos-barra__rot">
              <i style={{ background: "var(--color-chart-neutral)" }} aria-hidden="true" />
              {`Outros ${people.otherProfiles.profiles} perfis`}
            </span>
            <span className="aparos-barra__trilho" aria-hidden="true">
              <b style={{ width: width(people.otherProfiles.users), background: "var(--color-chart-neutral)" }} />
            </span>
            <span className="aparos-barra__n">{people.otherProfiles.users}</span>
          </div>
        ) : null}
        {people.totalProfiles !== null ? (
          <button type="button" className="pat-link acervo-ver-perfis" onClick={() => model.onTab("perfil")}>
            {`Ver os ${people.totalProfiles} perfis`}
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        ) : null}
      </AnalyticCard>

      {months ? (
        <AnalyticCard title="Acesso ao sistema velho" hint="usuários por mês">
          <ColumnBars
            ariaLabel="Usuários com acesso ao sistema velho por mês"
            height={128}
            barHeight={82}
            pressedKey={filter.month ?? null}
            onSelect={(month) => toggleFilter(model, { month })}
            items={months.map((item) => ({
              key: item.month,
              label: legacyMonthShort(item.month).split("/")[0],
              value: item.users,
              ariaLabel: `${legacyMonthShort(item.month)}: ${item.users} usuários com acesso — filtrar a lista`,
              bars: [{ tone: "age-recent" as const, value: item.users }],
            }))}
          />
          {trend ? (
            <div className="aparos-nota acervo-tendencia">
              {last && first && last.users < first.users ? <TrendingDown size={13} aria-hidden="true" /> : <TrendingUp size={13} aria-hidden="true" />}
              {trend}
            </div>
          ) : null}
        </AnalyticCard>
      ) : null}

      <AnalyticCard title="Situação no sistema velho" hint="na importação">
        <CategoryDonut
          ariaLabel="Usuários antigos por situação no sistema velho"
          centerValue={people.totalUsers}
          centerLabel="usuários"
          pressedKey={filter.situation ?? null}
          onSelect={(key) => toggleFilter(model, { situation: key as LegacyUserSituation })}
          segments={SITUATIONS.map((situation) => ({
            key: situation,
            label: legacyUserSituationLabel(situation),
            count: people.situationCounts ? people.situationCounts[situation] : null,
            color: SITUATION_COLOR[situation],
          }))}
          segmentAriaLabel={(segment) => `${segment.label}: ${segment.count ?? "—"} usuários — filtrar a lista`}
        />
      </AnalyticCard>
    </div>
  );
}

export function LegacyArchiveViewB(model: LegacyArchiveViewModel) {
  const withDestination = model.people.destinationBlocks !== null;
  const compact = useCompactOperationalTable();
  const selected = visibleUserColumns(model).filter((column) => !compact || ["nome", "email", "perfil"].includes(column.key));
  const full = withDestination && !compact ? [...selected, DESTINATION_COLUMN] : selected;
  const widths: Record<string, string | undefined> = compact ? { email: "36%", perfil: "30%" } : { email: "18%", perfil: "15%", lotacao: "10%", situacao: "10%", registro: "10%", destino: "12%" };
  const columns = full.map((column) => ({ ...column, width: widths[column.key] }));
  return (
    <div data-aparencia="B" className="aparos acervo acervo--b">
      <ArchiveBody model={model} withAnalytics>
        {() => (
          <>
            <MigrationSafetyNote />
            <PeopleKpis model={model} withTags />
            <DestinationBlocks model={model} />
            <AnalyticStrip model={model} />
            <PeopleListCard
              model={model}
              userColumns={columns}
              groups={withDestination ? destinationGroups(model.people.records) : undefined}
            />
          </>
        )}
      </ArchiveBody>
    </div>
  );
}
