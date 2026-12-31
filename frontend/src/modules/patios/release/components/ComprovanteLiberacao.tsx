import { StatePanel } from "../../../../components/patterns/StatePanel";
import { Printer, X } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";

import { Alert, Button, Skeleton } from "../../../../components/ui";
import { fetchBranchLogoObjectUrl } from "../../../registry/branches/branches.service";
import { decodeImageInBrowser, useDecodedLogo, type IssuingLogoState } from "../../../registry/branches/useIssuingBranch";
import { formatDateTime } from "../../processes/processes.adapter";
import type { ProcessDetail, ProcessesApiContext } from "../../processes/processes.types";
import { ReleaseActionError, getReleaseTerm } from "../release.service";
import type { ReleaseDto, ReleaseTerm } from "../release.types";
import { TermoLiberacaoFolha } from "./TermoLiberacaoFolha";
import { computeTermChargesMoldGeometry, termChargesFitMold } from "./termoItensTabela";

// Comprovante de liberação (art. 24) — impressão CLIENT-SIDE (window.print, SEM PSP). §2.8: este é o ÚNICO lugar
// do console onde o documento de quem retira e a referência do ato da autoridade renderizam (comprovante
// autenticado) — JAMAIS em log/telemetria. White-label: "comprovante de liberação / autoridade solicitante / quem
// retira".
// B-LEG-IMPRESSOS-F2b — o que se imprime é a FOLHA do termo no molde do sistema velho (D-DONO-0512-IMPRESSOS-IGUAL-
// LEGADO), lida da rota do termo (GET /impound-processes/:id/release/term). Só a folha vai para o papel; os dados do
// comprovante que o molde não tem continuam visíveis no modal, num bloco que não imprime. O logo vem pela rota da
// filial indicada no próprio termo (todo membro da organização lê a imagem): o comprovante não lê o cadastro do pátio
// nem o da filial. Imprimir só libera depois de o logo decodificar (ou de não haver logo a buscar).
const overlay: CSSProperties = { position: "fixed", inset: 0, background: "rgba(15,23,42,.5)", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: 24, overflow: "auto", zIndex: 60 };
const sheet: CSSProperties = { background: "#FFFFFF", borderRadius: 12, width: "min(760px, 100%)", boxShadow: "0 20px 45px rgba(15,23,42,.25)" };
const header: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 20px", borderBottom: "1px solid #E2E8F0" };
const body: CSSProperties = { padding: "20px 24px", display: "flex", flexDirection: "column", gap: 14 };
const grid: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14 };
const label: CSSProperties = { fontSize: 11, color: "#64748B", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".03em" };
const value: CSSProperties = { fontSize: 14, color: "#0F172A" };
const blockTitle: CSSProperties = { fontSize: 13, fontWeight: 700, color: "#0F172A", margin: 0 };

const PRINT_STYLE = `@media screen {
  [data-release-print-sheet] { border: 1px solid #E2E8F0; }
}
@page { size: A4; margin: 0; }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; height: 297mm !important; overflow: hidden !important; }
  html:has([data-release-print-sheet="multi"]), body:has([data-release-print-sheet="multi"]) { height: auto !important; overflow: visible !important; }
  body * { visibility: hidden !important; }
  [data-release-print-sheet], [data-release-print-sheet] * { visibility: visible !important; }
  [data-release-print-sheet] { position: fixed; left: 0; top: 0; width: 210mm; height: 297mm; margin: 0; padding: 0; border: 0; background: #FFFFFF; }
  [data-release-print-sheet] > svg { width: 210mm; height: 297mm; }
  [data-release-print-sheet="multi"] { position: static; height: auto; overflow: visible; }
  [data-release-print-sheet="multi"] > svg { display: block; break-after: page; page-break-after: always; }
  [data-release-print-sheet="multi"] > svg:last-child { break-after: auto; page-break-after: auto; }
  .comprovante-liberacao-noprint { display: none !important; }
}`;

type TermLoad =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly term: ReleaseTerm }
  | { readonly status: "forbidden" }
  | { readonly status: "error" };

