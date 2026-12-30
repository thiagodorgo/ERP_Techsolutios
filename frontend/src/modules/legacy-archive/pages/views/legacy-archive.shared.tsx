import { Archive, FlaskConical, IdCard, Image, Lock, LogIn, Shield, UserCheck, Users, UserX, Warehouse, X, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { DenseExpandableRow } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, TablePager } from "../../../../components/patterns";
import { DestinationPill, LegacyPeopleDetail, SituationPill, userProfileRef, yardSectorText } from "../../components/LegacyPeopleDetail";
import { isLegacyMarked, legacyRecordClassLabel } from "../../legacy-archive.labels";
import { LEGACY_ARCHIVE_SCREENS, LEGACY_SCREEN_LABELS, type LegacyArchiveRecord, type LegacyArchiveScreen, type LegacyPeopleProfileGroup } from "../../legacy-archive.types";
import { LEGACY_ARCHIVE_PAGE_SIZES } from "../../useLegacyArchive";
import {
  DESTINATION_GROUPS,
  LEGACY_PROFILE_AREA_TOTAL,
  profileAreaMarks,
  profileDisplayName,
  profileKey,
  type LegacyArchiveViewModel,
  type PeopleKpiKey,
  type PeopleListFilter,
} from "./legacy-archive.view-model";

// B-LEG-M11-08b — peças comuns às três aparências do "Acervo do sistema velho" (referência aprovada
// `screen-refs/acervo-legado-3opcoes.reference.html`). Tudo aqui é da biblioteca (`PageHeader`, `KpiStatCard`,
// `StatePanel`, `StaleDataBanner`, `TablePager`, `DenseExpandableRow`) ou das classes `.pat-*`/`.aparos-*` que a tela-modelo
// de Ordens de Serviço já usa; o CSS novo é só o bloco `.acervo-*` de app.css. Os números vêm prontos do modelo (resumo do
// servidor ou `meta.total`), nunca somados aqui (D-007).

export const LEGACY_ARCHIVE_TITLE = "Acervo do sistema velho";

const SCREEN_ICONS: Readonly<Record<LegacyArchiveScreen, LucideIcon>> = { yard: Warehouse, people: Users, access_log: LogIn, media: Image };

function joinPt(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}

/** Cabeçalho padrão (título, subtítulo e ações à direita). Sem acesso, as ações saem. */
export function ArchiveHeader({ model }: { readonly model: LegacyArchiveViewModel }) {
  const forbidden = model.screen === "people" && model.people.state === "forbidden";
  return (
    <PageHeader
      kicker="ADMINISTRAÇÃO"
      title={LEGACY_ARCHIVE_TITLE}
      subtitle="Consulta, só de leitura, dos registros que vieram do sistema antigo. Nada aqui muda o ERP."
      actions={forbidden ? undefined : model.headerActions}
    />
  );
}

/** Aviso permanente de arquivo histórico (não é indicador nem botão). */
export function ReadOnlyNote() {
  return (
    <div className="pat-banner acervo-aviso" role="note">
      <Archive size={15} aria-hidden="true" />
      <span>
        <b>Arquivo histórico, não cadastro vivo.</b> Datas, códigos e nomes vêm do sistema antigo como estavam. Senhas e chaves de acesso não vieram: aparecem como <b>Removida na migração</b>.
      </span>
    </div>
  );
}

/** Os recortes que o perfil vê, com a nota do cadeado (o que não aparece e por quê). */
export function ScreenTabs({ model }: { readonly model: LegacyArchiveViewModel }) {
  if (model.fixed) return null;
  const missing = LEGACY_ARCHIVE_SCREENS.filter((screen) => !model.screens.includes(screen)).map((screen) => LEGACY_SCREEN_LABELS[screen]);
  const note = missing.length
    ? `${joinPt(missing)} ${missing.length === 1 ? "não aparece" : "não aparecem"} para o seu perfil.`
    : "Cada recorte só aparece para quem tem a permissão dele.";
  return (
    <div className="acervo-recortes">
      <div className="pat-os-tabs" role="tablist" aria-label="Recorte do acervo">
        {model.screens.map((screen) => {
          const Icon = SCREEN_ICONS[screen];
          const active = screen === model.screen;
          return (
            <button key={screen} type="button" role="tab" aria-selected={active} className={active ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => model.onScreen(screen)}>
              <Icon size={14} aria-hidden="true" />
              {LEGACY_SCREEN_LABELS[screen]}
            </button>
          );
        })}
      </div>
      <span className="acervo-recortes__nota">
        <Lock size={13} aria-hidden="true" />
        {note}
      </span>
    </div>
  );
}

