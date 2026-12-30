import { FilePlus2, Printer, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";

import { Alert, Button, Select, Skeleton } from "../../../../../components/ui";
import { fetchBranchLogoObjectUrl } from "../../../../registry/branches/branches.service";
import { decodeImageInBrowser, useDecodedLogo, type IssuingLogoState } from "../../../../registry/branches/useIssuingBranch";
import { EXIT_DOCUMENT_LABELS, isVersionedExitDocument } from "../../exit-documents.adapter";
import { ExitDocumentError, getExitDocument, issueAndPrintExitDocument, registerPrint } from "../../exit-documents.service";
import type { ExitDocumentIssue, ExitDocumentPayload, ExitDocumentPrintRecord, ExitDocumentType, ExitDocumentsApiContext } from "../../exit-documents.types";
import { formatDateTime } from "../../processes.adapter";
import { useExitDocumentLoad, useExitDocumentSnapshot } from "../../useExitDocuments";
import { AutorizacaoTransporteDocument } from "./AutorizacaoTransporteDocument";
import { TransporterChoiceDialog } from "./TransporterChoiceDialog";
import { TermoCondutorDocument } from "./TermoCondutorDocument";
import { TermoOficinaDocument } from "./TermoOficinaDocument";

// B-LEG-M08-06b — a casca de impressão dos documentos de saída. Tela-modelo: `ComprovanteLiberacao.tsx` (mesmo
// overlay, mesma folha A4 com `@page`, mesmo logo pela rota autenticada da filial). Fail-closed: o clique em Imprimir
// registra a impressão no servidor (POST …/prints) e SÓ DEPOIS do 201 chama `window.print()`; sem o registro, o papel
// não sai. Imprimir fica desabilitado até a carga chegar e o logo estar decidido. Só a folha vai para o papel.
// B-LEG-M02-12 — os termos do condutor e da oficina saem do RETRATO que o servidor guarda ao emitir. Já emitido, a folha
// abre com o retrato e "Imprimir" repete esse retrato; "Emitir de novo" guarda outro, com os dados de hoje. Ainda não
// emitido, a folha é uma prévia. `window.print()` só corre com o retrato devolvido pelo servidor já desenhado.
const overlay: CSSProperties = { position: "fixed", inset: 0, background: "rgba(15,23,42,.5)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 24, overflow: "auto", zIndex: 60 };
const sheet: CSSProperties = { background: "var(--color-neutral-0)", borderRadius: 12, width: "min(760px, 100%)", boxShadow: "0 20px 45px rgba(15,23,42,.25)" };
const header: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 20px", borderBottom: "1px solid var(--border-subtle)" };
const body: CSSProperties = { padding: "20px 24px", display: "flex", flexDirection: "column", gap: 14 };

const PRINT_STYLE = `@media screen {
  [data-exit-print-sheet] { border: 1px solid var(--border-subtle); }
}
@page { size: A4; margin: 0; }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; height: 297mm !important; overflow: hidden !important; }
  body * { visibility: hidden !important; }
  [data-exit-print-sheet], [data-exit-print-sheet] * { visibility: visible !important; }
  [data-exit-print-sheet] { position: fixed; left: 0; top: 0; width: 210mm; height: 297mm; margin: 0; padding: 0; border: 0; background: var(--color-neutral-0); }
  [data-exit-print-sheet] > svg { width: 210mm; height: 297mm; }
  .exit-document-noprint { display: none !important; }
}`;

function logoSource(payload: ExitDocumentPayload): string | null {
  const { branchId, hasLogo, logoAttachmentId } = payload.print.letterhead;
  if (isVersionedExitDocument(payload.documentType) && logoAttachmentId !== undefined) {
    return logoAttachmentId ? `${branchId ?? ""}:${logoAttachmentId}` : null;
  }
  return hasLogo && branchId ? branchId : null;
}

async function loadLogo(
  context: ExitDocumentsApiContext,
  source: string,
): Promise<Extract<IssuingLogoState, { status: "ready" | "unavailable" }>> {
  const [branchId, attachmentId] = source.split(":", 2);
  if (!branchId) return { status: "unavailable" };
  let createdUrl: string | null = null;
  try {
    const logoUrl = await fetchBranchLogoObjectUrl(context, branchId, attachmentId);
    createdUrl = logoUrl;
    await decodeImageInBrowser(logoUrl);
    return { status: "ready", logoUrl };
  } catch {
    // Logo que falha (404, 500, rede, imagem ilegível): a caixa do logo fica vazia e a impressão segue.
    if (createdUrl) URL.revokeObjectURL(createdUrl);
    return { status: "unavailable" };
  }
}

/** A folha do documento, conforme o tipo (componentes puros). */
export function ExitDocumentSheet({ payload, logoUrl }: { readonly payload: ExitDocumentPayload; readonly logoUrl: string | null }) {
  if (payload.documentType === "TRANSPORT_AUTHORIZATION") return <AutorizacaoTransporteDocument payload={payload} logoUrl={logoUrl} />;
  if (payload.documentType === "DRIVER_TERM") return <TermoCondutorDocument payload={payload} logoUrl={logoUrl} />;
  return <TermoOficinaDocument payload={payload} logoUrl={logoUrl} />;
}

type ExitDocumentPrintProps = {
  readonly processId: string;
  readonly documentType: ExitDocumentType;
  readonly canVersionTransport: boolean;
  /** `false`: a situação do processo só deixa repetir o que já foi emitido. */
  readonly canIssueNew?: boolean;
  readonly context: ExitDocumentsApiContext | undefined;
  readonly onClose: () => void;
  /** Chamado depois do registro e da impressão (o painel relê a lista). */
  readonly onPrinted?: (record: ExitDocumentPrintRecord) => void;
  /** Emissão escolhida no histórico: a janela já abre nela. */
  readonly initialDocumentId?: string | null;
  readonly initialPrintId?: string;
};

/** Outra organização, outro processo ou outro documento é outra folha: nada do anterior fica, e a resposta atrasada é descartada. */
export function ExitDocumentPrint(props: ExitDocumentPrintProps) {
  return <ExitDocumentPrintShell key={`${props.context?.tenantId ?? ""}:${props.processId}:${props.documentType}`} {...props} />;
}

function ExitDocumentPrintShell({
  processId,
  documentType,
  canVersionTransport,
  canIssueNew = true,
  context,
  onClose,
  onPrinted,
  initialDocumentId = null,
  initialPrintId,
}: ExitDocumentPrintProps) {
  const versioned = documentType !== "TRANSPORT_AUTHORIZATION" || (canVersionTransport && !initialPrintId);
  const { load, retry } = useExitDocumentLoad(context, processId, documentType, versioned, initialPrintId);
  const [standalone, setStandalone] = useState<{ record: ExitDocumentPrintRecord; snapshot: ExitDocumentPayload } | null>(null);
  const [confirmedStandalone, setConfirmedStandalone] = useState<ExitDocumentPrintRecord | null>(null);
  const [returned, setReturned] = useState<readonly ExitDocumentIssue[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialDocumentId);
  const [pendingPrint, setPendingPrint] = useState<ExitDocumentPrintRecord | null>(null);
  const loadedIssues = load.status === "ready" ? load.issues : [];
  // O retrato devolvido pelo servidor vale sobre o que a lista trouxe: na reimpressão ele é a última versão do termo.
  const issues = [
    ...returned.filter((issue) => !loadedIssues.some((item) => item.documentId === issue.documentId)),
    ...loadedIssues.map((issue) => returned.find((item) => item.documentId === issue.documentId) ?? issue),
  ];
  const current = (selectedId === null ? issues[0] : issues.find((issue) => issue.documentId === selectedId)) ?? null;
  const selectedMissing = load.status === "ready" && selectedId !== null && !current;
  const snapshot = useExitDocumentSnapshot(context, processId, documentType, current && !current.payload ? current.documentId : null);
  const payload = load.status !== "ready" || selectedMissing ? null
    : current ? current.payload ?? (snapshot.load.status === "ready" ? snapshot.load.payload : null)
    : standalone?.snapshot ?? load.payload;
  const logo = useDecodedLogo(context, payload ? logoSource(payload) : null, loadLogo);
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  // Trava síncrona: dois cliques antes do redesenho não emitem duas vezes.
  const busy = useRef(false);
  const logoSettled = logo.status !== "loading";
  const mayPrint = current ? payload !== null || documentType === "TRANSPORT_AUTHORIZATION" : payload !== null && (canIssueNew || initialPrintId !== undefined || standalone !== null);
  const printReady = load.status === "ready" && mayPrint && logoSettled && !registering && pendingPrint === null;
  const label = EXIT_DOCUMENT_LABELS[documentType];

  // O retrato devolvido já está na folha e o logo dele está decidido: só agora o papel sai.
  useEffect(() => {
    if (!pendingPrint || !payload || !logoSettled) return;
    setPendingPrint(null);
    busy.current = false;
    window.print();
    onPrinted?.(pendingPrint);
  }, [pendingPrint, payload, logoSettled, onPrinted]);

  async function handlePrint(reissue = false, partyId?: string) {
    if (!context || !printReady || busy.current) return;
    busy.current = true;
    setRegisterError(null);
    setChoiceError(null);
    setRegistering(true);
    let record: ExitDocumentPrintRecord;
    try {
      if (versioned) {
        const issued = await issueAndPrintExitDocument(context, processId, documentType, reissue ? undefined : current?.documentId, partyId);
        setReturned((list) => [issued.issue, ...list.filter((issue) => issue.documentId !== issued.issue.documentId)]);
        setSelectedId(issued.issue.documentId);
        record = issued.record;
      } else {
        record = confirmedStandalone ?? await registerPrint(context, processId, documentType, standalone?.record.id ?? initialPrintId);
        try {
          const snapshot = await getExitDocument(context, processId, documentType, record.id);
          if (!snapshot) throw new ExitDocumentError(502, "print_contract_invalid");
          setStandalone({ record, snapshot });
          setConfirmedStandalone(null);
        } catch {
          setConfirmedStandalone(record);
          setRegisterError("O registro foi salvo. Tente carregar a folha novamente.");
          setRegistering(false);
          busy.current = false;
          return;
        }
      }
    } catch (error) {
      busy.current = false;
      setRegistering(false);
      const failure = error instanceof ExitDocumentError ? error : null;
      // Mais de um transportador autorizado: não é falha, é a escolha que falta.
      if (failure?.reason === "transporter_choice_required" && partyId === undefined) {
        setChoosing(true);
        return;
      }
      const message = failure?.message ?? "Não foi possível registrar a impressão. Tente de novo.";
      // Recusa da escolha fica na janela, para trocar; sem resposta, a janela fecha e a folha relê.
      if (partyId !== undefined && failure && failure.status >= 400 && failure.status < 500) {
        setChoiceError(
          failure.reason === "transporter_not_authorized"
            ? "O transportador escolhido não tem autorização de transporte dentro da validade. Escolha outro ou atualize o cadastro dele."
            : message,
        );
        return;
      }
      setChoosing(false);
      setRegisterError(message);
      // Sem resposta, a emissão pode ter sido guardada: relê antes de oferecer outra.
      if (versioned && !(error instanceof ExitDocumentError && error.status >= 400 && error.status < 500)) retry();
      return;
    }
    setRegistering(false);
    setChoosing(false);
    setPendingPrint(record);
  }

  const preview = versioned && payload !== null && current === null;
  const printAction = preview ? "Emitir e imprimir" : "Imprimir";

  return (
    <div style={overlay} role="presentation">
      <style>{PRINT_STYLE}</style>
      <section style={sheet} role="dialog" aria-modal="true" aria-label={label}>
        <header style={header} className="exit-document-noprint">
          <div>
            <strong style={{ fontSize: 16, color: "var(--text-strong)" }}>{label}</strong>
            <p style={{ fontSize: 12, color: "var(--color-status-draft)", margin: "2px 0 0" }}>Documento de saída do veículo</p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {current && canIssueNew ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => void handlePrint(true)} disabled={!printReady} aria-label={`Emitir de novo ${label.toLowerCase()}`}>
                <FilePlus2 size={14} aria-hidden /> Emitir de novo
              </Button>
            ) : null}
            <Button type="button" variant="secondary" size="sm" onClick={() => void handlePrint()} disabled={!printReady} aria-label={`${printAction} ${label.toLowerCase()}`}>
              <Printer size={14} aria-hidden /> {registering ? "Registrando…" : printReady ? printAction : "Preparando…"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Fechar documento">
              <X size={14} aria-hidden />
            </Button>
          </div>
        </header>

        <div style={body}>
          {load.status === "loading" || snapshot.load.status === "loading" ? (
            <div className="exit-document-noprint" role="status" aria-label="Carregando o documento">
              <Skeleton lines={8} />
            </div>
          ) : null}
          {load.status === "forbidden" || snapshot.load.status === "forbidden" ? (
            <div className="exit-document-noprint">
              <Alert title="Acesso não permitido" tone="warning">
                O seu perfil não pode emitir este documento de saída.
              </Alert>
            </div>
          ) : null}
          {load.status === "error" || snapshot.load.status === "error" || selectedMissing ? (
            <div className="exit-document-noprint">
              <Alert title="Não foi possível carregar o documento" tone="danger">
                <span>{load.status === "error" ? load.message : "Os dados da emissão escolhida não chegaram."} </span>
                <button type="button" className="pat-btn" onClick={snapshot.load.status === "error" ? snapshot.retry : retry}>
                  Tentar de novo
                </button>
              </Alert>
            </div>
          ) : null}
          {registerError ? (
            <div className="exit-document-noprint" role="alert">
              <Alert title={confirmedStandalone ? "Não foi possível carregar a folha" : "A impressão não foi registrada"} tone="danger">
                {registerError} O documento não foi impresso.
              </Alert>
            </div>
          ) : null}
          {payload?.print.letterhead.logoAttachmentId && logo.status === "unavailable" ? (
            <div className="exit-document-noprint">
              <Alert title="Não foi possível carregar o logo guardado" tone="warning">
                O documento pode ser impresso sem o logo.
              </Alert>
            </div>
          ) : null}
          {preview ? (
            <div className="exit-document-noprint">
              <Alert title="Prévia, ainda não emitida">
                A folha mostra os dados de hoje. Ao emitir, eles ficam guardados neste termo e não mudam mais.
              </Alert>
            </div>
          ) : null}
          {current ? (
            <div className="exit-document-noprint">
              <Alert title={`Emitido em ${formatDateTime(current.issuedAt)}`}>
                A folha repete os dados guardados nessa emissão, mesmo que o cadastro tenha mudado.{canIssueNew ? " Para usar os dados de hoje, emita de novo." : ""}
              </Alert>
            </div>
          ) : null}
          {current && issues.length > 1 ? (
            <div className="exit-document-noprint">
              <Select label="Emissão" value={current.documentId} disabled={registering || pendingPrint !== null || load.status !== "ready"} onChange={(event) => setSelectedId(event.target.value)}>
                {issues.map((issue) => (
                  <option key={issue.documentId} value={issue.documentId}>
                    {formatDateTime(issue.issuedAt)}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {payload ? (
            <div data-exit-print-sheet="">
              <ExitDocumentSheet payload={payload} logoUrl={logo.status === "ready" ? logo.logoUrl : null} />
            </div>
          ) : null}
        </div>
      </section>
      {choosing ? (
        <TransporterChoiceDialog
          context={context}
          processId={processId}
          sending={registering}
          error={choiceError}
          onPrint={(partyId) => void handlePrint(true, partyId)}
          onClose={() => {
            if (busy.current) return;
            setChoosing(false);
            setChoiceError(null);
          }}
        />
      ) : null}
    </div>
  );
}

export default ExitDocumentPrint;
