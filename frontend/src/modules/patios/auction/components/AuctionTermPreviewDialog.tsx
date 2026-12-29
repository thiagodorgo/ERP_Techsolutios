import { Printer, X } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { Alert, Button, Skeleton } from "../../../../components/ui";
import { decodeImageInBrowser, useDecodedLogo } from "../../../../lib/imagem-decodificada";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { fetchBranchLogoObjectUrl } from "../../../registry/branches/branches.service";
import { AUCTION_TERM_LABELS, termDay, termHour, transportLabel } from "../auction-document.adapter";
import { AuctionDocumentError, getAuctionTerm } from "../auction-document.service";
import type { AuctionDocumentRef, AuctionTerm } from "../auction-document.types";
import type { AuctionApiContext } from "../auction.types";
import { AuctionCommitmentTermDocument } from "./AuctionCommitmentTermDocument";
import { AuctionReleaseTermDocument } from "./AuctionReleaseTermDocument";

// B-LEG-M06-06 (06b) — a prévia dos impressos do leilão, em paisagem: a folha à esquerda; o que está gravado e as ações
// à direita, sempre à vista. Tela-modelo: `ExitDocumentPrint.tsx` (mesma folha A4 e mesma regra de impressão) na janela
// grande da biblioteca (`ui-modal--lg`). Lê a VERSÃO presa ao ato; imprimir não grava nada.

/** D-DONO-2712-TERMOS-LEILAO: abre quem lê o processo, os dados pessoais e o valor da venda. O servidor confere de novo. */
const TERM_PERMISSIONS = ["impound:read", "parties:read_personal", "reports:money:read"] as const;

const STYLE = `.auction-term-dialog:focus { outline: none; }
.auction-term-body { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: var(--space-16); flex: 1; min-height: 0; padding-top: var(--space-12); }
.auction-term-sheet-area { overflow-y: auto; min-height: 0; }
.auction-term-side { display: flex; flex-direction: column; gap: var(--space-12); min-height: 0; overflow-y: auto; }
.auction-term-side dl { display: grid; gap: var(--space-8); margin: 0; }
.auction-term-side dt { font-size: 12px; color: var(--text-secondary); }
.auction-term-side dd { margin: 0; color: var(--text-strong); font-weight: 600; overflow-wrap: anywhere; }
.auction-term-actions { display: grid; gap: var(--space-8); }
.auction-term-actions .ui-button { min-height: 44px; justify-content: center; }
@media screen { [data-auction-term-sheet] { border: 1px solid var(--border-subtle); max-width: 794px; margin: 0 auto; } }
@media screen and (max-width: 720px) {
  .auction-term-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .auction-term-side { order: -1; }
}
@page { size: A4; margin: 0; }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; height: 297mm !important; overflow: hidden !important; }
  body * { visibility: hidden !important; }
  [data-auction-term-sheet], [data-auction-term-sheet] * { visibility: visible !important; }
  [data-auction-term-sheet] { position: fixed; left: 0; top: 0; width: 210mm; height: 297mm; margin: 0; padding: 0; border: 0; background: var(--color-neutral-0); }
  [data-auction-term-sheet] > svg { width: 210mm; height: 297mm; }
}`;

async function loadLogo(context: AuctionApiContext, source: string) {
  const [branchId, attachmentId] = source.split(":", 2);
  let createdUrl: string | null = null;
  try {
    createdUrl = await fetchBranchLogoObjectUrl(context, branchId, attachmentId);
    await decodeImageInBrowser(createdUrl);
    return { status: "ready", logoUrl: createdUrl } as const;
  } catch {
    if (createdUrl) URL.revokeObjectURL(createdUrl);
    return { status: "unavailable" } as const;
  }
}

type Load =
  | { readonly status: "loading" | "forbidden" | "without_snapshot" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly term: AuctionTerm };

