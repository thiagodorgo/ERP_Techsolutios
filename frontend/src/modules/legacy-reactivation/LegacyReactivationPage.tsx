import { CalendarCheck, CalendarX, Inbox } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DenseTable, type DenseColumn } from "../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../components/patterns";
import { Alert, Button, Skeleton } from "../../components/ui";
import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { usePermissions } from "../../providers/PermissionProvider";
import { ApiError } from "../../services/api/client";
import { formatErpInstant } from "../legacy-archive/legacy-archive.labels";
import { reactivationPermissionLabel, reactivationReasonLabel, reactivationRoleLabel } from "./reactivation.labels";
import {
  approveReactivation,
  getReactivationSheet,
  INVITATION_LABELS,
  listReactivations,
  reactivationRefusal,
  resendReactivationInvitation,
  type InvitationStatus,
  type PermissionDecision,
  type ReactivationContext,
  type ReactivationItem,
  type ReactivationSheet,
} from "./reactivation.service";

// M11-09 — reativação de contas do sistema antigo. Uma ficha por vez, aberta logo abaixo da linha. Nada nasce aprovado:
// cada permissão é decidida à parte, os pátios são escolhidos e o motivo é obrigatório. O servidor é a autoridade.

type Filter = "with_activity" | "without_activity" | null;

type ListState = {
  readonly items: readonly ReactivationItem[];
  readonly next: string | null;
  readonly loading: boolean;
  readonly error: "forbidden" | "failed" | null;
  readonly loadedAt: string | null;
};

type Outcome = { readonly id: string; readonly name: string; readonly status: InvitationStatus };

export function LegacyReactivationPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // Trocar de organização remonta a tela: nada de uma organização (ficha, escolhas, aviso) passa para a outra.
  const context = useMemo<ReactivationContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );
  return <Reactivations key={activeContext?.tenantId ?? "-"} context={context} />;
}