/** Faixa "dados desatualizados": a falha em segundo plano mantém a lista na tela. */
export function ArchiveStaleBanner({ model }: { readonly model: LegacyArchiveViewModel }) {
  if (model.screen !== "people" || !model.people.stale || model.people.state !== "ready") return null;
  return <StaleDataBanner lastUpdatedAt={model.lastUpdatedAt} onRetry={model.onRetry} />;
}

// =============================== Indicadores ===============================

const KPI_LOOK: Readonly<Record<PeopleKpiKey, { readonly icon: LucideIcon; readonly color: string; readonly bg: string; readonly tagFg: string }>> = {
  usuarios: { icon: Users, color: "var(--color-status-info)", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))", tagFg: "var(--color-status-info)" },
  ativos: { icon: UserCheck, color: "var(--color-status-success)", bg: "color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))", tagFg: "var(--color-status-success)" },
  inativos: { icon: UserX, color: "var(--color-status-draft)", bg: "color-mix(in srgb, var(--color-status-draft) 12%, var(--surface-panel))", tagFg: "var(--color-status-audit)" },
  teste: { icon: FlaskConical, color: "var(--color-status-warning)", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", tagFg: "var(--color-status-warning)" },
  perfis: { icon: IdCard, color: "var(--color-status-pending)", bg: "color-mix(in srgb, var(--color-status-pending) 12%, var(--surface-panel))", tagFg: "var(--color-status-pending)" },
};

function kpiSkeleton(index: number) {
  return (
    <div key={index} className="pat-kpi" aria-hidden="true">
      <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
      <div className="pat-skel" style={{ width: 54, height: 24, marginTop: 12 }} />
      <div className="pat-skel" style={{ width: "70%", height: 12, marginTop: 8 }} />
    </div>
  );
}

/** Os 5 indicadores que filtram (`aria-pressed`). Na A só "Registros de teste" leva etiqueta; na B, todos que têm dado. */
export function PeopleKpis({ model, withTags }: { readonly model: LegacyArchiveViewModel; readonly withTags: boolean }) {
  if (model.people.state === "loading") {
    return <div className="pat-kpi-row pat-kpi-row--5">{[0, 1, 2, 3, 4].map(kpiSkeleton)}</div>;
  }
  return (
    <div className="pat-kpi-row pat-kpi-row--5" aria-live="polite">
      {model.people.kpis.map((kpi) => {
        const look = KPI_LOOK[kpi.key];
        const value = kpi.value ?? "—";
        const tag = kpi.tag && (withTags || kpi.key === "teste") ? { label: kpi.tag, bg: look.bg, fg: look.tagFg } : undefined;
        return (
          <KpiStatCard
            key={kpi.key}
            icon={look.icon}
            iconColor={look.color}
            iconBg={look.bg}
            value={value}
            label={kpi.label}
            hint={kpi.hint}
            tag={tag}
            pressed={kpi.pressed}
            onClick={() => model.onKpi(kpi.key)}
            ariaLabel={`${kpi.label}: ${value} — ${kpi.key === "perfis" ? "abrir a lista de perfis antigos" : "filtrar a lista"}`}
          />
        );
      })}
    </div>
  );
}

/** Troca o filtro da lista; clicar de novo no mesmo alvo volta ao recorte inteiro. */
export function toggleFilter(model: LegacyArchiveViewModel, next: PeopleListFilter) {
  const same = model.people.tab === "usuarios" && JSON.stringify(model.filter) === JSON.stringify(next);
  model.onFilter(same ? {} : next);
}

