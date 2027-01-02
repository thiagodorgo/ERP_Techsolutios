import { StatePanel } from "../../../../components/patterns";
import { EntryInspectionPrintAction } from "./documents/EntryInspectionPrintAction";
import { Printer } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

import { PrintHoldBanner, type PrintReading } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Modal, Skeleton, Tabs } from "../../../../components/ui";
import { VehicleDrawingProvider, vehicleDrawingType } from "../../../../components/vehicle-drawing";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { ApiError } from "../../../../services/api/client";
import { SingleDesignNotice } from "../../../appearance";
import { describeChecklistReopen, reopenChecklistRun } from "../../../checklists/checklist-runtime.service";
import type { ChecklistApiContext } from "../../../checklists/types";
import { isIssuingLogoSettled, useIssuingLogo, type IssuingLogoState } from "../../../registry/branches/useIssuingBranch";
import { ManualNotesPanel } from "../../../finance/fiscal-documents/components/ManualNotesPanel";
import { AuctionPanel } from "../../auction/components/AuctionPanel";
import { GuiaDebitos } from "../../charges/components/GuiaDebitos";
import { EntryCompositionPanel } from "../../charges/components/EntryCompositionPanel";
import { LancamentoChargeModal } from "../../charges/components/LancamentoChargeModal";
import type { ChargeStatementView } from "../../charges/charges.types";
import { canLaunchMissingRemoval, useEntryComposition } from "../../charges/useEntryComposition";
import { useStatement } from "../../charges/useStatement";
import { LegacyPayoutHistoryPanel } from "../../../legacy-archive/components/LegacyPayoutHistoryPanel";
import { canReadLegacyPayouts, LEGACY_PAYOUT_PERMISSIONS } from "../../../legacy-archive/legacy-payout-history.service";
import { LiberacaoPanel } from "../../release/components/LiberacaoPanel";
import { LiquidacaoPanel } from "../../settlement/components/LiquidacaoPanel";
import { NotificationsDossierSection } from "../../notifications/components/NotificationDispatchPanel";
import { canReadProcessDossie } from "../dossie-access";
import { deriveActiveHold, deriveReturnProcess, getVehicleLabel } from "../processes.adapter";
import { correctInspection } from "../processes.service";
import type {
  ChecklistRunSummaryItem,
  CustodyEventItem,
  CustodyHistoryItem,
  ImpoundStatus,
  InspectionCorrectionInput,
  InspectionVersionsData,
  InspectionView,
  ProcessDetail,
  ProcessesApiContext,
  VerifyResult,
} from "../processes.types";
import { custodyVersion, useCustodyHistory } from "../useCustodyHistory";
import { useVehicleType } from "../useVehicleType";
import { useYardExitRequired } from "../useYardExitComparison";
import { useLegacyInspections } from "../useLegacyInspections";
import { useInspectionVersions, useProcessChecklistRuns } from "../useProcessChecklistRuns";
import { useProcessDossie } from "../useProcessDossie";
import { isIssuingLetterheadSettled, useIssuingLetterhead, type IssuingLetterheadState } from "../useIssuingLetterhead";
import { ChecklistReopenDialog, isAwaitingCorrection, VistoriasCorrecoesPanel } from "./ChecklistRunsPanel";
// O painel somente leitura fica num import próprio: o censo do B-SAN3-11 (T24) localiza o consumidor por esta linha.
import { ChecklistRunsPanel } from "./ChecklistRunsPanel";
import { CustodyHistoryPanel } from "./CustodyHistoryPanel";
import { DossiePrintDocument } from "./DossiePrintDocument";
import { EVALUATION_PERMISSION, EvaluationSheet } from "./EvaluationSheet";
import { buildInspectionVersionChain, InspectionCorrectionDialog, InspectionSection, type CorrectionSubmitResult } from "./InspectionSection";
import { InspectionPhotosPanel } from "./InspectionPhotosPanel";
import { YardExitInspectionPanel } from "./YardExitInspectionPanel";
import { LegacyPhotosSection } from "./LegacyPhotosSection";
import { IntegritySeal } from "./IntegritySeal";
import { ProcessIdentityCard } from "./ProcessIdentityCard";
import { ProcessPeopleCard } from "./ProcessPeopleCard";
import { ProcessStatusChip } from "./ProcessStatusChip";
import { ProcessTimeline } from "./ProcessTimeline";
import { InspectionReadingProvider, InspectionUnreadable, RecepcaoDialog, RecepcaoPanel, type InspectionReading, type ReceptionTarget } from "./RecepcaoPanel";
import { TransicaoFsmPanel } from "./TransicaoFsmPanel";

// Ω-VID PR-07 — Dossiê do veículo num modal GRANDE (Modal size="lg" do PR-06) com ABAS (Tabs do design system),
// aberto ao clicar na vaga ocupada (OccupancyMap → PatioDetailPage) e por deep-link ?dossie=<processId>. Reaproveita
// os MESMOS componentes e a MESMA lógica de fetch da ProcessoDossiePage (via useProcessDossie), agora reorganizados
// em abas em vez de empilhados. A rota /patios/processos/:processId segue existindo como fallback direto.
// Guarda: impound:read (mesma da página) — sem acesso → estado "acesso-negado" honesto. §allowlist: processId nunca
// renderizado como texto; só placa/status no cabeçalho. A aba "Checklist do Guincho" (PR-08) entra sob gate DUPLO
// (impound:read + checklist_runs:read); "Histórico de Custódias" (PR-09) entra depois.
//
// A camada de APRESENTAÇÃO (VehicleDossieView) é separada da fiação de hooks (VehicleDossieModal) — o mesmo padrão
// dos demais painéis puros do módulo (GuiaDebitos, InspectionSection…) — para ser testável com fixtures em SSR.

export type DossieTabId = "overview" | "inspection" | "photos" | "checklist" | "vistorias" | "timeline" | "history" | "charges" | "release" | "auction";

