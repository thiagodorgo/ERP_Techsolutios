import type { CSSProperties } from "react";

import { Card } from "../../../../components/ui";
import { BranchLetterhead } from "../../../registry/branches/components/BranchLetterhead";
import type { IssuingBranchState, IssuingLogoState } from "../../../registry/branches/useIssuingBranch";
import type { ChargeStatementView } from "../../charges/charges.types";
import { GuiaDebitos } from "../../charges/components/GuiaDebitos";
import { formatDateTime, getVehicleLabel } from "../processes.adapter";
import type { ChecklistRunSummaryItem, CustodyEventItem, CustodyHistoryItem, InspectionView, ProcessDetail, ProcessesApiContext, VerifyResult } from "../processes.types";
import type { IssuingLetterheadState } from "../useIssuingLetterhead";
import { ChecklistRunsPanel } from "./ChecklistRunsPanel";
import { CustodyHistoryPanel } from "./CustodyHistoryPanel";
import { InspectionSection } from "./InspectionSection";
import { IntegritySeal } from "./IntegritySeal";
import { ProcessIdentityCard } from "./ProcessIdentityCard";
import { ProcessStatusChip } from "./ProcessStatusChip";
import { ProcessTimeline } from "./ProcessTimeline";

// Ω-VID PR-10 — documento de IMPRESSÃO/SALVAMENTO do dossiê. O dono pediu "salvar e imprimir" (e-mail/WhatsApp
// FORA de escopo). window.print() cobre os dois (o diálogo do navegador oferece "Salvar como PDF"). Diferente do
// modal (que mostra UMA aba por vez), este documento EMPILHA todas as seções READ-ONLY num único fluxo imprimível —
// o dossiê completo do veículo. Sem ações (sem "Lançar encargo"/transições/liberação): é um documento, não a tela de
// operação. Componente PURO (SSR-testável); a casca (VehicleDossieModal) o renderiza num portal escondido em tela e
// revelado só no `@media print`.
const titleRow: CSSProperties = { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 4 };
const h1: CSSProperties = { fontSize: 20, fontWeight: 800, color: "#0F172A", margin: 0 };
const metaLine: CSSProperties = { fontSize: 12, color: "#475569", margin: "2px 0" };
const stack: CSSProperties = { display: "flex", flexDirection: "column", gap: 12 };

export type DossiePrintDocumentProps = {
  readonly context?: ProcessesApiContext;
  readonly process: ProcessDetail;
  // Ω-VID PR-10 (junta) — carimbo de EMISSÃO (o documento é temporal: status e diárias mudam) + organização emissora
  // (white-label, §allowlist: rótulo `tenantName`, nunca tenant_id). Passados pela casca (issuedAt = hora do print).
  readonly issuedAt: string;
  readonly orgName: string | null;
  // B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 1) — marca da filial do pátio (logo; sem logo, o nome), resolvida
  // pela casca com `useIssuingBranch`. Ausente/indisponível → o nome da organização, como antes.
  readonly issuingBranch?: IssuingBranchState;
  readonly issuingLetterhead?: IssuingLetterheadState;
  // B-LEG-IMPRESSOS-F2b (E4.1/E5.3) — logo do pátio carregado à parte do cadastro (todo membro da organização vê a
  // imagem). Pronto, entra no cabeçalho mesmo sem o cadastro da filial.
  readonly printLogo?: IssuingLogoState;
  readonly yardName: string | null;
  readonly currentSpot: { readonly code: string } | null;
  readonly spotUnread?: boolean;
  readonly inspection: InspectionView;
  readonly verify: VerifyResult | null;
  readonly events: readonly CustodyEventItem[];
  readonly eventsUnread?: boolean;
  readonly statement: ChargeStatementView | null;
  /** Sem acesso aos encargos ou ao checklist: o papel diz isso, nunca "nenhum". */
  readonly chargesDenied?: boolean;
  readonly checklistDenied?: boolean;
  readonly canReadChecklist: boolean;
  readonly checklistRuns: readonly ChecklistRunSummaryItem[];
  readonly historyItems: readonly CustodyHistoryItem[];
};

const noop = () => {};

export function DossiePrintDocument({
  context,
  process,
  issuedAt,
  orgName,
  issuingBranch,
  issuingLetterhead,
  printLogo,
  yardName,
  currentSpot,
  spotUnread,
  inspection,
  verify,
  events,
  eventsUnread,
  statement,
  chargesDenied = false,
  checklistDenied = false,
  canReadChecklist,
  checklistRuns,
  historyItems,
}: DossiePrintDocumentProps) {
  const branchState = issuingBranch ?? { status: "unavailable" as const };
  const letterhead = issuingLetterhead?.status === "ready" ? issuingLetterhead.letterhead : null;
  return (
    <article className="dossie-print__doc">
      <header className="dossie-print__head">
        {letterhead || issuingBranch?.status === "ready" || printLogo?.status === "ready" ? (
          <BranchLetterhead state={branchState} letterhead={letterhead} printLogo={printLogo} fallbackName={orgName} />
        ) : orgName ? (
          <p style={{ ...metaLine, fontWeight: 700, color: "#0F172A" }}>{orgName}</p>
        ) : null}
        <div style={titleRow}>
          <h1 style={h1}>{`Dossiê do veículo · ${getVehicleLabel(process)}`}</h1>
          <ProcessStatusChip status={process.status} label={process.statusLabel} />
        </div>
        <p style={metaLine}>
          Autoridade solicitante: {process.originAuthority || "—"}
          {process.legalBasis ? ` · ${process.legalBasis}` : ""}
        </p>
        <p style={metaLine}>
          Local de guarda: {yardName ?? "—"}
          {currentSpot ? ` · Vaga ${currentSpot.code}` : ""}
        </p>
        <p style={metaLine}>{`Emitido em ${formatDateTime(issuedAt)} · documento de acompanhamento (não substitui os comprovantes de liberação/leilão).`}</p>
      </header>

      <div style={stack}>
        <ProcessIdentityCard process={process} yardName={yardName} currentSpot={currentSpot} spotUnread={spotUnread} printed />

        <Card title="Vistoria de recepção">
          <InspectionSection view={inspection} context={context} />
        </Card>

        <Card title="Integridade do registro">
          <IntegritySeal verify={verify} loading={false} />
        </Card>

        <Card title="Linha do tempo da custódia">
          <ProcessTimeline events={events} unread={eventsUnread} />
        </Card>

        {canReadChecklist ? (
          <ChecklistRunsPanel runs={checklistRuns} loading={false} error={null} denied={checklistDenied} onRetry={noop} idPrefix="vistoria-impressa" />
        ) : null}

        <CustodyHistoryPanel items={historyItems} loading={false} error={null} onRetry={noop} />

        {/* Guia de débitos como DOCUMENTO (sem a ação de lançar encargo). */}
        {!chargesDenied ? (
          <GuiaDebitos statement={statement} loading={false} error={null} denied={false} canCreate={false} onRetry={noop} onLaunch={noop} printing />
        ) : null}
      </div>
    </article>
  );
}

export default DossiePrintDocument;
