import { Printer, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useState } from "react";

import { Alert, Button, Skeleton } from "../../../../../components/ui";
import { fetchBranchLogoObjectUrl } from "../../../../registry/branches/branches.service";
import { decodeImageInBrowser, useDecodedLogo, type IssuingLogoState } from "../../../../registry/branches/useIssuingBranch";
import { EXIT_DOCUMENT_LABELS } from "../../exit-documents.adapter";
import { ExitDocumentError, registerPrint } from "../../exit-documents.service";
import type { ExitDocumentPayload, ExitDocumentPrintRecord, ExitDocumentType, ExitDocumentsApiContext } from "../../exit-documents.types";
import { useExitDocumentLoad } from "../../useExitDocuments";
import { AutorizacaoTransporteDocument } from "./AutorizacaoTransporteDocument";
import { TermoCondutorDocument } from "./TermoCondutorDocument";
import { TermoOficinaDocument } from "./TermoOficinaDocument";

// B-LEG-M08-06b — a casca de impressão dos documentos de saída. Tela-modelo: `ComprovanteLiberacao.tsx` (mesmo
// overlay, mesma folha A4 com `@page`, mesmo logo pela rota autenticada da filial). Fail-closed: o clique em Imprimir
// registra a impressão no servidor (POST …/prints) e SÓ DEPOIS do 201 chama `window.print()`; sem o registro, o papel
// não sai. Imprimir fica desabilitado até a carga chegar e o logo estar decidido. Só a folha vai para o papel.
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

/** Filial cujo logo o documento indica; sem logo ou sem filial, não há imagem a buscar. */
function logoBranchId(payload: ExitDocumentPayload): string | null {
  return payload.print.letterhead.hasLogo && payload.print.letterhead.branchId ? payload.print.letterhead.branchId : null;
}

async function loadLogo(
  context: ExitDocumentsApiContext,
  branchId: string,
): Promise<Extract<IssuingLogoState, { status: "ready" | "unavailable" }>> {
  let createdUrl: string | null = null;
  try {
    const logoUrl = await fetchBranchLogoObjectUrl(context, branchId);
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

export function ExitDocumentPrint({
  processId,
  documentType,
  context,
  onClose,
  onPrinted,
}: {
  readonly processId: string;
  readonly documentType: ExitDocumentType;
  readonly context: ExitDocumentsApiContext | undefined;
  readonly onClose: () => void;
  /** Chamado depois do registro e da impressão (o painel relê a lista). */
  readonly onPrinted?: (record: ExitDocumentPrintRecord) => void;
}) {
  const { load, retry } = useExitDocumentLoad(context, processId, documentType);
  const payload = load.status === "ready" ? load.payload : null;
  const logo = useDecodedLogo(context, payload ? logoBranchId(payload) : null, loadLogo);
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const printReady = payload !== null && logo.status !== "loading" && !registering;
  const label = EXIT_DOCUMENT_LABELS[documentType];

  async function handlePrint() {
    if (!context) return;
    setRegisterError(null);
    setRegistering(true);
    let record: ExitDocumentPrintRecord;
    try {
      record = await registerPrint(context, processId, documentType);
    } catch (error) {
      setRegistering(false);
      setRegisterError(error instanceof ExitDocumentError ? error.message : "Não foi possível registrar a impressão. Tente de novo.");
      return;
    }
    setRegistering(false);
    window.print();
    onPrinted?.(record);
  }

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
            <Button type="button" variant="secondary" size="sm" onClick={() => void handlePrint()} disabled={!printReady} aria-label={`Imprimir ${label.toLowerCase()}`}>
              <Printer size={14} aria-hidden /> {registering ? "Registrando…" : printReady ? "Imprimir" : "Preparando…"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Fechar documento">
              <X size={14} aria-hidden />
            </Button>
          </div>
        </header>

        <div style={body}>
          {load.status === "loading" ? (
            <div className="exit-document-noprint" role="status" aria-label="Carregando o documento">
              <Skeleton lines={8} />
            </div>
          ) : null}
          {load.status === "forbidden" ? (
            <div className="exit-document-noprint">
              <Alert title="Acesso não permitido" tone="warning">
                O seu perfil não pode emitir este documento de saída.
              </Alert>
            </div>
          ) : null}
          {load.status === "error" ? (
            <div className="exit-document-noprint">
              <Alert title="Não foi possível carregar o documento" tone="danger">
                <span>{load.message} </span>
                <button type="button" className="pat-btn" onClick={retry}>
                  Tentar de novo
                </button>
              </Alert>
            </div>
          ) : null}
          {registerError ? (
            <div className="exit-document-noprint" role="alert">
              <Alert title="A impressão não foi registrada" tone="danger">
                {registerError} O documento não foi impresso.
              </Alert>
            </div>
          ) : null}
          {payload ? (
            <div data-exit-print-sheet="">
              <ExitDocumentSheet payload={payload} logoUrl={logo.status === "ready" ? logo.logoUrl : null} />
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

export default ExitDocumentPrint;
