import { StatePanel } from "../../../../components/patterns/StatePanel";
import { FilePlus2, Printer, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";

import { DetailProp } from "../../../../components/patterns";
import { Alert, Button, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { formatBranchAddress } from "../../../registry/branches/branches.adapter";
import { isIssuingLetterheadSettled, useIssuingLetterhead, type IssuingLetterheadState } from "../../processes/useIssuingLetterhead";
import { formatInstantDate, formatInstantDateTime, isAccessRefusal, isUnanswered, presentationErrorText, presentationVehicleLabel, termBelongsToPresentation, termMatches } from "../presentations.adapter";
import { fetchPresentationHistory, issueAndPrintRepairTerm, listRepairTerms } from "../presentations.service";
import type { PresentationItem, PresentationsApiContext, RepairTerm } from "../presentations.types";

// Termo de reapresentação (REPAIR_PRESENTATION_TERM): o mesmo caminho dos outros documentos do processo
// (casca de `ExitDocumentPrint`). O papel só sai DEPOIS de o servidor guardar ou registrar a impressão, com o que ele
// devolveu. Emissões novas guardam os dados da folha; as anteriores podem ter apenas prazo e apresentação.
const overlay: CSSProperties = { position: "fixed", inset: 0, background: "var(--tela-veu-leve)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 24, overflow: "auto", zIndex: 60 };
const sheet: CSSProperties = { background: "var(--surface-panel)", borderRadius: 12, width: "min(1080px, 100%)" };
const header: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", padding: "16px 20px", borderBottom: "1px solid var(--border-subtle)" };
const body: CSSProperties = { padding: "20px 24px", display: "flex", flexDirection: "column", gap: 14 };
const paper: CSSProperties = { border: "1px solid var(--border-subtle)", padding: 32, display: "flex", flexDirection: "column", gap: 16, fontSize: 13, color: "var(--text-strong)" };
const termColumns: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: "var(--space-16)" };
const signature: CSSProperties = { borderTop: "1px solid currentColor", paddingTop: 4, marginTop: 48, textAlign: "center" };

const PRINT_STYLE = `@page { size: A4; margin: 0; }
@media print {
  body * { visibility: hidden !important; }
  [data-repair-term-sheet], [data-repair-term-sheet] * { visibility: visible !important; }
  [data-repair-term-sheet] { position: fixed; left: 0; top: 0; width: 210mm; margin: 0; padding: 18mm !important; border: 0 !important; background: var(--color-neutral-0); }
  .repair-term-noprint { display: none !important; }
}`;

export function RepairTermSheet({ item, term, letterhead, originLabel }: { readonly item: PresentationItem; readonly term: RepairTerm | null; readonly letterhead: IssuingLetterheadState; readonly originLabel?: string | null }) {
  const frozen = term?.printSnapshot;
  const issuer = frozen ? frozen.issuer : letterhead.status === "ready" ? letterhead.letterhead : null;
  const vehicle = frozen?.vehicle ?? item.vehicle;
  const origin = frozen ? frozen.originLabel : originLabel;
  const dueAt = term ? term.dueAt : item.dueAt;
  const presentedAt = term ? term.presentedAt : item.presentedAt;
  return (
    <div data-repair-term-sheet="" style={paper}>
      {issuer ? (
        <div style={{ textAlign: "center" }}>
          <strong>{issuer.displayName}</strong>
          <div>{[issuer.cnpj ? `CNPJ ${issuer.cnpj}` : null, formatBranchAddress(issuer.address), issuer.phone].filter(Boolean).join(" · ")}</div>
        </div>
      ) : null}
      <h2 style={{ fontSize: 17, textAlign: "center", margin: 0 }}>Termo de reapresentação após reparo</h2>
      <div>
        <div><strong>Placa:</strong> {vehicle.plate ?? "sem placa"}</div>
        <div><strong>Veículo:</strong> {presentationVehicleLabel(vehicle)}</div>
        <div><strong>Prazo de apresentação:</strong> {formatInstantDate(dueAt)}</div>
        <div><strong>Apresentado em:</strong> {presentedAt ? formatInstantDateTime(presentedAt) : "ainda não apresentado"}</div>
        {term ? <div><strong>Termo emitido em:</strong> {formatInstantDateTime(term.issuedAt)}</div> : null}
        {origin ? <div><strong>Origem do registro:</strong> {origin}</div> : null}
      </div>
      <div style={signature}>Responsável pelo veículo</div>
    </div>
  );
}

type Load = { readonly status: "loading" } | { readonly status: "forbidden" } | { readonly status: "error" } | {
  readonly status: "ready"; readonly terms: readonly RepairTerm[]; readonly term: RepairTerm | null; readonly originLabel: string | null;
};

export function RepairTermPrint({ item, context, onClose }: { readonly item: PresentationItem; readonly context: PresentationsApiContext; readonly onClose: () => void }) {
  const letterhead = useIssuingLetterhead(context, item.processId);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPrint, setPendingPrint] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Sem resposta, o termo pode ter sido guardado: a releitura acha o já emitido antes de oferecer outro.
  function retry() {
    setLoad({ status: "loading" });
    setAttempt((previous) => previous + 1);
  }
  useEffect(() => {
    let active = true;
    setLoad({ status: "loading" });
    void Promise.all([
      listRepairTerms(context, item.processId),
      fetchPresentationHistory(context, item.processId, item.id),
    ]).then(([terms, events]) => {
      const ownTerms = terms.filter((term) => termBelongsToPresentation(term, item));
      if (active) setLoad({
        status: "ready",
        terms: ownTerms,
        term: ownTerms.find((term) => termMatches(term, item)) ?? ownTerms[0] ?? null,
        originLabel: events.find((event) => event.originLabel)?.originLabel ?? null,
      });
    }, (caught: unknown) => {
      if (active) setLoad({ status: isAccessRefusal(caught) ? "forbidden" : "error" });
    });
    return () => { active = false; };
    // A seleção do termo usa apenas os campos de identidade e vigência da obrigação.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, context, item.processId, item.id, item.version, item.presentedAt]);

  const settled = isIssuingLetterheadSettled(letterhead);
  const term = load.status === "ready" ? load.term : null;
  const vehicle = term?.printSnapshot?.vehicle ?? item.vehicle;
  const origin = term?.printSnapshot ? term.printSnapshot.originLabel : load.status === "ready" ? load.originLabel : null;
  const ready = load.status === "ready" && settled && !busy && !pendingPrint;

  useEffect(() => {
    if (!pendingPrint || !settled) return;
    setPendingPrint(false);
    window.print();
  }, [pendingPrint, settled]);

  const print = async (documentId?: string) => {
    if (!ready || load.status !== "ready") return;
    setBusy(true);
    setError(null);
    try {
      const issued = await issueAndPrintRepairTerm(context, item.processId, item.id, documentId);
      // Nova emissão precisa da versão atual. A reimpressão usa a emissão selecionada.
      const matches = documentId
        ? issued.documentId === documentId && termBelongsToPresentation(issued, item)
        : termMatches(issued, item);
      if (!matches) {
        setError("O servidor emitiu o termo de outra reapresentação deste processo. Nada foi impresso.");
        return;
      }
      setLoad({ ...load, term: issued, terms: [issued, ...load.terms.filter((entry) => entry.documentId !== issued.documentId)]
        .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)) });
      setPendingPrint(true);
    } catch (caught) {
      if (isAccessRefusal(caught)) setError("O seu perfil não pode emitir este termo. O documento não foi impresso.");
      else if (isUnanswered(caught)) {
        setError("A resposta do servidor não chegou. O documento não foi impresso; tente de novo.");
        retry();
      } else if (caught instanceof ApiError && caught.reason === "presentation_changed") setError(presentationErrorText(caught));
      else setError("O servidor recusou a emissão deste termo. O documento não foi impresso.");
    } finally {
      setBusy(false);
    }
  };

  const action = term ? "Imprimir" : "Emitir e imprimir";

  return (
    <div style={overlay} role="presentation">
      <style>{PRINT_STYLE}</style>
      <section style={sheet} role="dialog" aria-modal="true" aria-label="Termo de reapresentação após reparo" onKeyDown={(event) => (event.key === "Escape" ? onClose() : undefined)}>
        <header style={header} className="repair-term-noprint">
          <strong>Termo de reapresentação após reparo</strong>
          <div style={{ display: "flex", gap: 8 }}>
            {term ? (
              <Button type="button" variant="ghost" size="sm" disabled={!ready} onClick={() => void print()}>
                <FilePlus2 size={14} aria-hidden /> Emitir de novo
              </Button>
            ) : null}
            <Button type="button" variant="secondary" size="sm" disabled={!ready} onClick={() => void print(term?.documentId)}>
              <Printer size={14} aria-hidden /> {busy ? "Registrando…" : action}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Fechar documento">
              <X size={14} aria-hidden />
            </Button>
          </div>
        </header>
        <div style={body}>
          <div className="repair-term-noprint" style={termColumns}>
            {load.status === "loading" ? <div role="status" aria-label="Carregando o documento"><Skeleton lines={6} /></div> : null}
            {load.status === "forbidden" ? <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail={<>O seu perfil não pode ver os documentos deste processo.</>} /> : null}
            {load.status === "error" ? (
              <StatePanel embedded tone="error" title="Não foi possível carregar o documento" detail={<>
                <button type="button" className="pat-btn" onClick={retry}>Tentar de novo</button>
              </>} />
            ) : null}
            {error ? <div role="alert"><Alert title="A impressão não foi registrada" tone="danger">{error}</Alert></div> : null}
            {load.status === "ready" ? (
              <Alert title={term ? `Emitido em ${formatInstantDateTime(term.issuedAt)}` : "Prévia, ainda não emitida"}>
                {term ? "A folha repete o prazo guardado nessa emissão." : "Ao emitir, o prazo e a apresentação ficam guardados no termo."}
              </Alert>
            ) : null}
            {letterhead.status === "unavailable" && !term?.printSnapshot ? <Alert title="Cabeçalho da empresa indisponível" tone="warning">Confira o cabeçalho na prévia de impressão.</Alert> : null}
          </div>
          {load.status === "ready" && load.terms.length > 0 ? (
            <label className="ui-field repair-term-noprint">
              <span>Termos emitidos</span>
              <select
                className="ui-input"
                value={term?.documentId ?? ""}
                disabled={!ready}
                onChange={(event) => {
                  const selected = load.terms.find((entry) => entry.documentId === event.currentTarget.value);
                  if (selected) setLoad({ ...load, term: selected });
                }}
              >
                {load.terms.map((entry) => (
                  <option key={entry.documentId} value={entry.documentId}>
                    { `Versão ${entry.presentationVersion} · ${formatInstantDateTime(entry.issuedAt)}` }
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {load.status === "ready" ? (
            <div style={termColumns}>
              <div className="pat-ab-detail-col repair-term-noprint">
                <h3 style={{ fontSize: 14, margin: "0 0 8px" }}>Dados do termo</h3>
                <DetailProp label="Placa">{vehicle.plate ?? "sem placa"}</DetailProp>
                <DetailProp label="Veículo">{presentationVehicleLabel(vehicle)}</DetailProp>
                <DetailProp label="Prazo de apresentação">{formatInstantDate(term ? term.dueAt : item.dueAt)}</DetailProp>
                {origin ? <DetailProp label="Origem">{origin}</DetailProp> : null}
              </div>
              <RepairTermSheet item={item} term={term} letterhead={letterhead} originLabel={load.originLabel} />
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
