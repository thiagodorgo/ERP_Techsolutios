import { StatePanel } from "../../../../../components/patterns/StatePanel";
import { FilePlus2, Printer, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { Alert, Button, Select, Skeleton } from "../../../../../components/ui";
import { fetchBranchLogoObjectUrl } from "../../../../registry/branches/branches.service";
import { decodeImageInBrowser, useDecodedLogo, type IssuingLogoState } from "../../../../registry/branches/useIssuingBranch";
import { EXIT_DOCUMENT_LABELS, exitDocumentIssueKey, isVersionedExitDocument, latestExitDocuments } from "../../exit-documents.adapter";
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
const overlay: CSSProperties = {
  position: "fixed", inset: 0, background: "var(--tela-veu-leve)", display: "grid", placeItems: "center", padding: "var(--space-16)", zIndex: 60,
};
const sheet: CSSProperties = {
  background: "var(--surface-panel)", borderRadius: 12, width: "min(1060px, 100%)", height: "min(640px, calc(100dvh - 32px))",
  display: "grid", gridTemplateRows: "auto minmax(0, 1fr) auto", boxShadow: "var(--shadow-overlay)",
};
const header: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "var(--space-16)", borderBottom: "1px solid var(--border-subtle)" };
const body: CSSProperties = { padding: "var(--space-16)", overflow: "auto" };
const footer: CSSProperties = {
  display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", flexWrap: "wrap",
  padding: "var(--space-16)", borderTop: "1px solid var(--border-subtle)",
};

