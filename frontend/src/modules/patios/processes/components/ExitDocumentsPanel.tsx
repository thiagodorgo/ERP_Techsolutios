import { StatePanel } from "../../../../components/patterns/StatePanel";
import { FileText, Printer, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { DenseTable } from "../../../../components/dense-list/DenseTable";
import { Button, Card, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { EXIT_DOCUMENT_LABELS, EXIT_DOCUMENT_TYPES, exitDocumentIssueKey, exitDocumentOffered, type TermHistoryItem } from "../exit-documents.adapter";
import type { ExitDocumentPrintRecord, ExitDocumentType, ExitDocumentsApiContext } from "../exit-documents.types";
import { formatDateTime } from "../processes.adapter";
import { useExitDocumentPrints, useTermHistory } from "../useExitDocuments";
import { getYardExitComparison, PROOF_LABELS } from "../yard-exit-comparison";
import { ExitDocumentPrint } from "./documents/ExitDocumentPrint";
import { ExitInspectionTermModal } from "./documents/ExitInspectionTermModal";
import { JudicialReleaseTermModal } from "./documents/JudicialReleaseTermModal";

// B-LEG-M08-06b — painel "Documentos de saída" do dossiê, logo depois da Liberação. Emite a Autorização de Transporte,
// o Termo do Condutor e o Termo da Oficina (molde do sistema velho, sem pessoa) e lista as impressões já registradas.
// O painel só busca ao ser aberto. Emitir exige `release:process` (o servidor é a autoridade; aqui só se esconde o
// botão); a lista é leitura do processo. Lista no padrão D-PADRAO-BLOCOS-CLICAVEIS (`DenseExpandableRow`): linha de uma
// altura, sem botão, clique/Enter/Espaço abrem o detalhe logo abaixo, um aberto por vez.

const termLabel = ({ documentType }: TermHistoryItem) =>
  documentType === "EXIT_INSPECTION_TERM" ? "Termo de vistoria de saída"
    : documentType === "JUDICIAL_RELEASE_TERM" ? "Termo de liberação judicial" : EXIT_DOCUMENT_LABELS[documentType];

type ExitDocumentsPanelProps = {
  readonly processId: string;
  readonly processStatus: string;
  /** `null` = entrada ainda não confirmada. */
  readonly enteredAt?: string | null;
  readonly context: ExitDocumentsApiContext | undefined;
};

export function ExitDocumentsPanel(props: ExitDocumentsPanelProps) {
  return <ProcessExitDocumentsPanel key={JSON.stringify([props.context?.tenantId, props.processId])} {...props} />;
}

/** O que falta para o termo de vistoria de saída (a mesma prova que o servidor exige); `null` = nada a avisar. Sem
 * conseguir ler, o botão continua: quem decide é o servidor. `undefined` = ainda lendo. */
function useExitInspectionBlock(context: ExitDocumentsApiContext | undefined, processId: string, enabled: boolean) {
  const [block, setBlock] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!enabled || !context) return;
    let current = true;
    getYardExitComparison(context, processId).then(
      (comparison) => { if (current) setBlock(comparison && comparison.proof !== "satisfied" ? PROOF_LABELS[comparison.proof] : null); },
      () => { if (current) setBlock(null); },
    );
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- o contexto é recriado a cada render; o que o identifica é organização e filial.
  }, [context?.tenantId, context?.branchId, processId, enabled]);
  return block;
}

