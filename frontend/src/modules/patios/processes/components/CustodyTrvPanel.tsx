import { Upload } from "lucide-react";
import { useRef, useState } from "react";

import { StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { downloadAttachment, revokeAttachmentUrl, uploadAttachment, useEntityAttachments } from "../../../attachments";
import type { AttachmentView } from "../../../attachments";
import type { ProcessesApiContext } from "../processes.types";

export function CustodyTrvPanel({ context, processId, canRead, canUpload }: {
  readonly context: ProcessesApiContext;
  readonly processId: string;
  readonly canRead: boolean;
  readonly canUpload: boolean;
}) {
  const { items, loading, forbidden, source, refresh } = useEntityAttachments(context, "custody_document", canRead ? processId : "");
  const [selected, setSelected] = useState<{ file: File; requestId: string } | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "danger" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const guides = items.filter((item) => item.entityType === "custody_document" && item.entityId === processId && item.documentType === "trv");

  async function runAction(action: () => Promise<void>, failure: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch {
      setFeedback({ tone: "danger", text: failure });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (!canUpload || !selected) return;
    await runAction(async () => {
      const saved = await uploadAttachment(context, "custody_document", processId, selected.file, selected.requestId, undefined, "trv");
      if (!saved) throw new Error("Resposta sem a guia");
      setSelected(null);
      if (input.current) input.current.value = "";
      setFeedback({ tone: "info", text: saved.status === "stored" ? "Guia anexada." : "Guia enviada para verificação." });
      if (canRead) await refresh();
    }, "Não foi possível confirmar o envio da guia. Tente novamente.");
  }

  async function download(guide: AttachmentView) {
    if (!canRead || guide.status !== "stored") return;
    await runAction(async () => {
      const result = await downloadAttachment(context, guide.id, guide.fileName);
      const link = document.createElement("a");
      link.href = result.objectUrl;
      link.download = result.fileName;
      try {
        link.click();
      } finally {
        setTimeout(() => revokeAttachmentUrl(result.objectUrl), 0);
      }
    }, "Não foi possível baixar a guia.");
  }

  return (
    <Card title="Guias de recolhimento (TRV)">
      <div className="page-stack">
        {canUpload ? (
          <div className="work-orders-actions">
            <input ref={input} type="file" hidden aria-label="Arquivo da guia de recolhimento" accept=".pdf,.jpg,.jpeg,.png"
              disabled={busy} onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                setSelected(file ? { file, requestId: globalThis.crypto.randomUUID() } : null);
              }} />
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
              <Upload size={14} aria-hidden /> Escolher arquivo
            </Button>
            {selected ? <span role="status">{selected.file.name}</span> : null}
            <Button type="button" size="sm" disabled={busy || !selected} onClick={() => void save()}>
              Anexar guia
            </Button>
          </div>
        ) : null}
        {feedback ? <Alert title="Guia de recolhimento" tone={feedback.tone}>{feedback.text}</Alert> : null}
        {canRead ? (
          loading ? <Skeleton lines={2} /> :
          forbidden ? <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar as guias deste processo." /> :
          source === "fallback" ? <StatePanel embedded tone="error" title="Não foi possível carregar as guias" detail="Confira a conexão e tente novamente."
            actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} /> :
          guides.length === 0 ? <StatePanel embedded tone="empty" title="Nenhuma guia anexada" detail="As guias guardadas para este processo aparecem aqui." /> :
          <ul>
            {guides.map((guide) => (
              <li key={guide.id} className="work-orders-actions">
                <span>{guide.fileName}</span>
                {guide.status === "stored" ? <Button type="button" size="sm" variant="secondary" disabled={busy}
                  onClick={() => void download(guide)}>Baixar guia</Button> : <span>Download indisponível</span>}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}
