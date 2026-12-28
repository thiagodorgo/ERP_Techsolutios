import { AlertTriangle, CheckCircle2, Eye, Inbox } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Button, Modal, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { LegacyHoldsTable, type LegacyHoldDecision } from "../components/LegacyHoldsTable";
import { legacyHoldIssueLabel } from "../legacy-archive.labels";
import { resolveLegacyImportIssue } from "../legacy-archive.service";
import type { LegacyImportIssue } from "../legacy-archive.types";
import { useLegacyHolds } from "../useLegacyHolds";

// B-LEG-M14-08 — T6 Área de espera (fila de decisão humana). Lista `GET /legacy-import/issues` e decide por
// `POST /legacy-import/issues/:id/resolve` (state=accepted|resolved + resolution_note obrigatório). NUNCA mostra
// payload pessoal: nem a chave de origem. Um detalhe aberto por vez.

type CardFilter = "open" | "blocking" | "review" | "decided";

// Cada cartão conta o que a lista carregada já tem e, clicado, filtra por essa mesma regra.
const CARDS = [
  { key: "open", label: "Abertas", icon: Inbox, color: "var(--color-status-info)", bg: "var(--surface-panel-muted)", match: (issue: LegacyImportIssue) => issue.state === "open" },
  { key: "blocking", label: "Bloqueantes", icon: AlertTriangle, color: "var(--color-status-danger)", bg: "var(--surface-panel-muted)", match: (issue: LegacyImportIssue) => issue.state === "open" && issue.severity === "blocking" },
  { key: "review", label: "Para revisão", icon: Eye, color: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)", match: (issue: LegacyImportIssue) => issue.state === "open" && issue.severity === "review" },
  { key: "decided", label: "Decididas", icon: CheckCircle2, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)", match: (issue: LegacyImportIssue) => issue.state !== "open" },
] as const;
export function LegacyHoldsPage() {
  const { permissions } = usePermissions();
  const canResolve = permissions.includes("legacy_import:hold_resolve");
  const { data, loading, refresh, context } = useLegacyHolds();

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [action, setAction] = useState<{ readonly issue: LegacyImportIssue; readonly decision: LegacyHoldDecision } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<CardFilter | null>(null);

  // §7 — a releitura falhou depois de uma leitura boa da mesma organização: a lista continua, com o aviso de atraso.
  // Acesso negado (403) nunca reaproveita o que havia na tela.
  const lastGood = useRef<{ readonly tenantId?: string; readonly issues: readonly LegacyImportIssue[]; readonly at: string } | null>(null);
  if (data.source === "api" && lastGood.current?.issues !== data.issues) lastGood.current = { tenantId: context.tenantId, issues: data.issues, at: new Date().toISOString() };
  const kept = data.source === "fallback" && lastGood.current?.tenantId === context.tenantId ? lastGood.current : null;
  const stale = kept !== null && kept.issues.length > 0;
  const issues = stale ? kept.issues : data.issues;
  const forbidden = data.source === "forbidden";
  const failed = data.source === "fallback" && !stale;
  const ready = !loading && !forbidden && !failed;

  const rows = useMemo(() => {
    const match = CARDS.find((card) => card.key === filter)?.match;
    const shown = match ? issues.filter(match) : issues;
    return [...shown.filter((issue) => issue.state === "open"), ...shown.filter((issue) => issue.state !== "open")];
  }, [issues, filter]);

  const submit = async () => {
    if (!action || !note.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      await resolveLegacyImportIssue(context, action.issue.id, { state: action.decision, resolutionNote: note.trim() });
      setAction(null);
      setNote("");
      setExpandedId(null);
      await refresh();
    } catch {
      setMessage("Não foi possível registrar a decisão. Recarregue e tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  const onDecide = (issue: LegacyImportIssue, decision: LegacyHoldDecision) => {
    setAction({ issue, decision });
    setNote("");
    setMessage(null);
  };

  return (
    <section className="page-stack">
      <PageHeader kicker="MIGRAÇÃO" title="Área de espera" subtitle="Itens da migração que esperam uma decisão: nada é descartado, e cada decisão leva um motivo." />

      {stale ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {!forbidden ? (
        <div className="pat-kpi-row pat-kpi-row--4 pat-kpi-row--patios">
          {CARDS.map((card) => (
            <KpiStatCard
              key={card.key}
              icon={card.icon}
              iconColor={card.color}
              iconBg={card.bg}
              value={ready ? issues.filter(card.match).length.toLocaleString("pt-BR") : "—"}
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

      {ready && issues.length === 0 ? <StatePanel tone="empty" title="Nenhuma pendência" detail="Nenhum item aguarda decisão humana neste lote." /> : null}

      {ready && issues.length > 0 ? (
        <>
          <FilterChip label={CARDS.find((card) => card.key === filter)?.label ?? null} onClear={() => setFilter(null)} />
          {rows.length === 0 ? (
            <StatePanel tone="empty" title="Nada neste recorte" detail="Nenhum item da lista se encaixa no filtro escolhido." />
          ) : (
            <LegacyHoldsTable
              issues={rows}
              expandedId={expandedId}
              onToggle={(issue) => setExpandedId((current) => (current === issue.id ? null : issue.id))}
              canResolve={canResolve}
              onDecide={onDecide}
            />
          )}
        </>
      ) : null}

      {action ? (
        <Modal title={action.decision === "accepted" ? "Aceitar no arquivo" : "Resolver pendência"} open onClose={() => setAction(null)}>
          <p><strong>{legacyHoldIssueLabel(action.issue.issueCode)}</strong> · {action.issue.sourceTable}</p>
          <textarea className="ui-input" rows={4} aria-label="Motivo da decisão" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Motivo da decisão (obrigatório)" />
          {message ? <p className="ui-alert ui-alert--danger" role="alert">{message}</p> : null}
          <div className="work-orders-actions">
            <Button type="button" variant="ghost" onClick={() => setAction(null)}>Cancelar</Button>
            <Button type="button" onClick={() => void submit()} disabled={busy || !note.trim()}>{busy ? "Registrando…" : "Registrar decisão"}</Button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
