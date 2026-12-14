import { Check, IdCard, Info, Lock, Shield, UserRound, Users, Warehouse, X } from "lucide-react";
import type { ReactNode } from "react";

import { StatusPill } from "../../../components/patterns";
import {
  formatErpInstant,
  formatLegacyCivilDate,
  isLegacyMarked,
  legacyDestinationLabel,
  legacyDestinationNextActionLabel,
  legacyDestinationReasonLabel,
  legacyRecordClassLabel,
} from "../legacy-archive.labels";
import type { LegacyArchiveRecord, LegacyPeopleProfileGroup } from "../legacy-archive.types";
import {
  LEGACY_PROFILE_AREA_TOTAL,
  profileAreaMarks,
  profileDisplayName,
  profileKey,
  type PeopleProfileRef,
} from "../pages/views/legacy-archive.view-model";

// B-LEG-M11-08b — o detalhe de um usuário antigo ou de um perfil antigo, aberto logo abaixo da linha
// (D-PADRAO-BLOCOS-CLICAVEIS; referência `screen-refs/acervo-legado-3opcoes.reference.html`). Só leitura: as ações só
// navegam. Senha, chave do segundo fator e pedido de troca de senha NUNCA aparecem: o servidor já os substitui, e a
// tela mostra só o cadeado com "Removida na migração". Nenhum nome cru de tabela ou de campo vai à tela.

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const result = String(value).trim();
  return result ? result : null;
}

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

function ColumnTitle({ icon, children }: { readonly icon: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="acervo-dcol-tit">
      {icon}
      {children}
    </div>
  );
}

/** Credencial que não veio do sistema antigo: cadeado e "Removida na migração", nunca o valor. */
export function CredentialRemoved({ label }: { readonly label: string }) {
  return (
    <div className="acervo-cred">
      <Lock size={14} aria-hidden="true" />
      <span>{label}</span>
      <span className="acervo-cred__tag">Removida na migração</span>
    </div>
  );
}