// Abas SEM o "Checklist do Guincho" — base do dossiê (usada quando o ator não tem checklist_runs:read; a UI molda).
// A aba "Histórico de Custódias" (PR-09) fica sob a MESMA guarda do dossiê (impound:read) → sempre presente aqui.
export const DOSSIE_TABS: readonly { id: DossieTabId; label: string }[] = [
  { id: "overview", label: "Visão Geral" },
  { id: "inspection", label: "Vistoria de Recepção" },
  { id: "photos", label: "Fotos" },
  { id: "timeline", label: "Linha do Tempo" },
  { id: "history", label: "Histórico de Custódias" },
  { id: "charges", label: "Débitos" },
  { id: "release", label: "Liberação" },
  { id: "auction", label: "Leilão/Liquidação" },
];

const CHECKLIST_TAB = { id: "checklist" as DossieTabId, label: "Checklist do Guincho" };
const VISTORIAS_TAB = { id: "vistorias" as DossieTabId, label: "Vistorias e correções" };

// ─── B-LEG-M02-10 fatia 10d — correção de vistoria no dossiê (desenho único, B-CONFIGURACOES-USUARIO) ───
// Referência aprovada: `screen-refs/vistoria-correcao-3opcoes.reference.html`, opção B (indicadores, linha das versões e
// comparação). Quem corrige a vistoria de RECEPÇÃO concluída é quem tem `impound:inspect` (os perfis que vistoriam, igual
// ao sistema velho — D-DONO-1112-CORRIGE-VISTORIA-IGUAL-AO-VELHO); quem REABRE o checklist do guincho é a gestão
// (`checklist_runs:reopen`, Q5=A/Q6=A), e o guincheiro recebe a tarefa no aplicativo. O backend é a autoridade das duas.

export function isDossiePrintReady(input: {
  readonly hasProcess: boolean;
  readonly loading: boolean;
  readonly historyLoaded: boolean;
  readonly canReadCharging: boolean;
  readonly statementLoaded: boolean;
  readonly canReadChecklist: boolean;
  readonly checklistLoaded: boolean;
  readonly issuingLetterhead: IssuingLetterheadState;
  readonly printLogo: IssuingLogoState;
}): boolean {
  const { issuingLetterhead, printLogo } = input;
  return Boolean(
    input.hasProcess &&
      !input.loading &&
      input.historyLoaded &&
      (!input.canReadCharging || input.statementLoaded) &&
      (!input.canReadChecklist || input.checklistLoaded) &&
      isIssuingLetterheadSettled(issuingLetterhead) &&
      isIssuingLogoSettled(printLogo),
  );
}

/** Junta as leituras que o papel usa: uma falha trava e pede nova tentativa; uma em curso faz esperar. */
export function dossiePrintReading(
  parts: readonly { readonly label: string; readonly read: boolean; readonly failed: boolean }[],
  onRetry: () => void,
): PrintReading {
  const missing = parts.filter((part) => !part.read);
  if (missing.length === 0) return { state: "read" };
  const failed = missing.filter((part) => part.failed);
  const labels = (failed.length > 0 ? failed : missing).map((part) => part.label);
  return { state: failed.length > 0 ? "failed" : "reading", missing: new Intl.ListFormat("pt-BR").format(labels), onRetry };
}

/** O que a correção de vistoria precisa na View (o contêiner fia os hooks, as permissões e os diálogos). */
export type DossieCorrectionProps = {
  readonly versions: InspectionVersionsData | null;
  readonly versionsLoading: boolean;
  readonly versionsError: string | null;
  readonly versionsDenied: boolean;
  readonly versionsLoadedAt: string | null;
  readonly checklistLoadedAt: string | null;
  /** Execuções que guardam vistoria do sistema antigo: nunca oferecem "Reabrir". */
  readonly legacyRunIds?: ReadonlySet<string>;
  /** `checklist_runs:reopen` — a gestão reabre o checklist do guincho. */
  readonly canReopen: boolean;
  /** `impound:inspect` — quem vistoria corrige a vistoria de recepção. */
  readonly canCorrect: boolean;
  /** Linha a abrir depois de um ato (`checklist-<id>` ou `recepcao-<versão>`). */
  readonly focusKey: string | null;
  readonly notice: string | null;
  /** Só quando o aviso segura a ficha e outro veículo espera: mostra o "Entendi" que a solta, em qualquer aba. */
  readonly onAcknowledgeNotice?: () => void;
  readonly onReloadVersions: () => void;
  readonly onRequestReopen: (runId: string | null) => void;
  readonly onRequestCorrect: () => void;
  readonly now?: Date;
};

/** Resposta do servidor → mensagem PT-BR da correção da recepção (pelo `reason` estável; nunca o corpo cru). */
export function inspectionCorrectionFailure(error: unknown): { readonly stale: boolean; readonly message: string } {
  if (error instanceof ApiError) {
    if (error.reason === "inspection_version_stale") {
      return { stale: true, message: "Esta vistoria foi corrigida por outra pessoa enquanto você editava. Nada foi gravado." };
    }
    if (error.status === 403 || error.status === 401) return { stale: false, message: "Seu perfil não pode corrigir a vistoria de recepção." };
    if (error.reason?.startsWith("inspection_correction_reason")) return { stale: false, message: "O motivo precisa ter de 5 a 500 caracteres." };
    if (error.reason === "inspection_correction_empty") return { stale: false, message: "Nenhum campo foi alterado. Mude ao menos um campo do laudo para salvar a correção." };
    if (error.reason === "reception_inspection_incomplete") return { stale: false, message: "A correção deixaria o laudo sem os dados mínimos da recepção." };
    if (error.reason === "inspection_not_completed") return { stale: false, message: "A vistoria ainda não foi concluída; a correção vale só para a vistoria concluída." };
  }
  return { stale: false, message: "Não foi possível salvar a correção. Tente novamente." };
}

/** Resposta do servidor → mensagem PT-BR da reabertura do checklist. */
export function checklistReopenFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403 || error.status === 401) return "Seu perfil não pode reabrir o checklist. Reabrir é da gestão do pátio.";
    if (error.reason === "checklist_run_already_reopened") return "Este checklist já foi reaberto por outra pessoa. Atualize o dossiê para ver a versão nova.";
    if (error.reason === "checklist_run_reopen_action_conflict") return "Este pedido de reabertura já foi usado para outro checklist. Feche e abra o diálogo de novo.";
    if (error.reason === "checklist_run_not_completed") return "Só o checklist concluído pode ser reaberto.";
  }
  return "Não foi possível reabrir o checklist. Tente novamente.";
}