function useAuctionTerm(context: AuctionApiContext | undefined, document: AuctionDocumentRef, allowed: boolean) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const { kind, processId, documentId, version } = document;

  useEffect(() => {
    if (!allowed || !context) return;
    let cancelled = false;
    setLoad({ status: "loading" });
    getAuctionTerm(context, { kind, processId, documentId, version }).then(
      (reading) => {
        if (!cancelled) setLoad(reading);
      },
      (error: unknown) => {
        if (cancelled) return;
        const failure = error instanceof AuctionDocumentError ? error : new AuctionDocumentError(0);
        setLoad(failure.status === 403 ? { status: "forbidden" } : { status: "error", message: failure.message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [allowed, context, kind, processId, documentId, version, attempt]);

  return { load: allowed ? load : ({ status: "forbidden" } as const), retry: () => setAttempt((value) => value + 1) };
}

function Detail({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function RecordedDetails({ term }: { readonly term: AuctionTerm }) {
  const { timeZone } = term.snapshot;
  const moment = (value: string) => `${termDay(value, timeZone)}, ${termHour(value, timeZone)}`;
  return (
    <dl>
      {term.kind === "release" ? (
        <>
          <Detail label="Retirado por">{term.snapshot.retriever.name}</Detail>
          <Detail label="Retirado em">{moment(term.snapshot.releasedAt)}</Detail>
          <Detail label="Transporte">
            {[transportLabel(term.snapshot.transport.modality), term.snapshot.transport.plate, term.snapshot.transport.carrierName].filter(Boolean).join(" · ")}
          </Detail>
        </>
      ) : (
        <>
          <Detail label={term.snapshot.byProxy ? "Assinado pelo procurador" : "Assinado por"}>{term.snapshot.signer.name}</Detail>
          <Detail label="Assinado em">{moment(term.snapshot.signedAt)}</Detail>
        </>
      )}
      <Detail label="Veículo">{[term.snapshot.vehicle.plate, term.snapshot.vehicle.brand, term.snapshot.vehicle.model].filter(Boolean).join(" · ")}</Detail>
      <Detail label="Versão gravada">{`${term.version}, emitida em ${moment(term.issuedAt)}`}</Detail>
    </dl>
  );
}

type AuctionTermPreviewDialogProps = {
  readonly context: AuctionApiContext | undefined;
  readonly document: AuctionDocumentRef;
  readonly onClose: () => void;
};

/** Outra organização, outro documento ou outra versão é outra janela: nada do anterior fica na tela. */
export function AuctionTermPreviewDialog(props: AuctionTermPreviewDialogProps) {
  const { kind, processId, documentId, version } = props.document;
  return <PreviewDialog key={[props.context?.tenantId ?? "", kind, processId, documentId, version].join(":")} {...props} />;
}

function PreviewDialog({ context, document: reference, onClose }: AuctionTermPreviewDialogProps) {
  const { can } = usePermissions();
  const { load, retry } = useAuctionTerm(context, reference, TERM_PERMISSIONS.every((permission) => can(permission)));
  const term = load.status === "ready" ? load.term : null;
  const logoSource = term?.snapshot.logo ? `${term.snapshot.logo.branchId}:${term.snapshot.logo.attachmentId}` : null;
  const logo = useDecodedLogo(context, logoSource, loadLogo);
  const logoUrl = logo.status === "ready" ? logo.logoUrl : null;
  const printReady = term !== null && logo.status !== "loading";
  const label = AUCTION_TERM_LABELS[reference.kind];
  const dialog = useRef<HTMLElement>(null);

  // O foco entra na janela ao abrir e volta para onde estava ao fechar.
  useEffect(() => {
    const previous = window.document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => previous?.focus?.();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !dialog.current) return;
    const buttons = [...dialog.current.querySelectorAll<HTMLElement>("button:not([disabled])")];
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    const active = window.document.activeElement;
    const leaving = event.shiftKey ? active === first || active === dialog.current : active === last;
    if (!leaving) return;
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }

  return (
    <div className="ui-overlay ui-overlay--center" role="presentation">
      <style>{STYLE}</style>
      <section ref={dialog} className="ui-modal ui-modal--lg auction-term-dialog" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}>
        <header>
          <h2>{label}</h2>
          <button type="button" onClick={onClose} aria-label="Fechar prévia">
            <X size={18} aria-hidden />
          </button>
        </header>
        <div className="auction-term-body">
          <div className="auction-term-sheet-area">
            {load.status === "loading" ? (
              <div role="status" aria-label="Carregando o documento">
                <Skeleton lines={8} />
              </div>
            ) : null}
            {load.status === "forbidden" ? (
              <Alert title="Acesso não permitido" tone="warning">
                Para abrir este documento, o seu perfil precisa ver os dados pessoais e o valor da venda.
              </Alert>
            ) : null}
            {load.status === "without_snapshot" ? (
              <Alert title="Este documento não pode ser impresso" tone="warning">
                Esta versão foi gravada sem todos os dados do impresso. Eles não são completados com o cadastro de hoje.
              </Alert>
            ) : null}
            {load.status === "error" ? (
              <Alert title="Não foi possível carregar o documento" tone="danger">
                {load.message}
              </Alert>
            ) : null}
            {term ? (
              <div data-auction-term-sheet="">
                {term.kind === "commitment" ? <AuctionCommitmentTermDocument term={term} logoUrl={logoUrl} /> : <AuctionReleaseTermDocument term={term} logoUrl={logoUrl} />}
              </div>
            ) : null}
          </div>
          <aside className="auction-term-side" aria-label="Dados gravados e ações">
            <div className="auction-term-actions">
              {load.status === "error" ? (
                <Button type="button" onClick={retry}>
                  Tentar de novo
                </Button>
              ) : null}
              <Button type="button" onClick={() => window.print()} disabled={!printReady}>
                <Printer size={16} aria-hidden /> Imprimir
              </Button>
              <Button type="button" variant="secondary" onClick={onClose}>
                Fechar
              </Button>
            </div>
            {logo.status === "unavailable" ? (
              <Alert title="Logo não carregado" tone="warning">
                O documento pode ser impresso sem o logo.
              </Alert>
            ) : null}
            {term ? <RecordedDetails term={term} /> : null}
          </aside>
        </div>
      </section>
    </div>
  );
}