/** Lê o termo da liberação; termo já lido por quem chama dispensa a busca. */
function useReleaseTermLoad(context: ProcessesApiContext | undefined, processId: string, preloaded: ReleaseTerm | undefined) {
  const [load, setLoad] = useState<TermLoad>(preloaded ? { status: "ready", term: preloaded } : { status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (preloaded) {
      setLoad({ status: "ready", term: preloaded });
      return;
    }
    if (!context) {
      setLoad({ status: "error" });
      return;
    }
    let cancelled = false;
    setLoad({ status: "loading" });
    getReleaseTerm(context, processId)
      .then((term) => {
        if (!cancelled) setLoad(term ? { status: "ready", term } : { status: "error" });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoad(error instanceof ReleaseActionError && error.status === 403 ? { status: "forbidden" } : { status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [context, processId, preloaded, attempt]);

  return { load, retry: () => setAttempt((current) => current + 1) };
}

/** Filial cujo logo o termo indica; sem logo ou sem filial (pátio sem filial), não há imagem a buscar. */
function termLogoBranchId(term: ReleaseTerm): string | null {
  const shouldLoadTermLogo = Boolean(term.letterhead.hasLogo && term.letterhead.branchId);
  return shouldLoadTermLogo ? term.letterhead.branchId : null;
}

async function loadTermLogo(
  context: ProcessesApiContext,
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

export function ComprovanteLiberacao({
  release,
  process,
  onClose,
  context,
  term: preloadedTerm,
}: {
  readonly release: ReleaseDto;
  readonly process: ProcessDetail;
  readonly onClose: () => void;
  /** Contexto autenticado para ler o termo e o logo. */
  readonly context?: ProcessesApiContext;
  /** Termo já lido por quem chama (documento puro); quando presente, o componente não busca o termo. */
  readonly term?: ReleaseTerm;
}) {
  const { load, retry } = useReleaseTermLoad(context, process.id, preloadedTerm);
  const term = load.status === "ready" ? load.term : null;
  const logo = useDecodedLogo(context, term ? termLogoBranchId(term) : null, loadTermLogo);
  const printReady = term !== null && logo.status !== "loading";
  const chargesLayout = term?.charges ? computeTermChargesMoldGeometry(term.charges) : null;
  const chargesOverflow = Boolean(term?.charges && chargesLayout && !termChargesFitMold(term.charges, chargesLayout));
  const isForRepair = release.kind === "FOR_REPAIR";

  return (
    <div style={overlay} role="presentation">
      <style>{PRINT_STYLE}</style>
      <section style={sheet} role="dialog" aria-modal="true" aria-label="Comprovante de liberação">
        <header style={header} className="comprovante-liberacao-noprint">
          <div>
            <strong style={{ fontSize: 16, color: "#0F172A" }}>Comprovante de liberação</strong>
            <p style={{ fontSize: 12, color: "#64748B", margin: "2px 0 0" }}>{release.kindLabel} · art. 24</p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => window.print()} disabled={!printReady} aria-label="Imprimir comprovante">
              <Printer size={14} aria-hidden /> {printReady ? "Imprimir" : "Preparando…"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Fechar comprovante">
              <X size={14} aria-hidden />
            </Button>
          </div>
        </header>

        <div style={body}>
          {load.status === "loading" ? (
            <div className="comprovante-liberacao-noprint" role="status" aria-label="Carregando o termo de liberação">
              <Skeleton lines={8} />
            </div>
          ) : null}
          {load.status === "forbidden" ? (
            <div className="comprovante-liberacao-noprint">
              <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail={<>
                O seu perfil não pode imprimir o termo de liberação deste veículo.
              </>} />
            </div>
          ) : null}
          {load.status === "error" ? (
            <div className="comprovante-liberacao-noprint">
              <StatePanel embedded tone="error" title="Não foi possível carregar o termo de liberação" detail={<>
                <span>Os dados do termo não chegaram. </span>
                <button type="button" className="pat-btn" onClick={retry}>
                  Tentar de novo
                </button>
              </>} />
            </div>
          ) : null}
          {term ? (
            <>
              {term.personalDataMasked || !term.issuer.configured ? (
                <div className="comprovante-liberacao-noprint" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {term.personalDataMasked ? (
                    <Alert title="Alguns dados pessoais estão ocultos para o seu perfil" tone="info">
                      O termo sai com esses dados mascarados.
                    </Alert>
                  ) : null}
                  {!term.issuer.configured ? (
                    <Alert title="Dados da empresa não cadastrados" tone="warning">
                      A razão social e o CNPJ saem em branco no termo.
                    </Alert>
                  ) : null}
                </div>
              ) : null}
              <div data-release-print-sheet={chargesOverflow ? "multi" : "single"}>
                <TermoLiberacaoFolha
                  term={term}
                  logoUrl={logo.status === "ready" ? logo.logoUrl : null}
                  observation={term.charges?.observation ?? ""}
                />
              </div>
              <div className="comprovante-liberacao-noprint" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {term.charges == null ? (
                  <Alert title="Itens cobrados não disponíveis" tone="info">
                    Os itens cobrados não aparecem para o seu perfil.
                  </Alert>
                ) : null}
                <p style={blockTitle}>Dados da liberação que não saem no termo</p>
                <div style={grid}>
                  <Field label="Tipo de liberação" text={release.kindLabel} />
                  <Field label="Autoridade solicitante" text={process.originAuthority || "—"} />
                  {isForRepair && release.repairDeadline ? <Field label="Prazo de reparo" text={formatDateTime(release.repairDeadline)} /> : null}
                  <Field label="Relação com o veículo" text={release.recipientRelationshipLabel ?? "—"} />
                  {/* §2.8 — a referência do ato renderiza SÓ AQUI (comprovante autenticado). */}
                  <Field label="Referência do ato da autoridade" text={release.authorityReference ?? "—"} />
                  <Field label="Autorizada em" text={formatDateTime(release.authorityApprovedAt)} />
                </div>
              </div>
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function Field({ label: fieldLabel, text }: { readonly label: string; readonly text: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span style={label}>{fieldLabel}</span>
      <span style={value}>{text}</span>
    </div>
  );
}

export default ComprovanteLiberacao;