// Ω-VID PR-08 — a aba "Checklist do Guincho" só entra para quem tem checklist_runs:read (gate duplo no backend com
// impound:read; a UI molda/esconde, o backend é a autoridade). Posicionada logo após a Vistoria de Recepção — ambas
// são artefatos capturados em campo na recepção do veículo.
export function dossieTabsFor(canReadChecklist: boolean, unified = false): readonly { id: DossieTabId; label: string }[] {
  // Com a correção de vistoria, "Vistoria de Recepção" e "Checklist do Guincho" viram UMA aba, "Vistorias e correções".
  if (unified) return DOSSIE_TABS.map((tab) => (tab.id === "inspection" ? VISTORIAS_TAB : tab));
  if (!canReadChecklist) return DOSSIE_TABS;
  // Insere logo APÓS a "Vistoria de Recepção" por id (robusto a novas abas — não depende de índices fixos).
  const at = DOSSIE_TABS.findIndex((tab) => tab.id === "inspection");
  return [...DOSSIE_TABS.slice(0, at + 1), CHECKLIST_TAB, ...DOSSIE_TABS.slice(at + 1)];
}

export type VehicleDossieViewProps = {
  readonly canRead: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly notFound: boolean;
  readonly process: ProcessDetail | null;
  readonly events: readonly CustodyEventItem[];
  readonly eventsUnread?: boolean;
  readonly verify: VerifyResult | null;
  readonly inspection: InspectionView;
  readonly yardName: string | null;
  readonly currentSpot: { readonly code: string } | null;
  readonly spotUnread?: boolean;
  readonly statement: ChargeStatementView | null;
  readonly statementLoading: boolean;
  readonly statementError: string | null;
  readonly statementDenied: boolean;
  readonly canCreateCharge: boolean;
  readonly canTransition: boolean;
  readonly canReadChecklist: boolean;
  readonly checklistRuns: readonly ChecklistRunSummaryItem[];
  readonly checklistLoading: boolean;
  readonly checklistRead?: boolean;
  readonly checklistNotFound?: boolean;
  readonly checklistError: string | null;
  readonly checklistDenied: boolean;
  readonly historyItems: readonly CustodyHistoryItem[];
  readonly historyLoading: boolean;
  readonly historyError: string | null;
  readonly context: ProcessesApiContext;
  readonly activeTab: DossieTabId;
  readonly onTabChange: (id: DossieTabId) => void;
  readonly onReload: () => void;
  readonly onReloadStatement: () => void;
  readonly onReloadChecklist: () => void;
  readonly onReloadHistory: () => void;
  readonly onReloadAll: () => void;
  readonly onLaunchCharge: () => void;
  readonly onPrint: () => void;
  readonly printReady: boolean;
  /** O que falta ler (ou falhou) para o dossiê ir para o papel; ausente, vale só `printReady`. */
  readonly printReading?: PrintReading;
  readonly notificationsSection?: ReactNode;
  readonly peopleSection?: ReactNode;
  /** Lançar a remoção que faltou na entrada, na aba Débitos. */
  readonly missingRemovalSection?: ReactNode;
  /** B-LEG-M05-04b — o repasse deste processo gravado pelo sistema antigo, na aba Débitos; só para quem pode ler. */
  readonly legacyPayoutSection?: ReactNode;
  /** B-LEG-M07-05 (05c) — as notas lançadas à mão, na aba Liberação (o mesmo lugar delas na página do processo). */
  readonly manualNotesSection?: ReactNode;
  /** B-LEG-M02-10 fatia 10d — sem ele, as abas de vistoria ficam como antes (somente leitura). */
  readonly correction?: DossieCorrectionProps;
  /** B-FECHA-RECEPCAO-TELA — abre a janela da recepção (que vive fora desta vista). Sem ele, o painel não aparece. */
  readonly canInspect?: boolean;
  /** Se a vistoria foi lida, está sendo lida ou não pôde ser lida (e por quê). Sem ele, a vista usa só `inspection`. */
  readonly inspectionReading?: InspectionReading;
  readonly onOpenReception?: (target: ReceptionTarget) => void;
};
// Ω-VID PR-07 (junta, MÉDIA) — a identidade (placa+status) e as abas ficam FIXAS no topo do corpo scrollável do modal:
// em abas altas (Débitos, Vistoria com galeria) o usuário não perde a navegação por abas nem a identidade do veículo
// ao rolar. `.ui-modal--lg > .ui-modal__body` é o container de scroll → sticky top:0 pina neste container.


/** O aviso que segura a ficha: diz o que foi gravado, e o "Entendi" libera a ficha do outro veículo. */
function PendingNotice({ correction }: { readonly correction: DossieCorrectionProps | undefined }) {
  if (!correction?.notice || !correction.onAcknowledgeNotice) return null;
  return (
    <div role="status" className="pat-banner ondas-vehicledossiemodal-1" data-aviso-correcao >
      <span style={{ flex: "1 1 320px" }}>{correction.notice}</span>
      <Button type="button" size="sm" onClick={correction.onAcknowledgeNotice}>
        Entendi
      </Button>
    </div>
  );
}

/** A comparação saída × entrada na janela: lê a liberação só para saber se o quadro precisa aparecer. */
function LinkedYardExitInspection(props: Omit<Parameters<typeof YardExitInspectionPanel>[0], "exitRequired">) {
  const exitRequired = useYardExitRequired(props.context, props.processId);
  return (
    <>
      <YardExitInspectionPanel {...props} exitRequired={exitRequired} />
    </>
  );
}

/**
 * Corpo puro do dossiê (sem fiação de hooks) — os 5 estados obrigatórios (§7) + as 6 abas reorganizadas.
 * O aviso que segura a ficha aparece em todos eles: sem ele à vista, a pessoa ficaria presa sem saber por quê.
 */
export function VehicleDossieView(props: VehicleDossieViewProps) {
  if (props.canRead && props.process && !props.error && !props.notFound) return <DossieContent {...props} />;
  return (
    <>
      <PendingNotice correction={props.correction} />
      <DossieContent {...props} />
    </>
  );
}