// =============================== Lista ===============================

export type PeopleColumn = {
  readonly key: string;
  readonly header: string;
  readonly width?: number;
  readonly className?: string;
  readonly render: (record: LegacyArchiveRecord) => ReactNode;
  readonly title?: (record: LegacyArchiveRecord) => string;
};

function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function userName(record: LegacyArchiveRecord): string {
  return text(record.payload.us_nome) || "Sem nome";
}

function userProfileName(record: LegacyArchiveRecord): string {
  return userProfileRef(record)?.name ?? "—";
}

const NAME_COLUMN: PeopleColumn = { key: "nome", header: "Nome", width: 206, render: (r) => <span className="acervo-nome">{userName(r)}</span>, title: userName };
const EMAIL_COLUMN: PeopleColumn = {
  key: "email",
  header: "E-mail",
  render: (r) => (text(r.payload.us_email) ? text(r.payload.us_email) : <span className="acervo-nada">Sem e-mail</span>),
  title: (r) => text(r.payload.us_email) || "Sem e-mail",
};
const PROFILE_COLUMN: PeopleColumn = { key: "perfil", header: "Perfil antigo", width: 164, render: userProfileName, title: userProfileName };
const LOTATION_COLUMN: PeopleColumn = { key: "lotacao", header: "Pátio · setor", width: 166, render: yardSectorText, title: yardSectorText };
const SITUATION_COLUMN: PeopleColumn = { key: "situacao", header: "Situação antiga", width: 132, render: (r) => <SituationPill situation={r.legacyContext?.situation} /> };
const RECORD_COLUMN: PeopleColumn = { key: "registro", header: "Registro", width: 150, render: (r) => legacyRecordClassLabel(r.recordClass) };
export const DESTINATION_COLUMN: PeopleColumn = {
  key: "destino",
  header: "Destino no ERP",
  width: 168,
  render: (r) => <DestinationPill status={r.legacyContext?.migration?.status ?? null} />,
};

/** Colunas da lista de usuários antigos; nome, e-mail e perfil nunca somem. */
export const USER_COLUMNS: readonly PeopleColumn[] = [NAME_COLUMN, EMAIL_COLUMN, PROFILE_COLUMN, LOTATION_COLUMN, SITUATION_COLUMN, RECORD_COLUMN];
export const USER_COLUMN_OPTIONS = [
  { key: "nome", label: "Nome", locked: true },
  { key: "email", label: "E-mail", locked: true },
  { key: "perfil", label: "Perfil antigo", locked: true },
  { key: "lotacao", label: "Pátio · setor" },
  { key: "situacao", label: "No sistema velho" },
  { key: "registro", label: "Registro" },
] as const;
export const USER_DEFAULT_COLUMNS: readonly string[] = USER_COLUMNS.map((column) => column.key);
/** Colunas da mesa da C (sai Pátio · setor, fica no detalhe). */
export const DESK_COLUMNS: readonly PeopleColumn[] = [NAME_COLUMN, EMAIL_COLUMN, PROFILE_COLUMN, SITUATION_COLUMN];

export function visibleUserColumns(model: LegacyArchiveViewModel, columns: readonly PeopleColumn[] = USER_COLUMNS): readonly PeopleColumn[] {
  return columns.filter((column) => model.visibleColumns.includes(column.key) || ["nome", "email", "perfil"].includes(column.key));
}