function Reactivations({ context }: { readonly context: ReactivationContext }) {
  const { permissions } = usePermissions();
  const canResolve = permissions.includes("legacy_import:hold_resolve");
  const [list, setList] = useState<ListState>({ items: [], next: null, loading: true, error: null, loadedAt: null });
  const [filter, setFilter] = useState<Filter>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  const sequence = useRef(0);
  // O mesmo identificador vale até o servidor responder: repetir depois de queda de rede não envia dois convites.
  const resendId = useRef<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      const request = ++sequence.current;
      setList((current) => ({ ...current, loading: true, error: null }));
      try {
        const page = await listReactivations(context, after);
        if (request !== sequence.current) return;
        setList((current) => ({
          items: after ? [...current.items, ...page.items] : page.items,
          next: page.next,
          loading: false,
          error: null,
          loadedAt: new Date().toISOString(),
        }));
      } catch (error) {
        if (request !== sequence.current) return;
        const forbidden = error instanceof ApiError && error.status === 403;
        setList((current) => ({
          ...current,
          items: forbidden ? [] : current.items,
          loading: false,
          error: forbidden ? "forbidden" : "failed",
        }));
      }
    },
    [context],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(
    () =>
      list.items.filter((item) =>
        filter === null ? true : filter === "with_activity" ? item.last_activity_at !== null : item.last_activity_at === null,
      ),
    [list.items, filter],
  );
  const withActivity = list.items.filter((item) => item.last_activity_at !== null).length;
  const ready = !list.loading || list.items.length > 0;
  const stale = list.error === "failed" && list.items.length > 0;

  const resend = async () => {
    if (!outcome) return;
    resendId.current ??= crypto.randomUUID();
    setResending(true);
    setResendError(null);
    try {
      const { invitationStatus } = await resendReactivationInvitation(context, outcome.id, resendId.current);
      resendId.current = null;
      setOutcome({ ...outcome, status: invitationStatus });
    } catch (error) {
      if (error instanceof ApiError) resendId.current = null;
      setResendError(reactivationRefusal(error));
    } finally {
      setResending(false);
    }
  };

  const cards = [
    { key: null as Filter, label: "Aguardando revisão", value: list.items.length, icon: Inbox, color: "var(--color-status-info)" },
    { key: "with_activity" as Filter, label: "Com acesso registrado", value: withActivity, icon: CalendarCheck, color: "var(--color-status-success)" },
    { key: "without_activity" as Filter, label: "Sem acesso registrado", value: list.items.length - withActivity, icon: CalendarX, color: "var(--color-status-warning)" },
  ];

  const columns: DenseColumn<ReactivationItem>[] = [
    { key: "name", header: "Nome", width: "28%", render: (item) => <strong title={item.name ?? undefined}>{item.name ?? "Não informado"}</strong> },
    { key: "profile", header: "Nível antigo", width: "16%", render: (item) => item.legacy_profile_key ?? "Não informado" },
    { key: "activity", header: "Último acesso", width: "18%", render: (item) => (item.last_activity_at ? formatErpInstant(item.last_activity_at).split(",")[0] : "Sem registro") },
    { key: "reason", header: "Motivo do bloqueio", width: "38%", render: (item) => <span title={reactivationReasonLabel(item.reason)}>{reactivationReasonLabel(item.reason)}</span> },
  ];

  return (
    <section className="page-stack">
      <PageHeader
        kicker="MIGRAÇÃO"
        title="Contas antigas"
        subtitle="Contas bloqueadas do sistema antigo. Cada uma é revista e aprovada individualmente."
      />

      {outcome ? (
        <Alert title={`${outcome.name}: ${INVITATION_LABELS[outcome.status]}`} tone={outcome.status === "sent" ? "info" : "warning"}>
          {resendError ? <span role="alert" style={{ display: "block" }}>{resendError}</span> : null}
          <span className="work-orders-actions">
            {outcome.status !== "sent" && outcome.status !== "disabled" && canResolve ? (
              <Button type="button" size="sm" variant="secondary" disabled={resending} onClick={() => void resend()}>
                {resending ? "Enviando…" : "Enviar o convite de novo"}
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="ghost" onClick={() => setOutcome(null)}>
              Fechar aviso
            </Button>
          </span>
        </Alert>
      ) : null}

      {stale && list.loadedAt ? <StaleDataBanner lastUpdatedAt={list.loadedAt} onRetry={() => void load()} /> : null}

      {list.error !== "forbidden" ? (
        <div className="pat-kpi-row pat-kpi-row--4" role="group" aria-label="Contas carregadas">
          {cards.map((card) => (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconColor={card.color}
              iconBg={`color-mix(in srgb, ${card.color} 12%, var(--surface-panel))`}
              value={ready && list.error !== "failed" ? card.value.toLocaleString("pt-BR") : "—"}
              label={card.label}
              hint={list.next ? "Entre as contas carregadas" : undefined}
              pressed={filter === card.key}
              onClick={() => {
                setFilter((current) => (current === card.key ? null : card.key));
                setOpenId(null);
              }}
            />
          ))}
        </div>
      ) : null}

      {list.loading && list.items.length === 0 ? <Skeleton lines={8} /> : null}

      {list.error === "forbidden" ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Só o administrador da empresa reativa contas do sistema antigo." />
      ) : null}

      {list.error === "failed" && list.items.length === 0 && !list.loading ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar as contas"
          detail="A consulta ao servidor falhou. Nada foi alterado."
          actions={<StatePanelAction label="Tentar novamente" onClick={() => void load()} />}
        />
      ) : null}

      {!list.loading && list.error === null && list.items.length === 0 ? (
        <StatePanel tone="empty" title="Nenhuma conta esperando" detail="Não há conta antiga bloqueada para revisar." />
      ) : null}

      {list.items.length > 0 ? (
        <>
          <FilterChip label={cards.find((card) => card.key !== null && card.key === filter)?.label ?? null} onClear={() => setFilter(null)} />
          {rows.length === 0 ? (
            <StatePanel tone="empty" title="Nada neste recorte" detail="Nenhuma conta carregada se encaixa no filtro." />
          ) : (
            <DenseTable
              columns={columns}
              rows={rows}
              keyForRow={(item) => item.id}
              sort={null}
              onSort={() => {}}
              onRowClick={(item) => setOpenId((current) => (current === item.id ? null : item.id))}
              expandedKey={openId}
              renderDetail={(item) => (
                <ReactivationDetail
                  key={item.id}
                  context={context}
                  reconciliationId={item.id}
                  canResolve={canResolve}
                  onApproved={(name, status) => {
                    setOutcome({ id: item.id, name, status });
                    setResendError(null);
                    resendId.current = null;
                    setOpenId(null);
                    void load();
                  }}
                  onStale={() => void load()}
                />
              )}
            />
          )}
          {list.next ? (
            <Button type="button" variant="secondary" disabled={list.loading} onClick={() => void load(list.next ?? undefined)}>
              {list.loading ? "Carregando…" : "Carregar mais contas"}
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function ReactivationDetail({
  context,
  reconciliationId,
  canResolve,
  onApproved,
  onStale,
}: {
  readonly context: ReactivationContext;
  readonly reconciliationId: string;
  readonly canResolve: boolean;
  readonly onApproved: (name: string, status: InvitationStatus) => void;
  readonly onStale: () => void;
}) {
  const [sheet, setSheet] = useState<ReactivationSheet | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Readonly<Record<string, PermissionDecision>>>({});
  const [yardIds, setYardIds] = useState<readonly string[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const sequence = useRef(0);

  const load = useCallback(async () => {
    const request = ++sequence.current;
    setSheet(null);
    setFailure(null);
    // Ficha nova, escolhas novas: nunca se aplica uma decisão tomada sobre a versão anterior.
    setDecisions({});
    setYardIds([]);
    try {
      const loaded = await getReactivationSheet(context, reconciliationId);
      if (request === sequence.current) setSheet(loaded);
    } catch (error) {
      if (request === sequence.current) setFailure(reactivationRefusal(error));
    }
  }, [context, reconciliationId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (failure) {
    return (
      <div className="pat-ab-detail-content">
        <Alert title="Não foi possível abrir a ficha" tone="danger">
          {failure}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={() => void load()}>
            Tentar novamente
          </Button>
        </Alert>
      </div>
    );
  }
  if (!sheet) return <div className="pat-ab-detail-content"><Skeleton lines={5} /></div>;

  const undecided = sheet.permissions.filter((key) => !decisions[key]).length;
  const allowed = sheet.permissions.filter((key) => decisions[key] === "approved").length;
  const complete = undecided === 0 && allowed > 0 && yardIds.length > 0 && reason.trim().length > 0;

  const submit = async () => {
    if (!complete || busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      const { invitationStatus } = await approveReactivation(context, reconciliationId, {
        version: sheet.version,
        reason: reason.trim(),
        yardIds,
        permissions: sheet.permissions.map((key) => ({ key, decision: decisions[key]! })),
      });
      onApproved(sheet.name, invitationStatus);
    } catch (error) {
      setRefusal(reactivationRefusal(error));
      const code = error instanceof ApiError ? error.reason : undefined;
      if (code === "legacy_user_sheet_changed") void load();
      if (code === "legacy_user_already_approved" || code === "legacy_user_not_found") onStale();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome">{sheet.name}</DetailProp>
          <DetailProp label="Nível no sistema antigo">{sheet.legacyProfile ?? "Não informado"}</DetailProp>
          <DetailProp label="Perfis sugeridos">
            {sheet.suggestedRoleKeys.length ? sheet.suggestedRoleKeys.map(reactivationRoleLabel).join(", ") : "Nenhum"}
          </DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Último acesso">{sheet.lastActivityAt ? formatErpInstant(sheet.lastActivityAt) : "Sem registro"}</DetailProp>
          <DetailProp label="Pátio no sistema antigo">{sheet.legacyYard === null ? "Não informado" : String(sheet.legacyYard)}</DetailProp>
          <DetailProp label="Setor no sistema antigo">{sheet.legacySector === null ? "Não informado" : String(sheet.legacySector)}</DetailProp>
        </div>
      </div>

      {refusal ? <Alert title="Não aprovado" tone="danger">{refusal}</Alert> : null}
      {sheet.withheldCapabilities.length > 0 ? (
        <Alert title="Há funções que esta conta não recebe de volta" tone="info">
          {sheet.withheldCapabilities.length === 1
            ? "1 função do sistema antigo fica de fora por segurança."
            : `${sheet.withheldCapabilities.length} funções do sistema antigo ficam de fora por segurança.`}
        </Alert>
      ) : null}
      {!sheet.canApprove ? (
        <Alert title="Esta conta ainda não pode ser reativada" tone="warning">
          {sheet.mappingIssue ? "O perfil antigo não tem correspondência completa no sistema novo." : "Falta informação na ficha (por exemplo, e-mail válido ou pátio)."}
        </Alert>
      ) : !canResolve ? (
        <Alert title="Somente leitura" tone="info">Seu perfil pode consultar a ficha, mas não aprovar a reativação.</Alert>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={busy} className="reactivation-form">
            <h4>Permissões — decida uma a uma</h4>
            <ul className="reactivation-perms">
              {sheet.permissions.map((key) => {
                const label = reactivationPermissionLabel(key);
                return (
                  <li key={key} title={label}>
                    <span>{label}</span>
                    <span role="radiogroup" aria-label={label} className="reactivation-perms__choice">
                      {(["approved", "denied"] as const).map((decision) => (
                        <label key={decision}>
                          <input
                            type="radio"
                            name={`${reconciliationId}:${key}`}
                            checked={decisions[key] === decision}
                            onChange={() => setDecisions((current) => ({ ...current, [key]: decision }))}
                          />{" "}
                          {decision === "approved" ? "Permitir" : "Negar"}
                        </label>
                      ))}
                    </span>
                  </li>
                );
              })}
            </ul>
            <h4>Pátios desta pessoa</h4>
            <div className="reactivation-yards">
              {sheet.yards.map((yard) => (
                <label key={yard.id}>
                  <input
                    type="checkbox"
                    checked={yardIds.includes(yard.id)}
                    onChange={() => setYardIds((current) => (current.includes(yard.id) ? current.filter((id) => id !== yard.id) : [...current, yard.id]))}
                  />
                  {yard.name}
                </label>
              ))}
            </div>
            <label className="reactivation-reason">
              <span>Motivo da reativação (obrigatório)</span>
              <textarea className="ui-input" rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
            </label>
            <div className="work-orders-actions reactivation-submit">
              <span aria-live="polite">
                {undecided > 1
                  ? `Faltam decidir ${undecided} permissões.`
                  : undecided === 1
                    ? "Falta decidir 1 permissão."
                    : `${allowed} de ${sheet.permissions.length} ${allowed === 1 ? "permitida" : "permitidas"}.`}
              </span>
              <Button type="submit" disabled={!complete || busy}>
                {busy ? "Aprovando…" : "Aprovar e enviar convite"}
              </Button>
            </div>
          </fieldset>
        </form>
      )}
    </div>
  );
}