function DossieContent({
  canRead,
  loading,
  error,
  notFound,
  process,
  events,
  eventsUnread,
  verify,
  inspection,
  yardName,
  currentSpot,
  spotUnread,
  statement,
  statementLoading,
  statementError,
  statementDenied,
  canCreateCharge,
  canTransition,
  canReadChecklist,
  checklistRuns,
  checklistLoading,
  checklistRead = false,
  checklistNotFound = false,
  checklistError,
  checklistDenied,
  historyItems,
  historyLoading,
  historyError,
  context,
  activeTab,
  onTabChange,
  onReload,
  onReloadStatement,
  onReloadChecklist,
  onReloadHistory,
  onReloadAll,
  onLaunchCharge,
  onPrint,
  printReady,
  printReading,
  notificationsSection,
  peopleSection,
  missingRemovalSection,
  legacyPayoutSection,
  manualNotesSection,
  correction,
  canInspect = false,
  inspectionReading,
  onOpenReception,
}: VehicleDossieViewProps) {
  const unified = Boolean(correction);
  const tabs = dossieTabsFor(canReadChecklist, unified).filter((item) => item.id !== "charges" || !statementDenied || Boolean(legacyPayoutSection));
  // Links antigos para as abas "Vistoria de Recepção"/"Checklist do Guincho" levam à aba unificada.
  const mappedTab: DossieTabId = unified && (activeTab === "inspection" || activeTab === "checklist") ? "vistorias" : activeTab;
  // Ω-VID PR-08 (junta, MÉDIA) — auto-cura: se a aba ativa não é mais válida (ex.: a permissão de checklist caiu com
  // o modal aberto e activeTab==="checklist"), degrada para a Visão Geral em vez de um painel VAZIO sem aria-label.
  const effectiveTab: DossieTabId = tabs.some((item) => item.id === mappedTab) ? mappedTab : "overview";
  // As versões só entram na lista unificada (B/C) depois de lidas do servidor: sem a leitura, a v1 do laudo não pode
  // aparecer como vigente (pode haver correção que a tela ainda não conhece).
  const chain = correction?.versions ? buildInspectionVersionChain(inspection, correction.versions) : [];
  const checklistStale = Boolean(checklistError && checklistRuns.length > 0);
  const versionsStale = Boolean(correction?.versionsError && correction.versions);
  const correctionLocked = checklistStale || versionsStale;
  const inCorrection = checklistRuns.some(isAwaitingCorrection);
  if (!canRead) {
    return <StatePanel tone="forbidden" title="Sem acesso ao dossiê" detail="Você não tem permissão para consultar o dossiê deste processo de custódia." />;
  }

  if (loading && !process) {
    return <Skeleton lines={8} />;
  }

  if (error) {
    return (
      <Alert title="Não foi possível carregar o dossiê" tone="warning">
        {error}{" "}
        <Button type="button" size="sm" variant="secondary" onClick={onReload}>
          Tentar novamente
        </Button>
      </Alert>
    );
  }

  if (notFound) {
    return <StatePanel tone="empty" title="Processo não encontrado" detail="O processo pode ter sido removido ou o vínculo está desatualizado. Atualize a ocupação do pátio e tente de novo." />;
  }

  if (!process) return null;

  const unreadable = inspectionReading?.state === "failed" ? inspectionReading : null;

  return (
    <>
      <div className="ondas-vehicledossiemodal-2" >
        <PendingNotice correction={correction} />
        <div className="ondas-vehicledossiemodal-3" >
          <h3 className="ondas-vehicledossiemodal-4" >{getVehicleLabel(process)}</h3>
          <ProcessStatusChip status={process.status} label={process.statusLabel} />
          {correction && inCorrection ? <Chip tone="warning">Vistoria em correção</Chip> : null}
          {process.originProcessId ? (
            <Link to={`/patios/processos/${encodeURIComponent(process.originProcessId)}`} style={{ color: "var(--color-status-info)", fontSize: "var(--text-sm)", textDecoration: "underline" }} data-acao="abrir-processo-de-origem">
              Retorno do veículo: abrir o processo de origem
            </Link>
          ) : null}
          {/* Ω-VID PR-10 — Imprimir / Salvar (window.print → o diálogo do navegador cobre imprimir E "Salvar como
              PDF"). Escondido na impressão (dossie-print__hide) — o botão não sai no documento. */}
          <div className="dossie-print__hide" style={{ marginLeft: "auto" }}>
            {/* Ω-VID PR-10 (junta MÉDIA) — só habilita quando os dados do documento terminaram de carregar, senão o
                documento sairia com seções vazias ("carregando" ≠ "vazio" num documento de custódia). */}
            <Button type="button" size="sm" variant="secondary" onClick={onPrint} disabled={!printReady} aria-label="Imprimir ou salvar o dossiê">
              <Printer size={14} aria-hidden /> {printReady ? "Imprimir / Salvar" : "Preparando…"}
            </Button>
          </div>
        </div>

        {printReading ? <PrintHoldBanner reading={printReading} /> : null}

        <div className="ondas-vehicledossiemodal-5" >
          <Tabs tabs={[...tabs]} active={effectiveTab} onChange={(id) => onTabChange(id as DossieTabId)} />
        </div>
      </div>

      <div role="tabpanel" aria-label={tabs.find((item) => item.id === effectiveTab)?.label} className="ondas-vehicledossiemodal-6" >
        {effectiveTab === "overview" ? (
          <>
            <ProcessIdentityCard process={process} yardName={yardName} currentSpot={currentSpot} spotUnread={spotUnread} />
            {peopleSection}
            {notificationsSection}
            {/* Ω-VID PR-07 (junta, MÉDIA) — como a vaga do mapa deixou de navegar para a página e passou a abrir ESTE
                modal, a transição da FSM de custódia (impound:transition) precisa viver aqui também, senão o operador
                perderia a ação no novo ponto de entrada. Mesmo componente/props/onDone da página; silencioso-honesto
                ("Somente leitura") para quem não pode transicionar. */}
            <TransicaoFsmPanel
              processId={process.id}
              status={process.status}
              inspectionComplete={inspection?.complete ?? false}
              canTransition={canTransition && (process.status !== "RECEPTION" || (context.permissions?.includes("impound:receive") === true && process.canReceiveVehicle === true))}
              eventsUnread={eventsUnread}
              onRetry={onReloadAll}
              context={context}
              onDone={onReloadAll}
            />
          </>
        ) : null}

        {correction?.notice && !correction.onAcknowledgeNotice && (effectiveTab === "inspection" || effectiveTab === "checklist" || effectiveTab === "vistorias") ? (
          <div role="status" className="pat-banner" data-aviso-correcao>
            {correction.notice}
          </div>
        ) : null}

        {/* B-FECHA-RECEPCAO-TELA — no topo da aba de vistoria nas três formas da janela: "inspection" (A) e "vistorias" (B/C). */}
        {inspectionReading && onOpenReception && (effectiveTab === "inspection" || effectiveTab === "vistorias") ? (
          <RecepcaoPanel
            key={`recepcao-${process.id}`}
            processId={process.id}
            context={context}
            status={process.status}
            reading={inspectionReading}
            canInspect={canInspect}
            canTransition={canTransition}
            canReceive={context.permissions?.includes("impound:receive") === true}
            canConfirmDocuments={process.canConfirmReceptionDocuments === true}
            canRegisterPending={process.canRegisterReceptionPending === true}
            canReceiveVehicle={process.canReceiveVehicle === true}
            onReceiptChanged={onReloadAll}
            onOpen={onOpenReception}
          />
        ) : null}

        {unreadable && (effectiveTab === "photos" || ((effectiveTab === "inspection" || effectiveTab === "vistorias") && process.status !== "RECEPTION")) ? (
          <InspectionUnreadable reading={unreadable} />
        ) : null}

        {effectiveTab === "inspection" && !correction && !unreadable ? (
          <Card title="Vistoria de recepção">
            <InspectionSection view={inspection} context={context} legacyGalleryOnly />
          </Card>
        ) : null}

        {effectiveTab === "vistorias" && correction ? (
          <div data-aparencia="B">
            <SingleDesignNotice screenKey="vistoria-correcao" />
            {inspection && !unreadable && (!inspection.complete || !inspection.inspection.completedAt) ? (
              <Card title="Vistoria de recepção em andamento">
                <InspectionSection view={inspection} context={context} legacyGalleryOnly />
              </Card>
            ) : null}
            <VistoriasCorrecoesPanel
              chain={chain}
              showAssessment={context.permissions?.includes(EVALUATION_PERMISSION)}
              runs={canReadChecklist ? checklistRuns : []}
              loading={checklistLoading || correction.versionsLoading}
              error={correction.versionsError ?? (canReadChecklist ? checklistError : null)}
              denied={correction.versionsDenied}
              loadedAt={correction.versionsLoadedAt ?? correction.checklistLoadedAt}
              canReopen={correction.canReopen && canReadChecklist}
              legacyRunIds={correction.legacyRunIds}
              canCorrect={correction.canCorrect}
              locked={correctionLocked}
              focusKey={correction.focusKey}
              onRetry={onReloadAll}
              onReopen={(runId) => correction.onRequestReopen(runId)}
              onCorrect={correction.onRequestCorrect}
              now={correction.now}
            />
          </div>
        ) : null}

        {(effectiveTab === "inspection" || effectiveTab === "vistorias") && !unreadable && process.status !== "RECEPTION" ? (
          <EntryInspectionPrintAction processId={process.id} context={context} completed={Boolean(inspection?.inspection.completedAt)} />
        ) : null}

        {(effectiveTab === "inspection" || effectiveTab === "vistorias") && !unreadable ? (
          <EvaluationSheet key={`ficha-${process.id}`} processId={process.id} view={inspection} context={context} onChanged={onReload} />
        ) : null}

        {effectiveTab === "inspection" || effectiveTab === "vistorias" ? (
          <LinkedYardExitInspection
            key={process.id}
            processId={process.id}
            context={context}
            runs={checklistRuns}
            read={checklistRead}
            denied={checklistDenied || checklistNotFound}
            error={checklistError}
            onReload={onReloadChecklist}
          />
        ) : null}

        {effectiveTab === "photos" && !unreadable ? (
          <Card title="Fotos do veículo">
            <InspectionPhotosPanel processId={process.id} view={inspection} context={context} processSummary={{ status: process.status, enteredAt: process.enteredAt }} onChanged={onReload} />
          </Card>
        ) : null}

        {effectiveTab === "photos" ? <LegacyPhotosSection processId={process.id} context={context} /> : null}

        {/* Ω-VID PR-08 — aba "Checklist do Guincho": só é ALCANÇÁVEL para quem tem checklist_runs:read (a aba nem
            aparece sem a permissão — dossieTabsFor); o painel ainda defende com o estado "denied" (backend é a
            autoridade do gate duplo). Somente leitura: o guincheiro preenche no mobile. */}
        {effectiveTab === "checklist" && canReadChecklist && !correction ? (
          <ChecklistRunsPanel runs={checklistRuns} loading={checklistLoading} error={checklistError} denied={checklistDenied} onRetry={onReloadChecklist} showStage />
        ) : null}


        {effectiveTab === "timeline" ? (
          <>
            <Card title="Integridade do registro">
              <IntegritySeal verify={verify} loading={loading} />
            </Card>
            <Card title="Linha do tempo da custódia">
              <ProcessTimeline events={events} unread={eventsUnread} />
            </Card>
          </>
        ) : null}

        {/* Ω-VID PR-09 — aba "Histórico de Custódias": as outras passagens do MESMO veículo (identidade) pelo pátio.
            Mesma guarda do dossiê (impound:read); o backend resolve a identidade server-side (§allowlist). */}
        {effectiveTab === "history" ? (
          <CustodyHistoryPanel items={historyItems} loading={historyLoading} error={historyError} onRetry={onReloadHistory} />
        ) : null}

        {effectiveTab === "charges" ? (
          <>
          {/* Sem acesso à cobrança a guia não aparece; o repasse antigo tem permissão própria e continua alcançável. */}
          {!statementDenied ? (
            <GuiaDebitos
              conferenceVehicle={{ label: process.vehiclePlate ?? "Veículo sem placa", enteredAt: process.enteredAt ?? null }}
              statement={statement}
              loading={statementLoading}
              error={statementError}
              denied={statementDenied}
              canCreate={canCreateCharge}
              onRetry={onReloadStatement}
              onLaunch={onLaunchCharge}
            />
          ) : null}
          {missingRemovalSection}
          {legacyPayoutSection}
          </>
        ) : null}

        {effectiveTab === "release" ? (
          <>
            <LiberacaoPanel process={process} statement={statement} context={context} onDone={onReloadAll} returnProcessId={deriveReturnProcess(events, process.id)} />
            {manualNotesSection}
          </>
        ) : null}

        {effectiveTab === "auction" ? (
          <>
            <AuctionPanel process={process} activeHold={deriveActiveHold(events)} context={context} onDone={onReloadAll} />
            <LiquidacaoPanel process={process} context={context} onDone={onReloadAll} />
          </>
        ) : null}
      </div>
    </>
  );
}

