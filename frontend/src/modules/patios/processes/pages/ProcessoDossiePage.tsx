import { ArrowLeft, Landmark, PackageOpen, Pencil, Plus } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, EmptyState, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { AuctionPanel } from "../../auction/components/AuctionPanel";
import { GuiaDebitos } from "../../charges/components/GuiaDebitos";
import { ChargeCommentsPanel } from "../../charges/components/ChargeCommentsPanel";
import { LancamentoChargeModal } from "../../charges/components/LancamentoChargeModal";
import { useStatement } from "../../charges/useStatement";
import { useChargeComments } from "../../charges/useChargeComments";
import { LiberacaoPanel } from "../../release/components/LiberacaoPanel";
import { LiquidacaoPanel } from "../../settlement/components/LiquidacaoPanel";
import { NotificationsDossierSection } from "../../notifications/components/NotificationDispatchPanel";
import { ReceivedDocumentsSection } from "../../notifications/components/ReceivedDocumentsSection";
import { ChecklistRunsPanel } from "../components/ChecklistRunsPanel";
import { CustodyHistoryPanel } from "../components/CustodyHistoryPanel";
import { IntegritySeal } from "../components/IntegritySeal";
import { InspectionSection } from "../components/InspectionSection";
import { EditarProcessoModal } from "../components/EditarProcessoModal";
import { InspectionPhotosPanel } from "../components/InspectionPhotosPanel";
import { ProcessIdentityCard } from "../components/ProcessIdentityCard";
import { ProcessFinancialInstitutionCard } from "../components/ProcessFinancialInstitutionCard";
import { ProcessStatusChip } from "../components/ProcessStatusChip";
import { ProcessTimeline } from "../components/ProcessTimeline";
import { SpotPickerModal } from "../components/SpotPickerModal";
import { TransicaoFsmPanel } from "../components/TransicaoFsmPanel";
import { VacateSpotModal } from "../components/VacateSpotModal";
import { getVehicleLabel } from "../processes.adapter";
import { useCustodyHistory } from "../useCustodyHistory";
import { useProcessChecklistRuns } from "../useProcessChecklistRuns";
import { useProcessDossie } from "../useProcessDossie";
import { listVehicleTypesFromApi } from "../../../registry/vehicle-types/vehicle-types.service";

const backLinkStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, color: "#2563EB", fontSize: 13, fontWeight: 700, marginBottom: 14, textDecoration: "none" };

type MoveState = { readonly kind: "allocate" } | { readonly kind: "move"; readonly fromSpotId: string } | { readonly kind: "vacate"; readonly spotId: string; readonly spotCode: string } | null;

