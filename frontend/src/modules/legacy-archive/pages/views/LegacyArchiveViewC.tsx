import { AlertTriangle, Archive, ArrowRight, Scale, Send, type LucideIcon } from "lucide-react";

import { AnalyticCard } from "../../../work-orders/pages/views/work-orders.shared";
import {
  ArchiveBody,
  DESK_COLUMNS,
  DESTINATION_COLUMN,
  destinationGroups,
  MigrationSafetyNote,
  PeopleListCard,
  toggleFilter,
  visibleUserColumns,
} from "./legacy-archive.shared";
import { profileDisplayName, profileKey, type DestinationGroupKey, type LegacyArchiveViewModel } from "./legacy-archive.view-model";

// B-LEG-M11-08b — APARÊNCIA C "Conferência da migração" (referência aprovada
// `screen-refs/acervo-legado-3opcoes.reference.html`, `opC`): os 4 blocos de destino no ERP (só quando o servidor manda
// `people.destination`, Q-08B-1 = A; nunca desenhados a partir das permissões), a lista agrupada por destino com a coluna
// "Destino no ERP" e o passo seguinte no detalhe, e a lateral com "Segurança da migração" (aviso, sem número nem botão) e
// "Perfis antigos" (contagens do resumo, clique filtra). VIEW PURA.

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

function ProfilesCard({ model }: { readonly model: LegacyArchiveViewModel }) {
  const { people, filter } = model;
  const top = people.byProfile.slice(0, 8);
  const pressed = filter.profile ? profileKey(filter.profile.company, filter.profile.level) : null;
  return (
    <AnalyticCard title="Perfis antigos" hint="clique para filtrar">
      {top.map((group) => {
        const key = profileKey(group.company, group.level);
        const name = profileDisplayName(group);
        const profile = group.company !== null && group.level !== null ? { company: group.company, level: group.level, name } : null;
        return (
          <button
            key={key}
            type="button"
            className="acervo-perfil-btn"
            aria-pressed={pressed === key}
            aria-label={`${name}: ${group.users} usuários — filtrar a lista`}
            disabled={!profile}
            onClick={() => (profile ? toggleFilter(model, { profile }) : undefined)}
          >
            <span className="pat-mono">{group.level ?? "—"}</span>
            <span className="acervo-perfil-btn__nome">{name}</span>
            <b>{group.users}</b>
          </button>
        );
      })}
      {people.totalProfiles !== null ? (
        <button type="button" className="pat-link acervo-ver-perfis" onClick={() => model.onTab("perfil")}>
          {`Ver os ${people.totalProfiles} perfis`}
          <ArrowRight size={13} aria-hidden="true" />
        </button>
      ) : null}
    </AnalyticCard>
  );
}

export function LegacyArchiveViewC(model: LegacyArchiveViewModel) {
  const withDestination = model.people.destinationBlocks !== null;
  const columns = withDestination ? [...DESK_COLUMNS, DESTINATION_COLUMN] : visibleUserColumns(model, DESK_COLUMNS);
  return (
    <div data-aparencia="C" className="aparos acervo acervo--c">
      <ArchiveBody model={model} withAnalytics={false}>
        {() => (
          <>
            <DestinationBlocks model={model} />
            <div className="acervo-mesa">
              <PeopleListCard model={model} userColumns={columns} groups={withDestination ? destinationGroups(model.people.records) : undefined} />
              <aside className="acervo-lado" aria-label="Conferência da migração">
                <MigrationSafetyNote />
                <ProfilesCard model={model} />
              </aside>
            </div>
          </>
        )}
      </ArchiveBody>
    </div>
  );
}