const PRINT_STYLE = `@media screen {
  .exit-document-preview { display: grid; grid-template-columns: minmax(230px, 1fr) minmax(0, 2fr); align-items: start; gap: var(--space-16); }
  .exit-document-preview__notices { display: grid; gap: var(--space-8); }
  @media (max-width: 620px) { .exit-document-preview { grid-template-columns: minmax(0, 1fr); } }
  [data-exit-print-sheet] { border: 1px solid var(--border-subtle); }
}
@page { size: A4; margin: 0; }
@media print {
  html:has(body[data-imprimindo-termo]), body[data-imprimindo-termo] { margin: 0 !important; padding: 0 !important; height: 297mm !important; overflow: hidden !important; }
  body[data-imprimindo-termo] * { visibility: hidden !important; }
  body:not([data-imprimindo-termo]) [data-exit-print-sheet] { display: none !important; }
  body[data-imprimindo-termo] [data-exit-print-sheet], body[data-imprimindo-termo] [data-exit-print-sheet] * { visibility: visible !important; }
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
export function ExitDocumentSheet({ payload, logoUrl, issue }: {
  readonly payload: ExitDocumentPayload;
  readonly logoUrl: string | null;
  readonly issue?: ExitDocumentIssue;
}) {
  if (payload.documentType === "TRANSPORT_AUTHORIZATION") {
    return <AutorizacaoTransporteDocument payload={payload} logoUrl={logoUrl} version={issue?.version} qrCode={issue?.qrCode} />;
  }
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
  readonly initialDocumentVersion?: number;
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
  initialDocumentVersion,
  initialPrintId,
}: ExitDocumentPrintProps) {
  const versioned = documentType !== "TRANSPORT_AUTHORIZATION" || (canVersionTransport && !initialPrintId);
  const { load, retry } = useExitDocumentLoad(context, processId, documentType, versioned, initialPrintId);
  const [standalone, setStandalone] = useState<{ record: ExitDocumentPrintRecord; snapshot: ExitDocumentPayload } | null>(null);
  const [confirmedStandalone, setConfirmedStandalone] = useState<ExitDocumentPrintRecord | null>(null);
  const [returned, setReturned] = useState<readonly ExitDocumentIssue[]>([]);
  const [selectedKey, setSelectedKey] = useState(() => initialDocumentId
    ? exitDocumentIssueKey({ documentId: initialDocumentId, version: initialDocumentVersion })
    : null);
  const [pendingPrint, setPendingPrint] = useState<ExitDocumentPrintRecord | null>(null);
  const loadedIssues = load.status === "ready" ? load.issues : [];
  // A resposta da impressão substitui só o retrato correspondente à mesma versão.
  const issuesByVersion = new Map(loadedIssues.map((issue) => [exitDocumentIssueKey(issue), issue]));
  for (const issue of returned) issuesByVersion.set(exitDocumentIssueKey(issue), issue);
  const issues = [...issuesByVersion.values()];
  const choices = initialDocumentVersion === undefined ? latestExitDocuments(issues) : issues;
  const current = (selectedKey === null ? choices[0] : issuesByVersion.get(selectedKey)) ?? null;
  const selectedMissing = load.status === "ready" && selectedKey !== null && !current;
  const snapshot = useExitDocumentSnapshot(context, processId, documentType, current && !current.payload ? current.documentId : null, current?.version);
  const payload = load.status !== "ready" || selectedMissing ? null
    : current ? current.payload ?? (snapshot.load.status === "ready" ? snapshot.load.payload : null)
    : standalone?.snapshot ?? load.payload;
  const logo = useDecodedLogo(context, payload ? logoSource(payload) : null, loadLogo);
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<{ message: string; couldHaveRegistered: boolean } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  // Trava síncrona: dois cliques antes do redesenho não emitem duas vezes.
  const busy = useRef(false);
  const logoSettled = logo.status !== "loading";
  const mayPrint = current ? payload !== null || documentType === "TRANSPORT_AUTHORIZATION" : payload !== null && (canIssueNew || initialPrintId !== undefined || standalone !== null);
  const printReady = load.status === "ready" && mayPrint && logoSettled && !registering && pendingPrint === null;
  const label = EXIT_DOCUMENT_LABELS[documentType];
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus?.();
    return () => { if (opener?.isConnected) (opener as HTMLElement).focus?.(); };
  }, []);

  // O retrato devolvido já está na folha e o logo dele está decidido: só agora o papel sai.
  useEffect(() => {
    if (!pendingPrint || !payload || !logoSettled) return;
    setPendingPrint(null);
    busy.current = false;
    document.body.setAttribute("data-imprimindo-termo", "");
    try {
      window.print();
    } finally {
      document.body.removeAttribute("data-imprimindo-termo");
    }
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
        const selected = reissue ? null : current;
        const issued = await issueAndPrintExitDocument(context, processId, documentType, selected?.documentId, partyId, selected?.version);
        const key = exitDocumentIssueKey(issued.issue);
        setReturned((list) => [issued.issue, ...list.filter((issue) => exitDocumentIssueKey(issue) !== key)]);
        setSelectedKey(key);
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
          setRegisterError({ message: "O registro foi salvo. Tente carregar a folha novamente.", couldHaveRegistered: false });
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
      setRegisterError({ message, couldHaveRegistered: failure?.reason === "issue_version_mismatch" });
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
      <section
        ref={dialogRef}
        style={sheet}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (choosing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
          if (event.key !== "Tab") return;
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled),select:not(:disabled)"));
          const first = controls.at(0);
          const last = controls.at(-1);
          const active = document.activeElement;
          if (event.shiftKey && (active === first || active === event.currentTarget)) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <header style={header} className="exit-document-noprint">
          <div>
            <strong id={titleId} style={{ fontSize: 16, color: "var(--text-strong)" }}>{label}</strong>
            <p style={{ fontSize: 12, color: "var(--color-status-draft)", margin: "2px 0 0" }}>Documento de saída do veículo</p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Fechar documento">
            <X size={14} aria-hidden />
          </Button>
        </header>

        <div style={body} className="exit-document-preview">
          <div className="exit-document-preview__notices exit-document-noprint">
            {load.status === "loading" || snapshot.load.status === "loading" ? (
              <div className="exit-document-noprint" role="status" aria-label="Carregando o documento">
                <Skeleton lines={8} />
              </div>
            ) : null}
            {load.status === "forbidden" || snapshot.load.status === "forbidden" ? (
              <div className="exit-document-noprint">
                <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail={<>
                  O seu perfil não pode emitir este documento de saída.
                </>} />
              </div>
            ) : null}
            {load.status === "error" || snapshot.load.status === "error" || selectedMissing ? (
              <div className="exit-document-noprint">
                <StatePanel embedded tone="error" title="Não foi possível carregar o documento" detail={<>
                  <span>{load.status === "error" ? load.message : "Os dados da emissão escolhida não chegaram."} </span>
                  <button type="button" className="pat-btn" onClick={snapshot.load.status === "error" ? snapshot.retry : retry}>
                    Tentar de novo
                  </button>
                </>} />
              </div>
            ) : null}
            {registerError ? (
              <div className="exit-document-noprint" role="alert">
                <Alert title={confirmedStandalone ? "Não foi possível carregar a folha" : registerError.couldHaveRegistered ? "Não foi possível confirmar a impressão" : "A impressão não foi registrada"} tone="danger">
                  {registerError.couldHaveRegistered ? "Confira a emissão guardada antes de tentar de novo." : registerError.message} O documento não foi impresso.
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
            {current && choices.length > 1 ? (
              <div className="exit-document-noprint">
                <Select label="Emissão" value={exitDocumentIssueKey(current)} disabled={registering || pendingPrint !== null || load.status !== "ready"} onChange={(event) => setSelectedKey(event.target.value)}>
                  {choices.map((issue) => (
                    <option key={exitDocumentIssueKey(issue)} value={exitDocumentIssueKey(issue)}>
                      {formatDateTime(issue.issuedAt)}{issue.version === undefined ? "" : ` · versão ${issue.version}`}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
          </div>
          {payload ? (
            <div data-exit-print-sheet="">
              <ExitDocumentSheet payload={payload} logoUrl={logo.status === "ready" ? logo.logoUrl : null} issue={current ?? undefined} />
            </div>
          ) : null}
        </div>
        <footer style={footer} className="exit-document-noprint">
          {current && canIssueNew ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => void handlePrint(true)} disabled={!printReady} aria-label={`Emitir de novo ${label.toLowerCase()}`}>
              <FilePlus2 size={14} aria-hidden /> Emitir de novo
            </Button>
          ) : null}
          <Button type="button" variant="secondary" size="sm" onClick={() => void handlePrint()} disabled={!printReady} aria-label={`${printAction} ${label.toLowerCase()}`}>
            <Printer size={14} aria-hidden /> {registering ? "Registrando…" : printReady ? printAction : "Preparando…"}
          </Button>
        </footer>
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
