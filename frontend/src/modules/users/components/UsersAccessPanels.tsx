import { Activity, Clock, Lock, LogIn, MailWarning, MonitorSmartphone, ShieldCheck, UserCheck, UserPlus, Users, UserX } from "lucide-react";
import type { ReactNode } from "react";

import { KpiStatCard } from "../../../components/patterns";
import {
  ACCESS_LEVEL_LABEL,
  ACCESS_MODULES,
  orderedMatrixRoles,
  PLATFORM_PROFILE_KEYS,
  profileTone,
  type RoleModuleMatrix,
  type UsersAccessModel,
} from "../users.appearance";
import { userRoleLabel } from "../users.adapter";

// B-LEG-M11-06 — blocos das três aparências de Usuários (referência aprovada
// `docs/claude-code-handoff/screen-refs/usuarios-3opcoes.reference.html`). Todo indicador, barra, coluna, cartão e
// célula é um BOTÃO que filtra a lista (D-PADRAO-BLOCOS-CLICAVEIS); `aria-pressed` diz qual filtro está ligado.
// Os números saem de `buildUsersAccessModel` (dados reais); o que depende de uma rota que o perfil não lê sai "—",
// com o motivo, e nunca zero. Gráficos em HTML, sem biblioteca (PD-004).

export type AlvoProps = {
  readonly alvo: string | null;
  readonly onAlvo: (key: string | null) => void;
};

type PanelProps = AlvoProps & {
  readonly model: UsersAccessModel;
  /** Motivo de um número depender do histórico de acessos e não estar disponível. */
  readonly accessNote: string;
  /** Motivo de um número depender das sessões e não estar disponível. */
  readonly sessionsNote: string;
};

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

