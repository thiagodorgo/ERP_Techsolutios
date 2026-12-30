import type { ReactNode } from "react";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp } from "../../../components/patterns";
import { Badge, Button } from "../../../components/ui";
import { formatErpInstant, isTestIssue, LEGACY_HOLD_SEVERITY_LABELS, LEGACY_HOLD_STATE_LABELS, legacyCriteriaLabel, legacyHoldSourceLabel, legacyHoldIssueLabel, legacyHoldReasonLabel } from "../legacy-archive.labels";
import type { LegacyImportIssue } from "../legacy-archive.types";

export type LegacyHoldDecision = "resolved" | "accepted";

// B-LEG-M14-08 — detalhe da pendência, aberto logo abaixo da linha (D-PADRAO-BLOCOS-CLICAVEIS). As ações de decisão
// só aparecem para pendência aberta e para quem tem `legacy_import:hold_resolve`; o backend continua decidindo.
// B-GRV-CARGA-EXCLUIDOS F5 — "Abrir no arquivo" só existe com as três verdades juntas: o ID OPACO do registro veio
// do servidor (`archiveRecordId`, nunca a chave antiga nem associação por placa), a página autorizou a leitura do
// arquivo para ESTA origem (`canOpenArchive`, o mesmo predicado da rota do servidor) e a ação foi passada. Sem o
// fato ou sem a leitura, vínculo nenhum aparece (sem permissão, não aparece — não fica desabilitado).
export function LegacyHoldDetail({
  issue,
  canResolve,
  onDecide,
  onOpenArchive,
  canOpenArchive,
  renderAudit,
  onComplete,
}: {
  readonly issue: LegacyImportIssue;
  readonly canResolve: boolean;
  readonly onComplete?: (issue: LegacyImportIssue) => void;
  readonly onDecide: (issue: LegacyImportIssue, decision: LegacyHoldDecision) => void;
  readonly onOpenArchive?: (issue: LegacyImportIssue) => void;
  readonly canOpenArchive?: (issue: LegacyImportIssue) => boolean;
  /** Ligação para a auditoria de quem decidiu; a página só a passa a quem pode ver auditoria. */
  readonly renderAudit?: (issue: LegacyImportIssue) => ReactNode;
}) {
  const archiveLinkAvailable =
    onOpenArchive !== undefined && canOpenArchive !== undefined && issue.archiveRecordId !== null && canOpenArchive(issue);
  const completion = issue.state === "open" && onComplete ? issue.completion : undefined;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <DetailProp label="Registro">{completion?.label ?? legacyHoldSourceLabel(issue.sourceTable)}</DetailProp>
          {completion?.fields.length ? <DetailProp label="Campos que faltam">{completion.fields.map(legacyCriteriaLabel).join(", ")}</DetailProp> : null}
          <DetailProp label="Motivo">{(legacyHoldReasonLabel(issue.reason))}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Criada em">{formatErpInstant(issue.createdAt)}</DetailProp>
          {isTestIssue(issue.issueCode) ? <DetailProp label="Marca">Teste — preservado e fora dos totais</DetailProp> : null}
          <DetailProp label="Decisão">{issue.resolutionNote ?? "—"}</DetailProp>
          {issue.resolvedAt ? <DetailProp label="Decidida em">{formatErpInstant(issue.resolvedAt)}</DetailProp> : null}
          {issue.state !== "open" && renderAudit ? <DetailProp label="Auditoria">{renderAudit(issue)}</DetailProp> : null}
        </div>
      </div>
      {archiveLinkAvailable || completion || (issue.state === "open" && canResolve) ? (
        <div className="work-orders-actions">
          {archiveLinkAvailable ? (
            <Button type="button" variant="ghost" onClick={() => onOpenArchive?.(issue)}>
              Abrir no arquivo
            </Button>
          ) : null}
          {completion ? (
            <Button type="button" onClick={() => onComplete?.(issue)}>Completar critérios</Button>
          ) : null}
          {issue.state === "open" && canResolve ? (
            <>
              <Button type="button" variant="secondary" onClick={() => onDecide(issue, "accepted")}>
                Aceitar no arquivo
              </Button>
              <Button type="button" variant={completion ? "secondary" : undefined} onClick={() => onDecide(issue, "resolved")}>
                Resolver
              </Button>
            </>
          ) : null}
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
  onOpenArchive,
  canOpenArchive,
  renderAudit,
  onComplete,
}: {
  readonly issues: readonly LegacyImportIssue[];
  readonly expandedId: string | null;
  readonly onToggle: (issue: LegacyImportIssue) => void;
  readonly canResolve: (issue: LegacyImportIssue) => boolean;
  readonly onComplete?: (issue: LegacyImportIssue) => void;
  readonly onDecide: (issue: LegacyImportIssue, decision: LegacyHoldDecision) => void;
  /** F5 — o vínculo ao arquivo pelo ID opaco; `canOpenArchive` é o predicado de leitura da página (rota do servidor). */
  readonly onOpenArchive?: (issue: LegacyImportIssue) => void;
  readonly canOpenArchive?: (issue: LegacyImportIssue) => boolean;
  readonly renderAudit?: (issue: LegacyImportIssue) => ReactNode;
}) {
  const columns: DenseColumn<LegacyImportIssue>[] = [
    { key: "sourceTable", header: "Origem", width: "15%", render: (issue) => legacyHoldSourceLabel(issue.sourceTable) },
    {
      key: "issueCode",
      header: "Ocorrência",
      render: (issue) => (
        <>
          {legacyHoldIssueLabel(issue.issueCode)} {isTestIssue(issue.issueCode) ? <Badge tone="info">Teste</Badge> : null}
        </>
      ),
    },
    {
      key: "severity",
      header: "Gravidade",
      width: "16%",
      render: (issue) => (
        <Badge tone={issue.severity === "blocking" ? "danger" : issue.severity === "review" ? "warning" : "info"}>
          {LEGACY_HOLD_SEVERITY_LABELS[issue.severity]}
        </Badge>
      ),
    },
    {
      key: "state",
      header: "Situação",
      width: "21%",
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
      detailColumnWidth={32}
      sort={null}
      onSort={() => {}}
      onRowClick={onToggle}
      expandedKey={expandedId}
      renderDetail={(issue) => (
        <LegacyHoldDetail issue={issue} canResolve={canResolve(issue)} onDecide={onDecide} onOpenArchive={onOpenArchive} canOpenArchive={canOpenArchive} renderAudit={renderAudit} onComplete={onComplete} />
      )}
      cellTitle={(issue, columnKey) => (columnKey === "issueCode" ? (legacyHoldReasonLabel(issue.reason)) : undefined)}
    />
  );
}
