import { useMemo, useState } from "react";

import { Alert, Badge, Button, EmptyState, ErrorState, Modal, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { resolveLegacyImportIssue } from "../legacy-archive.service";
import type { LegacyImportIssue } from "../legacy-archive.types";
import { useLegacyHolds } from "../useLegacyHolds";

const SEVERITY_LABELS: Readonly<Record<LegacyImportIssue["severity"], string>> = {
  blocking: "Bloqueante",
  review: "Revisão",
  info: "Informativa",
};

const STATE_LABELS: Readonly<Record<LegacyImportIssue["state"], string>> = {
  open: "Aberta",
  resolved: "Resolvida",
  accepted: "Aceita no arquivo",
  promoted: "Promovida",
};

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("pt-BR", { timeZone: "UTC" });
}

// B-LEG-M14-08 — T6 Área de espera (fila de decisão humana). Lista `GET /legacy-import/issues` e decide por
// `POST /legacy-import/issues/:id/resolve` (state=accepted|resolved + resolution_note obrigatório). NUNCA mostra
// payload pessoal: a chave de origem já chega opaca (`source_key_ref`). Um detalhe aberto por vez.
export function LegacyHoldsPage() {
  const { permissions } = usePermissions();
  const canResolve = permissions.includes("legacy_import:hold_resolve");
  const { data, loading, refresh, context } = useLegacyHolds();

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [action, setAction] = useState<{ readonly issue: LegacyImportIssue; readonly decision: "resolved" | "accepted" } | null>(null);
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

  const renderDetail = (issue: LegacyImportIssue) => (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <p><strong>Motivo</strong> {issue.reason}</p>
          <p><strong>Chave de origem</strong> {issue.sourceKeyRef}</p>
        </div>
        <div className="pat-ab-detail-col">
          <p><strong>Criada em</strong> {formatWhen(issue.createdAt)}</p>
          <p><strong>Resolução</strong> {issue.resolutionNote ?? "—"}</p>
        </div>
      </div>
      {issue.state === "open" && canResolve ? (
        <div className="work-orders-actions">
          <Button type="button" variant="secondary" onClick={() => { setAction({ issue, decision: "accepted" }); setNote(""); setMessage(null); }}>
            Aceitar no arquivo
          </Button>
          <Button type="button" onClick={() => { setAction({ issue, decision: "resolved" }); setNote(""); setMessage(null); }}>
            Resolver
          </Button>
        </div>
      ) : null}
    </div>
  );

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading">
        <span>Migração</span>
        <h1>Área de espera</h1>
        <p>Fila de decisão humana da migração: o dado sujo nunca é descartado — cada item espera uma decisão com motivo.</p>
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
        <div className="ui-table-wrap">
          <table className="pat-ab-table">
            <thead>
              <tr>
                <th>Tabela</th>
                <th>Código</th>
                <th>Chave opaca</th>
                <th>Severidade</th>
                <th>Situação</th>
                <th aria-label="Abrir detalhe" />
              </tr>
            </thead>
            <tbody>
              {rows.map((issue) => (
                <tr key={issue.id} className="pat-ab-row" tabIndex={0} data-row-key={issue.id} aria-expanded={expandedId === issue.id} onClick={() => setExpandedId((current) => (current === issue.id ? null : issue.id))} onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setExpandedId((current) => (current === issue.id ? null : issue.id)); }
                  else if (event.key === "Escape" && expandedId === issue.id) { event.preventDefault(); setExpandedId(null); }
                }}>
                  <td><strong>{issue.sourceTable}</strong></td>
                  <td>{issue.issueCode}</td>
                  <td title={issue.sourceKeyRef}>{issue.sourceKeyRef}</td>
                  <td><Badge tone={issue.severity === "blocking" ? "danger" : issue.severity === "review" ? "warning" : "info"}>{SEVERITY_LABELS[issue.severity]}</Badge></td>
                  <td><Badge tone={issue.state === "open" ? "warning" : "success"}>{STATE_LABELS[issue.state]}</Badge></td>
                  <td style={{ textAlign: "right" }}><span className="pat-chevron-icon" aria-hidden="true">‹</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {action ? (
        <Modal title={action.decision === "accepted" ? "Aceitar no arquivo" : "Resolver pendência"} open onClose={() => setAction(null)}>
          <p><strong>{action.issue.issueCode}</strong> · {action.issue.sourceTable}</p>
          <textarea className="ui-input" rows={4} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Motivo da decisão (obrigatório)" />
          {message ? <p className="ui-alert ui-alert--danger">{message}</p> : null}
          <div className="work-orders-actions">
            <Button type="button" variant="ghost" onClick={() => setAction(null)}>Cancelar</Button>
            <Button type="button" onClick={() => void submit()} disabled={busy || !note.trim()}>{busy ? "Registrando…" : "Registrar decisão"}</Button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