export function ProcessoDossiePage() {
  const { processId } = useParams<{ processId: string }>();
  const { can } = usePermissions();

  const canAllocate = can("impound:allocate");
  const canTransition = can("impound:transition");
  const canCreateCharge = can("charging:create") && can("screen:impound_charges");
  const canReadChecklist = can("checklist_runs:read");
  const canUpdate = can("impound:update");
  const canNotify = can("impound:notify");

  // Ω-VID PR-07 — mesma lógica de fetch agora no hook COMPARTILHADO useProcessDossie (reusado pelo VehicleDossieModal).
  // Comportamento da página inalterado (mesmas chamadas/ordem/auto-refresh); a página segue como deep-link/fallback.
  const { process, events, verify, inspection, yardName, currentSpot, loading, error, notFound, reload, context } = useProcessDossie(processId);

  const [moveState, setMoveState] = useState<MoveState>(null);
  const [chargeModalOpen, setChargeModalOpen] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [vehicleTypeName, setVehicleTypeName] = useState<string | null>(null);

  useEffect(() => {
    if (!process?.vehicleTypeId) {
      setVehicleTypeName(null);
      return;
    }
    let active = true;
    void listVehicleTypesFromApi(context, { limit: 100 }).then((data) => {
      if (active) setVehicleTypeName(data.items.find((item) => item.id === process.vehicleTypeId)?.name ?? null);
    });
    return () => { active = false; };
  }, [context, process?.vehicleTypeId]);

  // Guia de débitos (PR-08b) — hook próprio (auto-refresh; o motor de diárias acumula por job). D-007: mock → vazio.
  const {
    statement,
    loading: statementLoading,
    error: statementError,
    denied: statementDenied,
    reload: reloadStatement,
    canProject: canProjectCharge,
    asOfDate: chargeAsOfDate,
    setAsOfDate: setChargeAsOfDate,
    stale: statementStale,
    lastUpdatedAt: statementLastUpdatedAt,
  } = useStatement(processId);
  const chargeComments = useChargeComments(processId);

  // P-DOSSIE-PAGE-TABS — a página fallback passa a refletir as mesmas seções do modal (PR-08/09): Checklist do Guincho
  // (gate duplo impound:read + checklist_runs:read) e Histórico de Custódias. Reusa os MESMOS painéis puros e hooks.
  const {
    runs: checklistRuns,
    loading: checklistLoading,
    error: checklistError,
    denied: checklistDenied,
    reload: reloadChecklist,
  } = useProcessChecklistRuns(processId);
  const { items: historyItems, loading: historyLoading, error: historyError, reload: reloadHistory } = useCustodyHistory(processId);

  return (
    <section className="page-stack work-orders-page">
      <Link to="/patios/processos" style={backLinkStyle}>
        <ArrowLeft size={16} aria-hidden /> Voltar aos processos
      </Link>

      {loading && !process ? <Skeleton lines={8} /> : null}

      {error ? (
        <Alert title="Não foi possível carregar o dossiê" tone="warning">
          {error}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={() => void reload()}>
            Tentar novamente
          </Button>
        </Alert>
      ) : null}

      {!loading && !error && notFound ? (
        <EmptyState title="Processo não encontrado" detail="O processo pode ter sido removido ou o endereço está incorreto. Volte à lista de processos." />
      ) : null}

      {process ? (
        <>
          <header className="page-heading page-heading--row">
            <div>
              <span>Pátios · Processos</span>
              <h1>
                {getVehicleLabel(process)} <ProcessStatusChip status={process.status} label={process.statusLabel} /> {process.financialInstitutionName ? <StatusPill label={`Financiado · ${process.financialInstitutionName}`} bg="var(--surface-panel-muted)" fg="var(--color-status-info)" icon={<Landmark size={12} />} /> : null}
              </h1>
              <p>
                Autoridade solicitante: {process.originAuthority || "—"}
                {process.legalBasis ? ` · ${process.legalBasis}` : ""}
              </p>
            </div>
            <div className="work-orders-actions">
              {canUpdate && process.status !== "IN_REMOVAL" ? (
                <Button type="button" variant="secondary" onClick={() => setEditModalOpen(true)}>
                  <Pencil size={15} aria-hidden /> Corrigir dados
                </Button>
              ) : null}
              {canAllocate ? (
                currentSpot ? (
                  <>
                    <Button type="button" variant="secondary" onClick={() => setMoveState({ kind: "move", fromSpotId: currentSpot.id })}>
                      <PackageOpen size={15} aria-hidden /> Mover vaga
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setMoveState({ kind: "vacate", spotId: currentSpot.id, spotCode: currentSpot.code })}>
                      Liberar vaga
                    </Button>
                  </>
                ) : (
                  <Button type="button" onClick={() => setMoveState({ kind: "allocate" })}>
                    <Plus size={15} aria-hidden /> Alocar vaga
                  </Button>
                )
              ) : null}
            </div>
          </header>

          <ProcessIdentityCard process={process} yardName={yardName} currentSpot={currentSpot} vehicleTypeName={vehicleTypeName} />

          <ProcessFinancialInstitutionCard process={process} context={context} onChanged={() => void reload()} />

          <Card title="Integridade do registro">
            <IntegritySeal verify={verify} loading={loading} />
          </Card>

          <Card title="Linha do tempo da custódia">
            <ProcessTimeline events={events} />
          </Card>

          {/* P-DOSSIE-PAGE-TABS — Histórico de Custódias (PR-09): as passagens do mesmo veículo. impound:read. */}
          <CustodyHistoryPanel items={historyItems} loading={historyLoading} error={historyError} onRetry={() => void reloadHistory()} />

          <div id="vistoria-fotos">
            <Card title="Vistoria de recepção">
              <InspectionSection view={inspection} context={context} />
            </Card>

            <Card title="Fotos do veículo">
              <InspectionPhotosPanel processId={process.id} view={inspection} context={context} processSummary={{ status: process.status, enteredAt: process.enteredAt }} onChanged={() => void reload()} />
            </Card>
          </div>

          {/* B-LEG-M01-08 — Ofícios recebidos (data, descrição, prazo de resposta e arquivo). Ler: impound:read;
              registrar/anular/anexar: impound:notify (o backend é a autoridade). Anular nunca apaga. */}
          <ReceivedDocumentsSection processId={process.id} context={context} canNotify={canNotify} />

          {/* B-LEG-M08-05b (T2) — Notificações e AR, logo depois dos Ofícios recebidos: as notificações do processo, os
              envios com AR de cada uma e as mesmas ações da lista (painel compartilhado). Ler: impound:read; registrar:
              impound:notify; corrigir endereço: parties:update_address (o backend é a autoridade). */}
          <NotificationsDossierSection processId={process.id} context={context} />

          {/* P-DOSSIE-PAGE-TABS — Checklist do Guincho (PR-08): só para quem tem checklist_runs:read (gate duplo). */}
          {canReadChecklist ? (
            <ChecklistRunsPanel runs={checklistRuns} loading={checklistLoading} error={checklistError} denied={checklistDenied} onRetry={() => void reloadChecklist()} />
          ) : null}

          <TransicaoFsmPanel
            processId={process.id}
            status={process.status}
            inspectionComplete={inspection?.complete ?? false}
            canTransition={canTransition}
            context={context}
            onDone={() => {
              void reload();
              void reloadStatement();
            }}
          />

          <GuiaDebitos
            statement={statement}
            loading={statementLoading}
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

          {/* Ω5P PR-11 — Liberação I5 (aditivo/merge-safe: os painéis acima ficam intactos). O painel orquestra por
              process.status × liberação em curso e consome os módulos backend release/charging:settle. */}
          <LiberacaoPanel
            process={process}
            statement={statement}
            context={context}
            onDone={() => {
              void reload();
              void reloadStatement();
            }}
          />

          {/* Ω5P PR-15a — Leilão administrativo (aditivo/merge-safe: os painéis acima ficam intactos). O painel
              orquestra por process.status e consome o módulo backend auction (FSM de leilão, gate I8, sigilo art. 28).
              A liquidação em cascata (§6º) é a seção 15b, no <LiquidacaoPanel> logo abaixo. */}
          <AuctionPanel
            process={process}
            context={context}
            onDone={() => {
              void reload();
              void reloadStatement();
            }}
          />

          {/* Ω5P PR-15b — Liquidação em cascata §6º (aditivo/merge-safe: os painéis acima ficam intactos). O painel
              orquestra por process.status × existência de liquidação e consome o módulo backend auction.settlement
              (cascata I7 + ciclo do saldo §12). Silencioso fora de AUCTION_CLOSED sem liquidação. */}
          <LiquidacaoPanel
            process={process}
            context={context}
            onDone={() => {
              void reload();
              void reloadStatement();
            }}
          />
        </>
      ) : null}

      {chargeModalOpen && process ? (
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

      {moveState && process && moveState.kind !== "vacate" ? (
        <SpotPickerModal
          processId={process.id}
          mode={moveState.kind}
          fromSpotId={moveState.kind === "move" ? moveState.fromSpotId : null}
          context={context}
          onClose={() => setMoveState(null)}
          onDone={() => {
            setMoveState(null);
            void reload();
          }}
        />
      ) : null}

      {moveState && process && moveState.kind === "vacate" ? (
        <VacateSpotModal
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