const TAG = {
  ok: { bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" },
  warn: { bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" },
  crit: { bg: "var(--tela-perigo-fundo-2)", fg: "var(--tela-perigo)" },
  roxo: { bg: "var(--tela-roxo-fundo-2)", fg: "var(--tela-roxo)" },
};

function kpiPress(props: AlvoProps, key: string | null, label: string, value: number | string) {
  const pressed = key === null ? props.alvo === null : props.alvo === key;
  return {
    pressed,
    onClick: () => props.onAlvo(key),
    ariaLabel: key === null ? `${label}: ${value} — mostrar todos os usuários` : `${label}: ${value} — ${pressed ? "remover o filtro" : "filtrar a lista"}`,
    border: pressed && key !== null ? "var(--tela-info-borda-2)" : undefined,
  };
}

/** "Convites a resolver" (A e B): só existe quando o servidor informa algum convite pendente ou vencido. */
function InvitesKpi(props: PanelProps) {
  const { model } = props;
  if (model.invites === 0) return null;
  return (
    <KpiStatCard
      icon={MailWarning}
      iconColor="var(--tela-aviso)"
      iconBg="var(--tela-aviso-fundo)"
      value={model.invites}
      label="Convites a resolver"
      hint="ainda sem senha criada"
      tag={
        model.invitesExpired
          ? { label: `${model.invitesExpired} ${model.invitesExpired === 1 ? "vencido" : "vencidos"}`, ...TAG.warn }
          : { label: "aguardando", ...TAG.roxo }
      }
      {...kpiPress(props, "convites", "Convites a resolver", model.invites)}
    />
  );
}

const kpiRowClass = (model: UsersAccessModel) => `pat-kpi-row users-kpis pat-kpi-row--${model.invites > 0 ? 6 : 5}`;

export function UsersKpiSkeleton({ count }: { readonly count: number }) {
  return (
    <div className={`pat-kpi-row pat-kpi-row--${count}`} aria-busy="true">
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="pat-kpi" aria-hidden="true">
          <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
          <div className="pat-skel" style={{ width: 54, height: 24, marginTop: 12 }} />
          <div className="pat-skel" style={{ width: "70%", height: 12, marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}

/** Linha fina do total acumulado de cadastros por mês (dado real de `createdAt`). */
function GrowthSpark({ values, color }: { readonly values: readonly number[]; readonly color: string }) {
  if (values.length < 2) return null;
  const width = 120;
  const height = 22;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const points = values
    .map((value, index) => `${((index * width) / (values.length - 1)).toFixed(1)},${(height - 2 - ((height - 4) * (value - min)) / Math.max(1, max - min)).toFixed(1)}`)
    .join(" ");
  return (
    <svg className="users-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ── Opção A — Padrão fiel com BI ──────────────────────────────────────────────
export function UsersKpisA(props: PanelProps & { readonly tenantHint: string }) {
  const { model } = props;
  return (
    <div className="pat-kpi-row users-kpis pat-kpi-row--5"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 6.4rem), 1fr))" }}
      aria-live="polite">
      <KpiStatCard
        icon={Users}
        iconColor="var(--tela-info)"
        iconBg="var(--tela-info-fundo)"
        value={model.total}
        label="Usuários cadastrados"
        hint={props.tenantHint}
        tag={model.createdLast30Days > 0 ? { label: `+${model.createdLast30Days} no mês`, ...TAG.ok } : undefined}
        footer={model.total > 0 ? <GrowthSpark values={model.months.map((month) => month.cumulative)} color="var(--tela-info)" /> : undefined}
        {...kpiPress(props, null, "Usuários cadastrados", model.total)}
      />
      <KpiStatCard
        icon={UserCheck}
        iconColor="var(--tela-ok)"
        iconBg="var(--tela-ok-fundo)"
        value={model.active}
        label="Ativos"
        hint="com situação ativa na organização"
        tag={model.total > 0 ? { label: `${pct(model.active, model.total)}% do total`, ...TAG.ok } : undefined}
        {...kpiPress(props, "ativos", "Ativos", model.active)}
      />
      <KpiStatCard
        icon={UserX}
        iconColor="var(--tela-aviso)"
        iconBg="var(--tela-aviso-fundo)"
        value={model.inactive}
        label="Inativos"
        hint="sem acesso até serem reativados"
        tag={
          model.inactiveWithSession
            ? { label: `${model.inactiveWithSession} com sessão aberta`, ...TAG.crit }
            : model.inactive
              ? { label: "revisar", ...TAG.warn }
              : { label: "nenhum", ...TAG.ok }
        }
        {...kpiPress(props, "inativos", "Inativos", model.inactive)}
      />
      {/* VOLTA A4 — sem o histórico de acessos o número é desconhecido: o bloco sai travado, com o motivo, e não
          filtra (o filtro "nunca" esvaziaria a lista). Zero conhecido continua filtrando. */}
      {model.never === null ? (
        <LockedKpi label="Nunca acessaram" note={props.accessNote} />
      ) : (
        <KpiStatCard
          icon={LogIn}
          iconColor="var(--tela-roxo)"
          iconBg="var(--tela-roxo-fundo)"
          value={model.never}
          label="Nunca acessaram"
          hint="cadastrados que ainda não entraram"
          tag={
            model.neverOver7Days
              ? { label: `${model.neverOver7Days} há 7+ dias`, ...TAG.warn }
              : model.never
                ? { label: "aguardando", ...TAG.roxo }
                : { label: "nenhum", ...TAG.ok }
          }
          {...kpiPress(props, "nunca", "Nunca acessaram", model.never)}
        />
      )}
      <KpiStatCard
        icon={ShieldCheck}
        iconColor="var(--tela-roxo)"
        iconBg="var(--tela-roxo-fundo)"
        value={model.admins}
        label="Com acesso total"
        hint="perfis administrativos"
        tag={model.adminDormant ? { label: `${model.adminDormant} sem uso há 30+ dias`, ...TAG.crit } : model.admins ? { label: "revisar", ...TAG.roxo } : undefined}
        {...kpiPress(props, "admins", "Com acesso total", model.admins)}
      />
    </div>
  );
}

type StackItem = { readonly key: string; readonly label: string; readonly count: number; readonly color: string };

/** Barra empilhada clicável + legenda clicável (a legenda dá alvo largo aos segmentos estreitos). */
function StackedBar({ items, prefix, groupLabel, alvo, onAlvo }: AlvoProps & { readonly items: readonly StackItem[]; readonly prefix: string; readonly groupLabel: string }) {
  const total = items.reduce((sum, item) => sum + item.count, 0) || 1;
  return (
    <>
      <div className="users-stack" role="group" aria-label={groupLabel}>
        {items
          .filter((item) => item.count > 0)
          .map((item) => {
            const key = `${prefix}:${item.key}`;
            return (
              <button
                key={item.key}
                type="button"
                style={{ flex: `${item.count} 1 0`, background: item.color }}
                aria-pressed={alvo === key}
                aria-label={`${item.label}: ${item.count} — filtrar a lista`}
                title={`${item.label}: ${item.count}`}
                onClick={() => onAlvo(key)}
              >
                {item.count / total >= 0.07 ? item.count : ""}
              </button>
            );
          })}
      </div>
      <div className="users-legend">
        {items.map((item) => {
          const key = `${prefix}:${item.key}`;
          return (
            <button key={item.key} type="button" aria-pressed={alvo === key} disabled={item.count === 0} onClick={() => onAlvo(key)}>
              <i style={{ background: item.color }} aria-hidden="true" />
              {item.label} <b>{item.count}</b>
            </button>
          );
        })}
      </div>
    </>
  );
}

export function UsersCompositionA(props: PanelProps) {
  const { model } = props;
  if (model.total === 0) return null;
  return (
    <div className="users-comp">
      <section className="pat-an-card">
        <div className="pat-an-card__title">
          <span>Perfis de acesso</span>
          <small>
            {model.total} usuários · {model.multipleProfiles ? `${model.multipleProfiles} com mais de um perfil (contam nos dois)` : "um perfil cada"}
          </small>
        </div>
        <StackedBar items={model.profiles} prefix="perfil" groupLabel="Usuários por perfil de acesso — clique para filtrar" alvo={props.alvo} onAlvo={props.onAlvo} />
      </section>
      <section className="pat-an-card">
        <div className="pat-an-card__title">
          <span>Último acesso</span>
          <small>{model.accessKnown ? "último login de cada usuário · clique para filtrar" : props.accessNote}</small>
        </div>
        <StackedBar items={model.recency} prefix="rec" groupLabel="Usuários pelo último acesso — clique para filtrar" alvo={props.alvo} onAlvo={props.onAlvo} />
      </section>
    </div>
  );
}

// ── Opção B — Analítica ───────────────────────────────────────────────────────
function LockedKpi({ label, note }: { readonly label: string; readonly note: string }) {
  return (
    <div className="pat-kpi">
      <div className="pat-kpi__head">
        <span className="pat-kpi__tile" style={{ background: "var(--tela-neutro-fundo)", color: "var(--tela-texto-4)" }} aria-hidden="true">
          <Lock size={16} />
        </span>
      </div>
      <div className="pat-kpi__value" style={{ color: "var(--tela-texto-4)" }}>
        —
      </div>
      <div className="pat-kpi__label">{label}</div>
      <div className="pat-kpi__hint">{note}</div>
    </div>
  );
}

export function UsersKpisB(props: PanelProps) {
  const { model } = props;
  return (
    <div className={kpiRowClass(model)} aria-live="polite">
      {model.today === null ? (
        <LockedKpi label="Acessaram hoje" note={props.accessNote} />
      ) : (
        <KpiStatCard
          icon={LogIn}
          iconColor="var(--tela-ok)"
          iconBg="var(--tela-ok-fundo)"
          value={model.today}
          label="Acessaram hoje"
          hint={`de ${model.active} ativos`}
          tag={model.active ? { label: `${pct(model.today, model.active)}% dos ativos`, ...TAG.ok } : undefined}
          {...kpiPress(props, "hoje", "Acessaram hoje", model.today)}
        />
      )}
      {model.last7Days === null ? (
        <LockedKpi label="Ativos nos últimos 7 dias" note={props.accessNote} />
      ) : (
        <KpiStatCard
          icon={Activity}
          iconColor="var(--tela-info)"
          iconBg="var(--tela-info-fundo)"
          value={model.last7Days}
          label="Ativos nos últimos 7 dias"
          hint="último acesso em até 7 dias"
          tag={model.active ? { label: `${pct(model.last7Days, model.active)}% dos ativos`, ...TAG.ok } : undefined}
          {...kpiPress(props, "semana", "Ativos nos últimos 7 dias", model.last7Days)}
        />
      )}
      {model.dormant === null ? (
        <LockedKpi label="Sem acesso há 30+ dias" note={props.accessNote} />
      ) : (
        <KpiStatCard
          icon={Clock}
          iconColor="var(--tela-aviso)"
          iconBg="var(--tela-aviso-fundo)"
          value={model.dormant}
          label="Sem acesso há 30+ dias"
          hint="ativos que pararam de entrar"
          tag={model.dormant ? { label: "revisar", ...TAG.warn } : { label: "nenhum", ...TAG.ok }}
          {...kpiPress(props, "dormentes", "Sem acesso há 30+ dias", model.dormant)}
        />
      )}
      {model.never === null ? (
        <LockedKpi label="Nunca acessaram" note={props.accessNote} />
      ) : (
        <KpiStatCard
          icon={UserPlus}
          iconColor="var(--tela-roxo)"
          iconBg="var(--tela-roxo-fundo)"
          value={model.never}
          label="Nunca acessaram"
          hint="cadastrados sem primeiro acesso"
          tag={
            model.neverOver7Days
              ? { label: `${model.neverOver7Days} há 7+ dias`, ...TAG.warn }
              : model.never
                ? { label: "aguardando", ...TAG.roxo }
                : { label: "nenhum", ...TAG.ok }
          }
          {...kpiPress(props, "nunca", "Nunca acessaram", model.never)}
        />
      )}
      {model.openSessions === null ? (
        <LockedKpi label="Sessões abertas agora" note={props.sessionsNote} />
      ) : (
        <KpiStatCard
          icon={MonitorSmartphone}
          iconColor="var(--tela-ceu)"
          iconBg="var(--tela-ceu-fundo)"
          value={model.openSessions}
          label="Sessões abertas agora"
          hint={`${model.usersWithSession ?? 0} usuários conectados`}
          tag={model.inactiveWithSession ? { label: `${model.inactiveWithSession} de inativo`, ...TAG.crit } : { label: "em ordem", ...TAG.ok }}
          {...kpiPress(props, "comsessao", "Sessões abertas agora", model.openSessions)}
        />
      )}
      <InvitesKpi {...props} />
    </div>
  );
}

function ProfileBars({ model, alvo, onAlvo }: AlvoProps & { readonly model: UsersAccessModel }) {
  const max = Math.max(1, ...model.profiles.map((profile) => profile.count));
  return (
    <>
      <div className="users-bars" role="group" aria-label="Usuários por perfil — clique para filtrar">
        {model.profiles.map((profile) => {
          const key = `perfil:${profile.key}`;
          return (
            <button
              key={profile.key}
              type="button"
              aria-pressed={alvo === key}
              aria-label={`${profile.label}: ${profile.count} usuários, ${profile.active} ativos${profile.invites > 0 ? `, ${profile.invites} com convite a resolver` : ""} — filtrar a lista`}
              onClick={() => onAlvo(key)}
            >
              <span className="users-bars__label">
                <i style={{ background: profile.color }} aria-hidden="true" />
                {profile.label}
              </span>
              <span className="users-bars__track" aria-hidden="true">
                <b style={{ width: `${((profile.active / max) * 100).toFixed(1)}%`, background: profile.color }} />
                {profile.invites > 0 ? <b style={{ width: `${((profile.invites / max) * 100).toFixed(1)}%`, background: profile.color, opacity: 0.6 }} /> : null}
                <b style={{ width: `${(((profile.count - profile.active - profile.invites) / max) * 100).toFixed(1)}%`, background: profile.color, opacity: 0.3 }} />
              </span>
              <span className="users-bars__n">{profile.count}</span>
            </button>
          );
        })}
      </div>
      <div className="users-legend users-legend--static" aria-hidden="true">
        <span>
          <i style={{ background: "var(--tela-texto-2)" }} />
          ativos
        </span>
        {model.invites > 0 ? (
          <span>
            <i style={{ background: "var(--color-status-audit)", opacity: 0.6 }} />
            convite a resolver
          </span>
        ) : null}
        <span>
          <i style={{ background: "var(--tela-texto-2)", opacity: 0.3 }} />
          inativos
        </span>
      </div>
    </>
  );
}

function RecencyColumns({ model, alvo, onAlvo }: AlvoProps & { readonly model: UsersAccessModel }) {
  const max = Math.max(1, ...model.recency.map((item) => item.count));
  return (
    <div className="users-cols" role="group" aria-label="Usuários pelo último acesso — clique para filtrar">
      {model.recency.map((item) => {
        const key = `rec:${item.key}`;
        return (
          <button key={item.key} type="button" aria-pressed={alvo === key} aria-label={`${item.label}: ${item.count} — filtrar a lista`} onClick={() => onAlvo(key)}>
            <b style={{ color: item.color }}>{item.count}</b>
            <i style={{ height: Math.max(3, (item.count / max) * 72), background: item.color }} aria-hidden="true" />
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function MonthColumns({ model, alvo, onAlvo }: AlvoProps & { readonly model: UsersAccessModel }) {
  const max = Math.max(1, ...model.months.map((month) => month.count));
  return (
    <div className="users-months" role="group" aria-label="Usuários cadastrados por mês — clique para filtrar">
      {model.months.map((month) => {
        const key = `mes:${month.key}`;
        const bar = <i style={{ height: month.count ? Math.max(6, (month.count / max) * 64) : 2 }} aria-hidden="true" />;
        return month.count ? (
          <button key={month.key} type="button" aria-pressed={alvo === key} aria-label={`${month.label}: ${month.count} cadastrados — filtrar a lista`} title={`${month.label} · ${month.count} cadastrados · ${month.cumulative} no fim do mês`} onClick={() => onAlvo(key)}>
            <b>{month.count}</b>
            {bar}
            <span>{month.label.slice(0, 3)}</span>
          </button>
        ) : (
          <div key={month.key} className="users-months__empty" title={`${month.label} · nenhum cadastro`}>
            <b />
            {bar}
            <span>{month.label.slice(0, 3)}</span>
          </div>
        );
      })}
    </div>
  );
}

function HygieneTile(props: AlvoProps & { readonly filterKey: string; readonly value: number | null; readonly label: string; readonly tone: "crit" | "warn"; readonly note: string }) {
  if (props.value === null) {
    return (
      <div className="users-hygiene__locked">
        <Lock size={13} aria-hidden="true" />
        <span>
          {props.label}: {props.note}
        </span>
      </div>
    );
  }
  return (
    <button
      type="button"
      className={props.value ? `users-hygiene--${props.tone}` : "users-hygiene--ok"}
      aria-pressed={props.alvo === props.filterKey}
      aria-label={`${props.label}: ${props.value} — filtrar a lista`}
      onClick={() => props.onAlvo(props.filterKey)}
    >
      <b>{props.value}</b>
      <span>{props.label}</span>
    </button>
  );
}

export function UsersAnalyticsB(props: PanelProps) {
  const { model } = props;
  if (model.total === 0) return null;
  return (
    <div className="users-analytics">
      <section className="pat-an-card">
        <div className="pat-an-card__title">
          <span>Perfis de acesso</span>
          <small>{model.multipleProfiles ? `${model.multipleProfiles} com mais de um perfil (contam nos dois)` : "clique para filtrar"}</small>
        </div>
        <ProfileBars model={model} alvo={props.alvo} onAlvo={props.onAlvo} />
      </section>
      <section className="pat-an-card">
        <div className="pat-an-card__title">
          <span>Último acesso</span>
          <small>{model.accessKnown ? "clique para filtrar" : props.accessNote}</small>
        </div>
        <RecencyColumns model={model} alvo={props.alvo} onAlvo={props.onAlvo} />
      </section>
      <section className="pat-an-card">
        <div className="pat-an-card__title">
          <span>Cadastros por mês</span>
          <small>
            {model.total} hoje · +{model.createdLast30Days} em 30 dias
          </small>
        </div>
        <MonthColumns model={model} alvo={props.alvo} onAlvo={props.onAlvo} />
      </section>
      <section className="pat-an-card">
        <div className="pat-an-card__title">
          <span>Higiene do acesso</span>
          <small>o que revisar</small>
        </div>
        <div className="users-hygiene">
          <HygieneTile {...props} filterKey="admin-dormente" value={model.adminDormant} label="Acesso total sem uso há 30+ dias" tone="crit" note={props.accessNote} />
          <HygieneTile {...props} filterKey="inativo-sessao" value={model.inactiveWithSession} label="Inativos com sessão aberta" tone="crit" note={props.sessionsNote} />
          <HygieneTile {...props} filterKey="sem-primeiro" value={model.neverOver7Days} label="Cadastrados há 7+ dias sem primeiro acesso" tone="warn" note={props.accessNote} />
          <HygieneTile {...props} filterKey="multi" value={model.multipleProfiles} label="Com mais de um perfil — confira se é intencional" tone="warn" note="" />
        </div>
      </section>
    </div>
  );
}

// ── Opção C — Saúde do acesso ─────────────────────────────────────────────────
function CheckRow(props: AlvoProps & { readonly filterKey: string; readonly value: number | null; readonly label: string; readonly color: string; readonly note: string }) {
  if (props.value === null) {
    return (
      <div className="users-check users-check--locked">
        <i aria-hidden="true" />
        <span className="users-check__t">{props.label}</span>
        <small>{props.note}</small>
      </div>
    );
  }
  const color = props.value ? props.color : "var(--tela-ok)";
  return (
    <button
      type="button"
      className="users-check"
      aria-pressed={props.alvo === props.filterKey}
      aria-label={`${props.label}: ${props.value} — filtrar a lista`}
      onClick={() => props.onAlvo(props.filterKey)}
    >
      <i style={{ background: props.value ? props.color : "var(--tela-ok-vivo)" }} aria-hidden="true" />
      <span className="users-check__t">{props.label}</span>
      <b style={{ color }}>{props.value}</b>
    </button>
  );
}

export function UsersHealthC(props: PanelProps) {
  const { model } = props;
  if (model.total === 0) return null;
  const attention = [model.adminDormant, model.inactiveWithSession, model.dormant, model.neverOver7Days, model.invites].reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return (
    <section className="pat-an-card users-health">
      <div className="pat-an-card__title">
        <span>Saúde do acesso</span>
        <small>clique num item para ver quem é</small>
      </div>
      <div className="users-health__body">
        <button type="button" className="users-health__all" aria-pressed={props.alvo === null} onClick={() => props.onAlvo(null)} aria-label={`${attention} pontos para revisar — mostrar todos os usuários`}>
          <ShieldCheck size={22} aria-hidden="true" />
          <b>{attention}</b>
          <span>{attention === 1 ? "ponto para revisar" : "pontos para revisar"}</span>
          <small>ver todos os usuários</small>
        </button>
        <div className="users-health__checks">
          <CheckRow {...props} filterKey="admin-dormente" value={model.adminDormant} label="Acesso total sem uso há mais de 30 dias" color="var(--tela-perigo)" note={props.accessNote} />
          <CheckRow {...props} filterKey="inativo-sessao" value={model.inactiveWithSession} label="Inativos com sessão aberta" color="var(--tela-perigo)" note={props.sessionsNote} />
          <CheckRow {...props} filterKey="dormentes" value={model.dormant} label="Ativos sem acesso há mais de 30 dias" color="var(--tela-aviso)" note={props.accessNote} />
          <CheckRow {...props} filterKey="sem-primeiro" value={model.neverOver7Days} label="Cadastrados há 7+ dias sem primeiro acesso" color="var(--tela-aviso)" note={props.accessNote} />
          <CheckRow {...props} filterKey="multi" value={model.multipleProfiles} label="Com mais de um perfil" color="var(--tela-info)" note="" />
          {model.invites > 0 ? <CheckRow {...props} filterKey="convites" value={model.invites} label="Convites a resolver" color="var(--tela-aviso)" note="" /> : null}
        </div>
      </div>
    </section>
  );
}

export type MatrixState = "ok" | "loading" | "forbidden" | "error";

export function UsersMatrixC(props: AlvoProps & { readonly model: UsersAccessModel; readonly matrix: RoleModuleMatrix; readonly state: MatrixState }) {
  let body: ReactNode;
  if (props.state === "forbidden") {
    body = (
      <div className="users-locked" role="note">
        <Lock size={16} aria-hidden="true" />
        <span>
          <b>Acesso não permitido.</b> Seu perfil não vê a definição dos perfis; a matriz aparece para quem administra a organização.
        </span>
      </div>
    );
  } else if (props.state === "loading") {
    body = <div className="pat-skel" style={{ display: "block", height: 160 }} aria-hidden="true" />;
  } else if (props.state === "error") {
    body = (
      <div className="users-locked" role="note">
        <span>Não foi possível carregar a definição dos perfis.</span>
      </div>
    );
  } else {
    const counts = new Map<string, number>();
    for (const profile of props.model.profiles) {
      const key = profile.key.trim().toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + profile.count);
    }
    // VOLTA A1 — todo perfil que o servidor definiu e que tem usuário na lista entra (não só os nove do formulário).
    const roles = orderedMatrixRoles(props.matrix).filter((role) => counts.has(role));
    // Perfis com usuário na lista mas fora da matriz: de plataforma (explicados à parte) ou sem definição recebida.
    const outside = [...counts.keys()].filter((role) => !props.matrix.has(role));
    const platformOutside = outside.filter((role) => PLATFORM_PROFILE_KEYS.has(role));
    const unknownOutside = outside.filter((role) => !PLATFORM_PROFILE_KEYS.has(role));
    const describe = (list: readonly string[]) => list.map((role) => `${userRoleLabel(role)} (${counts.get(role) ?? 0})`).join(", ");
    const outsideNote =
      platformOutside.length || unknownOutside.length ? (
        <div className="users-legend users-legend--static users-matrix__outside" role="note">
          {platformOutside.length ? <span>{`${describe(platformOutside)}: perfil de plataforma, fora da definição dos perfis da organização.`}</span> : null}
          {unknownOutside.length ? <span>{`${describe(unknownOutside)}: definição indisponível — o acesso desses usuários não está explicado aqui.`}</span> : null}
        </div>
      ) : null;
    body =
      roles.length === 0 ? (
        <>
          <div className="users-locked">
            <span>Nenhum perfil da organização na lista.</span>
          </div>
          {outsideNote}
        </>
      ) : (
        <>
          <div className="users-matrix-wrap">
            <table className="users-matrix">
              <thead>
                <tr>
                  <th scope="col">Perfil · usuários</th>
                  {ACCESS_MODULES.map((module) => {
                    const key = `mod:${module.key}`;
                    return (
                      <th key={module.key} scope="col">
                        <button type="button" aria-pressed={props.alvo === key} title={`Quem altera ${module.label}`} aria-label={`Quem altera ${module.label} — filtrar a lista`} onClick={() => props.onAlvo(key)}>
                          {module.label}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {roles.map((role) => {
                  const count = counts.get(role) ?? 0;
                  const key = `perfil:${role}`;
                  const levels = props.matrix.get(role) ?? {};
                  return (
                    <tr key={role}>
                      <th scope="row">
                        <button type="button" className="users-matrix__role" aria-pressed={props.alvo === key} aria-label={`${userRoleLabel(role)}: ${count} usuários — filtrar a lista`} onClick={() => props.onAlvo(key)}>
                          <i style={{ background: profileTone(role).color }} aria-hidden="true" />
                          <span>{userRoleLabel(role)}</span>
                          <b>{count}</b>
                        </button>
                      </th>
                      {ACCESS_MODULES.map((module) => {
                        const level = levels[module.key] ?? "nenhum";
                        const cellKey = `mx:${role}:${module.key}`;
                        return (
                          <td key={module.key}>
                            {level === "nenhum" ? (
                              <span className="users-matrix__cell users-matrix__cell--nenhum" aria-label="sem acesso">
                                —
                              </span>
                            ) : (
                              <button
                                type="button"
                                className={`users-matrix__cell users-matrix__cell--${level}`}
                                aria-pressed={props.alvo === cellKey}
                                aria-label={`${userRoleLabel(role)} em ${module.label}: ${ACCESS_LEVEL_LABEL[level]} — ver os ${count} usuários`}
                                onClick={() => props.onAlvo(cellKey)}
                              >
                                {ACCESS_LEVEL_LABEL[level]}
                              </button>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="users-legend users-legend--static">
            <span>
              <i className="users-matrix__sw users-matrix__cell--total" aria-hidden="true" />
              Total — todas as permissões do módulo
            </span>
            <span>
              <i className="users-matrix__sw users-matrix__cell--altera" aria-hidden="true" />
              Altera — cria e edita
            </span>
            <span>
              <i className="users-matrix__sw users-matrix__cell--consulta" aria-hidden="true" />
              Consulta — só lê
            </span>
            <span>Clique no perfil, na célula ou no nome do módulo para filtrar a lista.</span>
          </div>
          {outsideNote}
        </>
      );
  }
  return (
    <section className="pat-an-card users-matrix-card">
      <div className="pat-an-card__title">
        <span>Quem pode o quê · perfil × módulo</span>
        <small>pela definição atual de cada perfil</small>
      </div>
      {body}
    </section>
  );
}

// ── Faixa de filtro: nomeia cada filtro e cada um sai com um clique ───────────
export type ActiveFilterChip = { readonly id: string; readonly label: string; readonly onClear: () => void };

export function UsersFilterChips({ chips }: { readonly chips: readonly ActiveFilterChip[] }) {
  if (chips.length === 0) return null;
  return (
    <div className="pat-filtro-chip-bar users-filter-bar" role="status" aria-live="polite">
      {chips.map((chip) => (
        <div key={chip.id} className="pat-filtro-chip" data-filtro-ativo={chip.id}>
          <span>{`Filtro: ${chip.label}`}</span>
          <button type="button" aria-label={`Remover o filtro ${chip.label}`} onClick={chip.onClear}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
