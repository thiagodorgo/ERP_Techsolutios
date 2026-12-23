import { FileUp, Gavel } from "lucide-react";
import type { CSSProperties } from "react";
import { useRef, useState } from "react";

import { Alert, Button } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { uploadAttachment } from "../../../attachments/attachments.service";
import { formatDateTime } from "../../processes/processes.adapter";
import type { ApproveInput, ReleaseApiContext, ReleaseApproval, ReleaseDocumentType } from "../release.types";

// B-SUPERVISOR-AUTORIZA-SAIDA — autorizar a saída: documento guardado desta passagem, número dele e, só para quem conferiu
// o sistema antigo, o motivo. A tela mostra o que falta; quem confere de verdade é o servidor.
const REASON_MIN_LETTERS = 3;
const DOCUMENT_LABELS: Record<ReleaseDocumentType, string> = { oficio: "Ofício de liberação", mandado: "Mandado judicial" };
const DOCUMENT_MISSING: Record<ReleaseDocumentType, string> = { oficio: "o ofício de liberação", mandado: "o mandado judicial" };

const column: CSSProperties = { display: "flex", flexDirection: "column", gap: "var(--space-12)" };
const documentBox: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: "var(--radius-8)", padding: "var(--space-12)", margin: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: "var(--space-8)" };
const legend: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, padding: "0 var(--space-4)" };
const option: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", minHeight: 44, fontSize: "var(--text-sm)", cursor: "pointer" };
const muted: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", margin: 0 };
const footer: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-12)", flexWrap: "wrap" };

export function DocumentoDaLiberacao({
  processId,
  context,
  approval,
  canAttach,
  busy,
  onAttached,
  onApprove,
}: {
  readonly processId: string;
  readonly context: ReleaseApiContext;
  readonly approval: ReleaseApproval;
  readonly canAttach: boolean;
  readonly busy: boolean;
  readonly onAttached: () => Promise<unknown>;
  readonly onApprove: (input: ApproveInput) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const label = DOCUMENT_LABELS[approval.documentType];
  // Documento apagado por outra pessoa some da lista relida: a escolha dele deixa de valer.
  const chosen = approval.documents.find((item) => item.id === selectedId);
  const missing = [
    chosen ? null : approval.documents.length > 0 ? `escolher ${DOCUMENT_MISSING[approval.documentType]}` : `anexar ${DOCUMENT_MISSING[approval.documentType]}`,
    reference.trim() ? null : "informar o número do documento",
    !approval.checkedLegacy || (reason.match(/\p{L}/gu)?.length ?? 0) >= REASON_MIN_LETTERS ? null : "escrever o motivo de autorizar sozinho",
  ].filter((item): item is string => item !== null);

  async function attach(file: File | undefined): Promise<void> {
    if (!file || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      const saved = await uploadAttachment(context, "custody_document", processId, file, undefined, undefined, approval.documentType);
      await onAttached();
      // Quem acabou de anexar já escolheu. Os que estavam lá antes a pessoa escolhe: o ofício da apreensão é do mesmo tipo.
      if (saved) setSelectedId(saved.id);
    } catch (error) {
      setUploadError(attachErrorMessage(error));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  return (
    <div style={column} data-documento-da-liberacao="">
      <fieldset style={documentBox}>
        <legend style={legend}>{label}</legend>
        {approval.documents.length === 0 ? (
          <p style={muted}>Nenhum documento guardado para esta liberação. Anexe o arquivo recebido do órgão.</p>
        ) : (
          approval.documents.map((item) => (
            <label key={item.id} style={option}>
              <input type="radio" name="release-document" checked={item.id === chosen?.id} onChange={() => setSelectedId(item.id)} disabled={busy} />
              <span>
                {label}, anexado em {formatDateTime(item.uploadedAt)}
                {item.uploadedByName ? ` por ${item.uploadedByName}` : ""}
              </span>
            </label>
          ))
        )}
        {uploadError ? (
          <div role="alert">
            <Alert title="O documento não foi guardado" tone="danger">
              {uploadError}
            </Alert>
          </div>
        ) : null}
        {canAttach ? (
          <div>
            <input
              ref={fileInput}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              hidden
              aria-label={`Arquivo: ${label}`}
              onChange={(event) => void attach(event.target.files?.[0])}
            />
            <Button type="button" size="sm" variant="secondary" onClick={() => fileInput.current?.click()} disabled={busy || uploading}>
              <FileUp size={14} aria-hidden /> {uploading ? "Guardando…" : approval.documents.length > 0 ? "Anexar outro" : "Anexar documento"}
            </Button>
          </div>
        ) : (
          <p style={muted}>Você não pode anexar documentos deste veículo. Peça a quem cuida do pátio.</p>
        )}
      </fieldset>

      <label className="ui-field" htmlFor="release-authority-reference">
        <span>Número do documento</span>
        <input
          id="release-authority-reference"
          className="ui-input"
          value={reference}
          onChange={(event) => setReference(event.target.value)}
          maxLength={120}
          required
          aria-required="true"
          placeholder="Ex.: Ofício nº 1234/2026"
        />
      </label>
      {approval.checkedLegacy ? (
        <label className="ui-field" htmlFor="release-same-person-reason">
          <span>Motivo de autorizar sozinho</span>
          <textarea
            id="release-same-person-reason"
            className="ui-input"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={2}
            maxLength={500}
            required
            aria-required="true"
            placeholder="Ex.: não havia outra pessoa no plantão."
          />
          <small>Você conferiu a cobrança do sistema antigo deste veículo. O certo é outra pessoa autorizar; se você autorizar, o motivo fica registrado e os gestores são avisados.</small>
        </label>
      ) : null}
      <label className="ui-field" htmlFor="release-authority-note">
        <span>Observação (opcional)</span>
        <textarea id="release-authority-note" className="ui-input" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={500} />
      </label>

      <div style={footer}>
        <p style={muted} role="status">
          {missing.length > 0 ? `Falta ${missing.join(", ")}.` : "Tudo pronto para autorizar."}
        </p>
        <Button
          type="button"
          onClick={() => {
            if (chosen) onApprove({ documentId: chosen.id, authorityReference: reference, authorityNote: note, ...(approval.checkedLegacy ? { samePersonReason: reason } : {}) });
          }}
          disabled={busy || missing.length > 0} // WAITS_FOR_DOCUMENT
          aria-label="Registrar autorização da autoridade"
        >
          <Gavel size={15} aria-hidden /> {busy ? "Registrando…" : "Registrar autorização"}
        </Button>
      </div>
    </div>
  );
}

function attachErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 503) return "A verificação de segurança dos arquivos está fora do ar. Sem ela o documento não é guardado e a saída não pode ser autorizada. Tente de novo em alguns minutos.";
    if (error.status === 413) return "O arquivo é grande demais. Envie um arquivo menor.";
    if (error.status === 415) return "Envie o documento em PDF, JPG, PNG ou WEBP.";
    if (error.status === 422) return "O arquivo foi recusado na verificação de segurança. Confira o arquivo e tente com outro.";
    if (error.status === 403) return "Você não tem permissão para anexar documentos deste veículo.";
    if (error.status === 404) return "Este veículo não foi encontrado nos pátios em que você trabalha.";
  }
  return "Não foi possível enviar o arquivo. Confira a conexão e tente de novo.";
}

export default DocumentoDaLiberacao;