export function profileColumns(byProfile: readonly LegacyPeopleProfileGroup[] | null): readonly PeopleColumn[] {
  const users = (record: LegacyArchiveRecord): string => {
    if (!byProfile) return "—";
    const key = profileKey(text(record.payload.pe_empresa) || null, text(record.payload.pe_id) || null);
    return String(byProfile.find((group) => profileKey(group.company, group.level) === key)?.users ?? 0);
  };
  const name = (record: LegacyArchiveRecord) => text(record.payload.pe_descricao) || profileDisplayName({ name: null, level: text(record.payload.pe_id) || null });
  return [
    { key: "cod", header: "CÓD.", width: 64, render: (r) => <span className="pat-mono">{text(r.payload.pe_id) || "—"}</span> },
    { key: "perfil", header: "PERFIL", render: name, title: name },
    { key: "usuarios", header: "USUÁRIOS LIGADOS", width: 150, className: "acervo-num", render: (r) => <b>{users(r)}</b> },
    { key: "areas", header: "ÁREAS COM ACESSO", width: 150, className: "acervo-num", render: (r) => `${profileAreaMarks(r.payload).length} de ${LEGACY_PROFILE_AREA_TOTAL}` },
    { key: "situacao", header: "Situação antiga", width: 140, render: (r) => <SituationPill situation={isLegacyMarked(r.payload.pe_apagado) ? "apagado" : "ativo"} /> },
    { key: "registro", header: "Registro", width: 160, render: (r) => legacyRecordClassLabel(r.recordClass) },
  ];
}

export type PeopleGroup = { readonly key: string; readonly label: string; readonly rows: readonly LegacyArchiveRecord[] };

/** A lista da C agrupada por destino (só a página carregada; o número do grupo diz "nesta página"). */
export function destinationGroups(records: readonly LegacyArchiveRecord[]): readonly PeopleGroup[] {
  const groups: PeopleGroup[] = DESTINATION_GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    rows: records.filter((record) => {
      const status = record.legacyContext?.migration?.status;
      return status ? (group.statuses as readonly string[]).includes(status) : false;
    }),
  }));
  const known = new Set(DESTINATION_GROUPS.flatMap((group) => group.statuses as readonly string[]));
  const undecided = records.filter((record) => !known.has(record.legacyContext?.migration?.status ?? ""));
  if (undecided.length) groups.push({ key: "sem-decisao", label: "Sem decisão de destino", rows: undecided });
  return groups.filter((group) => group.rows.length > 0);
}

function PeopleTopbar({ model }: { readonly model: LegacyArchiveViewModel }) {
  const { people } = model;
  return (
    <div className="pat-table__topbar">
      <div className="pat-os-tabs" role="tablist" aria-label="Lista do sistema velho">
        {people.tabs.map((tab) => {
          const active = tab.key === people.tab;
          return (
            <button key={tab.key} type="button" role="tab" aria-selected={active} className={active ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={() => model.onTab(tab.key)}>
              {tab.label} <span className="acervo-tabn">{tab.count ?? "—"}</span>
            </button>
          );
        })}
      </div>
      <div className="acervo-topo-dir">
        <span className="pat-table__count">{people.countLabel}</span>
        {people.tab === "usuarios" ? model.columnSelector : null}
      </div>
    </div>
  );
}

function PeopleChip({ model }: { readonly model: LegacyArchiveViewModel }) {
  if (!model.people.chipLabel) return null;
  return (
    <div className="pat-filtro-chip-bar">
      <span className="pat-filtro-chip" data-filtro-ativo="">
        <span>{`Filtro: ${model.people.chipLabel}`}</span>
        <button type="button" aria-label="Limpar filtro" title="Limpar filtro" onClick={model.onClearFilter}>
          <X size={11} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

function PeopleRows({ model, columns, groups }: { readonly model: LegacyArchiveViewModel; readonly columns: readonly PeopleColumn[]; readonly groups?: readonly PeopleGroup[] }) {
  const { people } = model;
  const colSpan = columns.length + 1;
  const row = (record: LegacyArchiveRecord) => (
    <DenseExpandableRow
      key={record.id}
      rowKey={record.id}
      expanded={model.expandedId === record.id}
      colSpan={colSpan}
      onToggle={() => model.onToggleRow(record.id)}
      cells={columns.map((column) => ({ key: column.key, content: column.render(record), className: column.className, title: column.title?.(record) }))}
      detail={
        model.expandedId === record.id ? (
          <LegacyPeopleDetail
            record={record}
            byProfile={people.totalProfiles === null ? null : people.byProfile}
            usersRead={model.access.usersRead}
            onSearchUsers={model.onSearchUsers}
            onOpenProfile={model.onOpenProfile}
            onUsersOfProfile={model.onUsersOfProfile}
          />
        ) : null
      }
    />
  );

  let body: ReactNode;
  if (people.records.length === 0) {
    body = (
      <tr>
        <td colSpan={colSpan} style={{ padding: 0 }}>
          <StatePanel
            tone="empty"
            embedded
            title={people.tab === "perfil" ? "Nenhum perfil antigo neste recorte" : "Nenhum usuário antigo com este filtro"}
            detail="Limpe o filtro ou a busca para ver o recorte inteiro. Nenhum dado é inventado."
            actions={people.chipLabel ? <StatePanelAction label="Limpar filtro" narrow onClick={model.onClearFilter} /> : undefined}
          />
        </td>
      </tr>
    );
  } else if (groups) {
    body = groups.flatMap((group) => [
      <tr key={`grupo-${group.key}`} className="aparos-grupo-row">
        <th colSpan={colSpan} scope="colgroup">
          {group.label}
          <span className="aparos-grupo-n acervo-grupo-n">{`${group.rows.length} nesta página`}</span>
        </th>
      </tr>,
      ...group.rows.map(row),
    ]);
  } else {
    body = people.records.map(row);
  }

  return (
    <table className="pat-ab-table">
      <colgroup>
        {columns.map((column) => (
          <col key={column.key} style={column.width ? { width: `calc(${column.width}px * var(--acervo-col-factor, 1))` } : undefined} />
        ))}
        <col style={{ width: 44 }} />
      </colgroup>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} scope="col" className={column.className}>
              {column.header}
            </th>
          ))}
          <th scope="col" aria-label="Abrir detalhe" />
        </tr>
      </thead>
      <tbody>{body}</tbody>
    </table>
  );
}

