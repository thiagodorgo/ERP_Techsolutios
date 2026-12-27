import { FileUp } from "lucide-react";
import type { CSSProperties } from "react";
import { useRef, useState } from "react";

import { Alert, Button } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { uploadAttachment } from "../../../attachments/attachments.service";
import type { ReleaseApiContext, ReleaseDocumentType } from "../release.types";

// B-FECHA-RECEPCAO-TELA (F3) — o documento exigido se anexa na própria linha do requisito. A tela só anexa e mostra se o
// requisito está cumprido (não lista nem abre o documento); quem o cumpre é o servidor, pelo tipo do documento.
export const DOCUMENT_TYPE_BY_REQUIREMENT: Readonly<Partial<Record<string, ReleaseDocumentType | "crlv">>> = {
  OWNERSHIP_PROOF: "crlv",
  AUTHORITY_RELEASE: "oficio",
  JUDICIAL_RELEASE: "mandado",
};

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // conferência antes de enviar; quem valida de verdade é o servidor
const ACCEPTED_FILE = /\.(pdf|jpe?g|png|webp)$/i;
const WRONG_TYPE = "Envie o documento em PDF, JPG, PNG ou WEBP.";

const area: CSSProperties = { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "var(--space-8)", marginTop: "var(--space-4)", minWidth: 0 };
const actions: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-8)" };
const attached: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--text-primary)" };
const muted: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", margin: 0, overflowWrap: "anywhere" };

/** Cada arquivo escolhido tem a sua chave: o reenvio a repete, e a resposta perdida não guarda duas vezes. */
type Attempt = { readonly file: File; readonly key: string };

export function DocumentoExigido({
  processId,
  context,
  documentType,
  requirementLabel,
  satisfied,
  canAttach,
  disabled,
  onAttached,
}: {
  readonly processId: string;
  readonly context: ReleaseApiContext;
  readonly documentType: ReleaseDocumentType | "crlv";
  readonly requirementLabel: string;
  readonly satisfied: boolean;
  readonly canAttach: boolean;
  readonly disabled: boolean;
  /** Relê a liberação: só a leitura nova diz se o requisito ficou cumprido. */
  readonly onAttached?: () => Promise<unknown>;
}) {
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  async function send(next: Attempt): Promise<void> {
    setUploading(true);
    setError(null);
    try {
      await uploadAttachment(context, "custody_document", processId, next.file, next.key, undefined, documentType);
    } catch (cause) {
      // "Já enviado" é a resposta ao reenvio de um arquivo que foi guardado sem a resposta chegar: segue para a releitura.
      if (!(cause instanceof ApiError && cause.reason === "already_uploaded")) {
        setError(refusalMessage(cause));
        setUploading(false);
        return;
      }
    }
    setAttempt(null);
    await onAttached?.();
    setUploading(false);
  }

  function choose(file: File | undefined): void {
    if (fileInput.current) fileInput.current.value = "";
    if (!file || uploading) return;
    const refused = !ACCEPTED_FILE.test(file.name) ? WRONG_TYPE : file.size > MAX_UPLOAD_BYTES ? "O arquivo passa de 20 MB. Envie um arquivo menor." : null;
    if (refused) {
      setAttempt(null);
      setError(refused);
      return;
    }
    const next = { file, key: newUploadKey() };
    setAttempt(next);
    void send(next);
  }

  return (
    <div style={area} data-documento-exigido="">
      {error ? (
        <div role="alert">
          <Alert title="O documento não foi guardado" tone="danger">
            {error}
          </Alert>
        </div>
      ) : null}
      {attempt ? <p style={muted}>Arquivo escolhido: {attempt.file.name}</p> : null}
      <div style={actions}>
        {satisfied ? <span style={attached}>Documento anexado</span> : null}
        {canAttach ? (
          <>
            <input
              ref={fileInput}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              hidden
              aria-label={`Arquivo: ${requirementLabel}`}
              onChange={(event) => choose(event.target.files?.[0])}
            />
            {attempt && error ? (
              <Button type="button" size="sm" onClick={() => void send(attempt)} disabled={disabled || uploading} aria-label={`Tentar de novo: ${requirementLabel}`}>
                Tentar de novo
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => fileInput.current?.click()}
              disabled={disabled || uploading}
              aria-label={`${satisfied ? "Enviar outro" : "Anexar documento"}: ${requirementLabel}`}
            >
              <FileUp size={14} aria-hidden /> {uploading ? "Guardando…" : satisfied ? "Enviar outro" : "Anexar documento"}
            </Button>
          </>
        ) : null}
      </div>
      {!canAttach && !satisfied ? <p style={muted}>Você não pode anexar documentos deste veículo. Peça a quem cuida do pátio.</p> : null}
    </div>
  );
}

function newUploadKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function refusalMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 503) return "A verificação de segurança dos arquivos está fora do ar. Sem ela o documento não é guardado. Tente de novo em alguns minutos.";
    if (error.status === 413) return "O arquivo é grande demais. Envie um arquivo menor.";
    if (error.status === 415) return WRONG_TYPE;
    if (error.status === 422) return "O arquivo foi recusado na verificação de segurança. Confira o arquivo e tente com outro.";
    if (error.status === 403) return "Você não tem permissão para anexar documentos deste veículo.";
    if (error.status === 404) return "Este veículo não foi encontrado nos pátios em que você trabalha.";
  }
  return "Não foi possível enviar o arquivo. Confira a conexão e tente de novo.";
}

export default DocumentoExigido;
