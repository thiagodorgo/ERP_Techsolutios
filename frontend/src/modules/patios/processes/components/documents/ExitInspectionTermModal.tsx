import { useEffect, useRef, useState } from "react";

import { Alert, Button, Modal } from "../../../../../components/ui";
import { downloadChecklistAttachment } from "../../../../checklists/checklist-attachments.service";
import { useEvidenceSources } from "../../../../checklists/components/ChecklistEvidencePhotos";
import { fetchBranchLogoObjectUrl } from "../../../../registry/branches/branches.service";
import type { ExitDocumentsApiContext } from "../../exit-documents.types";
import { issueExitInspectionTerm, type ExitInspectionTerm } from "../../exit-inspection-term";

export function ExitInspectionTermModal({ context, processId, source, onClose, onIssued }: {
  readonly context: ExitDocumentsApiContext;
  readonly processId: string;
  readonly source?: { documentId: string; version: number | null };
  readonly onClose: () => void;
  readonly onIssued: () => void;
}) {
  const [term, setTerm] = useState<ExitInspectionTerm | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = useRef(false);
  const submitting = useRef(false);
  useEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);

  async function issue() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const result = await issueExitInspectionTerm(context, processId, source);
      if (!current.current) return;
      setTerm(result);
      onIssued();
    } catch {
      if (current.current) setFailed(true);
    } finally {
      submitting.current = false;
      if (current.current) setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} size="lg" title="Termo de vistoria de saída">
      {failed ? <Alert title="Não foi possível preparar o termo" tone="danger">Confira se a vistoria de saída e a ciência foram concluídas.</Alert> : null}
      {term ? <ExitInspectionTermPreview term={term} context={context} />
        : <div className="pat-ab-detail-actions"><Button type="button" disabled={busy} onClick={() => void issue()}>
          {busy ? "Preparando…" : source ? "Preparar reimpressão" : "Emitir termo"}
        </Button></div>}
    </Modal>
  );
}

function ExitInspectionTermPreview({ term, context }: { readonly term: ExitInspectionTerm; readonly context: ExitDocumentsApiContext }) {
  const attachments = [...term.photos, ...term.signatures].flatMap(({ attachmentId }) => attachmentId ? [{ id: attachmentId }] : []);
  const logo = term.branchId && term.logoAttachmentId ? { branchId: term.branchId, id: term.logoAttachmentId } : null;
  const sources = useEvidenceSources(attachments, ({ id }) =>
    downloadChecklistAttachment({ ...context, tenantId: context.tenantId ?? "", role: context.role ?? "", permissions: context.permissions ?? [] }, term.runId, id));
  const logos = useEvidenceSources(logo ? [logo] : [], async ({ id, branchId }) => ({
    objectUrl: await fetchBranchLogoObjectUrl(context, branchId, id), blob: new Blob(), fileName: "", mimeType: "",
  }));
  const loading = attachments.some(({ id }) => sources[id] === undefined) || (logo && logos[logo.id] === undefined);
  const image = (attachmentId: string | null, label: string) => {
    const src = attachmentId ? sources[attachmentId] : null;
    return src ? <img src={src} alt={label} /> : <span>{src === undefined ? "Carregando…" : "Imagem indisponível"}</span>;
  };

  return (
    <div className="page-stack">
      <style>{`
        @media print {
          @page { size: A4; margin: 12mm; }
          body * { visibility: hidden; }
          body:has(.vistoria-saida-impresso) { overflow: visible !important; }
          .vistoria-saida-impresso, .vistoria-saida-impresso * { visibility: visible; }
          .ui-overlay:has(.vistoria-saida-impresso),
          .ui-modal:has(.vistoria-saida-impresso),
          .ui-modal__body:has(.vistoria-saida-impresso) { position: static; display: block; overflow: visible; max-height: none; }
          .vistoria-saida-impresso { position: absolute; inset: 0; width: 100%; }
          .vistoria-saida-impresso figure, .vistoria-saida-impresso__assinaturas { break-inside: avoid; }
        }
      `}</style>
      <article className="vistoria-saida-impresso" aria-label={term.title}>
        <header>
          {logo && logos[logo.id] ? <img className="vistoria-saida-impresso__logo" src={logos[logo.id] ?? ""} alt="Marca da organização" /> : null}
          <h2>{term.title}</h2>
          <TermFields fields={term.company} />
        </header>
        <section><h3>Dados do Veículo</h3><TermFields fields={term.vehicle} /></section>
        <section>
          <h3>Dados da Vistoria</h3>
          <p>Legenda: S = Sim | N = Não | A = Avariado</p>
          <TermFields fields={term.inspection} />
        </section>
        <section>
          <h3>Fotos</h3>
          <div className="vistoria-saida-impresso__fotos">{term.photos.map(({ label, attachmentId }) => (
            <figure key={attachmentId}>{image(attachmentId, label)}<figcaption>{label}</figcaption></figure>
          ))}</div>
        </section>
        <section className="vistoria-saida-impresso__assinaturas" aria-label="Assinaturas">
          {term.signatures.map(({ label, attachmentId, name, status }) => (
            <div key={label}><h3>{label}</h3>{attachmentId ? image(attachmentId, label) : null}
              <p>{name ?? "—"}{status === "refused" ? " · Recusou assinar" : ""}</p>
            </div>
          ))}
        </section>
      </article>
      <div className="pat-ab-detail-actions vistoria-saida-impresso__acoes"><Button type="button" disabled={loading === true} onClick={() => window.print()}>Imprimir</Button></div>
    </div>
  );
}

function TermFields({ fields }: { readonly fields: ExitInspectionTerm["company"] }) {
  return <dl>{fields.map(({ label, value }, index) => <div key={`${index}:${label}`}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}</dl>;
}