/** O cartão da lista: abas Usuários/Perfis com o número do resumo, contagem, chip, tabela e paginação. */
export function PeopleListCard({
  model,
  userColumns,
  groups,
}: {
  readonly model: LegacyArchiveViewModel;
  readonly userColumns: readonly PeopleColumn[];
  readonly groups?: readonly PeopleGroup[];
}) {
  const { people } = model;
  const columns = people.tab === "perfil" ? profileColumns(people.totalProfiles === null ? null : people.byProfile) : userColumns;
  return (
    <div className="aparos-card acervo-lista">
      <PeopleTopbar model={model} />
      {people.tab === "usuarios" ? <PeopleChip model={model} /> : null}
      <PeopleRows model={model} columns={columns} groups={people.tab === "usuarios" ? groups : undefined} />
      <TablePager
        pageSize={model.pageSize}
        onPageSize={model.onPageSize}
        pageSizeOptions={LEGACY_ARCHIVE_PAGE_SIZES}
        rangeLabel={people.rangeLabel}
        onPrev={model.onPrev}
        onNext={model.onNext}
        canPrev={model.canPrev}
        canNext={model.canNext}
      />
    </div>
  );
}

// =============================== Estados §7 ===============================

/** Carregando: indicadores, (na B) a faixa analítica e a lista em esqueleto, com `aria-busy`. */
export function PeopleSkeleton({ withAnalytics }: { readonly withAnalytics: boolean }) {
  return (
    <>
      <div className="pat-kpi-row pat-kpi-row--5">{[0, 1, 2, 3, 4].map(kpiSkeleton)}</div>
      {withAnalytics ? (
        <div className="aparos-analitico" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <div key={index} className="pat-an-card">
              <span className="pat-skel" style={{ width: 140, height: 13 }} />
              <span className="pat-skel" style={{ display: "block", height: 120, marginTop: 14 }} />
            </div>
          ))}
        </div>
      ) : null}
      <div className="aparos-card acervo-lista" aria-busy="true">
        <div className="pat-table__topbar">
          <span className="pat-skel" style={{ width: 280, height: 30 }} />
          <span className="pat-skel" style={{ width: 120, height: 14 }} />
        </div>
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div key={index} className="acervo-skel-linha" aria-hidden="true">
            <span className="pat-skel" style={{ width: 160, height: 12 }} />
            <span className="pat-skel" style={{ flex: 1, height: 12 }} />
            <span className="pat-skel" style={{ width: 120, height: 12 }} />
          </div>
        ))}
      </div>
      <span className="acervo-sr" role="status">
        Carregando o acervo…
      </span>
    </>
  );
}

