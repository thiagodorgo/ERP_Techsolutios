import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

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
    <div className="exit-inspection-term-window">
      <Modal open onClose={onClose} size="lg" title="Termo de vistoria de saída">
        {failed ? <Alert title="Não foi possível preparar o termo" tone="danger">Confira se a vistoria de saída e a ciência foram concluídas.</Alert> : null}
        {term ? <ExitInspectionTermPreview key={term.documentId} term={term} context={context} />
          : <div className="pat-ab-detail-actions"><Button type="button" disabled={busy} onClick={() => void issue()}>
            {busy ? "Preparando…" : source ? "Preparar reimpressão" : "Emitir termo"}
          </Button></div>}
      </Modal>
    </div>
  );
}

const SIGNATURE_ON_PAPER = "Assinatura disponível na impressão";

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

  // Como na vistoria de entrada: a imagem da assinatura só vai para o papel, nunca para a prévia na tela.
  const sheet = (paper: boolean) => term.legacyLayout ? (
    <LegacyExitInspectionSheets paper={paper} term={term} logoUrl={logo ? logos[logo.id] : null} sources={sources} image={image} />
  ) : (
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
          {term.observation ? <p className="vistoria-saida-impresso__observacao">{term.observation}</p> : null}
        </section>
        <RefusalDetails term={term} />
        <section>
          <h3>Fotos</h3>
          <div className="vistoria-saida-impresso__fotos">{term.photos.map(({ label, attachmentId }, index) => (
            <figure key={attachmentId ?? index}>{image(attachmentId, label)}<figcaption>{label}</figcaption></figure>
          ))}</div>
        </section>
        <section className="vistoria-saida-impresso__assinaturas" aria-label="Assinaturas">
          {term.signatures.map(({ label, attachmentId, name, status }) => (
            <div key={label}><h3>{label}</h3>{attachmentId ? paper ? image(attachmentId, label) : <p>{SIGNATURE_ON_PAPER}</p> : null}
              <p>{name ?? "—"}{status === "refused" ? " · Recusou assinar" : ""}</p>
            </div>
          ))}
        </section>
      </article>
  );

  return (
    <div className="page-stack">
      <style>{`
        .vistoria-saida-print { display: none; }
        @media print {
          @page { size: A4; margin: 0; }
          body:has(> .vistoria-saida-print) > :not(.vistoria-saida-print) { display: none !important; }
          body:has(> .vistoria-saida-print) { margin: 0 !important; padding: 0 !important; overflow: visible !important; }
          .vistoria-saida-print { display: block; }
          .vistoria-saida-impresso { color: black; background: white; }
          .vistoria-saida-impresso figure, .vistoria-saida-impresso__assinaturas { break-inside: avoid; }
          .vistoria-saida-impresso--a4 { padding: 0; display: block; }
          .vistoria-saida-impresso__pagina { display: block; width: 210mm; height: 297mm; break-inside: avoid; }
          .vistoria-saida-impresso__pagina + .vistoria-saida-impresso__pagina { break-before: page; }
          .vistoria-saida-impresso__anexo { break-before: page; }
          .vistoria-saida-impresso__grupo-fotos { break-inside: avoid; }
          .vistoria-saida-impresso__grupo-fotos + .vistoria-saida-impresso__grupo-fotos { break-before: page; }
        }
      `}</style>
      {sheet(false)}
      {typeof document === "undefined" ? null : createPortal(<div className="vistoria-saida-print">{sheet(true)}</div>, document.body)}
      <div className="pat-ab-detail-actions vistoria-saida-impresso__acoes"><Button type="button" disabled={loading === true} onClick={() => window.print()}>Imprimir</Button></div>
    </div>
  );
}

