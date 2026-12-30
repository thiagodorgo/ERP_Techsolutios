import { AlertTriangle, CheckCircle2, Eye, Inbox, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useInRouterContext } from "react-router-dom";

import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Button, ErrorState, Modal, Skeleton } from "../../../components/ui";
import { resolveFrontendRoles } from "../../auth/auth.adapter";
import { ApiError } from "../../../services/api/client";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { ReactivationDialog } from "../components/ReactivationDialog";
import { LegacyArchiveDetail } from "../components/LegacyArchiveDetail";
import { LegacyCriteriaWindowModal, groupCompletableLegacyHolds } from "../components/LegacyCriteriaWindowModal";
import { LegacyPullYardModal } from "../components/LegacyPullYardModal";
import { LegacyHoldsTable, type LegacyHoldDecision } from "../components/LegacyHoldsTable";
import { legacyHoldIssueLabel, legacyHoldReasonLabel, legacyHoldRefusal, legacyHoldSourceLabel } from "../legacy-archive.labels";
import { LEGACY_RECONCILIATION_PERMISSIONS, reconciliationPath } from "../legacy-reconciliation.service";
import { getLegacyArchiveRecord, resolveLegacyImportIssue, type LegacyArchiveRecordLookup } from "../legacy-archive.service";
import type { LegacyHoldsFilter, LegacyImportIssue, LegacyHoldsData } from "../legacy-archive.types";
import { legacyScreenOfSource } from "../legacy-archive.types";
import { useLegacyHolds } from "../useLegacyHolds";
import { SCREEN_PERMISSIONS } from "./views/legacy-archive.view-model";

// B-LEG-M14-08 — T6 Área de espera (fila de decisão humana). Lista `GET /legacy-import/issues` e decide por
// `POST /legacy-import/issues/:id/resolve` (state=accepted|resolved + resolution_note obrigatório). NUNCA mostra
// payload pessoal: nem a chave de origem. Um detalhe aberto por vez.
//
// B-GRV-CARGA-EXCLUIDOS F5 — os cartões de motivo mostram OS TOTAIS DO SERVIDOR (`summary.byCode`; nada é contado
// nem somado na tela, D-007) e o clique FILTRA NO SERVIDOR (`issue_code` na query da mesma lista); o segundo clique
// no cartão ativo limpa o filtro. Os números da última carga vêm de `summary.lastLoad` — nulo é INDISPONÍVEL ("—"),
// nunca zero. Sem a chave `summary` na resposta (ator com recorte de pátio), nenhum cartão aparece. O vínculo
// "Abrir no arquivo" usa o ID opaco (`archiveRecordId`) com a leitura autorizada pelo mesmo predicado da rota do
// servidor (`legacy_archive:read` + a chave da tela da origem); o registro abre no detalhe existente do módulo.

type CardFilter = "open" | "blocking" | "review" | "decided";

const SOURCES = [
  { key: "all", label: "Todas" },
  { key: "patios", label: "Pátios" },
  { key: "usuarios", label: "Usuários" },
  { key: "others", label: "Outras origens" },
] as const;

