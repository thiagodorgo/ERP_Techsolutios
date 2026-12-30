import { FileText, Printer, RefreshCw } from "lucide-react";
import { useState } from "react";

import { DenseExpandableRow } from "../../../../components/dense-list/DenseExpandableRow";
import { Alert, Button, Card, EmptyState, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { EXIT_DOCUMENT_LABELS, EXIT_DOCUMENT_TYPES, exitDocumentIssueKey, exitDocumentOffered, type TermHistoryItem } from "../exit-documents.adapter";
import type { ExitDocumentPrintRecord, ExitDocumentType, ExitDocumentsApiContext } from "../exit-documents.types";
import { formatDateTime } from "../processes.adapter";
import { useExitDocumentPrints, useTermHistory } from "../useExitDocuments";
import { ExitDocumentPrint } from "./documents/ExitDocumentPrint";

// B-LEG-M08-06b — painel "Documentos de saída" do dossiê, logo depois da Liberação. Emite a Autorização de Transporte,
// o Termo do Condutor e o Termo da Oficina (molde do sistema velho, sem pessoa) e lista as impressões já registradas.
// O painel só busca ao ser aberto. Emitir exige `release:process` (o servidor é a autoridade; aqui só se esconde o
// botão); a lista é leitura do processo. Lista no padrão D-PADRAO-BLOCOS-CLICAVEIS (`DenseExpandableRow`): linha de uma
// altura, sem botão, clique/Enter/Espaço abrem o detalhe logo abaixo, um aberto por vez.

type ExitDocumentsPanelProps = {
  readonly processId: string;
  readonly processStatus: string;
  readonly context: ExitDocumentsApiContext | undefined;
};

export function ExitDocumentsPanel(props: ExitDocumentsPanelProps) {
  return <ProcessExitDocumentsPanel key={JSON.stringify([props.context?.tenantId, props.processId])} {...props} />;
}

function ProcessExitDocumentsPanel({ processId, processStatus, context }: ExitDocumentsPanelProps) {
  const { permissions } = usePermissions();
  const { session } = useAuth();
  const canIssue = permissions.includes("release:process");
  const canVersionTransport =
    canIssue && permissions.includes("impound:read") && permissions.includes("screen:patios:termos:imprimir");
  const [open, setOpen] = useState(false);
  const [printing, setPrinting] = useState<ExitDocumentType | null>(null);
  const [openPrintId, setOpenPrintId] = useState<string | null>(null);
  const { load, reload } = useExitDocumentPrints(context, processId, open);
  const currentUserId = session?.user.id ?? null;
  // O histórico só é lido quando a pessoa pede (o painel continua abrindo só com as impressões).
  const [showTerms, setShowTerms] = useState(false);
  const terms = useTermHistory(context, processId, open && showTerms);
  const [openTermId, setOpenTermId] = useState<string | null>(null);
  const [selectedTerm, setSelectedTerm] = useState<TermHistoryItem | null>(null);
  const [termLimit, setTermLimit] = useState(20);

  const toggleRow = (id: string) => setOpenPrintId((current) => (current === id ? null : id));
  const printedByLabel = (record: ExitDocumentPrintRecord) => (currentUserId && record.printedBy === currentUserId ? "Você" : "Outro usuário");

  return (
    <Card
      title="Documentos de saída"
      action={
        <Button type="button" variant="secondary" size="sm" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
          <FileText size={14} aria-hidden /> {open ? "Ocultar" : "Abrir documentos"}
        </Button>
      }
    >
      {!open ? (
        <p className="exit-documents-hint">Autorização de transporte, termo do condutor e termo da oficina, no modelo do sistema anterior.</p>
      ) : (
        <div className="page-stack" data-exit-documents-panel="">
          {canIssue ? (
            <div className="work-orders-actions" data-acoes="documentos-de-saida">
              {EXIT_DOCUMENT_TYPES.filter((type) => exitDocumentOffered(type, processStatus)).map((type) => (
                <Button key={type} type="button" variant="secondary" size="sm" onClick={() => { setSelectedTerm(null); setPrinting(type); }} aria-label={`Emitir ${EXIT_DOCUMENT_LABELS[type].toLowerCase()}`}>
                  <Printer size={14} aria-hidden /> {EXIT_DOCUMENT_LABELS[type]}
                </Button>
              ))}
            </div>
          ) : null}

          <section aria-label="Termos emitidos" data-termos-emitidos="">
            <Button type="button" variant="ghost" size="sm" aria-expanded={showTerms} onClick={() => setShowTerms((current) => !current)}>
              <FileText size={14} aria-hidden /> Termos emitidos
            </Button>
            {!showTerms ? null : (
              <>
            {terms.load.status === "loading" || terms.load.status === "idle" ? <p className="exit-documents-hint" role="status">Carregando os termos emitidos…</p> : null}
            {terms.load.status === "forbidden" ? <p className="exit-documents-hint" role="note">Acesso não permitido: o seu perfil não consulta os termos deste processo.</p> : null}
            {terms.load.status === "error" ? (
              <p className="exit-documents-hint" role="alert">
                Não foi possível carregar os termos emitidos.{" "}
                <button type="button" className="pat-link" onClick={terms.reload}>Tentar de novo</button>
              </p>
            ) : null}
            {terms.load.status === "ready" && terms.load.items.length === 0 ? <p className="exit-documents-hint">Nenhum termo emitido.</p> : null}
            {terms.load.status === "ready" && terms.load.items.length > 0 ? (
              <table className="pat-ab-table" data-lista="termos">
                <colgroup>
                  <col />
                  <col style={{ width: 90 }} />
                  <col style={{ width: 160 }} />
                  <col style={{ width: 40 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Termo</th>
                    <th scope="col">Versão</th>
                    <th scope="col">Emitido em</th>
                    <th scope="col" aria-label="Abrir detalhe" />
                  </tr>
                </thead>
                <tbody>
                  {terms.load.items.slice(0, termLimit).map((term) => (
                    <DenseExpandableRow
                      key={exitDocumentIssueKey(term)}
                      rowKey={exitDocumentIssueKey(term)}
                      expanded={openTermId === exitDocumentIssueKey(term)}
                      colSpan={4}
                      onToggle={() => {
                        const key = exitDocumentIssueKey(term);
                        setOpenTermId((current) => current === key ? null : key);
                      }}
                      cells={[
                        { key: "termo", content: EXIT_DOCUMENT_LABELS[term.documentType], title: EXIT_DOCUMENT_LABELS[term.documentType] },
                        { key: "versao", content: term.version ?? "—", className: "dense-col-tabular" },
                        { key: "data", content: formatDateTime(term.issuedAt), className: "dense-col-tabular" },
                      ]}
                      detail={
                        <div className="exit-documents-detail">
                          <p className="exit-documents-hint">A reimpressão repete os dados guardados nesta emissão.</p>
                          {canIssue && (term.documentType !== "TRANSPORT_AUTHORIZATION" || canVersionTransport) ? (
                            <Button type="button" variant="secondary" size="sm" onClick={() => { setSelectedTerm(term); setPrinting(term.documentType); }}>
                              <Printer size={14} aria-hidden /> Reimprimir
                            </Button>
                          ) : null}
                        </div>
                      }
                    />
                  ))}
                </tbody>
              </table>
            ) : null}
            {terms.load.status === "ready" && terms.load.items.length > termLimit ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setTermLimit((limit) => limit + 20)}>
                Mostrar mais termos
              </Button>
            ) : null}
              </>
            )}
          </section>

          {load.status === "loading" || load.status === "idle" ? (
            <div role="status" aria-label="Carregando as impressões registradas">
              <Skeleton lines={3} />
            </div>
          ) : null}
          {load.status === "forbidden" ? (
            <Alert title="Acesso não permitido" tone="warning">
              O seu perfil não pode ver as impressões registradas deste veículo.
            </Alert>
          ) : null}
          {load.status === "error" ? (
            <Alert title="Não foi possível carregar as impressões registradas" tone="danger">
              <span>As impressões não chegaram. </span>
              <Button type="button" variant="secondary" size="sm" onClick={reload}>
                <RefreshCw size={14} aria-hidden /> Tentar de novo
              </Button>
            </Alert>
          ) : null}
          {load.status === "ready" && load.items.length === 0 ? (
            <EmptyState title="Nenhuma impressão registrada" detail="Cada documento de saída impresso fica registrado aqui, com a data e quem imprimiu." />
          ) : null}
          {load.status === "ready" && load.items.length > 0 ? (
            <table className="pat-ab-table" data-lista="impressoes">
              <colgroup>
                <col />
                <col style={{ width: 160 }} />
                <col style={{ width: 140 }} />
                <col style={{ width: 40 }} />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Documento</th>
                  <th scope="col">Impresso em</th>
                  <th scope="col">Por</th>
                  <th scope="col" aria-label="Abrir detalhe" />
                </tr>
              </thead>
              <tbody>
                {load.items.map((record) => (
                  <DenseExpandableRow
                    key={record.id}
                    rowKey={record.id}
                    expanded={openPrintId === record.id}
                    colSpan={4}
                    onToggle={() => toggleRow(record.id)}
                    cells={[
                      { key: "documento", content: record.documentTypeLabel, title: record.documentTypeLabel },
                      { key: "data", content: formatDateTime(record.printedAt), className: "dense-col-tabular" },
                      { key: "por", content: printedByLabel(record) },
                    ]}
                    detail={
                      <div className="exit-documents-detail">
                        <dl className="exit-documents-props">
                          <div>
                            <dt>Documento</dt>
                            <dd>{record.documentTypeLabel}</dd>
                          </div>
                          <div>
                            <dt>Impresso em</dt>
                            <dd>{formatDateTime(record.printedAt)}</dd>
                          </div>
                          <div>
                            <dt>Registrado por</dt>
                            <dd>{printedByLabel(record)}</dd>
                          </div>
                          <div>
                            <dt>Dados pessoais no papel</dt>
                            <dd>{record.withPersonalData ? "Sim" : "Não — os campos de pessoa saem em branco"}</dd>
                          </div>
                        </dl>
                        {canIssue ? (
                          <Button type="button" variant="secondary" size="sm" onClick={() => { setSelectedTerm(null); setPrinting(record.documentType); }}>
                            <Printer size={14} aria-hidden /> Imprimir de novo
                          </Button>
                        ) : null}
                      </div>
                    }
                  />
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      )}

      {printing && canIssue ? (
        <ExitDocumentPrint
          key={`${printing}:${selectedTerm ? exitDocumentIssueKey(selectedTerm) : ""}:${printing === "TRANSPORT_AUTHORIZATION" && canVersionTransport}`}
          initialDocumentId={selectedTerm?.documentId}
          initialDocumentVersion={selectedTerm?.version}
          processId={processId}
          documentType={printing}
          canVersionTransport={canVersionTransport}
          canIssueNew={exitDocumentOffered(printing, processStatus)}
          context={context}
          onClose={() => setPrinting(null)}
          onPrinted={() => { reload(); if (showTerms) terms.reload(); }}
        />
      ) : null}
    </Card>
  );
}