const SITUATION_TONE: Readonly<Record<string, { readonly label: string; readonly bg: string; readonly fg: string }>> = {
  ativo: { label: "Ativo", bg: "color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))", fg: "var(--color-status-success)" },
  inativo: { label: "Inativo", bg: "color-mix(in srgb, var(--color-status-audit) 12%, var(--surface-panel))", fg: "var(--color-status-audit)" },
  apagado: { label: "Apagado", bg: "color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))", fg: "var(--color-status-danger)" },
  oculto: { label: "Oculto", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", fg: "var(--color-status-warning)" },
};

export function SituationPill({ situation }: { readonly situation: string | null | undefined }) {
  const tone = (situation && SITUATION_TONE[situation]) || { label: "Não informada", bg: "color-mix(in srgb, var(--color-status-draft) 12%, var(--surface-panel))", fg: "var(--color-status-draft)" };
  return <StatusPill label={tone.label} bg={tone.bg} fg={tone.fg} sm />;
}

const DESTINATION_TONE: Readonly<Record<string, { readonly bg: string; readonly fg: string }>> = {
  awaiting_invitation: { bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))", fg: "var(--color-status-info)" },
  identity_pending: { bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", fg: "var(--color-status-warning)" },
  permission_pending: { bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", fg: "var(--color-status-warning)" },
  scope_pending: { bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", fg: "var(--color-status-warning)" },
  authority_review: { bg: "color-mix(in srgb, var(--color-status-pending) 12%, var(--surface-panel))", fg: "var(--color-status-pending)" },
  blocked_historical: { bg: "color-mix(in srgb, var(--color-status-audit) 12%, var(--surface-panel))", fg: "var(--color-status-audit)" },
};

/** Destino do usuário antigo no ERP (Q-08B-1 = A), no mesmo selo da situação. */
export function DestinationPill({ status }: { readonly status: string | null | undefined }) {
  const tone = (status && DESTINATION_TONE[status]) || { bg: "color-mix(in srgb, var(--color-status-draft) 12%, var(--surface-panel))", fg: "var(--color-status-draft)" };
  return <StatusPill label={legacyDestinationLabel(status ?? null)} bg={tone.bg} fg={tone.fg} sm />;
}

/** "Nome · setor" do sistema antigo; sem o nome resolvido, o código antigo (nunca vazio fingindo dado). */
export function lotationText(name: string | null | undefined, code: unknown): string {
  if (name) return name;
  const raw = text(code);
  return raw && raw !== "0" ? `código antigo ${raw}` : "—";
}

export function yardSectorText(record: LegacyArchiveRecord): string {
  const lotation = record.legacyContext?.lotation;
  return `${lotationText(lotation?.yard, record.payload.us_patio)} · ${lotationText(lotation?.sector, record.payload.us_setor)}`;
}

export function userProfileRef(record: LegacyArchiveRecord): PeopleProfileRef | null {
  const company = text(record.payload.us_empresa);
  const level = text(record.payload.us_nivel);
  if (!company || !level) return null;
  return { company, level, name: profileDisplayName({ name: record.legacyContext?.profileName ?? null, level }) };
}

function DestinationStep({ record }: { readonly record: LegacyArchiveRecord }) {
  const migration = record.legacyContext?.migration;
  if (migration === undefined) return null;
  if (migration === null) {
    return (
      <div className="acervo-passo acervo-passo--neutro">
        <Info size={15} aria-hidden="true" />
        <div>
          <b>{legacyDestinationLabel(null)}</b>
          <span>A conferência da migração ainda não decidiu o destino deste usuário antigo.</span>
        </div>
      </div>
    );
  }
  return (
    <div className={migration.status === "blocked_historical" ? "acervo-passo acervo-passo--neutro" : "acervo-passo"}>
      <Info size={15} aria-hidden="true" />
      <div>
        <b>
          {legacyDestinationLabel(migration.status)}: {legacyDestinationNextActionLabel(migration.nextAction)}
        </b>
        <span>{legacyDestinationReasonLabel(migration.reason)}.</span>
      </div>
    </div>
  );
}

function UserDetail({
  record,
  usersRead,
  onSearchUsers,
  onOpenProfile,
}: {
  readonly record: LegacyArchiveRecord;
  readonly usersRead: boolean;
  readonly onSearchUsers?: (email: string) => void;
  readonly onOpenProfile?: (profile: PeopleProfileRef) => void;
}) {
  const payload = record.payload;
  const context = record.legacyContext;
  const email = text(payload.us_email);
  const profile = userProfileRef(record);
  const department = text(payload.us_depto);
  const lastAccess = context && "lastAccessOn" in context ? context.lastAccessOn ?? null : undefined;

  return (
    <div className="pat-ab-detail-content">
      <DestinationStep record={record} />
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <ColumnTitle icon={<UserRound size={14} aria-hidden="true" />}>Identificação no sistema velho</ColumnTitle>
          <Field label="Nome">{text(payload.us_nome) ?? "Sem nome"}</Field>
          <Field label="E-mail">{email ?? <span className="acervo-nada">Sem e-mail</span>}</Field>
          <Field label="Código antigo">
            <span className="pat-mono">{text(payload.us_cod) ?? "—"}</span>
          </Field>
          <Field label="Situação">
            <SituationPill situation={context?.situation} />
          </Field>
          {lastAccess !== undefined ? <Field label="Último acesso registrado">{lastAccess ? formatLegacyCivilDate(lastAccess) : "Sem acesso registrado"}</Field> : null}
        </div>
        <div className="pat-ab-detail-col">
          <ColumnTitle icon={<Warehouse size={14} aria-hidden="true" />}>Lotação no sistema velho</ColumnTitle>
          <Field label="Perfil antigo">
            {profile ? profile.name : "—"}
            {profile ? <span className="acervo-sub"> · código {profile.level}</span> : null}
          </Field>
          <Field label="Departamento">{department ?? lotationText(null, payload.us_id_depto)}</Field>
          <Field label="Pátio · setor">{yardSectorText(record)}</Field>
          <Field label="UOP">{lotationText(context?.lotation.uop, payload.us_uop)}</Field>
          <Field label="Delegacia">{lotationText(context?.lotation.delegacia, payload.us_delegacia)}</Field>
          <Field label="Auto socorro">{lotationText(null, payload.us_auto_socorro)}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <ColumnTitle icon={<Shield size={14} aria-hidden="true" />}>Segurança e origem</ColumnTitle>
          <CredentialRemoved label="Senha" />
          <CredentialRemoved label="Chave do segundo fator" />
          <CredentialRemoved label="Pedido de troca de senha" />
          <p className="acervo-origem">
            Origem: {"cadastro de usuários do sistema velho"} · {legacyRecordClassLabel(record.recordClass)} · importado em {formatErpInstant(record.importedAt)}.
          </p>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {usersRead ? (
          <button
            type="button"
            className="pat-btn pat-btn--primary"
            disabled={!email}
            title={email ? undefined : "Este usuário antigo não tem e-mail para procurar"}
            onClick={() => (email ? onSearchUsers?.(email) : undefined)}
          >
            <Users size={14} aria-hidden="true" />
            Procurar em Usuários do ERP
          </button>
        ) : null}
        {profile ? (
          <button type="button" className="pat-btn" onClick={() => onOpenProfile?.(profile)}>
            <IdCard size={14} aria-hidden="true" />
            Ver o perfil antigo
          </button>
        ) : null}
        <span className="acervo-dica">Nada aqui é editável. O acesso ao ERP é dado na tela de Usuários.</span>
      </div>
    </div>
  );
}

function Mark({ on }: { readonly on: boolean }) {
  return on ? (
    <span className="acervo-cap acervo-cap--s" aria-label="sim">
      <Check size={14} aria-hidden="true" />
    </span>
  ) : (
    <span className="acervo-cap acervo-cap--n" aria-label="não">
      <X size={13} aria-hidden="true" />
    </span>
  );
}

function ProfileDetail({
  record,
  byProfile,
  onUsersOfProfile,
}: {
  readonly record: LegacyArchiveRecord;
  readonly byProfile: readonly LegacyPeopleProfileGroup[] | null;
  readonly onUsersOfProfile?: (profile: PeopleProfileRef) => void;
}) {
  const payload = record.payload;
  const company = text(payload.pe_empresa);
  const level = text(payload.pe_id);
  const name = text(payload.pe_descricao) ?? profileDisplayName({ name: null, level });
  const group = byProfile?.find((item) => profileKey(item.company, item.level) === profileKey(company, level));
  const users = byProfile ? group?.users ?? 0 : null;
  const areas = profileAreaMarks(payload);
  const half = Math.ceil(areas.length / 2);
  const header = (
    <div className="acervo-caps__l acervo-caps__h">
      <span>Área</span>
      <span>Ver</span>
      <span>Incluir</span>
      <span>Alterar</span>
      <span>Excluir</span>
    </div>
  );
  const column = (rows: typeof areas) => (
    <div>
      {header}
      {rows.map((area) => (
        <div className="acervo-caps__l" key={area.key}>
          <span title={area.label}>{area.label}</span>
          {area.marks.map((on, index) => (
            <span key={index}>
              <Mark on={on} />
            </span>
          ))}
        </div>
      ))}
    </div>
  );

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <ColumnTitle icon={<IdCard size={14} aria-hidden="true" />}>Perfil no sistema velho</ColumnTitle>
          <Field label="Nome do perfil">{name}</Field>
          <Field label="Código antigo">
            <span className="pat-mono">{level ?? "—"}</span>
          </Field>
          <Field label="Usuários ligados">{users === null ? "—" : `${users} usuários antigos`}</Field>
          <Field label="Situação">
            <SituationPill situation={isLegacyMarked(payload.pe_apagado) ? "apagado" : "ativo"} />
          </Field>
          <p className="acervo-origem">Origem: cadastro de perfis do sistema velho · {legacyRecordClassLabel(record.recordClass)}.</p>
        </div>
        <div className="pat-ab-detail-col">
          <ColumnTitle icon={<Shield size={14} aria-hidden="true" />}>
            O que o perfil liberava no sistema velho{" "}
            <span className="acervo-sub">
              · {areas.length} das {LEGACY_PROFILE_AREA_TOTAL} áreas
            </span>
          </ColumnTitle>
          {areas.length ? (
            <div className="acervo-caps">
              {column(areas.slice(0, half))}
              {areas.length > half ? column(areas.slice(half)) : null}
            </div>
          ) : (
            <p className="acervo-origem">Nenhuma área marcada neste perfil.</p>
          )}
          <div className="acervo-caps-nota">
            <Info size={14} aria-hidden="true" />
            <span>Só história. Nenhuma destas marcas, nem as letras antigas de capacidade, vira permissão no ERP. As permissões do ERP são escolhidas na tela de Usuários.</span>
          </div>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {company && level && users !== null && users > 0 ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={() => onUsersOfProfile?.({ company, level, name })}>
            <Users size={14} aria-hidden="true" />
            Ver os {users} usuários deste perfil
          </button>
        ) : null}
        <span className="acervo-dica">Nada aqui é editável.</span>
      </div>
    </div>
  );
}

export function LegacyPeopleDetail({
  record,
  byProfile = null,
  usersRead = false,
  onSearchUsers,
  onOpenProfile,
  onUsersOfProfile,
}: {
  readonly record: LegacyArchiveRecord;
  readonly byProfile?: readonly LegacyPeopleProfileGroup[] | null;
  readonly usersRead?: boolean;
  readonly onSearchUsers?: (email: string) => void;
  readonly onOpenProfile?: (profile: PeopleProfileRef) => void;
  readonly onUsersOfProfile?: (profile: PeopleProfileRef) => void;
}) {
  if (record.sourceTable === "perfil") return <ProfileDetail record={record} byProfile={byProfile} onUsersOfProfile={onUsersOfProfile} />;
  return <UserDetail record={record} usersRead={usersRead} onSearchUsers={onSearchUsers} onOpenProfile={onOpenProfile} />;
}