export function PeopleForbidden() {
  return (
    <StatePanel
      tone="forbidden"
      title="Acesso não permitido"
      detail="O seu perfil não tem a permissão de pessoas do acervo. Usuários e perfis do sistema velho só aparecem para o administrador da organização e para a auditoria."
    />
  );
}

export function PeopleError({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <StatePanel
      tone="error"
      title="Não foi possível carregar o arquivo"
      detail="A consulta ao arquivo do sistema velho falhou. Nada foi alterado. Tente novamente; se continuar, avise o suporte da organização."
      actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />}
    />
  );
}

/** Vazio: os indicadores (zerados pelo resumo) e o cartão com o aviso de que a tabela não veio. */
export function PeopleEmpty({ model }: { readonly model: LegacyArchiveViewModel }) {
  return (
    <>
      <PeopleKpis model={model} withTags={false} />
      <div className="aparos-card acervo-lista">
        <PeopleTopbar model={model} />
        <StatePanel
          tone="empty"
          embedded
          title="Nenhum usuário antigo neste recorte"
          detail="A importação ainda não trouxe a tabela de usuários do sistema velho, ou ela veio vazia. Nenhum dado é inventado."
        />
      </div>
    </>
  );
}

/**
 * O corpo da tela até a lista, comum às três: estado §7 (sem acesso, carregando, erro, vazio) ou `null` quando há dado e
 * cada aparência desenha o resto. Fora do recorte de pessoas, a lista do acervo de hoje (montada no contêiner).
 */
export function ArchiveBody({
  model,
  withAnalytics,
  children,
}: {
  readonly model: LegacyArchiveViewModel;
  readonly withAnalytics: boolean;
  readonly children: () => ReactNode;
}) {
  const head = (
    <>
      <ArchiveHeader model={model} />
      {model.filterCard}
    </>
  );
  if (model.screen !== "people") {
    return (
      <>
        {head}
        <ReadOnlyNote />
        <ScreenTabs model={model} />
        {model.otherScreen}
      </>
    );
  }
  const state = model.people.state;
  if (state === "forbidden") {
    return (
      <>
        <ArchiveHeader model={model} />
        <PeopleForbidden />
      </>
    );
  }
  return (
    <>
      {head}
      <ArchiveStaleBanner model={model} />
      <ReadOnlyNote />
      <ScreenTabs model={model} />
      {state === "loading" ? <PeopleSkeleton withAnalytics={withAnalytics} /> : null}
      {state === "error" ? <PeopleError onRetry={model.onRetry} /> : null}
      {state === "empty" ? <PeopleEmpty model={model} /> : null}
      {state === "ready" ? children() : null}
    </>
  );
}

/** "Segurança da migração": aviso que vale para todo usuário antigo; por isso não tem número nem clique. */
export function MigrationSafetyNote() {
  const lines: readonly [LucideIcon, string][] = [
    [Lock, "Nenhuma senha veio do sistema velho"],
    [Lock, "Nenhuma chave do segundo fator veio"],
    [Lock, "Nenhum pedido de troca de senha veio"],
    [Shield, "Nenhuma letra antiga virou permissão no ERP"],
  ];
  return (
    <div className="pat-an-card acervo-seguranca" role="note" aria-label="Segurança da migração">
      <div className="pat-an-card__title">
        <span>Segurança da migração</span>
      </div>
      {lines.map(([Icon, line]) => (
        <p key={line} className="acervo-seguranca__l">
          <Icon size={14} aria-hidden="true" />
          {line}
        </p>
      ))}
    </div>
  );
}
