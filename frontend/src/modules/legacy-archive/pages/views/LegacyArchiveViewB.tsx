import { TrendingDown, TrendingUp } from "lucide-react";

import { CategoryDonut, ColumnBars } from "../../../../components/charts";
import { AnalyticCard } from "../../../work-orders/pages/views/work-orders.shared";
import { legacyMonthShort, legacyUserSituationLabel } from "../../legacy-archive.labels";
import type { LegacyUserSituation } from "../../legacy-archive.types";
import { ArchiveBody, PeopleKpis, PeopleListCard, toggleFilter, visibleUserColumns } from "./legacy-archive.shared";
import type { LegacyArchiveViewModel } from "./legacy-archive.view-model";

// B-LEG-M11-08b — APARÊNCIA B "Lista com painel analítico" (referência aprovada
// `screen-refs/acervo-legado-3opcoes.reference.html`, `opB`): a A com as etiquetas de tendência nos indicadores e a faixa
// de três cartões — usuários por perfil antigo (5 maiores + "Outros N perfis"), acesso ao sistema velho por mês (só para
// quem lê os acessos antigos, Q-08B-2 = A) e situação no sistema velho. Todo gráfico é botão que filtra a lista; todo
// número vem do resumo do servidor (D-007). VIEW PURA.

const SITUATIONS: readonly LegacyUserSituation[] = ["ativo", "inativo", "apagado", "oculto"];
const SITUATION_COLOR: Readonly<Record<LegacyUserSituation, string>> = {
  ativo: "var(--color-status-success)",
  inativo: "var(--color-chart-neutral)",
  apagado: "var(--color-status-danger)",
  oculto: "var(--color-status-warning)",
};
const PROFILE_COLOR = "var(--color-status-pending)";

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
  return (
    <div data-aparencia="B" className="aparos acervo acervo--b">
      <ArchiveBody model={model} withAnalytics>
        {() => (
          <>
            <PeopleKpis model={model} withTags />
            <AnalyticStrip model={model} />
            <PeopleListCard model={model} userColumns={visibleUserColumns(model)} />
          </>
        )}
      </ArchiveBody>
    </div>
  );
}