function ProcessExitDocumentsPanel({ processId, processStatus, enteredAt, context }: ExitDocumentsPanelProps) {
  const { permissions } = usePermissions();
  const { session } = useAuth();
  const canIssue = permissions.includes("release:process");
  const canVersionTransport =
    canIssue && permissions.includes("impound:read") && permissions.includes("screen:patios:termos:imprimir");
  const canIssueInspection = canVersionTransport;
  const [inspection, setInspection] = useState<{ documentId: string; version: number | null } | "new" | null>(null);
  const canReadJudicial = permissions.includes("impound:read");
  const [judicial, setJudicial] = useState<{ documentId?: string; version?: number } | null>(null);
  const canReadPersonal = permissions.includes("parties:read_personal");
  const [open, setOpen] = useState(false);
  const inspectionBlock = useExitInspectionBlock(context, processId, open && canIssueInspection);
  const [printing, setPrinting] = useState<ExitDocumentType | null>(null);
  const [openPrintId, setOpenPrintId] = useState<string | null>(null);
  const { load, reload } = useExitDocumentPrints(context, processId, open);
  const currentUserId = session?.user.id ?? null;
  // O histórico só é lido quando a pessoa pede (o painel continua abrindo só com as impressões).
  const [showTerms, setShowTerms] = useState(false);
  const terms = useTermHistory(context, processId, open && showTerms);
  const [openTermId, setOpenTermId] = useState<string | null>(null);
  const [selectedTerm, setSelectedTerm] = useState<Pick<TermHistoryItem, "documentId" | "version"> | null>(null);
  const [termLimit, setTermLimit] = useState(20);
  const [sourcePrintId, setSourcePrintId] = useState<string>();

  const toggleRow = (id: string) => setOpenPrintId((current) => (current === id ? null : id));
  const openPrint = (type: ExitDocumentType, term?: Pick<TermHistoryItem, "documentId" | "version">, printId?: string) => {
    setSelectedTerm(term ?? null);
    setSourcePrintId(printId);
    setPrinting(type);
  };
  const canReprint = (type: ExitDocumentType, withPersonalData: boolean | null) =>
    canIssue && (type !== "TRANSPORT_AUTHORIZATION" ||
      (canVersionTransport && (withPersonalData === false || (withPersonalData === true && canReadPersonal))));
  const printedByLabel = (record: ExitDocumentPrintRecord) => (currentUserId && record.printedBy === currentUserId ? "Você" : "Outro usuário");

  return (
    <Card
      title="Documentos de saída"
      action={
        <div className="work-orders-actions">
          {processStatus === "RELEASED_BY_COURT" && canReadJudicial ? (
            <Button type="button" size="sm" onClick={() => setJudicial({})}>
              <Printer size={14} aria-hidden /> Termo de liberação judicial
            </Button>
          ) : null}
          <Button type="button" variant="secondary" size="sm" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
            <FileText size={14} aria-hidden /> {open ? "Ocultar" : "Abrir documentos"}
          </Button>
        </div>
      }
    >
      {!open ? (
        <p className="exit-documents-hint">Autorização de transporte e termos do condutor, da oficina e da vistoria de saída.</p>
      ) : (
        <div className="page-stack" data-exit-documents-panel="">
          {canIssue && enteredAt === null ? (
            <p className="exit-documents-hint">A entrada do veículo ainda não foi confirmada. Confirme a entrada para emitir os documentos de saída.</p>
          ) : null}
          {canIssueInspection && inspectionBlock ? (
            <p className="exit-documents-hint">Termo de vistoria de saída indisponível: {inspectionBlock.toLowerCase()}.</p>
          ) : null}
          {canIssue ? (
            <div className="work-orders-actions" data-acoes="documentos-de-saida">
              {EXIT_DOCUMENT_TYPES.filter((type) => exitDocumentOffered(type, processStatus, enteredAt)).map((type) => (
                <Button key={type} type="button" variant="secondary" size="sm" onClick={() => openPrint(type)} aria-label={`Emitir ${EXIT_DOCUMENT_LABELS[type].toLowerCase()}`}>
                  <Printer size={14} aria-hidden /> {EXIT_DOCUMENT_LABELS[type]}
                </Button>
              ))}
              {canIssueInspection && inspectionBlock === null ? (
                <Button type="button" variant="secondary" size="sm" onClick={() => setInspection("new")}>
                  <Printer size={14} aria-hidden /> Termo de vistoria de saída
                </Button>
              ) : null}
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
                  <DenseTable<TermHistoryItem>
                    rows={terms.load.items.slice(0, termLimit)}
                    columns={[
                      { key: "termo", header: "Termo", render: termLabel },
                      { key: "versao", header: "Versão", width: 78, render: (term) => term.version ?? "—", tabular: true },
                      { key: "data", header: "Emitido em", width: 158, render: (term) => formatDateTime(term.issuedAt), tabular: true },
                    ]}
                    keyForRow={exitDocumentIssueKey}
                    sort={null}
                    onSort={() => undefined}
                    expandedKey={openTermId}
                    onRowClick={(term) => {
                      const key = exitDocumentIssueKey(term);
                      setOpenTermId((current) => current === key ? null : key);
                    }}
                    cellTitle={(term, column) => column === "termo" ? termLabel(term) : undefined}
                    renderDetail={(term) => (
                      <div className="exit-documents-detail">
                        <dl className="exit-documents-props">
                          <div><dt>Termo</dt><dd>{termLabel(term)}</dd></div>
                          <div><dt>Versão</dt><dd>{term.version ?? "—"}</dd></div>
                          <div><dt>Emitido em</dt><dd>{formatDateTime(term.issuedAt)}</dd></div>
                        </dl>
                        {term.documentType === "JUDICIAL_RELEASE_TERM" ? (canReadJudicial ? (
                          <div style={{ justifySelf: "end" }}>
                            <Button type="button" variant="secondary" size="sm" onClick={() => setJudicial({ documentId: term.documentId, version: term.version })}>
                              <Printer size={14} aria-hidden /> Abrir e imprimir
                            </Button>
                          </div>
                        ) : null) : term.documentType === "EXIT_INSPECTION_TERM" ? (canIssueInspection ? (
                          <div style={{ justifySelf: "end" }}>
                            <Button type="button" variant="secondary" size="sm" onClick={() => setInspection({ documentId: term.documentId, version: term.version ?? null })}>
                              <Printer size={14} aria-hidden /> Reimprimir
                            </Button>
                          </div>
                        ) : null) : canReprint(term.documentType, term.withPersonalData) ? (
                          <div style={{ justifySelf: "end" }}>
                            <Button type="button" variant="secondary" size="sm" onClick={() => {
                              if (term.documentType !== "EXIT_INSPECTION_TERM" && term.documentType !== "JUDICIAL_RELEASE_TERM") openPrint(term.documentType, term);
                            }}>
                              <Printer size={14} aria-hidden /> Reimprimir
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    )}
                  />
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
            <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail={<>
              O seu perfil não pode ver as impressões registradas deste veículo.
            </>} />
          ) : null}
          {load.status === "error" ? (
            <StatePanel embedded tone="error" title="Não foi possível carregar as impressões registradas" detail={<>
              <span>As impressões não chegaram. </span>
              <Button type="button" variant="secondary" size="sm" onClick={reload}>
                <RefreshCw size={14} aria-hidden /> Tentar de novo
              </Button>
            </>} />
          ) : null}
          {load.status === "ready" && load.items.length === 0 ? (
            <StatePanel embedded tone="empty" title="Nenhuma impressão registrada" detail="As vias impressas aparecem aqui com a versão do termo, a data e quem imprimiu." />
          ) : null}
          {load.status === "ready" && load.items.length > 0 ? (
            <section aria-label="Histórico de impressões">
              <DenseTable<ExitDocumentPrintRecord>
                rows={load.items}
                columns={[
                  { key: "documento", header: "Documento", render: (record) => record.documentTypeLabel },
                  { key: "versao", header: "Versão", width: 76, tabular: true, render: (record) => record.term ? `Versão ${record.term.version}` : "—" },
                  { key: "data", header: "Impresso em", width: 158, tabular: true, render: (record) => formatDateTime(record.printedAt) },
                  { key: "por", header: "Por", width: 118, render: printedByLabel },
                ]}
                keyForRow={(record) => record.id}
                sort={null}
                onSort={() => undefined}
                expandedKey={openPrintId}
                onRowClick={(record) => toggleRow(record.id)}
                cellTitle={(record, column) => column === "documento" ? record.documentTypeLabel : undefined}
                renderDetail={(record) => (
                  <div className="exit-documents-detail">
                    <dl className="exit-documents-props">
                      <div>
                        <dt>Documento</dt>
                        <dd>{record.documentTypeLabel}</dd>
                      </div>
                      <div>
                        <dt>Versão do termo</dt>
                        <dd>{record.term?.version ?? "Sem vínculo registrado"}</dd>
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
                    {record.documentType === "TRANSPORT_AUTHORIZATION" && record.hasSnapshot ? (canIssue ? (
                      <div style={{ justifySelf: "end" }}>
                        <Button type="button" variant="secondary" size="sm" onClick={() => openPrint(record.documentType, undefined, record.id)}>
                          <Printer size={14} aria-hidden /> Imprimir de novo
                        </Button>
                      </div>
                    ) : null) : !record.term ? (
                      <p className="exit-documents-hint">Esta via não guarda uma cópia para reimprimir.</p>
                    ) : canReprint(record.documentType, record.withPersonalData) ? (
                      <div style={{ justifySelf: "end" }}>
                        <Button type="button" variant="secondary" size="sm" onClick={() => openPrint(record.documentType, record.term)}>
                          <Printer size={14} aria-hidden /> Imprimir de novo
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )}
              />
            </section>
          ) : null}
        </div>
      )}

      {inspection && canIssueInspection && context ? (
        <ExitInspectionTermModal
          key={inspection === "new" ? "new" : inspection.documentId}
          context={context} processId={processId} source={inspection === "new" ? undefined : inspection}
          onClose={() => setInspection(null)} onIssued={() => { reload(); if (showTerms) terms.reload(); }}
        />
      ) : null}
      {judicial && canReadJudicial && context ? (
        <JudicialReleaseTermModal key={`${judicial.documentId ?? ""}:${judicial.version ?? ""}`} context={context} processId={processId} documentId={judicial.documentId} version={judicial.version} onClose={() => setJudicial(null)} />
      ) : null}
      {printing && canIssue ? (
        <ExitDocumentPrint
          key={`${printing}:${sourcePrintId ?? (selectedTerm ? exitDocumentIssueKey(selectedTerm) : "")}:${printing === "TRANSPORT_AUTHORIZATION" && canVersionTransport}`}
          initialDocumentId={selectedTerm?.documentId}
          initialDocumentVersion={selectedTerm?.version}
          initialPrintId={sourcePrintId}
          processId={processId}
          documentType={printing}
          canVersionTransport={canVersionTransport}
          canIssueNew={exitDocumentOffered(printing, processStatus, enteredAt)}
          context={context}
          onClose={() => setPrinting(null)}
          onPrinted={() => { reload(); if (showTerms) terms.reload(); }}
        />
      ) : null}
    </Card>
  );
}