// Os totais dos cartões e da lista vêm da mesma consulta ao servidor.
const CARDS = [
  { key: "open", label: "Abertas", icon: Inbox, color: "var(--color-status-info)", bg: "var(--surface-panel-muted)" },
  { key: "blocking", label: "Bloqueantes", icon: AlertTriangle, color: "var(--color-status-danger)", bg: "var(--surface-panel-muted)" },
  { key: "review", label: "Para revisão", icon: Eye, color: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" },
  { key: "decided", label: "Decididas", icon: CheckCircle2, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" },
] as const;
export function LegacyHoldsPage({ completionBatchId }: { readonly completionBatchId?: string } = {}) {
  const { permissions } = usePermissions();
  const { session } = useAuth();
  const backendRoles = session?.user.backendRoles;
  const roles = backendRoles ? resolveFrontendRoles(backendRoles) : session?.user.roles;
  const canResolveHolds = ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"]
    .every((permission) => permissions.includes(permission));
  // Puxar o pátio e completar cadastro pedem o mesmo papel e a mesma chave da rota da carga; o servidor decide de novo.
  const canRunLoad = Boolean(
    (backendRoles?.includes("tenant_admin") && permissions.includes("legacy_import:run")) ||
    (backendRoles?.includes("platform_admin") && permissions.includes("platform:legacy-import:run")),
  );
  const canCompleteHolds = canResolveHolds && canRunLoad;
  const canReconcile = permissions.includes("payouts:reconcile") && !roles?.includes("Super Admin");
  const canResolve = (issue: LegacyImportIssue) =>
    canResolveHolds && (issue.issueCode !== "M05_E02" || canReconcile);
  // M11-09b — contas antigas: as mesmas chaves da rota e só o administrador da empresa. O servidor decide de novo.
  const canSeeAccounts = session?.user.backendRoles?.includes("tenant_admin") === true
    && permissions.includes("legacy_import:read") && permissions.includes("legacy_import:read_holds");
  const canSeeAudit = permissions.includes("audit.read") || permissions.includes("audit:read");
  const inRouter = useInRouterContext();
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [pullOpen, setPullOpen] = useState(false);
  const [, setLoadRound] = useState(0);
  const [filterOpen, setFilterOpen] = useState(false);
  const [activeIssueCode, setActiveIssueCode] = useState<string | null>(null);
  const [filter, setFilter] = useState<CardFilter | null>(null);
  const [source, setSource] = useState<typeof SOURCES[number]["key"]>("all");
  const holdsFilter = useMemo<LegacyHoldsFilter>(() => ({
    batchId: completionBatchId, issueCode: activeIssueCode ?? undefined, origin: source, situation: filter ?? undefined,
  }), [activeIssueCode, completionBatchId, source, filter]);
  const { data, loading, refresh, context, matchingOrganization } = useLegacyHolds(holdsFilter);
  const [completion, setCompletion] = useState<{ readonly issues: readonly LegacyImportIssue[]; readonly batch: boolean; readonly owner: typeof context } | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [action, setAction] = useState<{ readonly issue: LegacyImportIssue; readonly decision: LegacyHoldDecision } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [archive, setArchive] = useState<{ readonly issue: LegacyImportIssue; readonly lookup: LegacyArchiveRecordLookup | null } | null>(null);
  // Uma falha de releitura só reaproveita a última resposta da mesma organização e dos mesmos filtros.
  const lastGood = useRef<{ owner: typeof context; filter: LegacyHoldsFilter; data: LegacyHoldsData; at: string } | null>(null);
  if (data.source === "api" && lastGood.current?.data !== data) {
    lastGood.current = { owner: context, filter: holdsFilter, data, at: new Date().toISOString() };
  }
  const good = lastGood.current;
  const kept = data.source === "fallback" && good?.owner === context && good.filter === holdsFilter ? good : null;
  const stale = kept !== null && kept.data.issues.length > 0;
  const { issues: rows, summary, view } = stale ? kept.data : data;
  const forbidden = data.source === "forbidden";
  const failed = data.source === "fallback" && !stale;
  const ready = !loading && !forbidden && !failed;
  const filtered = source !== "all" || filter !== null || activeIssueCode !== null;

  // O mesmo predicado da rota do servidor (`GET /legacy-archive/records/:recordId`): a chave do módulo e a chave da
  // tela da origem. Sem tela para a origem, sem leitura — o vínculo não aparece (sem permissão, não aparece).
  const canOpenArchive = useCallback(
    (issue: LegacyImportIssue) => {
      if (!permissions.includes("legacy_archive:read")) return false;
      const screen = legacyScreenOfSource(issue.sourceTable);
      return screen !== null && permissions.includes(SCREEN_PERMISSIONS[screen]);
    },
    [permissions],
  );

  const openArchive = async (issue: LegacyImportIssue) => {
    const screen = issue.archiveRecordId !== null ? legacyScreenOfSource(issue.sourceTable) : null;
    if (issue.archiveRecordId === null || screen === null) return;
    setArchive({ issue, lookup: null });
    const lookup = await getLegacyArchiveRecord(context, { recordId: issue.archiveRecordId, screen, sourceTable: issue.sourceTable });
    // A resposta tardia de um vínculo fechado/ trocado não reabre a janela: só aplica com o mesmo item pedido.
    setArchive((current) => (current !== null && current.issue.id === issue.id ? { issue, lookup } : current));
  };

  const submit = async () => {
    if (!action || !canResolve(action.issue) || !note.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      await resolveLegacyImportIssue(context, action.issue.id, { state: action.decision, resolutionNote: note.trim() });
      setAction(null);
      setNote("");
      setExpandedId(null);
      await refresh();
    } catch (failure) {
      setMessage(legacyHoldRefusal(failure instanceof ApiError ? failure.reason : undefined));
    } finally {
      setBusy(false);
    }
  };

  const onDecide = (issue: LegacyImportIssue, decision: LegacyHoldDecision) => {
    if (!canResolve(issue)) return;
    setAction({ issue, decision });
    setNote("");
    setMessage(null);
  };

  const canComplete = (issue: LegacyImportIssue) => canCompleteHolds && issue.state === "open" &&
    (issue.completion?.kind === "yard" ? permissions.includes("yard:create")
      : issue.completion?.kind === "user" && permissions.includes("users.manage"));
  const completable = ready && !stale ? rows.filter(canComplete) : [];
  const canCompleteBatch = groupCompletableLegacyHolds(completable).some((group) => group.length > 1);
  const automaticWindow = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!completionBatchId || automaticWindow.current === completionBatchId) return;
    const pending = completable.filter(({ importBatchId }) => importBatchId === completionBatchId);
    const first = pending[0];
    if (!first) return;
    automaticWindow.current = completionBatchId;
    const batch = groupCompletableLegacyHolds(pending).some((group) => group.length > 1);
    setCompletion({ issues: batch ? pending : [first], batch, owner: context });
  }, [completable, completionBatchId, context]);

  // O filtro anterior esconderia as pendências da carga nova. A mesma carga retomada reabre a janela depois da releitura.
  const onLoaded = (completionPath: string | undefined) => {
    setActiveIssueCode(null);
    setFilter(null);
    setSource("all");
    const sameBatch = completionBatchId !== undefined && completionPath?.endsWith("=" + completionBatchId) === true;
    if (completionPath && !sameBatch) return;
    void refresh().then(() => {
      if (!sameBatch) return;
      automaticWindow.current = undefined;
      setLoadRound((round) => round + 1);
    });
  };

  return (
    <section className="page-stack legacy-holds-page" data-aparencia="A">
      <PageHeader kicker="ADMINISTRAÇÃO" title="Área de espera" subtitle="Confira as pendências da migração e complete os cadastros que podem entrar."
        actions={(
          <>
            {ready && summary && (summary.byCode.length > 0 || activeIssueCode) ? (
              <button type="button" className="pat-btn" aria-expanded={filterOpen} onClick={() => setFilterOpen((open) => !open)}>
                <SlidersHorizontal size={15} /> Filtrar{activeIssueCode ? " (1)" : ""}
              </button>
            ) : null}
            {canSeeAccounts ? <button type="button" className="pat-btn" onClick={() => setAccountsOpen(true)}>Contas antigas</button> : null}
            {canRunLoad && inRouter ? <button type="button" className="pat-btn" onClick={() => setPullOpen(true)}>Puxar pátio</button> : null}
            {canCompleteBatch ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => setCompletion({ issues: completable, batch: true, owner: context })}>
                Completar em lote
              </button>
            ) : null}
          </>
        )} />
      {filterOpen && ready && summary && (summary.byCode.length > 0 || activeIssueCode) ? (
        <div className="pat-filter-card legacy-holds-filter">
          <label>
            Motivo
            <select className="ui-input" value={activeIssueCode ?? ""} onChange={(event) => {
              setActiveIssueCode(event.target.value || null);
              setExpandedId(null);
            }}>
              <option value="">Todos</option>
              {summary.byCode.map(({ issueCode, count }) => <option key={issueCode} value={issueCode}>{legacyHoldIssueLabel(issueCode)} ({count})</option>)}
            </select>
          </label>
          <dl className="legacy-holds-load">
            <div><dt>Em processo</dt><dd>{summary.lastLoad?.processes ?? "—"}</dd></div>
            <div><dt>Em espera</dt><dd>{summary.lastLoad?.waiting ?? "—"}</dd></div>
            <div><dt>Excluídos</dt><dd>{summary.lastLoad?.excluded ?? "—"}</dd></div>
            <div><dt>Não identificados</dt><dd>{summary.lastLoad ? summary.unidentifiedVehicles : "—"}</dd></div>
          </dl>
        </div>
      ) : null}

      {stale ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {!forbidden ? (
        <div className="pat-kpi-row pat-kpi-row--4 legacy-holds-kpis">
          {CARDS.map((card) => (
            <KpiStatCard
              key={card.key}
              icon={card.icon}
              iconColor={card.color}
              iconBg={card.bg}
              value={ready && view ? view[card.key].toLocaleString("pt-BR") : "—"}
              label={card.label}
              pressed={filter === card.key}
              onClick={() => {
                setFilter((current) => (current === card.key ? null : card.key));
                setExpandedId(null);
              }}
            />
          ))}
        </div>
      ) : null}

      {loading ? <Skeleton lines={8} /> : null}

      {!loading && forbidden ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar a área de espera da migração." />
      ) : null}

      {!loading && failed ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar a área de espera"
          detail="A consulta ao servidor falhou. Nada foi alterado. Tente de novo em instantes."
          actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />}
        />
      ) : null}

      {ready && !filtered && rows.length === 0 ? <StatePanel tone="empty" title="Nenhuma pendência" detail={activeIssueCode !== null ? "Nenhuma pendência com este motivo no alcance da sua consulta." : "Nenhum item aguarda decisão humana neste lote."} /> : null}

      {ready && (rows.length > 0 || filtered) ? (
        <div className="legacy-holds-list">
          <div className="legacy-holds-toolbar">
            <div className="pat-os-tabs" role="group" aria-label="Origem da pendência">
              {SOURCES.map(({ key, label }) => (
                <button type="button" key={key} className={source === key ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} aria-pressed={source === key}
                  onClick={() => { setSource(key); setExpandedId(null); }}>
                  {label}
                </button>
              ))}
            </div>
            <label>
              Situação
              <select className="ui-input" value={filter ?? ""} onChange={(event) => {
                setFilter(CARDS.find(({ key }) => key === event.target.value)?.key ?? null);
                setExpandedId(null);
              }}>
                <option value="">Todas</option>
                {CARDS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            {view ? <span>{view.total} {view.total === 1 ? "pendência" : "pendências"}</span> : null}
          </div>
          <FilterChip label={CARDS.find((card) => card.key === filter)?.label ?? null} onClear={() => setFilter(null)} />
          {rows.length === 0 ? (
            <StatePanel tone="empty" title="Nada neste recorte" detail="Nenhum item da lista se encaixa no filtro escolhido." />
          ) : (
            <LegacyHoldsTable
              issues={rows}
              expandedId={expandedId}
              onToggle={(issue) => setExpandedId((current) => (current === issue.id ? null : issue.id))}
              canResolve={canResolve}
              canComplete={(issue) => completable.includes(issue)}
              onComplete={(issue) => setCompletion({ issues: [issue], batch: false, owner: context })}
              onDecide={onDecide}
              onOpenArchive={(issue) => void openArchive(issue)}
              canOpenArchive={canOpenArchive}
              renderReconciliation={matchingOrganization && data.source === "api" && data.summary && inRouter
                && LEGACY_RECONCILIATION_PERMISSIONS.every((permission) => permissions.includes(permission))
                ? (issue) => issue.sourceTable.startsWith("m04fin__") && issue.importBatchId
                  ? <Link className="pat-btn" to={reconciliationPath(issue.importBatchId)}>Ver conciliação da carga</Link>
                  : null
                : undefined}
              renderAudit={canSeeAudit && inRouter ? (issue) => (issue.resolvedBy
                ? <Link className="pat-link" to={`/audit?actorId=${encodeURIComponent(issue.resolvedBy)}`}>Ver o histórico de quem decidiu</Link>
                : "Sem autor registrado") : undefined}
            />
          )}
        </div>
      ) : null}

      {completion && completion.owner === context && completion.issues.every(canComplete) && !forbidden ? (
        <LegacyCriteriaWindowModal
          key={completion.issues.map((issue) => issue.id).join(",")}
          context={context}
          issues={completion.issues}
          batch={completion.batch}
          onClose={() => setCompletion(null)}
          onSaved={() => void refresh()}
        />
      ) : null}

      {action ? (
        <Modal title={action.decision === "accepted" ? "Aceitar no arquivo" : "Resolver pendência"} size="lg" open onClose={() => setAction(null)}>
          <div className="legacy-criteria-form">
            <div className="legacy-criteria-fields">
              <DetailProp label="Origem">{legacyHoldSourceLabel(action.issue.sourceTable)}</DetailProp>
              <DetailProp label="Ocorrência">{legacyHoldIssueLabel(action.issue.issueCode)}</DetailProp>
              <DetailProp label="Pendência">{legacyHoldReasonLabel(action.issue.reason)}</DetailProp>
            </div>
            <label>
              Motivo da decisão (obrigatório)
              <textarea className="ui-input" rows={3} aria-label="Motivo da decisão" value={note} onChange={(event) => setNote(event.target.value)} />
            </label>
            {message ? <p className="ui-alert ui-alert--danger" role="alert">{message}</p> : null}
            <div className="legacy-criteria-actions">
              <Button type="button" variant="secondary" onClick={() => setAction(null)}>Cancelar</Button>
              <Button type="button" onClick={() => void submit()} disabled={busy || !note.trim()}>{busy ? "Registrando…" : "Registrar decisão"}</Button>
            </div>
          </div>
        </Modal>
      ) : null}

      {pullOpen && canRunLoad ? (
        <LegacyPullYardModal context={context} onClose={() => setPullOpen(false)} onLoaded={onLoaded} />
      ) : null}

      {accountsOpen && canSeeAccounts && session ? (
        <ReactivationDialog context={context} actorId={session.user.id} canApprove={canResolveHolds} onClose={() => setAccountsOpen(false)} />
      ) : null}

      {archive ? (
        <Modal title="Registro no arquivo" open onClose={() => setArchive(null)}>
          {archive.lookup === null ? <Skeleton lines={4} /> : null}
          {archive.lookup?.source === "api" ? <LegacyArchiveDetail key={archive.lookup.record.id} record={archive.lookup.record} /> : null}
          {archive.lookup !== null && archive.lookup.source === "forbidden" ? (
            <ErrorState title="Acesso não permitido" detail="Seu perfil não tem permissão para ler este registro no arquivo do sistema antigo." />
          ) : null}
          {archive.lookup !== null && archive.lookup.source !== "api" && archive.lookup.source !== "forbidden" ? (
            <Alert title="Não foi possível abrir o registro no arquivo" tone="warning">
              <Button type="button" size="sm" variant="secondary" onClick={() => void openArchive(archive.issue)}>Tentar novamente</Button>
            </Alert>
          ) : null}
        </Modal>
      ) : null}
    </section>
  );
}
