import { EntryInspectionPrintAction } from "../components/documents/EntryInspectionPrintAction";
import { AlertTriangle, ArrowLeft, Landmark, Link2, LogOut, PackageOpen, Pencil, Plus, RefreshCw } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";

import { PageHeader, StaleDataBanner, StatePanel, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { VehicleDrawingProvider, vehicleDrawingType } from "../../../../components/vehicle-drawing";
import { canAccessExitQueue } from "../../../../layouts/appSidebarNav";
import { useAuth } from "../../../../providers/AuthProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { SingleDesignNotice } from "../../../appearance";
import { useNavigationMenu } from "../../../navigation/useNavigationMenu";
import { AuctionPanel } from "../../auction/components/AuctionPanel";
import { GuiaDebitos } from "../../charges/components/GuiaDebitos";
import { EntryCompositionPanel } from "../../charges/components/EntryCompositionPanel";
import { ChargeCommentsPanel } from "../../charges/components/ChargeCommentsPanel";
import { LancamentoChargeModal } from "../../charges/components/LancamentoChargeModal";
import { useStatement } from "../../charges/useStatement";
import { useChargeComments } from "../../charges/useChargeComments";
import { canLaunchMissingRemoval, useEntryComposition } from "../../charges/useEntryComposition";
import { LiberacaoPanel } from "../../release/components/LiberacaoPanel";
import { ExitDocumentsPanel } from "../components/ExitDocumentsPanel";
import { EvaluationSheet } from "../components/EvaluationSheet";
import { ManualNotesPanel } from "../../../finance/fiscal-documents/components/ManualNotesPanel";
import { canListFiscalDocuments } from "../../../finance/fiscal-documents/fiscal-documents.labels";
import { CteProcessPanel } from "../../../finance/fiscal-documents/components/CteProcessPanel";
import { NfseProcessPanel, NfseReleaseTrigger } from "../../../finance/fiscal-documents/components/NfseProcessPanel";
import { LiquidacaoPanel } from "../../settlement/components/LiquidacaoPanel";
import { NotificationsDossierSection } from "../../notifications/components/NotificationDispatchPanel";
import { ReceivedDocumentsSection } from "../../notifications/components/ReceivedDocumentsSection";
import { ChecklistRunsPanel } from "../components/ChecklistRunsPanel";
import { CustodyHistoryPanel } from "../components/CustodyHistoryPanel";
import { CustodyTrvPanel } from "../components/CustodyTrvPanel";
import { EncerrarRestricao } from "../components/EncerrarRestricao";
import { IntegritySeal } from "../components/IntegritySeal";
import { InspectionSection } from "../components/InspectionSection";
import { EditarProcessoModal } from "../components/EditarProcessoModal";
import { ExitProcessModal, exitActions } from "../components/ExitProcessModal";
import { InspectionPhotosPanel } from "../components/InspectionPhotosPanel";
import { LegacyPhotosSection } from "../components/LegacyPhotosSection";
import { ProcessIdentityCard } from "../components/ProcessIdentityCard";
import { ProcessFinancialInstitutionCard } from "../components/ProcessFinancialInstitutionCard";
import { ProcessPeopleCard } from "../components/ProcessPeopleCard";
import { ProcessStatusChip } from "../components/ProcessStatusChip";
import { ProcessTimeline } from "../components/ProcessTimeline";
import { QrLabelPrintAction } from "../qr-label/QrLabelPrintAction";
import { JudicialReleaseTermModal } from "../components/documents/JudicialReleaseTermModal";
import { ProcessExitDetail } from "../components/ProcessExitDetail";
import { InspectionReadingProvider, InspectionUnreadable, RecepcaoDialog, RecepcaoPanel, type ReceptionTarget } from "../components/RecepcaoPanel";
import { SpotPickerModal } from "../components/SpotPickerModal";
import { ProcessoAtosPanel } from "../components/ProcessoAtosPanel";
import { TransicaoFsmPanel } from "../components/TransicaoFsmPanel";
import { VacateSpotModal } from "../components/VacateSpotModal";
import { VehicleLookupPanel, VehicleLookupSummary } from "../components/VehicleLookupPanel";
import { VincularOsModal } from "../components/VincularOsModal";
import { YardExitInspectionPanel } from "../components/YardExitInspectionPanel";
import { InTransitPill, YardTransferCard } from "../components/YardTransferCard";
import { YardTransferArrivalModal } from "../components/YardTransferModals";
import type { DossieSections, ProcessoDossieViewProps } from "../components/aparencias/processoDossie.shared";
import { ProcessoDossieViewC, type DossieSectionId } from "../components/aparencias/ProcessoDossieViewC";
import { createWarningText, declaredEntryText, deriveActiveHold, deriveDuplicateOf, deriveReturnProcess, getVehicleLabel } from "../processes.adapter";
import { receiptSection } from "../recepcao.logic";
import type { ImpoundStatus, ProcessCreateWarning, ProcessExitAct, ProcessesApiContext, YardTransferView } from "../processes.types";
import { awaitsServiceOrder } from "../service-order-link.service";
import { custodyVersion, useCustodyHistory } from "../useCustodyHistory";
import { useVehicleType } from "../useVehicleType";
import { releaseRequiresExitInspection } from "../useYardExitComparison";
import { removalPartyNames, useRemovalPartyOptions } from "../removal-parties";
import { useProcessChecklistRuns } from "../useProcessChecklistRuns";
import { useDossieIndicators, useProcessDossie } from "../useProcessDossie";
import { useYardTransferReach } from "../useYardTransfers";

// B-LEG-M01-04 (fatia 04b) — a Ficha do processo (`screen-refs/processo-dossie-3opcoes.reference.html`, aparência única
// C; B-CONFIGURACOES-USUARIO D1). Este arquivo é o CONTÊINER: as leituras, os painéis com ação própria (vistoria,
// ofícios, notificações, débitos, liberação, leilão) e os modais ficam aqui; a vista só arruma as seções. Os estados §7
// (carregando, acesso não permitido, erro com "tentar de novo", não encontrado e desatualizado) são do contêiner.


const RECEIPT_ANCHOR = "receber-veiculo";

type ReceptionWindow = { readonly target: ReceptionTarget; readonly processId: string; readonly status: ImpoundStatus; readonly label: string; readonly detail: string };
const SPOT_LOCKED = "Não foi possível conferir a vaga agora. Mover e liberar voltam quando a leitura voltar.";
const EVENTS_LOCKED = "Não foi possível ler o histórico do processo. A saída volta quando a leitura voltar.";
type MoveState = { readonly kind: "allocate" } | { readonly kind: "move"; readonly fromSpotId: string } | { readonly kind: "vacate"; readonly spotId: string; readonly spotCode: string } | null;

export function ProcessoDossiePage() {
  const { session } = useAuth();
  const { permissions } = usePermissions();
  const canReadProcess = canAccessExitQueue(permissions, session?.user.backendRoles, ["impound:read"], [
    "screen:patios.processes",
    "screen:patios.processDetail",
  ]);
  const { processId } = useParams<{ processId: string }>();
  const { activeContext } = useTenantContext();
  if (!canReadProcess) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar esta ficha." />;
  return <ProcessoDossiePageContent key={JSON.stringify([session?.user.id, activeContext?.tenantId, activeContext?.branchId, processId])} processId={processId} />;
}

function ProcessoDossiePageContent({ processId }: { readonly processId: string | undefined }) {
  const { session } = useAuth();
  const { can, permissions } = usePermissions();
  const canReadTrv = permissions.includes("impound:read") && permissions.includes("legacy_archive:read_people");
  const canUploadTrv = permissions.includes("impound:create");
  const menu = useNavigationMenu();
  const location = useLocation();
  const navigation = location.state as {
    readonly creationNotice?: { readonly processId: string; readonly warnings: readonly ProcessCreateWarning[] };
  } | null;
  const creationWarnings = navigation?.creationNotice?.processId === processId ? navigation?.creationNotice?.warnings : undefined;
  const [dismissedNotice, setDismissedNotice] = useState<string | null>(null);
  const creationNotice = creationWarnings?.length && dismissedNotice !== location.key ? createWarningText(creationWarnings) : null;
  // O endereço da lista de onde a ficha foi aberta (com os filtros); aberta direto, o voltar leva à lista limpa.
  const [listSearch] = useState(() => {
    const value = (location.state as { lista?: unknown } | null)?.lista;
    return typeof value === "string" && value.startsWith("?") ? value : "";
  });
  const [searchParams] = useSearchParams();

  const canAllocate = can("impound:allocate");
  const canReadYardMap = can("yard:read");
  const canTransition = can("impound:transition");
  const canReceive = can("impound:receive");
  const canCreateCharge = can("charging:create") && can("screen:impound_charges");
  const canReadChecklist = can("checklist_runs:read");
  const canUpdate = can("impound:update");
  const canLinkServiceOrder = permissions.includes("impound:update");
  const canInspect = can("impound:inspect");
  const canOpenServiceOrder = !menu.loading && !menu.isFallback && menu.items.some((item) => item.path === "/work-orders") && canAccessExitQueue(permissions, session?.user.backendRoles, ["work_orders:read"], [
    "screen:operations.workOrders",
    "screen:operations.map",
    "screen:operations.workOrderDetail",
  ]);
  const canNotify = can("impound:notify");
  // B-LEG-M10-06b — a consulta e o histórico detalhado exigem a chave de consulta.
  // Quem pode ler o dossiê recebe apenas o resumo, com o alcance conferido pelo servidor.
  const canExternalLookup = can("parties:external_lookup");

  // Ω-VID PR-07 — mesma lógica de fetch agora no hook COMPARTILHADO useProcessDossie (reusado pelo VehicleDossieModal).
  // Comportamento da página inalterado (mesmas chamadas/ordem/auto-refresh); a página segue como deep-link/fallback.
  const { process, events, eventsUnread, verify, inspectionReading, yardName, currentSpot, spotUnread, loading, error, notFound, denied, stale, lastUpdatedAt, reload, context } = useProcessDossie(processId);
  // B-SAIDA-SEM-AUTORIZACAO: outro destino é de quem autoriza saídas; a ordem judicial segue de quem pode liberar veículos
  // (o servidor decide de novo, numa transação só).
  // Com o veículo a caminho de outro pátio, só se confirma a chegada ou se cancela a troca: a saída e a vaga esperam.
  const yardTransfer = process?.yardTransfer ?? null;
  const transferReach = useYardTransferReach(context, yardTransfer !== null);
  const exitGestures = exitActions(can, yardTransfer ? "RECEPTION" : process?.status ?? "RECEPTION");
  // B-SAIDA-SEM-AUTORIZACAO — vaga só se toca enquanto o veículo continua sob a guarda: depois de sair (ou encerrado/
  // anulado) "Alocar vaga"/"Mover vaga"/"Liberar vaga" não valem mais. O servidor recusaria; a tela esconde o gesto.
  const spotClosedStatuses: readonly ImpoundStatus[] = ["RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"];
  const canTouchSpot = canAllocate && process !== null && !yardTransfer && !spotClosedStatuses.includes(process.status);
  // B-LEG-M01-04 (04b) — checks da liberação e contagem de ofícios, para o que falta liberar e os indicadores.
  const { release, releaseFailed, documentsCount } = useDossieIndicators(processId, context, lastUpdatedAt, Boolean(process));
  // "Agora" das contas de dias e de restrição ativa: o instante da última leitura bem-sucedida da ficha.
  const now = useMemo(() => (lastUpdatedAt ? new Date(lastUpdatedAt) : new Date()), [lastUpdatedAt]);
  // B-LEG-M01-05 (05c, D2) — bloqueio ativo da 05a, derivado dos eventos do servidor (sem campo novo no servidor).
  const activeHold = useMemo(() => deriveActiveHold(events), [events]);
  // B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — o anulado como repetido aponta o processo que ficou.
  const duplicateOf = useMemo(() => (process?.status === "CANCELLED" ? deriveDuplicateOf(events) : null), [events, process?.status]);

  const canChooseSpot = canTouchSpot && (!spotUnread || !canReadYardMap);
  // A releitura pode remover o cartão enquanto a observação da chegada está sendo digitada.
  const [arrival, setArrival] = useState<{ context: ProcessesApiContext; transfer: YardTransferView } | null>(null);
  const [moveState, setMoveState] = useState<MoveState>(null);
  useEffect(() => { setMoveState(null); }, [processId, context.tenantId]);
  // Quem não lê o mapa pode escolher vaga sem saber a atual; nos demais casos o gesto só vale para a vaga que está na tela.
  const currentSpotMatchesAction = moveState?.kind === "allocate"
    ? spotUnread || currentSpot === null
    : !spotUnread && (moveState?.kind === "move" ? moveState.fromSpotId === currentSpot?.id : moveState?.spotId === currentSpot?.id);
  const validSpotAction = canChooseSpot && currentSpotMatchesAction;
  useEffect(() => {
    if (!validSpotAction) setMoveState(null);
  }, [validSpotAction]);
  const [chargeModalOpen, setChargeModalOpen] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [exitModalOpen, setExitModalOpen] = useState(false);
  const [openedSections, setOpenedSections] = useState<ReadonlySet<DossieSectionId>>(() =>
    new Set(location.hash === "#vistoria-fotos" ? ["vistoria"] : searchParams.get("acao") === "receber" ? ["custodia", "vistoria"] : []),
  );
  const openedFinancial = openedSections.has("liberacao");
  const openedCustody = openedSections.has("custodia");
  const openedChecklist = openedCustody || openedSections.has("vistoria");
  const needsStatement = openedFinancial || openedCustody || exitModalOpen || permissions.includes("impound:void");
  const openSections = (ids: readonly DossieSectionId[]) => {
    setOpenedSections((current) => new Set([...current, ...ids]));
  };
  // B-LEG-M10-03 (03c) — vínculo com a OS: a janela e o aviso valem só para o processo em que foram abertos.
  const [linkingId, setLinkingId] = useState<string | null>(null);
  useEffect(() => { if (!canLinkServiceOrder) setLinkingId(null); }, [canLinkServiceOrder]);
  const [linkedNote, setLinkedNote] = useState<{ readonly processId: string; readonly code: string } | null>(null);
  // O que acabou de ser gravado nesta ficha: a chegada ou o recebimento do veículo.
  const [savedStep, setSavedStep] = useState<"arrival" | "receipt" | null>(null);
  const [exitAct, setExitAct] = useState<ProcessExitAct | null>(null);
  const [judicialTermFor, setJudicialTermFor] = useState<string | null>(null);
  const [exitDismissed, setExitDismissed] = useState<string | null>(null);
  const vehicleType = useVehicleType(context, process);
  const parties = useRemovalPartyOptions(context, permissions, { enabled: Boolean(process?.supplierId || process?.towDriverId) });
  // B-FECHA-RECEPCAO-TELA — a janela da recepção guarda o veículo de quando foi aberta e fica FORA da vista: a releitura
  // de fundo que falha (rede, 401, 403) tira a vista da tela, e o que está sendo digitado não pode ir junto.
  const [reception, setReception] = useState<ReceptionWindow | null>(null);
  const inspection = inspectionReading.view;

  // O ato gravado (lido do servidor) vale mais que a resposta da sessão: traz o documento e sobrevive a reabrir a ficha.
  const persistedExit = process && exitDismissed !== process.id ? process.exitAct ?? null : null;
  const shownExit = persistedExit ?? exitAct;


  // B-LEG-M01-04 (04b) — as ações do detalhe da lista chegam por `?acao=`: abrem o mesmo modal do cabeçalho, uma vez,
  // depois que a ficha (e a vaga atual) carregaram, e só para quem tem a permissão.
  const actionHandled = useRef(false);
  useEffect(() => {
    if (actionHandled.current || !process || loading) return;
    actionHandled.current = true;
    const action = searchParams.get("acao");
    if (action === "receber") {
      // FP-5b — a lista leva ao ato de receber que já mora na ficha; a tela rola até ele, sem gravar nada.
      const section = receiptSection(process.status);
      if (section) globalThis.document?.getElementById?.(section === "custodia" ? RECEIPT_ANCHOR : "vistoria-fotos")?.scrollIntoView?.({ block: "start" });
    }
    if (action === "corrigir" && canUpdate && process.status !== "IN_REMOVAL") setEditModalOpen(true);
    if (action === "mover-vaga" && canChooseSpot) {
      if (!spotUnread && currentSpot) setMoveState({ kind: "move", fromSpotId: currentSpot.id });
      else setMoveState({ kind: "allocate" });
    }
  }, [process, loading, searchParams, canUpdate, canChooseSpot, currentSpot, spotUnread]);

  // Guia de débitos (PR-08b) — hook próprio (auto-refresh; o motor de diárias acumula por job). D-007: mock → vazio.
  const {
    statement,
    loaded: statementLoaded,
    loading: statementLoading,
    error: statementError,
    denied: statementDenied,
    canRead: canReadCharges,
    reload: reloadStatement,
    canProject: canProjectCharge,
    asOfDate: chargeAsOfDate,
    setAsOfDate: setChargeAsOfDate,
    stale: statementStale,
    lastUpdatedAt: statementLastUpdatedAt,
  } = useStatement(needsStatement ? processId : undefined);
  const chargeComments = useChargeComments(openedFinancial ? processId : undefined);
  const missingRemoval = canReadCharges && canLaunchMissingRemoval(process?.status, statement);
  const entryComposition = useEntryComposition(context, openedFinancial && (process?.status === "RECEPTION" || missingRemoval) ? processId : undefined, reloadStatement);

  // P-DOSSIE-PAGE-TABS — a página fallback passa a refletir as mesmas seções do modal (PR-08/09): Checklist do Guincho
  // (gate duplo impound:read + checklist_runs:read) e Histórico de Custódias. Reusa os MESMOS painéis puros e hooks.
  const {
    runs: checklistRuns,
    loading: checklistLoading,
    loaded: checklistLoaded,
    error: checklistError,
    denied: checklistDenied,
    read: checklistRead,
    notFound: checklistNotFound,
    reload: reloadChecklist,
  } = useProcessChecklistRuns(processId, openedChecklist);
  const { items: historyItems, loading: historyLoading, loaded: historyLoaded, error: historyError, reload: reloadHistory } = useCustodyHistory(processId, openedCustody, custodyVersion(process));

  const backLink = (
    <Link to={`/patios/processos${listSearch}`} className="ondas-processodossiepage-1" >
      <ArrowLeft size={16} aria-hidden /> Voltar aos processos
    </Link>
  );

  let view = null;
  if (process && !denied) {
    const declaredEntry = declaredEntryText(process);
    const exitAuthorized = release?.data.status === "AUTHORIZED" || release?.data.status === "COMPLETED";
    const header = (
      <PageHeader
        kicker="PÁTIOS · PROCESSOS"
        title={
          <>
            {getVehicleLabel(process)} <ProcessStatusChip status={process.status} label={process.statusLabel} /> {yardTransfer ? <InTransitPill /> : null} {awaitsServiceOrder(process) ? <StatusPill label="Sem OS vinculada" bg="var(--surface-panel-muted)" fg="var(--text-secondary)" /> : null} {process.financialInstitutionName ? <StatusPill label={`Financiado · ${process.financialInstitutionName}`} bg="var(--surface-panel-muted)" fg="var(--color-status-info)" icon={<Landmark size={12} />} /> : null}
          </>
        }
        subtitle={
          <>
            Autoridade solicitante: {process.originAuthority || "—"}
            {process.legalBasis ? ` · ${process.legalBasis}` : ""}
            {declaredEntry ? ` · Entrada · ${declaredEntry}` : ""}
            {duplicateOf ? (
              <>
                {" · Repetido de outro processo. "}
                <Link to={`/patios/processos/${encodeURIComponent(duplicateOf)}`} style={{ color: "var(--color-status-info)", textDecoration: "underline" }} data-acao="abrir-processo-que-ficou">
                  Abrir o processo que ficou
                </Link>
              </>
            ) : null}
            {process.originProcessId ? (
              <>
                {" · Retorno do veículo depois de uma saída. "}
                <Link to={`/patios/processos/${encodeURIComponent(process.originProcessId)}`} style={{ color: "var(--color-status-info)", textDecoration: "underline" }} data-acao="abrir-processo-de-origem">
                  Abrir o processo de origem
                </Link>
              </>
            ) : null}
          </>
        }
        actions={
          <div className="work-orders-actions" data-acoes="ficha">
            <QrLabelPrintAction processId={process.id} plate={process.vehiclePlate} appearance="header" />
            {canLinkServiceOrder && awaitsServiceOrder(process) ? (
              <Button type="button" variant="secondary" onClick={() => { setLinkedNote(null); setLinkingId(process.id); }}>
                <Link2 size={15} aria-hidden /> Vincular OS
              </Button>
            ) : null}
            {canUpdate && process.status !== "IN_REMOVAL" ? (
              <Button type="button" variant="secondary" onClick={() => setEditModalOpen(true)}>
                <Pencil size={15} aria-hidden /> Corrigir dados
              </Button>
            ) : null}
            {canTouchSpot ? (
              currentSpot ? (
                <>
                  <Button type="button" variant="secondary" disabled={spotUnread} title={spotUnread ? SPOT_LOCKED : undefined} onClick={() => setMoveState({ kind: "move", fromSpotId: currentSpot.id })}>
                    <PackageOpen size={15} aria-hidden /> Mover vaga
                  </Button>
                  <Button type="button" variant="ghost" disabled={spotUnread} title={spotUnread ? SPOT_LOCKED : undefined} onClick={() => setMoveState({ kind: "vacate", spotId: currentSpot.id, spotCode: currentSpot.code })}>
                    Liberar vaga
                  </Button>
                </>
              ) : canChooseSpot ? (
                <Button type="button" variant={exitAuthorized ? "secondary" : "primary"} onClick={() => setMoveState({ kind: "allocate" })}>
                  <Plus size={15} aria-hidden /> Alocar vaga
                </Button>
              ) : null
            ) : null}
            {exitGestures.register ? (
              <Button type="button" variant="secondary" disabled={eventsUnread} title={eventsUnread ? EVENTS_LOCKED : undefined} onClick={() => setExitModalOpen(true)} data-acao="abrir-saida">
                <LogOut size={15} aria-hidden /> Registrar saída
              </Button>
            ) : null}
          </div>
        }
      />
    );

    // Dado carregado e a atualização falhou: o dado fica e a faixa avisa (§7). Falha de uma ação em primeiro plano com a
    // ficha à vista: aviso com "tentar de novo", sem esconder a ficha.
    const readingBanner = stale ? (
      <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void reload()} />
    ) : error ? (
      <div role="alert" className="pat-banner pat-banner--warning">
        <AlertTriangle size={14} aria-hidden="true" />
        <span>Não foi possível carregar a ficha do processo.</span>
        <Button type="button" size="sm" variant="secondary" onClick={() => void reload()}>
          <RefreshCw size={14} aria-hidden /> Tentar novamente
        </Button>
      </div>
    ) : null;
    const banners = (
      <>
        {readingBanner}
        {linkedNote?.processId === process.id ? (
          <div role="status"><Alert title={`Vínculo gravado: ${linkedNote.code}.`} tone="info">O vínculo foi gravado na custódia do veículo.</Alert></div>
        ) : null}
        {savedStep ? (
          <div role="status"><Alert title={savedStep === "arrival" ? "Chegada registrada." : "Veículo recebido."} tone="info">{savedStep === "arrival" ? "O veículo está no pátio. Siga pela vistoria." : "O veículo está sob a guarda do pátio."}</Alert></div>
        ) : null}
        {yardTransfer ? (
          <Card title="A caminho de outro pátio">
            <YardTransferCard
              key={yardTransfer.id}
              transfer={yardTransfer}
              reach={transferReach}
              context={context}
              onArrival={(transfer) => setArrival({ context, transfer })}
              onChanged={() => {
                void reload();
                void reloadStatement();
              }}
            />
          </Card>
        ) : null}
      </>
    );

    const sections: DossieSections = {
      vehicleLookup: canExternalLookup ? (
        <VehicleLookupPanel key={JSON.stringify([context.tenantId, process.id])} appearance="C" process={process} context={context} onFichaChanged={() => void reload()} />
      ) : (
        <VehicleLookupSummary key={JSON.stringify([context.tenantId, process.id])} context={context} processId={process.id} />
      ),
      cte: <CteProcessPanel processId={process.id} yardId={process.yardId}
        originCity={process.removalOriginCity} destinationCity={process.removalDestinationCity} />,
      identity: (
        <>
          <ProcessIdentityCard process={process} yardName={yardName} currentSpot={currentSpot} spotUnread={spotUnread} vehicleTypeName={process.vehicleTypeName ?? vehicleType?.name ?? null} canOpenServiceOrder={canOpenServiceOrder} removalParties={removalPartyNames(process, parties)} />
          <ProcessFinancialInstitutionCard process={process} context={context} onChanged={() => void reload()} />
          <ProcessPeopleCard processId={process.id} context={context} canUpdate={canUpdate} onChanged={() => void reload()} appearance="C" financialInstitutionName={process.financialInstitutionName} enteredAt={process.enteredAt} vehiclePlate={process.vehiclePlate} />
        </>
      ),
      integrity: (
        <Card title="Integridade do registro">
          <IntegritySeal verify={verify} loading={loading} />
        </Card>
      ),
      timeline: (
        <Card title="Linha do tempo da custódia">
          <ProcessTimeline events={events} unread={eventsUnread} onRetry={() => void reload(true)} />
        </Card>
      ),
      // P-DOSSIE-PAGE-TABS — Histórico de Custódias (PR-09): as passagens do mesmo veículo. impound:read.
      history: <CustodyHistoryPanel items={historyItems} loading={historyLoading || !historyLoaded} error={historyError} onRetry={() => void reloadHistory()} />,
      inspection: (
        <div id="vistoria-fotos" className="page-stack" style={{ scrollMarginTop: 76 }}>
          {creationNotice ? (
            <Alert title={creationNotice.title} tone="warning">
              {creationWarnings?.map((warning) => warning.message).join(" ")}{creationNotice.next}{" "}
              <Button type="button" size="sm" variant="ghost" onClick={() => setDismissedNotice(location.key)}>Fechar aviso</Button>
            </Alert>
          ) : null}
          <RecepcaoPanel
            key={`recepcao-${process.id}`}
            processId={process.id}
            context={context}
            status={process.status}
            reading={inspectionReading}
            canInspect={canInspect}
            canTransition={canTransition}
            canReceive={canReceive}
            canConfirmDocuments={process.canConfirmReceptionDocuments === true}
            canRegisterPending={process.canRegisterReceptionPending === true}
            canReceiveVehicle={process.canReceiveVehicle === true}
            onReceived={() => setSavedStep("receipt")}
            onReceiptChanged={() => {
              void reload();
              void reloadStatement();
            }}
            onOpen={(target) => setReception({ target, processId: process.id, status: process.status, label: getVehicleLabel(process), detail: [process.vehicleBrand, process.vehicleModel, process.vehicleColor, yardName].filter(Boolean).join(" · ") })}
          />
          {/* Leitura recusada ou sem rede não é "não há vistoria": o motivo aparece no lugar das duas seções de leitura. */}
          {inspectionReading.state === "failed" ? (
            process.status === "RECEPTION" ? null : <InspectionUnreadable reading={inspectionReading} />
          ) : (
            <>
              {process.status !== "RECEPTION" ? (
                <EntryInspectionPrintAction processId={process.id} context={context} completed={Boolean(inspection?.inspection.completedAt)} />
              ) : null}
              <Card title="Vistoria de recepção">
                <InspectionSection view={inspection} context={context} legacyGalleryOnly />
              </Card>

              <EvaluationSheet key={process.id} processId={process.id} view={inspection} context={context} onChanged={() => void reload()} />

              <Card title="Fotos do veículo">
                <InspectionPhotosPanel processId={process.id} view={inspection} context={context} processSummary={{ status: process.status, enteredAt: process.enteredAt }} onChanged={() => void reload()} />
              </Card>
            </>
          )}
          <YardExitInspectionPanel
            processId={process.id}
            context={context}
            exitRequired={releaseRequiresExitInspection(release)}
            entryCompleted={Boolean(inspection?.inspection.completedAt)}
            runs={checklistRuns}
            read={checklistRead}
            denied={checklistDenied || checklistNotFound}
            error={checklistError}
            onReload={() => void reloadChecklist()}
          />
          <LegacyPhotosSection processId={process.id} context={context} />
        </div>
      ),
      documents: (
        <>
          {canReadTrv || canUploadTrv ? (
            <CustodyTrvPanel key={JSON.stringify([context.tenantId, context.branchId, process.id])}
              context={context} processId={process.id} canRead={canReadTrv} canUpload={canUploadTrv} />
          ) : null}
          {/* B-LEG-M01-08 — Ofícios recebidos (data, descrição, prazo de resposta e arquivo). Ler: impound:read;
              registrar/anular/anexar: impound:notify (o backend é a autoridade). Anular nunca apaga. */}
          <ReceivedDocumentsSection processId={process.id} context={context} canNotify={canNotify} />

          {/* B-LEG-M08-05b (T2) — Notificações e AR, logo depois dos Ofícios recebidos: as notificações do processo, os
              envios com AR de cada uma e as mesmas ações da lista (painel compartilhado). Ler: impound:read; registrar:
              impound:notify; corrigir endereço: parties:update_address (o backend é a autoridade). */}
          <NotificationsDossierSection processId={process.id} vehiclePlate={process.vehiclePlate} context={context} />
        </>
      ),
      // P-DOSSIE-PAGE-TABS — Checklist do Guincho (PR-08): só para quem tem checklist_runs:read (gate duplo).
      checklist: canReadChecklist ? (
        <ChecklistRunsPanel runs={checklistRuns} loading={checklistLoading || !checklistLoaded} error={checklistError} denied={checklistDenied} onRetry={() => void reloadChecklist()} showStage />
      ) : null,
      fsm: (
        <>
          <div id={RECEIPT_ANCHOR} style={{ scrollMarginTop: 76 }}>
            <TransicaoFsmPanel
              processId={process.id}
              status={process.status}
              inspectionComplete={inspection?.complete ?? false}
              canTransition={canTransition && (process.status !== "RECEPTION" || (canReceive && process.canReceiveVehicle === true))}
              holdActive={activeHold !== null}
              eventsUnread={eventsUnread}
              onRetry={() => void reload(true)}
              context={context}
              onDone={() => {
                setSavedStep(process.status === "IN_REMOVAL" ? "arrival" : process.status === "RECEPTION" ? "receipt" : null);
                void reload();
                void reloadStatement();
              }}
            />
          </div>
          {/* B-LEG-M01-05 (05c, D4) — Atos do processo (bloquear, levantar, anular, reentrar): painel único, no mesmo
              espaço da transição de estado; cada cartão só existe com a chave e no estado certo. */}
          <ProcessoAtosPanel
            process={process}
            activeHold={activeHold}
            hasCharge={(statement?.lines.length ?? 0) > 0}
            returnProcessId={deriveReturnProcess(events, process.id)}
            eventsUnread={eventsUnread}
            onRetry={() => void reload(true)}
            context={context}
            onDone={() => {
              setSavedStep(null);
              void reload();
              void reloadStatement();
            }}
          />
        </>
      ),
      entryComposition: process.status === "RECEPTION" && entryComposition.canRead ? (
        <EntryCompositionPanel entry={entryComposition} required={process.regimeEntryCompositionRequired} />
      ) : missingRemoval ? (
        <EntryCompositionPanel entry={entryComposition} required={false} removalOnly />
      ) : null,
      debts: canReadCharges ? (
        <>
          <GuiaDebitos
            conferenceVehicle={{ label: process.vehiclePlate ?? "Veículo sem placa", enteredAt: process.enteredAt ?? null }}
            fiscalAction={
              canListFiscalDocuments({ has: can }) && !notFound && process.id === processId ? (
                <Link
                  to={`/finance/documentos-fiscais?processId=${encodeURIComponent(process.id)}`}
                  className="ui-button ui-button--secondary ui-button--sm"
                >
                  Documentos fiscais do processo
                </Link>
              ) : null
            }
            statement={statement}
            loading={statementLoading || !statementLoaded}
            error={statementError}
            denied={statementDenied}
            canCreate={canCreateCharge}
            onRetry={() => void reloadStatement()}
            onLaunch={() => setChargeModalOpen(true)}
            canProject={canProjectCharge}
            asOfDate={chargeAsOfDate}
            onAsOfDateChange={setChargeAsOfDate}
            stale={statementStale}
            lastUpdatedAt={statementLastUpdatedAt}
            comments={chargeComments.comments}
            canComment={chargeComments.canCreate}
            commentSaving={chargeComments.saving}
            onComment={(body, alert, chargeId) => chargeComments.create(body, alert, chargeId)}
          />

          <ChargeCommentsPanel
            comments={chargeComments.comments}
            loading={chargeComments.loading}
            error={chargeComments.error}
            saving={chargeComments.saving}
            canRead={chargeComments.canRead}
            canCreate={chargeComments.canCreate}
            onRetry={() => void chargeComments.reload()}
            onCreate={chargeComments.create}
          />
        </>
      ) : null,
      // Ω5P PR-11 — Liberação I5. O painel orquestra por process.status × liberação em curso e consome os módulos
      // backend release/charging:settle.
      release: (
        <>
          <LiberacaoPanel
            process={process}
            statement={statement}
            context={context}
            onDone={() => {
              void reload();
              void reloadStatement();
            }}
            returnProcessId={deriveReturnProcess(events, process.id)}
            fiscalTrigger={process.status === "RELEASED" ? <NfseReleaseTrigger processId={process.id} yardId={process.yardId} lines={statement?.lines ?? null} /> : null}
          />
          <ExitDocumentsPanel processId={process.id} processStatus={process.status} enteredAt={process.enteredAt} context={context} />
        </>
      ),
      fiscal: (
        <>
          <NfseProcessPanel processId={process.id} yardId={process.yardId} released={process.status === "RELEASED"} lines={statement?.lines ?? null} appearance="C" />
          <ManualNotesPanel key={process.id} processId={process.id} inRemoval={process.status === "IN_REMOVAL"} />
        </>
      ),
      // Ω5P PR-15a/15b — Leilão administrativo (FSM de leilão, gate I8, sigilo art. 28) e a liquidação em cascata §6º
      // (cascata I7 + ciclo do saldo §12), silenciosa fora de AUCTION_CLOSED sem liquidação.
      auction: (
        <>
          <AuctionPanel
            process={process}
            activeHold={activeHold}
            context={context}
            onDone={() => {
              void reload();
              void reloadStatement();
            }}
          />

          <LiquidacaoPanel
            process={process}
            context={context}
            onDone={() => {
              void reload();
              void reloadStatement();
            }}
          />
        </>
      ),
    };

    const viewProps: ProcessoDossieViewProps = {
      process,
      header,
      banners,
      sections,
      inspection,
      verify,
      release,
      releaseFailed,
      documentsCount,
      onOpenSections: openSections,
      initialSection: location.hash === "#vistoria-fotos" ? "vistoria" : searchParams.get("acao") === "receber" ? receiptSection(process.status) : null,
      now,
      restrictionsAction: <EncerrarRestricao key={process.id} process={process} context={context} onClosed={() => void reload()} />,
    };
    view = (
      <InspectionReadingProvider value={inspectionReading}>
        <VehicleDrawingProvider value={vehicleType === undefined ? null : vehicleDrawingType(vehicleType)}>
          <SingleDesignNotice screenKey="processo-dossie" />
          <ProcessoDossieViewC {...viewProps} />
        </VehicleDrawingProvider>
      </InspectionReadingProvider>
    );
  }

  return (
    <section className="page-stack work-orders-page dossie-ficha">
      {backLink}

      {/* Carregando: nada lido ainda (nem ficha, nem erro, nem 403/404) — esqueleto, nenhum dado inventado. */}
      {!process && !error && !denied && !notFound ? <Skeleton lines={8} /> : null}

      {denied ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="O seu perfil não permite ver a ficha deste processo de custódia." />
      ) : null}

      {!denied && error && !process ? (
        <div role="alert" className="pat-banner pat-banner--warning">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>Não foi possível carregar a ficha do processo.</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => void reload()}>
            <RefreshCw size={14} aria-hidden /> Tentar novamente
          </Button>
        </div>
      ) : null}

      {!loading && !error && !denied && notFound ? (
        <StatePanel tone="empty" title="Processo não encontrado" detail="O processo pode ter sido removido ou o endereço está incorreto. Volte à lista de processos." />
      ) : null}

      {shownExit ? <ProcessExitDetail act={shownExit} currency={statement?.currency ?? "BRL"} onClose={() => { setExitAct(null); setExitDismissed(shownExit.processId); }} onOpenTerm={() => setJudicialTermFor(shownExit.processId)} /> : null}
      {judicialTermFor === processId && context && !denied && !notFound ? (
        <JudicialReleaseTermModal context={context} processId={processId} onClose={() => setJudicialTermFor(null)} />
      ) : null}

      {view}

      {arrival?.context === context && arrival.transfer.processId === processId && process?.id === processId && !denied && !notFound ? (
        <YardTransferArrivalModal
          key={arrival.transfer.id}
          transfer={arrival.transfer}
          context={context}
          transferClosed={yardTransfer?.id !== arrival.transfer.id}
          onClose={() => {
            setArrival(null);
            void reload();
            void reloadStatement();
          }}
        />
      ) : null}

      {exitModalOpen && process ? (
        <ExitProcessModal
          process={process}
          context={context}
          canOther={exitGestures.other}
          canJudicial={exitGestures.judicial}
          canAttach={can("impound:create")}
          canReadDebt={canReadCharges}
          onRefreshStatement={() => reloadStatement()}
          debtBalance={statement?.balance ?? null}
          currency={statement?.currency ?? "BRL"}
          appearance="C"
          eventsUnread={eventsUnread}
          onRetry={() => void reload(true)}
          onClose={() => setExitModalOpen(false)}
          onTransferStarted={async () => {
            setExitModalOpen(false);
            await reload();
            await reloadStatement();
          }}
          onDone={async (act) => {
            setExitModalOpen(false);
            setExitAct(act);
            await reload();
            await reloadStatement();
          }}
        />
      ) : null}

      {chargeModalOpen && process && canReadCharges && canCreateCharge ? (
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

      {reception ? (
        <RecepcaoDialog
          key={reception.processId}
          processId={reception.processId}
          vehicleLabel={reception.label}
          vehicleDetail={reception.detail}
          status={reception.status}
          context={context}
          canTransition={canTransition && canReceive && process?.id === reception.processId && process.canReceiveVehicle === true}
          initialTarget={reception.target}
          onClose={() => setReception(null)}
          onReceived={() => setSavedStep("receipt")}
          onChanged={() => {
            void reload();
            void reloadStatement();
          }}
        />
      ) : null}

      {canLinkServiceOrder && process && linkingId === process.id ? (
        <VincularOsModal
          key={process.id}
          processId={process.id}
          vehicleLabel={getVehicleLabel(process)}
          context={context}
          canOpenServiceOrder={canOpenServiceOrder}
          onClose={() => setLinkingId(null)}
          onProcessChanged={() => void reload()}
          onLinked={(option) => {
            setLinkingId(null);
            setLinkedNote({ processId: process.id, code: option.code });
            void reload();
          }}
        />
      ) : null}

      {editModalOpen && process ? (
        <EditarProcessoModal
          process={process}
          context={context}
          onClose={() => setEditModalOpen(false)}
          onSaved={() => {
            setEditModalOpen(false);
            void reload();
          }}
        />
      ) : null}

      {moveState && process && validSpotAction && moveState.kind !== "vacate" ? (
        <SpotPickerModal
          key={[process.id, moveState.kind, moveState.kind === "move" ? moveState.fromSpotId : ""].join(":")}
          processId={process.id}
          mode={moveState.kind}
          fromSpotId={moveState.kind === "move" ? moveState.fromSpotId : null}
          currentYardId={process.status === "IN_REMOVAL" ? null : process.yardId}
          context={context}
          onClose={() => setMoveState(null)}
          onDone={() => {
            setMoveState(null);
            void reload();
          }}
        />
      ) : null}

      {moveState && process && validSpotAction && moveState.kind === "vacate" ? (
        <VacateSpotModal
          key={[process.id, moveState.spotId].join(":")}
          processId={process.id}
          spotId={moveState.spotId}
          spotCode={moveState.spotCode}
          context={context}
          onClose={() => setMoveState(null)}
          onDone={() => {
            setMoveState(null);
            void reload();
          }}
        />
      ) : null}
    </section>
  );
}

export default ProcessoDossiePage;
