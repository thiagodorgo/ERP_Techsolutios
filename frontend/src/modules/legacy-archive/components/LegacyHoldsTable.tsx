import type { ReactNode } from "react";

import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { Badge, Button } from "../../../components/ui";
import { formatErpInstant, LEGACY_HOLD_SEVERITY_LABELS, LEGACY_HOLD_STATE_LABELS, legacyHoldIssueLabel, legacyHoldReasonLabel } from "../legacy-archive.labels";
import type { LegacyImportIssue } from "../legacy-archive.types";

export type LegacyHoldDecision = "resolved" | "accepted";

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

// B-LEG-M14-08 — detalhe da pendência, aberto logo abaixo da linha (D-PADRAO-BLOCOS-CLICAVEIS). As ações de decisão
// só aparecem para pendência aberta e para quem tem `legacy_import:hold_resolve`; o backend continua decidindo.
export function LegacyHoldDetail({
  issue,
  canResolve,
  onDecide,
}: {
  readonly issue: LegacyImportIssue;
  readonly canResolve: boolean;
  readonly onDecide: (issue: LegacyImportIssue, decision: LegacyHoldDecision) => void;
}) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <Field label="Código da pendência">{issue.id}</Field>
          <Field label="Motivo">{(issue.sourceTable === "veiculos" ? legacyHoldReasonLabel(issue.reason) : issue.reason)}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <Field label="Criada em">{formatErpInstant(issue.createdAt)}</Field>
          <Field label="Decisão">{issue.resolutionNote ?? "—"}</Field>
          {issue.resolvedAt ? <Field label="Decidida em">{formatErpInstant(issue.resolvedAt)}</Field> : null}
        </div>
      </div>
      {issue.state === "open" && canResolve ? (
        <div className="work-orders-actions">
          <Button type="button" variant="secondary" onClick={() => onDecide(issue, "accepted")}>
            Aceitar no arquivo
          </Button>
          <Button type="button" onClick={() => onDecide(issue, "resolved")}>
            Resolver
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// B-LEG-M14-08 — lista da área de espera na biblioteca (`DenseTable` com `renderDetail`, o mesmo componente da T1 e da
// tela-modelo): linha de uma altura sem botão; clique, Enter ou Espaço abre o detalhe embaixo; Escape fecha; um por vez.
export function LegacyHoldsTable({
  issues,
  expandedId,
  onToggle,
  canResolve,
  onDecide,
}: {
  readonly issues: readonly LegacyImportIssue[];
  readonly expandedId: string | null;
  readonly onToggle: (issue: LegacyImportIssue) => void;
  readonly canResolve: boolean;
  readonly onDecide: (issue: LegacyImportIssue, decision: LegacyHoldDecision) => void;
}) {
  const columns: DenseColumn<LegacyImportIssue>[] = [
    { key: "sourceTable", header: "Origem", render: (issue) => <strong>{issue.sourceTable}</strong> },
    { key: "issueCode", header: "Ocorrência", render: (issue) => legacyHoldIssueLabel(issue.issueCode) },
    {
      key: "severity",
      header: "Gravidade",
      render: (issue) => (
        <Badge tone={issue.severity === "blocking" ? "danger" : issue.severity === "review" ? "warning" : "info"}>
          {LEGACY_HOLD_SEVERITY_LABELS[issue.severity]}
        </Badge>
      ),
    },
    {
      key: "state",
      header: "Situação",
      render: (issue) => (
        <Badge tone={issue.state === "open" ? "warning" : "success"}>{LEGACY_HOLD_STATE_LABELS[issue.state]}</Badge>
      ),
    },
  ];

  return (
    <DenseTable
      columns={columns}
      rows={issues}
      keyForRow={(issue) => issue.id}
      sort={null}
      onSort={() => {}}
      onRowClick={onToggle}
      expandedKey={expandedId}
      renderDetail={(issue) => <LegacyHoldDetail issue={issue} canResolve={canResolve} onDecide={onDecide} />}
      cellTitle={(issue, columnKey) => (columnKey === "issueCode" ? (issue.sourceTable === "veiculos" ? legacyHoldReasonLabel(issue.reason) : issue.reason) : undefined)}
    />
  );
}
