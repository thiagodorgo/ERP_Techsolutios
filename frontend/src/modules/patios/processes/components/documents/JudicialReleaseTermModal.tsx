import { Printer } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { StatePanel } from "../../../../../components/patterns/StatePanel";
import { Alert, Button, Modal, Skeleton } from "../../../../../components/ui";
import { isIssuingLogoSettled, useIssuingLogo } from "../../../../registry/branches/useIssuingBranch";
import { TermoLiberacaoFolha } from "../../../release/components/TermoLiberacaoFolha";
import type { ExitDocumentsApiContext } from "../../exit-documents.types";
import { JudicialTermError, loadJudicialTerm, toJudicialReleaseTerm, type JudicialTermSource } from "../../judicial-release-term";

// Abre e imprime o termo da liberação por ordem judicial, já guardado na saída. A folha é a do molde do sistema antigo
// (`TermoLiberacaoFolha`, variante judicial). Os dados da ordem não fazem parte do molde e ficam só na tela.

const PRINT_STYLE = `
  .termo-judicial-print { display: none; }
  @media print {
    @page { size: A4; margin: 0; }
    body:has(> .termo-judicial-print) > :not(.termo-judicial-print) { display: none !important; }
    body:has(> .termo-judicial-print) { margin: 0 !important; padding: 0 !important; }
    .termo-judicial-print { display: block; }
    .termo-judicial-print > svg { display: block; width: 210mm; height: 297mm; break-inside: avoid; }
  }
`;

type Load =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly source: JudicialTermSource }
  | { readonly status: "failed"; readonly kind: JudicialTermError["kind"] };

const FAILURES = {
  forbidden: { tone: "forbidden", title: null, detail: "O seu perfil não pode abrir o termo deste veículo." },
  not_found: { tone: "empty", title: "Termo não encontrado", detail: "Não há termo de liberação judicial guardado para este veículo." },
  invalid: { tone: "error", title: "Termo incompleto", detail: "O termo guardado está sem dados obrigatórios e não pode ser impresso." },
  unavailable: { tone: "error", title: "Não foi possível abrir o termo", detail: "Os dados do termo não chegaram." },
} as const;

export function JudicialReleaseTermModal({ context, processId, documentId, version, onClose }: {
  readonly context: ExitDocumentsApiContext;
  readonly processId: string;
  /** Ausente → o termo judicial mais recente. */
  readonly documentId?: string;
  readonly version?: number;
  readonly onClose: () => void;
}) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: "loading" });
    loadJudicialTerm(context, processId, documentId, version)
      .then((source) => { if (!cancelled) setLoad({ status: "ready", source }); })
      .catch((error: unknown) => {
        if (!cancelled) setLoad({ status: "failed", kind: error instanceof JudicialTermError ? error.kind : "unavailable" });
      });
    return () => { cancelled = true; };
  }, [context, processId, documentId, version, attempt]);

  const source = load.status === "ready" ? load.source : null;
  const logo = useIssuingLogo(source ? context : undefined, source?.process?.yardId);
  const term = useMemo(() => (source ? toJudicialReleaseTerm(source) : null), [source]);
  const ready = term !== null && isIssuingLogoSettled(logo);
  const failure = load.status === "failed" ? FAILURES[load.kind] : null;
  const incomplete = source !== null && (!source.process || !source.letterhead);
  const sheet = term && source ? (
    <TermoLiberacaoFolha term={term} judicial judicialBalance={source.snapshot.debtOpenAmount} logoUrl={logo.status === "ready" ? logo.logoUrl : null} />
  ) : null;

  return (
    <Modal open onClose={onClose} size="lg" title="Termo de liberação judicial">
      <div className="page-stack">
        <style>{PRINT_STYLE}</style>
        {load.status === "loading" ? <div role="status" aria-label="Carregando o termo"><Skeleton lines={8} /></div> : null}
        {failure ? (
          <StatePanel embedded tone={failure.tone} title={failure.title ?? "Acesso não permitido"} detail={<>
            <span>{failure.detail} </span>
            {load.status === "failed" && load.kind === "unavailable" ? (
              <button type="button" className="pat-btn" onClick={() => setAttempt((current) => current + 1)}>Tentar de novo</button>
            ) : null}
          </>} />
        ) : null}
        {source && sheet ? (
          <>
            <div className="pat-ab-detail-actions">
              <Button type="button" disabled={!ready} onClick={() => window.print()}>
                <Printer size={14} aria-hidden /> {ready ? "Imprimir" : "Preparando…"}
              </Button>
            </div>
            {incomplete ? (
              <Alert title="Parte do cadastro não chegou" tone="warning">
                Os dados da empresa ou do veículo que faltam saem em branco. Feche e abra de novo para tentar outra vez.
              </Alert>
            ) : null}
            <dl className="exit-documents-props" aria-label="Dados da ordem judicial">
              <div><dt>Processo judicial</dt><dd>{source.snapshot.courtCaseNumber}</dd></div>
              <div><dt>Vara</dt><dd>{source.snapshot.courtName}</dd></div>
              <div><dt>Ordem</dt><dd>{source.snapshot.orderReference}</dd></div>
            </dl>
            <div data-termo-judicial="">{sheet}</div>
            {typeof document === "undefined" ? null : createPortal(<div className="termo-judicial-print">{sheet}</div>, document.body)}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
