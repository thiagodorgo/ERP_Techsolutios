import { AuctionAccountingPanel } from "./AuctionAccountingPanel";
import { StatePanel } from "../../../../components/patterns";
import { Boxes, PackageCheck, Undo2, XCircle } from "lucide-react";
import type { CSSProperties } from "react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { AUCTION_RETURN_PAUSED } from "../auction-return-paused";
import { StaleDataBanner } from "../../../../components/patterns";
import { Alert, Button, Card, Modal, Select, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { activeRestrictions } from "../../processes/components/aparencias/processoDossie.shared";
import type { ActiveHold, ProcessDetail } from "../../processes/processes.types";
import { auctionActionErrorMessage, defaultRoundForStage, deriveScrapGate, isNewAuctionRound, resolveAuctionStage } from "../auction.adapter";
import {
  AuctionActionError,
  closeAuction,
  defaultAuction,
  lotForAuction,
  markEligible,
  prepareForAuction,
  reclaimBeforeSale,
  relotForResale,
  reclassifyScrap,
  reclassifyUnrecoverable,
  recordDesertedAttempt,
  recordDesertedAfterLot,
  recordSale,
  registerEdict,
  setAppraisal,
  withdrawSettled,
} from "../auction.service";
import type { AppraisalInput, AuctionApiContext, AuctionView, DesertedAttemptInput, EdictInput, SaleInput, UnrecoverableInput } from "../auction.types";
import { useAuction } from "../useAuction";
import { AppraisalForm } from "./AppraisalForm";
import { AuctionPickupPanel, AuctionWinnerCorrection } from "./AuctionPickupPanel";
import { AuctionStatePanel } from "./AuctionStatePanel";
import { DesertedAttemptForm } from "./DesertedAttemptForm";
import { EditalModal } from "./EditalModal";
import { EligibilityPanel } from "./EligibilityPanel";
import { SaleForm } from "./SaleForm";
import { ScrapGateChecklist } from "./ScrapGateChecklist";

// Ω5P PR-15a — painel de Leilão administrativo (inserido no dossiê após a Liberação, aditivo/merge-safe). Orquestra
// por process.status: custódia (elegibilidade + reciclagem inservível) → elegível (edital + avaliação sigilosa +
// rodada deserta + gate de sucata + preparar) → preparação (lotear) → lotado (arremate + reclamar) → arrematado
// (consumar + inadimplência) → encerrado/reciclagem (terminais). A UI é HINT — o backend é a AUTORIDADE (FSM de
// leilão, gate I8, sigilo art. 28, hash-chain). §2.8/white-label: sem tenant_id; refs mascaradas; "leilão/edital/
// lote/arrematante/reciclagem/sucata/proprietário", NUNCA "polícia".

const actionRow: CSSProperties = { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" };


// B-RECICLAGEM-DIRETA-DESLIGA — veículo parado: duas rodadas ou mais sem lance e nenhum edital de rodada nova. Com a
// reciclagem desativada, a frase diz o caminho que ESTA pessoa pode seguir e a quem pedir o resto.
function StalledAfterDesertedRounds({ auction, canManage, canReclaim }: { readonly auction: AuctionView; readonly canManage: boolean; readonly canReclaim: boolean }) {
  const deserted = auction.attempts.filter((attempt) => attempt.outcome === "DESERTED").length;
  if (deserted < 2 || auction.edicts.some((edict) => isNewAuctionRound(auction, edict.roundNumber))) return null;
  return (
    <Alert title={deserted === 2 ? "Duas rodadas sem lance" : `${deserted} rodadas sem lance`} tone="info">
      {canManage
        ? "A reciclagem está desativada. Registre o edital de uma nova rodada: ela só segue com o veículo classificado como Conservado. Se ele for sucata, continua no pátio. "
        : "A reciclagem está desativada. O veículo continua no pátio. "}
      {canReclaim ? "Se tudo foi pago, retire o veículo do leilão." : "Se tudo foi pago, peça ao Supervisor para retirar o veículo do leilão."}
    </Alert>
  );
}

export function AuctionPanel({
  process,
  activeHold = null,
  context,
  onDone,
}: {
  readonly process: ProcessDetail;
  /** Ordem judicial ativa (dos eventos da custódia): com a venda encerrada, impede a retirada. */
  readonly activeHold?: ActiveHold | null;
  readonly context: AuctionApiContext;
  readonly onDone: () => void;
}) {
  const { can } = usePermissions();
  const { auction, loading, error, denied, loaded, stale, lastUpdatedAt, reload } = useAuction(process.id);

  const canTransition = can("impound:transition");
  const canManage = can("auction:manage") && canTransition;
  const canRecordResult = can("auction:record_result") && canTransition;
  const canReclaim = can("auction:reclaim") && canTransition;
  const canAppraise = can("auction:appraise") && canTransition;

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionReason, setActionReason] = useState<string | null>(null);
  const [editalOpen, setEditalOpen] = useState(false);
  const [appraisalRound, setAppraisalRound] = useState<number | null>(null);
  const [reclaimOpen, setReclaimOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmDefault, setConfirmDefault] = useState(false);
  const [desertedAfterLotInput, setDesertedAfterLotInput] = useState<DesertedAttemptInput | null>(null);
  const [reclaimReason, setReclaimReason] = useState("");
  const [roundOverride, setRoundOverride] = useState<number | null>(null);

  // Com uma janela aberta, a recusa aparece nela, não nos cartões de trás.
  const pageError = editalOpen || appraisalRound !== null ? null : actionError;
  const closeDialog = (close: () => void) => {
    setActionError(null);
    setActionReason(null);
    close();
  };
  const stage = resolveAuctionStage(process.status);
  const defaultRound = useMemo(() => {
    if (!auction) return 1;
    if (auction.resalePending) {
      const designated = auction.edicts.filter((edict) => edict.status === "DESIGNATED" && isNewAuctionRound(auction, edict.roundNumber)).at(-1);
      return designated?.roundNumber ?? Math.max(0, ...auction.attempts.map((attempt) => attempt.roundNumber), ...auction.edicts.map((edict) => edict.roundNumber)) + 1;
    }
    return defaultRoundForStage(auction, stage);
  }, [auction, stage]);
  const actionRound = roundOverride ?? defaultRound;
  const roundChoices = useMemo(
    () =>
      auction
        ? [
            ...new Set(
              auction.edicts
                .filter((edict) => !auction.resalePending || isNewAuctionRound(auction, edict.roundNumber))
                .map((edict) => edict.roundNumber),
            ),
          ].sort((a, b) => a - b)
        : [],
    [auction],
  );
  const scrapGate = useMemo(() => (auction ? deriveScrapGate(auction) : []), [auction]);
  const activeEdict = useMemo(() => auction?.edicts.find((edict) => edict.roundNumber === actionRound) ?? null, [auction, actionRound]);

  async function run(action: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setActionReason(null);
    try {
      await action();
      await reload(true);
      onDone();
    } catch (err) {
      setActionReason(err instanceof AuctionActionError ? err.reason : null);
      setActionError(err instanceof AuctionActionError ? err.message : "Não foi possível concluir a ação do leilão.");
    } finally {
      setBusy(false);
    }
  }

  const handleMarkEligible = () => void run(() => markEligible(context, process.id));
  const handleRecycleUnrecoverable = (input: UnrecoverableInput) => void run(() => reclassifyUnrecoverable(context, process.id, input));
  const handleRegisterEdict = (input: EdictInput) => void run(async () => {
    await registerEdict(context, process.id, input);
    setEditalOpen(false);
  });
  const handleAppraisal = (input: AppraisalInput) => void run(async () => {
    await setAppraisal(context, process.id, input);
    setAppraisalRound(null);
  });
  const openDialog = (open: () => void) => {
    setActionError(null);
    setActionReason(null);
    open();
  };
  const handleDeserted = (input: DesertedAttemptInput) => void run(() => recordDesertedAttempt(context, process.id, input));
  const handleDesertedAfterLot = () => void run(async () => {
    if (!desertedAfterLotInput) return;
    await recordDesertedAfterLot(context, process.id, { ...desertedAfterLotInput, custodySeq: auction?.custodySeq ?? process.custodySeqHead });
    setDesertedAfterLotInput(null);
  });
  const handleScrap = () => void run(() => reclassifyScrap(context, process.id));
  const handlePrepare = () => void run(() => prepareForAuction(context, process.id, actionRound));
  const handleLot = () => void run(() => lotForAuction(context, process.id, actionRound));
  const handleSale = (input: SaleInput) => void run(() => recordSale(context, process.id, input));
  const handleClose = () => void run(() => closeAuction(context, process.id, actionRound));
  // A inadimplência é uma rodada NOVA: na rodada do próprio arremate, que já tem resultado, o servidor recusa.
  const handleDefault = () =>
    void run(() => defaultAuction(context, process.id, Math.max(0, ...(auction?.attempts ?? []).map((attempt) => attempt.roundNumber)) + 1));
  const handleReclaim = () => void run(async () => {
    await reclaimBeforeSale(context, process.id, reclaimReason, auction?.custodySeq ?? process.custodySeqHead);
    setReclaimOpen(false);
    setReclaimReason("");
  });
  const handleRelot = () => void run(() => relotForResale(context, process.id, actionRound, auction?.custodySeq ?? process.custodySeqHead));
  const handleWithdrawSettled = () => void run(() => withdrawSettled(context, process.id));

  if (denied) {
    return (
      <Card title="Leilão">
        <StatePanel tone="forbidden" title="Sem acesso ao leilão" detail="Você não tem permissão para consultar o leilão deste processo de custódia." />
      </Card>
    );
  }

  if (loading && !loaded) {
    return (
      <Card title="Leilão">
        <Skeleton lines={4} />
      </Card>
    );
  }

  if (error) {
    return (
      <Card title="Leilão">
        <Alert title="Não foi possível carregar o leilão" tone="warning">
          {error}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={() => void reload()}>
            Tentar novamente
          </Button>
        </Alert>
      </Card>
    );
  }

  if (!auction) {
    return (
      <Card title="Leilão">
        <StatePanel tone="empty" title="Leilão indisponível" detail="Não há informação de leilão disponível para este processo." />
      </Card>
    );
  }

  const closeDisabled = busy || auction.closeBlockedReason !== null;
  // Só avisa: o Renajud não impede o leilão. Fora das etapas do leilão o aviso não se aplica.
  const showRenajudWarning = stage !== "recycling" && stage !== "unavailable"
    && activeRestrictions(process, new Date()).some((restriction) => restriction.type === "RENAJUD");
  const showDesertedAfterLot = !AUCTION_RETURN_PAUSED && shouldShowDesertedAfterLot(stage, canRecordResult && canReclaim, auction);

  const roundSelector = roundChoices.length > 1 ? (
    <Select label="Rodada" value={String(actionRound)} onChange={(event) => setRoundOverride(Number(event.target.value))}>
      {roundChoices.map((round) => (
        <option key={round} value={round}>
          {round}ª rodada
        </option>
      ))}
    </Select>
  ) : null;

  return (
    <>
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void reload(true)} /> : null}
      {can("impound:update") && auction.edicts.find((edict) => edict.roundNumber === actionRound) ? <div className="pat-ab-detail-actions"><Link className="pat-btn" to={`/patios/leiloes?cadastro=leiloeiros&edital=${encodeURIComponent(auction.edicts.find((edict) => edict.roundNumber === actionRound)!.id)}`}>Vincular leiloeiro ao edital da {actionRound}ª rodada</Link></div> : null}
      {showRenajudWarning ? (
        <Alert title="Veículo com Renajud ativo" tone="warning">
          {stage === "closed" ? "" : "Pode ir a leilão. "}Confirme com o jurídico a baixa da restrição.
        </Alert>
      ) : null}
      {stage === "custody" ? (
        <EligibilityPanel
          canTransition={canManage && auction.internalConductEnabled === true}
          canRecycle={auction.directRecyclingEnabled === true}
          busy={busy}
          error={pageError}
          onMarkEligible={handleMarkEligible}
          onRecycleUnrecoverable={handleRecycleUnrecoverable}
        />
      ) : null}

      {stage === "eligible" ? (
        <>
          <Card title="Leilão">
            {pageError ? (
              <Alert title="Não foi possível concluir" tone="danger">
                {pageError}
              </Alert>
            ) : null}
            <p className="ondas-auctionpanel-1" >
              Certame em curso: registre o edital de cada rodada, a avaliação sigilosa e as rodadas desertas. Com o bem
              conservado e a avaliação registrada, prepare-o para o leilão.
            </p>
            {canManage || canReclaim ? (
              <div className="ondas-auctionpanel-2" >
                {canManage ? (
                  <>
                    <Button type="button" variant="secondary" onClick={() => openDialog(() => setEditalOpen(true))} disabled={busy}>
                      <Boxes size={15} aria-hidden /> Registrar edital
                    </Button>
                    {roundSelector}
                    <Button type="button" onClick={handlePrepare} disabled={busy} aria-label="Preparar para leilão">
                      <PackageCheck size={15} aria-hidden /> {busy ? "Processando…" : "Preparar para leilão"}
                    </Button>
                  </>
                ) : null}
                {canReclaim ? (
                  <Button type="button" variant="secondary" onClick={handleWithdrawSettled} disabled={busy} aria-label="Retirar do leilão (quitado)">
                    <Undo2 size={15} aria-hidden /> Retirar do leilão (quitado)
                  </Button>
                ) : null}
              </div>
            ) : (
              <StatePanel tone="empty" title="Somente leitura" detail="Você não tem permissão para conduzir o leilão deste processo." />
            )}
          </Card>

          {canAppraise ? (
            activeEdict && !isNewAuctionRound(auction, activeEdict.roundNumber) ? (
              <Alert title="Avaliação encerrada nesta rodada" tone="info">
                A {activeEdict.roundNumber}ª rodada já tem resultado, e a avaliação dela não muda mais. Para o próximo leilão, avalie a rodada nova.
              </Alert>
            ) : (
              <AppraisalForm
                defaultRound={defaultRound}
                appraisalAmount={activeEdict?.appraisalAmount ?? null}
                minBidAmount={activeEdict?.minBidAmount ?? null}
                busy={busy}
                error={pageError}
                onSubmit={handleAppraisal}
              />
            )
          ) : null}

          {canRecordResult ? (
            <Card title="Rodada deserta">
              <DesertedAttemptForm defaultRound={defaultRound} busy={busy} error={pageError} onSubmit={handleDeserted} />
            </Card>
          ) : null}

          {auction.directRecyclingEnabled ? ( // SCRAP_CARD_ONLY_WHEN_ON
            <ScrapGateChecklist preconditions={scrapGate} canReclassify={canManage} busy={busy} error={pageError} onReclassify={handleScrap} />
          ) : (
            <StalledAfterDesertedRounds auction={auction} canManage={canManage} canReclaim={canReclaim} />
          )}
        </>
      ) : null}

      {stage === "prep" ? (
        <Card title="Leilão">
          {pageError ? (
            <Alert title="Não foi possível concluir" tone="danger">
              {pageError}
            </Alert>
          ) : null}
          <p className="ondas-auctionpanel-1" >Processo preparado para o leilão. Lote a rodada para abrir a arrematação.</p>
          {canManage || canReclaim ? (
            <div className="ondas-auctionpanel-2" >
              {canManage ? (
                <>
                  {roundSelector}
                  <Button type="button" onClick={handleLot} disabled={busy} aria-label="Lotear">
                    <Boxes size={15} aria-hidden /> {busy ? "Loteando…" : "Lotear"}
                  </Button>
                </>
              ) : null}
              {canReclaim ? (
                <Button type="button" variant="secondary" onClick={handleWithdrawSettled} disabled={busy} aria-label="Retirar do leilão (quitado)">
                  <Undo2 size={15} aria-hidden /> Retirar do leilão (quitado)
                </Button>
              ) : null}
            </div>
          ) : (
            <StatePanel tone="empty" title="Somente leitura" detail="Você não tem permissão para lotear este processo." />
          )}
        </Card>
      ) : null}

      {stage === "lotted" ? (
        <>
          {auction.resalePending ? (
            <>
              <Card title="Nova rodada do leilão">
                {pageError ? <Alert title="Não foi possível concluir" tone="danger">{pageError}</Alert> : null}
                <Alert title="Revenda necessária" tone="warning">
                  O arrematante não pagou. Para vender de novo, registre o edital e a avaliação da nova rodada e coloque o veículo em lote.
                </Alert>
                {canManage ? (
                  <div className="ondas-auctionpanel-2" >
                    <Button type="button" variant="secondary" onClick={() => openDialog(() => setEditalOpen(true))} disabled={busy}>
                      <Boxes size={15} aria-hidden /> Registrar edital
                    </Button>
                    {roundSelector}
                    <Button type="button" onClick={handleRelot} disabled={busy} aria-label="Colocar em lote para novo leilão">
                      <Boxes size={15} aria-hidden /> {busy ? "Loteando…" : "Colocar em lote para novo leilão"}
                    </Button>
                  </div>
                ) : <StatePanel tone="empty" title="Somente leitura" detail="Você não tem permissão para preparar a nova rodada." />}
              </Card>
              {canAppraise ? (
                <AppraisalForm
                  defaultRound={defaultRound}
                  appraisalAmount={activeEdict?.appraisalAmount ?? null}
                  minBidAmount={activeEdict?.minBidAmount ?? null}
                  busy={busy}
                  error={pageError}
                  onSubmit={handleAppraisal}
                />
              ) : null}
            </>
          ) : canRecordResult ? (
            <SaleForm defaultRound={defaultRound} busy={busy} error={pageError} onSubmit={handleSale} />
          ) : (
            <Card title="Registrar arremate">
              <StatePanel tone="empty" title="Somente leitura" detail="Você não tem permissão para registrar o arremate deste processo." />
            </Card>
          )}
          {canReclaim ? (
            <Card title="Reclamado antes da venda">
              <p className="ondas-auctionpanel-1" >O proprietário pode reclamar o veículo antes da consumação da venda (art. 26 §1º). Reabre a liberação.</p>
              <div style={{ display: "flex", justifyContent: "flex-start" }}>
                <Button type="button" variant="secondary" onClick={() => setReclaimOpen(true)} disabled={busy} aria-label="Reclamado antes da venda">
                  <Undo2 size={15} aria-hidden /> Reclamado antes da venda
                </Button>
              </div>
            </Card>
          ) : (
            <Card title="Reclamado antes da venda">
              <StatePanel tone="empty" title="Somente leitura" detail="Você não tem permissão para resgatar o veículo antes da venda." />
            </Card>
          )}
          {showDesertedAfterLot ? (
            <Card title="Leilão sem lance">
              <p className="ondas-auctionpanel-1" >A rodada em lote terminou sem lance? Registre aqui. O veículo volta para o pátio e a diária volta a ser cobrada, até o limite de 180 diárias.</p>
              <DesertedAttemptForm defaultRound={defaultRound} busy={busy} error={pageError} onSubmit={setDesertedAfterLotInput} />
            </Card>
          ) : null}
        </>
      ) : null}

      {stage === "auctioned" ? (
        <Card title="Leilão">
          {pageError ? (
            <Alert title="Não foi possível concluir" tone="danger">
              {pageError}
            </Alert>
          ) : null}
          <p className="ondas-auctionpanel-1" >Veículo arrematado. Consume a venda quando o pagamento e a nota estiverem confirmados{AUCTION_RETURN_PAUSED ? "." : ", ou registre a inadimplência do arrematante (art. 42)."}</p>
          {canRecordResult && auction.closeBlockedReason ? (
            <Alert title="Outra pessoa precisa confirmar o pagamento" tone="info">
              {auctionActionErrorMessage(auction.closeBlockedReason)}
            </Alert>
          ) : null}
          {canRecordResult ? (
            <div style={auction.closeBlockedReason ? { ...actionRow, marginTop: "var(--space-16)" } : actionRow}>
              <Button type="button" onClick={() => setConfirmClose(true)} disabled={closeDisabled} aria-label="Consumar leilão">
                <PackageCheck size={15} aria-hidden /> Consumar (pagamento confirmado)
              </Button>
              {AUCTION_RETURN_PAUSED ? null : (
                <Button type="button" variant="danger" onClick={() => setConfirmDefault(true)} disabled={busy} aria-label="Registrar inadimplência do arrematante">
                  <XCircle size={15} aria-hidden /> Inadimplência do arrematante
                </Button>
              )}
            </div>
          ) : (
            <StatePanel tone="empty" title="Somente leitura" detail="Você não tem permissão para consumar a venda deste processo." />
          )}
        </Card>
      ) : null}

      {stage === "closed" ? (
        <Card title="Leilão encerrado">
          <p className="ondas-auctionpanel-1" >
            Venda consumada. A liquidação do valor arrematado em cascata (§6º) é conduzida na seção de liquidação, logo abaixo.
          </p>
        </Card>
      ) : null}

      <AuctionAccountingPanel key={`accounting:${context.tenantId ?? ""}:${context.branchId ?? ""}:${process.id}`} context={context} processId={process.id} status={process.status} onChanged={async () => { await reload(true); onDone(); }} />

      {canRecordResult && (stage === "auctioned" || stage === "closed") ? <AuctionWinnerCorrection key={`winner:${context.tenantId ?? ""}:${process.id}`} processId={process.id} context={context} auction={auction} onChanged={async () => { await reload(true); onDone(); }} /> : null}

      {stage === "closed" || auction.pickup ? (
        <AuctionPickupPanel
          key={`${context.tenantId ?? ""}:${process.id}`}
          process={process}
          auction={auction}
          activeHold={activeHold}
          context={context}
          onChanged={async () => {
            await reload(true);
            onDone();
          }}
        />
      ) : null}

      {stage === "recycling" ? (
        <Card title="Reciclagem direta">
          <p className="ondas-auctionpanel-1" >Veículo reciclado (sucata/inservível). Estado terminal — segue para baixa no Renavam.</p>
        </Card>
      ) : null}

      {stage === "unavailable" && !auction.pickup ? (
        <Card title="Leilão">
          <StatePanel tone="empty" title="Leilão indisponível" detail="Não há ato de leilão disponível a partir do estado atual do processo." />
        </Card>
      ) : null}

      {stage !== "custody" && stage !== "unavailable" ? (
        <AuctionStatePanel
          view={auction}
          status={process.status}
          statusLabel={process.statusLabel}
          canAppraise={canAppraise}
          publication={
            stage === "eligible" || stage === "prep" || (stage === "lotted" && auction.resalePending)
              ? {
                  round: actionRound,
                  canRegisterEdict: canManage,
                  busy,
                  onRegisterEdict: () => openDialog(() => setEditalOpen(true)),
                  onAppraise: (round) => openDialog(() => setAppraisalRound(round)),
                }
              : undefined
          }
        />
      ) : null}

      {editalOpen ? (
        <EditalModal
          defaultRound={defaultRound}
          usedRounds={auction.edicts.map((edict) => edict.roundNumber)}
          busy={busy}
          error={actionError}
          errorReason={actionReason}
          onClose={() => closeDialog(() => setEditalOpen(false))}
          onSubmit={handleRegisterEdict}
        />
      ) : null}

      {appraisalRound !== null ? (
        <Modal title="Avaliação sigilosa (art. 28)" open onClose={() => closeDialog(() => setAppraisalRound(null))} size="lg">
          <AppraisalForm
            key={appraisalRound}
            bare
            defaultRound={appraisalRound}
            appraisalAmount={auction.edicts.find((edict) => edict.roundNumber === appraisalRound)?.appraisalAmount ?? null}
            minBidAmount={auction.edicts.find((edict) => edict.roundNumber === appraisalRound)?.minBidAmount ?? null}
            busy={busy}
            error={actionError}
            onSubmit={handleAppraisal}
          />
        </Modal>
      ) : null}

      {reclaimOpen ? (
        <div className="ui-overlay ui-overlay--center" role="presentation">
          <section className="ui-modal" role="dialog" aria-modal="true" aria-label="Reclamado antes da venda">
            <header>
              <h2>Reclamado antes da venda</h2>
              <button type="button" onClick={() => setReclaimOpen(false)} aria-label="Fechar">
                ×
              </button>
            </header>
            {actionError ? (
              <Alert title="Não foi possível concluir" tone="danger">
                {actionError}
              </Alert>
            ) : null}
            <label className="ui-field">
              <span>Fundamento do resgate *</span>
              <textarea
                className="ui-input"
                value={reclaimReason}
                onChange={(event) => setReclaimReason(event.target.value)}
                rows={3}
                maxLength={1000}
                placeholder="Fundamento do resgate (art. 26 §1º)."
              />
            </label>
            <footer className="ondas-auctionpanel-3" >
              <Button type="button" variant="ghost" onClick={() => setReclaimOpen(false)} disabled={busy}>
                Cancelar
              </Button>
              <Button type="button" onClick={handleReclaim} disabled={busy || !reclaimReason.trim()}>
                {busy ? "Processando…" : "Confirmar resgate"}
              </Button>
            </footer>
          </section>
        </div>
      ) : null}

      {confirmClose ? (
        <div className="ui-overlay ui-overlay--center" role="presentation">
          <section className="ui-modal" role="dialog" aria-modal="true" aria-label="Consumar leilão">
            <header>
              <h2>Consumar o leilão</h2>
              <button type="button" onClick={() => setConfirmClose(false)} aria-label="Fechar">
                ×
              </button>
            </header>
            <p style={{ fontSize: 14, color: "var(--tela-texto)" }}>
              Confirma que o pagamento e a nota do leilão (art. 34) foram confirmados? A consumação encerra o certame.
            </p>
            <footer className="ondas-auctionpanel-3" >
              <Button type="button" variant="ghost" onClick={() => setConfirmClose(false)} disabled={busy}>
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirmClose(false);
                  handleClose();
                }}
              >
                {busy ? "Processando…" : "Confirmar consumação"}
              </Button>
            </footer>
          </section>
        </div>
      ) : null}

      {confirmDefault ? (
        <div className="ui-overlay ui-overlay--center" role="presentation">
          <section className="ui-modal" role="dialog" aria-modal="true" aria-label="Inadimplência do arrematante">
            <header>
              <h2>Inadimplência do arrematante</h2>
              <button type="button" onClick={() => setConfirmDefault(false)} aria-label="Fechar">
                ×
              </button>
            </header>
            <p style={{ fontSize: 14, color: "var(--tela-texto)" }}>
              Confirma a inadimplência do arrematante (art. 42)? O veículo é reintegrado ao lote para nova arrematação.
            </p>
            <footer className="ondas-auctionpanel-3" >
              <Button type="button" variant="ghost" onClick={() => setConfirmDefault(false)} disabled={busy}>
                Cancelar
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={busy}
                onClick={() => {
                  setConfirmDefault(false);
                  handleDefault();
                }}
              >
                {busy ? "Processando…" : "Confirmar inadimplência"}
              </Button>
            </footer>
          </section>
        </div>
      ) : null}

      {desertedAfterLotInput ? (
        <div className="ui-overlay ui-overlay--center" role="presentation">
          <section className="ui-modal" role="dialog" aria-modal="true" aria-label="Leilão sem lance">
            <header>
              <h2>Leilão sem lance</h2>
              <button type="button" onClick={() => setDesertedAfterLotInput(null)} aria-label="Fechar">×</button>
            </header>
            <p style={{ fontSize: 14, color: "var(--tela-texto)" }}>Confirma que a rodada em lote terminou sem lance? O veículo volta ao pátio e a diária volta a ser cobrada.</p>
            <footer className="ondas-auctionpanel-3" >
              <Button type="button" variant="ghost" onClick={() => setDesertedAfterLotInput(null)} disabled={busy}>Cancelar</Button>
              <Button type="button" variant="danger" onClick={handleDesertedAfterLot} disabled={busy}>{busy ? "Processando…" : "Confirmar leilão sem lance"}</Button>
            </footer>
          </section>
        </div>
      ) : null}
    </>
  );
}

export default AuctionPanel;

export function shouldShowDesertedAfterLot(stage: ReturnType<typeof resolveAuctionStage>, canReclaim: boolean, auction: { readonly resalePending: boolean }): boolean {
  const showDesertedAfterLot = stage === "lotted" && canReclaim && !auction.resalePending;
  return showDesertedAfterLot;
}
