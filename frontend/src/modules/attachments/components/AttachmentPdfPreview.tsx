import { useEffect, useState } from "react";

import { Alert, Button, Skeleton } from "../../../components/ui";
import { downloadAttachment, revokeAttachmentUrl } from "../attachments.service";
import type { AttachmentView, AttachmentsApiContext } from "../attachments.types";

type PreviewState = { status: "loading" } | { status: "ready"; objectUrl: string } | { status: "error" };

export function isPreviewablePdf(attachment: AttachmentView): boolean {
  return attachment.status === "stored" && attachment.contentType === "application/pdf";
}

// B-LEG-M01-08 / F-01: mesma leitura autenticada dos anexos; nenhuma URL pública ou token no frame.
// A URL pertence a esta montagem e é liberada também se a resposta chegar depois de fechar o detalhe.
export function AttachmentPdfPreview({ attachment, context, onClose }: {
  readonly attachment: AttachmentView;
  readonly context: AttachmentsApiContext;
  readonly onClose: () => void;
}) {
  const [state, setState] = useState<PreviewState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setState({ status: "loading" });
    const timeout = setTimeout(() => {
      active = false;
      setState({ status: "error" });
    }, 30_000);

    async function load() {
      try {
        if (!isPreviewablePdf(attachment)) throw new Error("preview_unavailable");
        const result = await downloadAttachment(context, attachment.id, attachment.fileName);
        if (!active) {
          revokeAttachmentUrl(result.objectUrl);
          return;
        }
        if (result.contentType.split(";")[0]?.trim().toLowerCase() !== "application/pdf") {
          revokeAttachmentUrl(result.objectUrl);
          setState({ status: "error" });
          return;
        }
        objectUrl = result.objectUrl;
        setState({ status: "ready", objectUrl });
      } catch {
        if (active) setState({ status: "error" });
      } finally {
        clearTimeout(timeout);
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timeout);
      revokeAttachmentUrl(objectUrl);
    };
  }, [attachment, context, attempt]);

  return (
    <section aria-label={`Prévia de ${attachment.fileName}`} style={{ display: "grid", gap: "var(--space-12)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--space-8)" }}>
        <strong>{attachment.fileName}</strong>
        <Button type="button" size="sm" variant="secondary" onClick={onClose}>Fechar prévia</Button>
      </div>
      {state.status === "loading" ? <Skeleton lines={4} /> : null}
      {state.status === "error" ? (
        <Alert tone="danger" title="Não foi possível visualizar o PDF">
          <p>Confira sua conexão e tente novamente.</p>
          <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>Tentar novamente</Button>
        </Alert>
      ) : null}
      {state.status === "ready" ? (
        <>
          <iframe title={`Prévia de ${attachment.fileName}`} src={state.objectUrl} style={{ width: "100%", height: "60vh", border: 0 }} />
          <a href={state.objectUrl} target="_blank" rel="noopener noreferrer">Abrir PDF em outra aba</a>
        </>
      ) : null}
    </section>
  );
}