/**
 * Casca do modal: fia os hooks (useProcessDossie/useStatement/permissões) e delega o corpo ao VehicleDossieView.
 * `onHoldChange` recebe o processo enquanto há janela ou aviso à vista (quem abre a ficha não troca de veículo por baixo) e
 * `null` quando não há. `otherRequested`: o endereço já pede outra ficha.
 */
type VehicleDossieModalProps = {
  readonly processId: string;
  readonly onClose: () => void;
  readonly onHoldChange?: (processId: string | null) => void;
  readonly otherRequested?: boolean;
};

export function VehicleDossieModal(props: VehicleDossieModalProps) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const identity = JSON.stringify([session?.user.id, activeContext?.tenantId, activeContext?.branchId, props.processId]);
  return <VehicleDossieContent key={identity} {...props} />;
}

function VehicleDossieContent({ processId, onClose, onHoldChange, otherRequested = false }: VehicleDossieModalProps) {
  const { can, permissions } = usePermissions();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const canRead = canReadProcessDossie(permissions, session?.user.backendRoles);
  const canUpdate = can("impound:update");
  const canCreateCharge = can("charging:create") && can("screen:impound_charges");
  const canTransition = can("impound:transition");
  const canReadChecklist = can("checklist_runs:read");
  const canReadLegacyPayout = can("impound:read") && can("screen:patios.processDetail")
    && canReadLegacyPayouts(LEGACY_PAYOUT_PERMISSIONS.filter((permission) => can(permission)));
  const canReopenChecklist = can("checklist_runs:reopen");
  const canCorrectInspection = can("impound:inspect");
  const orgName = activeContext?.tenantName ?? null;

  const [tab, setTab] = useState<DossieTabId>("overview");
  const [chargeModalOpen, setChargeModalOpen] = useState(false);
  const [manualNoteWindowOpen, setManualNoteWindowOpen] = useState(false);

  const { process, events, eventsUnread, verify, inspectionReading, read: processRead, unreadParts, yardName, currentSpot, spotUnread, loading, error, notFound, denied, reload, context } = useProcessDossie(processId, canRead);
  const inspection = inspectionReading.view;

  const {
    statement,
    loading: statementLoading,
    error: statementError,
    denied: statementDenied,
    canRead: canReadCharging,
    loaded: statementLoaded,
    read: statementRead,
    reload: reloadStatement,
  } = useStatement(canRead ? processId : undefined);

  // Recebido sem a remoção: o mesmo painel da ficha do processo, na aba Débitos.
  const missingRemoval = canReadCharging && canLaunchMissingRemoval(process?.status, statement);
  const entryComposition = useEntryComposition(context, tab === "charges" && missingRemoval ? processId : undefined, reloadStatement);

  // Ω-VID PR-08 — checklists do guincho vinculados (aba sob gate duplo). Só busca quando o ator tem impound:read
  // (dossiê aberto) E checklist_runs:read (o hook checa a 2ª; o backend é a autoridade final do gate duplo).
  const {
    runs: checklistRuns,
    loading: checklistLoading,
    error: checklistError,
    denied: checklistDenied,
    loaded: checklistLoaded,
    read: checklistRead,
    notFound: checklistNotFound,
    loadedAt: checklistLoadedAt,
    reload: reloadChecklist,
  } = useProcessChecklistRuns(processId, canRead);
  // B-LEG-M02-15 (T-15cb-U3) — vistoria do sistema antigo não reabre. Enquanto a lista carrega, nenhuma é oferecida; se ela
  // falha ou o perfil não a lê, o servidor continua recusando a reabertura.
  const legacy = useLegacyInspections(processId, context, canReopenChecklist && canReadChecklist).state;
  const legacyRunIds: ReadonlySet<string> = new Set(
    legacy.status === "loading" ? checklistRuns.map((run) => run.id) : legacy.status === "ready" ? legacy.inspections.flatMap((item) => item.runId ?? []) : [],
  );

  // B-LEG-M02-10 fatia 10d — versões da vistoria de recepção (impound:read, a mesma guarda do dossiê) e os dois atos de
  // correção: reabrir o checklist do guincho (gestão) e corrigir a vistoria de recepção (quem vistoria).
  const versions = useInspectionVersions(processId, canRead);
  const [dialog, setDialog] = useState<{ readonly kind: "reopen"; readonly runId: string | null } | { readonly kind: "correct" } | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reception, setReception] = useState<{ readonly target: ReceptionTarget; readonly processId: string; readonly status: ImpoundStatus; readonly label: string; readonly detail: string } | null>(null);

  // Ω-VID PR-09 — histórico de custódias do mesmo veículo (impound:read, a mesma do dossiê — só busca com canRead).
  const {
    items: historyItems,
    loading: historyLoading,
    error: historyError,
    loaded: historyLoaded,
    read: historyRead,
    reload: reloadHistory,
  } = useCustodyHistory(processId, canRead, custodyVersion(process));

  const reloadAll = () => {
    void reload();
    void reloadStatement();
    void reloadChecklist();
    void reloadHistory();
    void versions.reload();
  };

  const checklistContext: ChecklistApiContext | null =
    context.tenantId && context.role ? { token: context.token, tenantId: context.tenantId, branchId: context.branchId, role: context.role, permissions: context.permissions ?? [] } : null;

  const submitReopen = async (runId: string, reason: string, clientActionId: string): Promise<CorrectionSubmitResult> => {
    if (!checklistContext) return { ok: false, stale: false, message: "Selecione a organização antes de reabrir o checklist." };
    try {
      const outcome = await reopenChecklistRun(checklistContext, runId, { reason, clientActionId });
      setDialog(null);
      setNotice(describeChecklistReopen(outcome).message);
      setFocusKey(`checklist-${outcome.successorRunId}`);
      await reloadChecklist();
      return { ok: true };
    } catch (error) {
      return { ok: false, stale: false, message: checklistReopenFailure(error) };
    }
  };

  const submitCorrection = async (input: InspectionCorrectionInput): Promise<CorrectionSubmitResult> => {
    try {
      const result = await correctInspection(context, processId, input);
      setDialog(null);
      setNotice(`Vistoria corrigida: versão ${result.version.version} gravada. A versão ${result.previous.version} continua no histórico.`);
      setFocusKey(`recepcao-${result.version.version}`);
      await Promise.all([versions.reload(), reload()]);
      return { ok: true };
    } catch (error) {
      const failure = inspectionCorrectionFailure(error);
      return { ok: false, stale: failure.stale, message: failure.message };
    }
  };

  const currentInspectionVersion = buildInspectionVersionChain(inspection, versions.data).at(-1) ?? null;

  // Cada linha é a condição que desenha a janela, lá embaixo: mudou uma, muda a outra. Pelo estado sozinho (`dialog !== null`)
  // a ficha ficaria presa sem nada à vista, por exemplo com a correção pedida e a versão que não pôde ser lida.
  const chargeWindowOpen = chargeModalOpen && !statementDenied && canCreateCharge;
  const windowOpen =
    reception !== null ||
    (chargeWindowOpen && process !== null) ||
    manualNoteWindowOpen ||
    (dialog?.kind === "reopen" && canReopenChecklist) ||
    (dialog?.kind === "correct" && canCorrectInspection && currentInspectionVersion !== null);
  const noticeOpen = notice !== null;
  const holding = windowOpen || noticeOpen;
  useEffect(() => {
    onHoldChange?.(holding ? processId : null);
  }, [holding, onHoldChange, processId]);

  // Ω-VID PR-10 — Imprimir/Salvar. printReady: só imprime quando o núcleo E os painéis do documento terminaram de
  // carregar (senão o documento sairia com seções "vazias" que na verdade estão carregando — achado MÉDIA da junta).
  // Guarda cada painel pela SUA permissão opcional (ciclo 2, MÉDIA): sem charging:read o useStatement nem carrega
  // (early-return sem setar loaded) — exigir statementLoaded travaria o botão em "Preparando…" para sempre.
  // B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 1) — a marca da filial do pátio entra no dossiê impresso; o botão
  // só libera depois de ela estar decidida (logo decodificado, ou sem logo/sem filial), senão sairia sem a imagem.
  // B-LEG-IMPRESSOS-F2b (E4.1/E5.3) — o logo vem à parte do cadastro (todo membro da organização vê a imagem); o
  // cadastro não baixa imagem (modo external) e o botão espera as DUAS decisões.
  const vehicleType = useVehicleType(context, canRead ? process : null);
  const issuingLetterhead = useIssuingLetterhead(canRead && process ? context : undefined, process?.id);
  const printLogo = useIssuingLogo(canRead && process ? context : undefined, process?.yardId);
  // B-LEG-IMPRESSOS-CONF (G1) — "terminou" não basta: falha de leitura deixa a seção vazia e o papel afirmaria "nenhum
  // encargo". Só sai com cada parte LIDA da organização e da filial atuais; falta de acesso é dita no papel, não trava.
  const printReading = dossiePrintReading(
    [
      { label: "o processo", read: processRead, failed: Boolean(error) },
      ...unreadParts.map((label) => ({ label, read: loading, failed: true })),
      { label: "a vistoria", read: inspectionReading.state === "read" || inspectionReading.refused, failed: inspectionReading.state === "failed" },
      { label: "a guia de débitos", read: !canReadCharging || statementDenied || statementRead, failed: Boolean(statementError) },
      { label: "o checklist do guincho", read: !canReadChecklist || checklistDenied || checklistRead, failed: Boolean(checklistError) },
      { label: "o histórico de custódias", read: historyRead, failed: Boolean(historyError) },
    ],
    () => {
      void reload(true);
      void reloadStatement();
      void reloadChecklist();
      void reloadHistory();
    },
  );
  const printReady = printReading.state === "read" && isDossiePrintReady({
    hasProcess: Boolean(process),
    loading,
    historyLoaded,
    canReadCharging,
    statementLoaded,
    canReadChecklist,
    checklistLoaded,
    issuingLetterhead,
    printLogo,
  });

  // O carimbo "Emitido em" reflete a HORA do clique. Escopa a supressão do app à classe body.dossie-printing (só
  // durante ESTE print — achado CRÍTICO: uma regra global quebraria todos os outros fluxos de impressão). O effect
  // dispara window.print() DEPOIS de o issuedAt fresco entrar no DOM; a classe é removida no afterprint.
  const [issuedAt, setIssuedAt] = useState<string>(() => new Date().toISOString());
  const printPendingRef = useRef(false);
  useEffect(() => {
    if (!printPendingRef.current) return;
    printPendingRef.current = false;
    const body = document.body;
    const done = () => body.classList.remove("dossie-printing");
    body.classList.remove("dossie-printing"); // limpa resíduo de um ciclo anterior cujo afterprint não disparou
    body.classList.add("dossie-printing");
    window.addEventListener("afterprint", done, { once: true });
    window.print();
    // Ω-VID PR-10 (junta ciclo 2, MÉDIA) — cleanup REDUNDANTE: se o afterprint não disparar (Safari<13/webviews) e o
    // modal for fechado, esta função garante que a classe NUNCA fica presa no <body> (senão TODA impressão do app
    // sairia em branco — a própria falha da CRÍTICA original, por gatilho mais estreito).
    return () => {
      window.removeEventListener("afterprint", done);
      body.classList.remove("dossie-printing");
    };
  }, [issuedAt]);
  const handlePrint = () => {
    if (!printReady) return;
    printPendingRef.current = true;
    setIssuedAt(new Date().toISOString());
  };

  return (
    <InspectionReadingProvider value={inspectionReading}>
    <VehicleDrawingProvider value={vehicleType === undefined ? null : vehicleDrawingType(vehicleType)}>
      <Modal title="Dossiê do veículo" open size="lg" onClose={onClose}>
      <VehicleDossieView
        canRead={canRead && !denied}
        loading={loading}
        error={error}
        notFound={notFound}
        process={process}
        events={events}
        eventsUnread={eventsUnread}
        verify={verify}
        inspection={inspection}
        yardName={yardName}
        currentSpot={currentSpot}
        spotUnread={spotUnread}
        statement={statement}
        statementLoading={statementLoading}
        statementError={statementError}
        statementDenied={statementDenied}
        canCreateCharge={canCreateCharge}
        canTransition={canTransition}
        canReadChecklist={canReadChecklist}
        checklistRuns={checklistRuns}
        checklistLoading={checklistLoading}
        checklistRead={checklistRead}
        checklistNotFound={checklistNotFound}
        checklistError={checklistError}
        checklistDenied={checklistDenied}
        historyItems={historyItems}
        historyLoading={historyLoading}
        historyError={historyError}
        context={context}
        activeTab={tab}
        onTabChange={setTab}
        onReload={() => void reload()}
        onReloadStatement={() => void reloadStatement()}
        onReloadChecklist={() => void reloadChecklist()}
        onReloadHistory={() => void reloadHistory()}
        onReloadAll={reloadAll}
        onLaunchCharge={() => setChargeModalOpen(true)}
        onPrint={handlePrint}
        printReady={printReady}
        printReading={process ? printReading : undefined}
        notificationsSection={process ? <NotificationsDossierSection processId={process.id} vehiclePlate={process.vehiclePlate} context={context} /> : null}
        peopleSection={canRead && process ? (
          <ProcessPeopleCard
            key={JSON.stringify([context.tenantId, process.id])}
            processId={process.id}
            context={context}
            canUpdate={canUpdate}
            onChanged={() => void reload()}
            appearance="B"
            financialInstitutionName={process.financialInstitutionName}
            enteredAt={process.enteredAt}
            vehiclePlate={process.vehiclePlate}
          />
        ) : null}
        missingRemovalSection={missingRemoval ? <EntryCompositionPanel entry={entryComposition} required={false} removalOnly /> : null}
        legacyPayoutSection={process && canReadLegacyPayout ? <LegacyPayoutHistoryPanel key={process.id} processId={process.id} embedded /> : null}
        manualNotesSection={process ? <ManualNotesPanel key={process.id} processId={process.id} inRemoval={process.status === "IN_REMOVAL"} onWindowChange={setManualNoteWindowOpen} /> : null}
        canInspect={canCorrectInspection}
        inspectionReading={inspectionReading}
        onOpenReception={(target) => {
          if (!process) return;
          setReception({ target, processId: process.id, status: process.status, label: getVehicleLabel(process), detail: [process.vehicleBrand, process.vehicleModel, process.vehicleColor, yardName].filter(Boolean).join(" · ") });
        }}
        correction={{
          versions: versions.data,
          versionsLoading: versions.loading,
          versionsError: versions.error,
          versionsDenied: versions.denied,
          versionsLoadedAt: versions.loadedAt,
          checklistLoadedAt,
          canReopen: canReopenChecklist,
          legacyRunIds,
          canCorrect: canCorrectInspection,
          focusKey,
          notice,
          onAcknowledgeNotice: otherRequested ? () => setNotice(null) : undefined,
          onReloadVersions: () => void versions.reload(),
          onRequestReopen: (runId) => {
            setNotice(null);
            setDialog({ kind: "reopen", runId });
          },
          onRequestCorrect: () => {
            setNotice(null);
            setDialog({ kind: "correct" });
          },
        }}
      />

      {dialog?.kind === "reopen" && canReopenChecklist ? (
        <ChecklistReopenDialog key={[processId, dialog.runId ?? ""].join(":")} legacyRunIds={legacyRunIds} runs={checklistRuns} initialRunId={dialog.runId} onClose={() => setDialog(null)} onSubmit={submitReopen} />
      ) : null}

      {dialog?.kind === "correct" && canCorrectInspection && currentInspectionVersion ? (
        <InspectionCorrectionDialog
          current={currentInspectionVersion}
          onClose={() => setDialog(null)}
          onSubmit={submitCorrection}
          onReload={() => {
            void versions.reload();
            void reload();
          }}
        />
      ) : null}

      {/* Irmã da vista e presa ao veículo para o qual foi aberta: a vista troca tudo por um aviso quando a releitura falha, e a janela com o texto fica. */}
      {reception ? (
        <RecepcaoDialog
          key={reception.processId}
          processId={reception.processId}
          vehicleLabel={reception.label}
          vehicleDetail={reception.detail}
          status={reception.status}
          context={context}
          canTransition={canTransition && can("impound:receive") && process?.id === reception.processId && process.canReceiveVehicle === true}
          initialTarget={reception.target}
          onClose={() => setReception(null)}
          onChanged={() => {
            reloadAll();
          }}
        />
      ) : null}

      {chargeWindowOpen && process ? (
        <LancamentoChargeModal
          processId={process.id}
          lines={statement?.lines ?? []}
          currency={statement?.currency ?? "BRL"}
          context={context}
          onClose={() => setChargeModalOpen(false)}
          onDone={async () => {
            // Recarrega a Guia ANTES de fechar: o encargo aparece nela e o modal segue travado até lá.
            await reloadStatement();
            setChargeModalOpen(false);
          }}
          onRefresh={() => reloadStatement()}
        />
      ) : null}
      </Modal>

      {/* Ω-VID PR-10 — documento de impressão/salvamento: portal no <body>, ESCONDIDO em tela e revelado só no
          `@media print` (o dossiê completo, todas as seções read-only empilhadas). Fora do modal para não herdar o
          overflow/sticky do `.ui-modal--lg` na paginação de impressão. */}
      {canRead && process
        ? createPortal(
            <div className="dossie-print">
              <DossiePrintDocument
                context={context}
                process={process}
                issuedAt={issuedAt}
                orgName={orgName}
                issuingLetterhead={issuingLetterhead}
                printLogo={printLogo}
                yardName={yardName}
                currentSpot={currentSpot}
                spotUnread={spotUnread}
                inspection={inspection}
                verify={verify}
                events={events}
                eventsUnread={eventsUnread}
                statement={statement}
                chargesDenied={statementDenied}
                checklistDenied={checklistDenied}
                canReadChecklist={canReadChecklist}
                checklistRuns={checklistRuns}
                historyItems={historyItems}
              />
            </div>,
            document.body,
          )
        : null}
    </VehicleDrawingProvider>
    </InspectionReadingProvider>
  );
}

export default VehicleDossieModal;