function TermFields({ fields }: { readonly fields: ExitInspectionTerm["company"] }) {
  return <dl>{fields.map(({ label, value }, index) => <div key={`${index}:${label}`}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}</dl>;
}


function RefusalDetails({ term }: { readonly term: ExitInspectionTerm }) {
  if (!term.refusal) return null;
  const { reason, witnesses, observation } = term.refusal;
  return (
    <section>
      <h3>Recusa de assinatura na ciência</h3>
      <TermFields fields={[
        { label: "Motivo da recusa", value: reason },
        ...witnesses.map((name, index) => ({ label: `Testemunha ${index + 1}`, value: name })),
        ...(observation && observation !== term.observation ? [{ label: "Observação da ciência", value: observation }] : []),
      ]} />
    </section>
  );
}

function LegacyExitInspectionSheets({ paper, term, logoUrl, sources, image }: {
  readonly paper: boolean;
  readonly term: ExitInspectionTerm;
  readonly logoUrl?: string | null;
  readonly sources: Readonly<Record<string, string | null | undefined>>;
  readonly image: (attachmentId: string | null, label: string) => ReactNode;
}) {
  const supplemental = term.photos.filter(({ page, attachmentId }) => page === undefined && attachmentId !== null);
  const groups: Array<typeof supplemental> = [];
  for (let offset = 0; offset < supplemental.length; offset += 6) groups.push(supplemental.slice(offset, offset + 6));

  const hasAppendix = term.refusal !== null || groups.length > 0;
  const plate = term.vehicle.find(({ label }) => label === "Placa")?.value;
  const date = term.vehicle.find(({ label }) => label === "Data")?.value;
  const time = term.vehicle.find(({ label }) => label === "Hora")?.value;

  return (
    <article className="vistoria-saida-impresso vistoria-saida-impresso--a4" aria-label={term.title}>
      {[1, 2].map((page) => (
        <svg key={page} className="vistoria-saida-impresso__pagina" viewBox="0 0 595 842" role="img"
          aria-label={`${term.title}, página ${page} de 2`} fontFamily="Helvetica, Arial, sans-serif" fontSize={8}>
          <rect width={595} height={842} fill="white" />
          {logoUrl ? <image href={logoUrl} x={20} y={15} width={70} height={70} /> : null}
          <text x={hasAppendix ? 565 : 530} y={30} textAnchor={hasAppendix ? "end" : undefined}>
            {`${hasAppendix ? "Folha do termo" : "Página"} 0${page}/02`}
          </text>
          {term.company.map(({ label, value, x, y }) => (
            <text key={label} x={x} y={y} fontWeight={label === "Empresa" ? 700 : undefined}>
              {label === "CNPJ" && value ? `CNPJ: ${value}` : value}
            </text>
          ))}
          <text x={150} y={110} fontSize={16} fontWeight={700}>{term.title}</text>
          <text x={30} y={135} fontSize={10} fontWeight={700}>Dados do Veículo</text>
          <PositionedTermFields fields={term.vehicle} />
          <line x1={20} x2={580} y1={210} y2={210} stroke="currentColor" strokeWidth={0.5} />
          {page === 1 ? (
            <>
              <text x={30} y={225} fontSize={10} fontWeight={700}>Dados da Vistoria</text>
              <text x={30} y={240}>Legenda S = Sim  |  N = Não  |  A = Avariado</text>
              <PositionedTermFields fields={term.inspection} />
              <line x1={20} x2={580} y1={395} y2={395} stroke="currentColor" strokeWidth={0.5} />
              <rect x={30} y={650} width={540} height={70} rx={7} fill="none" stroke="currentColor" strokeWidth={0.5} />
              <text x={40} y={665}>Observação:</text>
              {term.observation ? <foreignObject x={40} y={671} width={520} height={42}><div className="vistoria-saida-impresso__observacao">{term.observation}</div></foreignObject> : null}
            </>
          ) : null}
          {term.photos.filter((photo) => photo.page === page).map(({ label, attachmentId, x, y, width, height, movedToAppendix }, index) => {
            const src = attachmentId ? sources[attachmentId] : null;
            return src ? <image key={index} href={src} x={x} y={y} width={width} height={height} /> : (
              <g key={index}>
                <rect x={x} y={y} width={width} height={height} fill="none" stroke="currentColor" strokeWidth={0.5} />
                <text x={(x ?? 0) + 6} y={(y ?? 0) + 14}>{label} · {movedToAppendix ? "Ver anexo" : "Sem imagem"}</text>
              </g>
            );
          })}
          {page === 2 ? term.signatures.map(({ label, attachmentId, status }, index) => {
            const x = index ? 320 : 30;
            const src = attachmentId ? sources[attachmentId] : null;
            return (
              <g key={label}>
                <rect x={x} y={700} width={250} height={90} rx={7} fill="none" stroke="currentColor" strokeWidth={0.5} />
                <text x={x + 10} y={715}>{label}:</text>
                {index ? <text x={330} y={730}>RG:________________　 Data: {date}　 Hora: {time}</text> : null}
                {src && paper ? <image href={src} x={x + (index ? 20 : 15)} y={740} width={200} height={35} /> : null}
                {attachmentId && !paper ? <text x={x + 15} y={760}>{SIGNATURE_ON_PAPER}</text> : null}
                {status === "refused" ? <text x={x + 15} y={755}>Recusou assinar</text> : null}
                <line x1={x + 15} x2={x + 215} y1={775} y2={775} stroke="currentColor" strokeWidth={0.5} />
              </g>
            );
          }) : null}
        </svg>
      ))}
      {hasAppendix ? (
        <div className="vistoria-saida-impresso__anexo">
          <header><h2>Anexo do termo de vistoria de saída</h2>{plate ? <p>Placa {plate}</p> : null}</header>
          <RefusalDetails term={term} />
          {groups.map((photos, index) => (
            <section className="vistoria-saida-impresso__grupo-fotos" key={index}>
              <h3>Fotos complementares</h3>
              <div className="vistoria-saida-impresso__fotos">{photos.map(({ label, attachmentId }) => (
                <figure key={attachmentId}>{image(attachmentId, label)}<figcaption>{label}</figcaption></figure>
              ))}</div>
            </section>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function PositionedTermFields({ fields }: { readonly fields: ExitInspectionTerm["vehicle"] }) {
  return fields.map(({ label, value, x, y, valueX }) => (
    <g key={label}>
      <text x={x} y={y}>{label}:</text>
      <text x={valueX} y={y} fontWeight={700}>{value}</text>
    </g>
  ));
}
