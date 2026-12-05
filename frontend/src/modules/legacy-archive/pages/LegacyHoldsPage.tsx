import { useMemo, useState } from "react";

import { Alert, Button, EmptyState, ErrorState, Modal, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { LegacyHoldsTable, type LegacyHoldDecision } from "../components/LegacyHoldsTable";
import { legacyHoldIssueLabel } from "../legacy-archive.labels";
import { resolveLegacyImportIssue } from "../legacy-archive.service";
import type { LegacyImportIssue } from "../legacy-archive.types";
import { useLegacyHolds } from "../useLegacyHolds";

// B-LEG-M14-08 — T6 Área de espera (fila de decisão humana). Lista `GET /legacy-import/issues` e decide por
// `POST /legacy-import/issues/:id/resolve` (state=accepted|resolved + resolution_note obrigatório). NUNCA mostra
// payload pessoal: a chave de origem já chega opaca (`source_key_ref`). Um detalhe aberto por vez.
export function LegacyHoldsPage() {
  const { permissions } = usePermissions();
  const canResolve = permissions.includes("legacy_import:hold_resolve");
  const { data, loading, refresh, context } = useLegacyHolds();

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [action, setAction] = useState<{ readonly issue: LegacyImportIssue; readonly decision: LegacyHoldDecision } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const openIssues = useMemo(() => data.issues.filter((issue) => issue.state === "open"), [data.issues]);
  const resolvedIssues = useMemo(() => data.issues.filter((issue) => issue.state !== "open"), [data.issues]);

  const rows = useMemo(() => [...openIssues, ...resolvedIssues], [openIssues, resolvedIssues]);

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
    <section className="page-stack work-orders-page">
      <header className="page-heading">
        <span>Migração</span>
        <h1>Área de espera</h1>
        <p>Itens da migração que esperam uma decisão: nada é descartado, e cada decisão leva um motivo.</p>
      </header>

      {loading ? <Skeleton lines={8} /> : null}

      {!loading && data.source === "forbidden" ? (
        <ErrorState title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar a área de espera da migração." />
      ) : null}

      {!loading && data.source === "fallback" ? (
        <Alert title="Não foi possível carregar a área de espera" tone="warning">
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>Tentar novamente</Button>
        </Alert>
      ) : null}

      {!loading && data.source !== "forbidden" && data.source !== "fallback" && rows.length === 0 ? (
        <EmptyState title="Nenhuma pendência" detail="Nenhum item aguarda decisão humana neste lote." />
      ) : null}

      {!loading && data.source !== "forbidden" && data.source !== "fallback" && rows.length > 0 ? (
        <LegacyHoldsTable
          issues={rows}
          expandedId={expandedId}
          onToggle={(issue) => setExpandedId((current) => (current === issue.id ? null : issue.id))}
          canResolve={canResolve}
          onDecide={onDecide}
        />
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
