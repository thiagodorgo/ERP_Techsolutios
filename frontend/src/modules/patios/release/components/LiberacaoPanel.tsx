import { StatePanel } from "../../../../components/patterns";
import { FileText, Unlock } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { Alert, Badge, Button, Card, Chip, Modal, Skeleton } from "../../../../components/ui";
import { StaleDataBanner } from "../../../../components/patterns";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { canAccessLeiloes } from "../../../../layouts/appSidebarNav";
import { useFinanceStatementAccess } from "../../../finance/pages/financeiro.access";
import { useNavigationMenu } from "../../../navigation/useNavigationMenu";
import { AuctionActionError, withdrawAuctionLot } from "../../auction/auction.service";
import { OnlinePaymentPanel } from "../../payments/OnlinePaymentPanel";
import { formatMoney } from "../../charges/charges.adapter";
import type { ChargeStatementView } from "../../charges/charges.types";
import { ConferenciaPeriodoAviso } from "../../legacy-billing/ConferenciaPeriodoAba";
import { activeRestrictions } from "../../processes/components/aparencias/processoDossie.shared";
import { formatDateTime } from "../../processes/processes.adapter";
import type { ProcessAuctionLink, ProcessDetail } from "../../processes/processes.types";
import { CARRIER_DENIAL_MESSAGES, dailyUnpostableMessage, deriveReleaseGate, isCarrierDenial, isConsumeEnabled, isLegacyBilledPeriodOpen, normalizeCarrierPlate, releaseAuctionNotice, releaseStaleMessage, resolveReleaseStage, SERVER_BUSY_REASON, settlementReversalPlace, transportModePending } from "../release.adapter";
import {
  approveRelease,
  consumeRelease,
  isFinalUndoRefusal,
  returnFromRepair,
  ReleaseActionError,
  revertRelease,
  setRecipient,
  setRequirementCheck,
  setTransport,
  startForRepair,
  startRelease,
  undoApproval,
} from "../release.service";
import type { ApproveInput, CardSaveResult, ForRepairInput, RecipientInput, RegisteredSettlement, ReleaseApiContext, ReleaseCheckDto, ReleaseSection, RevertInput, TransportInput } from "../release.types";
import { useLegacyBilledPeriod, useRelease } from "../useRelease";
import { pendingSettlementKey, readPendingSettlement } from "../useSettlement";
import { useSettlementReceipts } from "../useSettlementReceipts";
import { AprovacaoAutoridade } from "./AprovacaoAutoridade";
import { ComprovanteLiberacao } from "./ComprovanteLiberacao";
import { DossieLiberacao } from "./DossieLiberacao";
import { EstornarAutoridade } from "./EstornarAutoridade";
import { FotosSaidaPanel } from "./FotosSaidaPanel";
import { GateLiberacaoChecklist } from "./GateLiberacaoChecklist";
import { QuitacaoModal } from "./QuitacaoModal";
import { QuitacaoPanel } from "./QuitacaoPanel";
import { ReciboQuitacao } from "./ReciboQuitacao";
import { RecibosQuitacaoPanel } from "./RecibosQuitacaoPanel";
import { ReparoPanel } from "./ReparoPanel";
import { ResumoLiberacao } from "./ResumoLiberacao";
import { RetiradorModal, type RetiradorFailure } from "./RetiradorModal";
import { RevogarSaida } from "./RevogarSaida";
import { TransporteLiberacao, useCarrierCheck } from "./TransporteLiberacao";

// Onde a recusa aparece: no cartão da ação, perto do botão que a pessoa apertou.
type ActionScope = "geral" | "quem-retira" | "transporte" | "autoridade" | "desfazer" | "conclusao" | "reparo" | "inicio" | "completar";
// Ω5P PR-11 — painel de Liberação I5 (inserido no dossiê após a Guia de débitos, aditivo/merge-safe). Orquestra
// por process.status × liberação em curso: iniciar → dossiê (quem retira + checklist) + quitação + autorização +
// gate visível → consumar; saída/retorno para reparo; comprovante art. 24. A UI é HINT — o backend é a autoridade
// (gate I5, freeze, hash-chain, reconciliação).

// B-LEG-M01-06b — paisagem: os cartões ficam lado a lado e viram uma coluna onde não cabem (aparência C da ficha).

// Sem isto a coluna cresceria até o conteúdo mais largo e passaria da borda do cartão que a envolve.


export async function saveRequirementAndReload({
  code,
  satisfied,
  save,
  applyCheck,
  reload,
}: {
  readonly code: string;
  readonly satisfied: boolean;
  readonly save: (code: string, satisfied: boolean) => Promise<ReleaseCheckDto | null>;
  readonly applyCheck: (check: ReleaseCheckDto) => void;
  readonly reload: () => Promise<unknown>;
}): Promise<{ readonly saved: ReleaseCheckDto | null; readonly error: string | null; readonly automatic: boolean }> {
  let saved: ReleaseCheckDto | null = null;
  let error: string | null = null;
  let automatic = false;
  try {
    saved = await save(code, satisfied);
    if (saved) applyCheck(saved);
  } catch (cause) {
    automatic = cause instanceof ReleaseActionError && cause.reason === "requirement_automatic";
    error = cause instanceof ReleaseActionError ? cause.message : "Não foi possível salvar o requisito.";
  }
  // Inclusive no 422: a resposta confirma que a origem é documental, então o estado autoritativo é relido.
  await reload();
  return { saved, error, automatic };
}

type LiberacaoPanelProps = {
  readonly process: ProcessDetail;
  readonly statement: ChargeStatementView | null;
  readonly context: ReleaseApiContext;
  readonly onDone: () => void;
  /** B-NFSE-TELA (F3) — o gatilho das notas de serviço, mostrado na liberação CONCLUÍDA (a ficha monta e passa). */
  readonly fiscalTrigger?: ReactNode;
  /** O processo em que o veículo voltou depois desta saída (a ficha lê da linha do tempo e passa). */
  readonly returnProcessId?: string | null;
};

/**
 * Veículo ligado a um leilão: a liberação e o reparo esperam. A retirada é um ato à parte, com motivo e confirmação; a
 * proteção só sai quando a ficha relida vier sem o vínculo, nunca pela resposta do envio.
 */
function AvisoLeilao({ link, eventName, title, context, onReread }: { readonly link: ProcessAuctionLink; readonly eventName: string; readonly title: string; readonly context: ReleaseApiContext; readonly onReread: () => void }) {
  const { can, permissions } = usePermissions();
  const { session } = useAuth();
  const menu = useNavigationMenu();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [sentLot, setSentLot] = useState<string | null>(null);
  const sendingRef = useRef(false);

  // As chaves da rota da retirada E o módulo dos pátios ligado. Menu ainda carregando ou sem resposta: nada a oferecer.
  const moduleOn = !menu.loading && !menu.isFallback && menu.enabledModules.includes("patios");
  const allowed = moduleOn && canAccessLeiloes(permissions, session?.user.backendRoles) && can("auction:manage") && can("impound:transition");
  const sent = link.lotId !== null && sentLot === link.lotId;

  async function withdraw(): Promise<void> {
    if (sendingRef.current || !allowed || !link.id || !link.lotId || !reason.trim()) return;
    sendingRef.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await withdrawAuctionLot(context, link.id, link.lotId, reason.trim());
      setSentLot(link.lotId);
      setOpen(false);
      setReason("");
    } catch (error) {
      setFailure(error instanceof AuctionActionError ? `A retirada foi recusada. ${error.message}` : "A resposta do servidor não chegou. Confira a ficha antes de tentar de novo.");
    } finally {
      sendingRef.current = false;
      setBusy(false);
      onReread();
    }
  }

  return (
    <div data-liberacao-secao="leilao" style={{ marginBottom: "var(--space-12)" }}>
      <Alert title={title} tone="warning">
        {sent
          ? "A retirada foi registrada, mas a ficha ainda mostra o vínculo com o leilão. A liberação e o reparo seguem bloqueados."
          : allowed
            ? "A liberação e a saída para reparo ficam bloqueadas enquanto o veículo estiver no leilão."
            : "A liberação e a saída para reparo ficam bloqueadas enquanto o veículo estiver no leilão. Peça a retirada a quem conduz o leilão."}{" "}
        {sent ? (
          <Button type="button" size="sm" variant="secondary" onClick={onReread}>
            Atualizar a ficha
          </Button>
        ) : allowed && link.id && link.lotId ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => { setFailure(null); setOpen(true); }} disabled={busy}>
            Retirar do leilão
          </Button>
        ) : null}
      </Alert>
      {failure && !open ? (
        <div role="alert">
          <Alert title="Não foi possível retirar do leilão" tone="danger">
            {failure}
          </Alert>
        </div>
      ) : null}
      {open && allowed ? (
        <Modal title="Retirar do leilão" open size="lg" onClose={() => setOpen(false)}>
          {failure ? (
            <Alert title="Não foi possível retirar do leilão" tone="danger">
              {failure}
            </Alert>
          ) : null}
          <p className="ondas-liberacaopanel-1" >O veículo sai do leilão “{eventName}”. A liberação não começa sozinha.</p>
          <label className="ui-field" htmlFor="release-auction-withdraw-reason">
            <span>Motivo da retirada *</span>
            <textarea id="release-auction-withdraw-reason" className="ui-input" rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} />
          </label>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" }}>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Voltar
            </Button>
            <Button type="button" onClick={() => void withdraw()} disabled={busy || !reason.trim()}>
              {busy ? "Retirando…" : "Confirmar retirada"}
            </Button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

/** Um painel por processo: ao trocar de processo ou de organização, rascunho, recusa e consulta do anterior acabam. */
export function LiberacaoPanel(props: LiberacaoPanelProps) {
  return <ProcessReleasePanel key={`${props.context.tenantId ?? ""}/${props.process.id}`} {...props} />;
}

function ProcessReleasePanel({
  process,
  statement,
  context,
  onDone,
  fiscalTrigger,
  returnProcessId = null,
}: LiberacaoPanelProps) {
  const { can, permissions } = usePermissions();
  const canOpenStatement = useFinanceStatementAccess();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { release, checks, loading, error, denied, deniedDetail, stale, lastUpdatedAt, loaded, reload, applyCheck, applyRelease } = useRelease(process.id);

  const legacyBilled = useLegacyBilledPeriod(process.id);

  const canTransition = can("impound:transition");
  const legacyBilledOpen = isLegacyBilledPeriodOpen(legacyBilled.view);
  const legacyBilledUnavailable = legacyBilled.loaded && legacyBilled.view === null; // LEGACY_BILLED_UNAVAILABLE
  // O aviso com o botão "Conferir período" lê a conferência por conta própria. Entra quando há o que conferir e não sai mais:
  // depois de gravar, a janela dele ainda mostra a conclusão.
  const [legacyNoticeOn, setLegacyNoticeOn] = useState(false);
  if (!legacyNoticeOn && legacyBilled.view !== null && !legacyBilledOpen) setLegacyNoticeOn(true);
  // "Verificar de novo" relê os dois juntos: o aviso não pode seguir dizendo "bloqueada" ao lado do botão já aberto.
  const [legacyRound, setLegacyRound] = useState(0);
  const recheckLegacy = () => {
    setLegacyRound((round) => round + 1);
    void legacyBilled.reload();
  };
  const canProcess = can("release:process");
  const canApprove = can("release:approve");
  // Decisão do dono: o Operador de pátio vê o que o veículo deve; receber e ver o recibo pedem outras permissões.
  const canSeeAmounts = can("charging:read");
  const amountsVisible = canSeeAmounts && can("screen:impound_charges");
  const canReadPersonal = can("parties:read_personal");
  const canSettle = can("charging:settle") && can("screen:impound_settlement");
  const canSeeOnlinePayment = can("impound_payments:read") && can("screen:impound_online_payment");
  // B-LEG-M04-10 — abrir o recebimento exige o MESMO que o destino: a rota /finance (`financial_entries:read` OU
  // `finance:read`, App.tsx) e a aba A receber (`financial_titles:read`, FinanceiroPage). Quitar não basta.
  const canViewReceipt = can("financial_titles:read") && (can("financial_entries:read") || can("finance:read"));
  // B-LEG-M09-05 — revogar o ato da autoridade exige as DUAS chaves da rota (release:revert + impound:transition).
  // `release:revert` é lida LITERAL da sessão, sem o atalho de admin do `can`: o backend a bloqueia para os admins
  // (born-block M01 + revogação 20261217020000), então mostrar o cartão a eles seria um botão que sempre dá 403.
  const canRevert = permissions.includes("release:revert") && can("impound:transition");
  // Depois da saída a revogação abre um processo: o servidor pede também `impound:create`, lida literal como lá.
  const canRevokeExit = canRevert && permissions.includes("impound:create");

  const [busy, setBusy] = useState(false);
  const [consuming, setConsuming] = useState(false);
  const runningRef = useRef(false);
  const [actionError, setActionError] = useState<{ readonly scope: ActionScope; readonly message: string; readonly reason?: string | null } | null>(null);
  // Resposta que não chegou ao iniciar, concluir ou sair para reparo: não se sabe se o ato aconteceu. Até uma leitura boa
  // depois disso, a tela não oferece o mesmo ato de novo.
  const [lostAnswerAt, setLostAnswerAt] = useState<string | null>(null);
  const outcomeUnknown = lostAnswerAt !== null && !(lastUpdatedAt !== null && lastUpdatedAt >= lostAnswerAt);
  const [onlyPending, setOnlyPending] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [revertError, setRevertError] = useState<string | null>(null);
  const [settleResult, setSettleResult] = useState<RegisteredSettlement | null>(null);
  const [settleOpen, setSettleOpen] = useState(false);
  // Concluir é ato final: pede confirmação com a placa e quem retira, e o aviso de sucesso recebe o foco.
  const [consumeOpen, setConsumeOpen] = useState(false);
  const [releasedNow, setReleasedNow] = useState(false);
  const releasedRef = useRef<HTMLDivElement>(null);
  const [recipientOpen, setRecipientOpen] = useState(false);
  // A recusa do último envio da janela de quem retira, para ela apontar o campo.
  const refusalRef = useRef<RetiradorFailure | null>(null);
  const [comprovanteOpen, setComprovanteOpen] = useState(false);
  // As duas chaves da rota dos recibos. Sem elas, nenhuma chamada sai e nada aparece.
  const canPrintReceipt = can("impound:read") && can("screen:financial_receipt_detail"); // RECEIPT_LIST_GATE
  const receipts = useSettlementReceipts(process.id, canPrintReceipt);
  const [openReceiptId, setOpenReceiptId] = useState<string | null>(null);
  // B-LEG-M03-08c — estornar pede as duas chaves da rota, lidas literais da sessão: o servidor tira o estorno do papel de
  // plataforma, e o atalho do `can` mostraria um botão que sempre é recusado.
  const canReverseSettlement = permissions.includes("charging:reverse_settlement") && permissions.includes("screen:impound_settlement"); // REVERSAL_GATE
  // Requisitos em gravação, por código. Cada requisito grava sozinho (não trava o painel inteiro) e fica
  // indisponível, com "Salvando…", até o servidor responder — um 2º clique não desfaz o 1º (demo 02/11).
  const savingRef = useRef<Set<string>>(new Set());
  const [savingCodes, setSavingCodes] = useState<ReadonlySet<string>>(() => new Set());
  const [automaticCodes, setAutomaticCodes] = useState<ReadonlySet<string>>(() => new Set());

  const stage = resolveReleaseStage(process.status, release);
  const showReleased = releasedNow && stage === "completed";
  useEffect(() => {
    if (!showReleased) return;
    releasedRef.current?.scrollIntoView?.({ block: "center" });
    releasedRef.current?.focus({ preventScroll: true });
  }, [showReleased]);
  const vehicleLabel = [process.vehiclePlate ?? "Sem placa", process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" · ");
  // Vínculo com leilão, do detalhe: vale nas etapas em que o servidor recusa (abrir a liberação, preparar e sair para reparo).
  const auctionNotice = releaseAuctionNotice(stage, process.activeAuctionEvent);
  // Aviso antes de tentar: quem recusa é o servidor. Só nas etapas em que a liberação ainda pode andar.
  const renajudActive = activeRestrictions(process, new Date()).some((restriction) => restriction.type === "RENAJUD");
  const showRenajudWarning = renajudActive && (stage === "start" || stage === "standard" || stage === "for_repair_prep");
  // Vale a placa SALVA, conferida de novo a cada abertura: a validade pode ter vencido desde a última vez. Sem
  // `release:process` a consulta seria recusada, então nem é feita.
  const savedPlate = normalizeCarrierPlate(release?.carrierPlate);
  const savedCarrier = useCarrierCheck(context, process.id, savedPlate, canProcess && release?.transportMode === "THIRD_PARTY" && (stage === "standard" || stage === "for_repair_prep"));
  // A conferência do sistema antigo é uma pré-condição da saída definitiva: o motivo aparece na lista e a conclusão não abre.
  const legacyCheckText = !legacyBilled.loaded
    ? "Verificando a conferência do período cobrado no sistema antigo…"
    : legacyBilledUnavailable
      ? "Não foi possível confirmar a conferência do período já cobrado no sistema antigo. Tente de novo."
      : "A liberação deste veículo aguarda a conferência do período já cobrado no sistema antigo.";
  // Com Renajud ativo o servidor recusa (409): a pré-condição aparece pendente e o ato fica apagado.
  const repairBlockedReason = renajudActive ? "Há Renajud ativo neste veículo: a saída para reparo fica bloqueada até a restrição ser encerrada." : null;
  const howToClose = can("impound:update") ? 'Encerre a restrição em "Restrições legais", nesta ficha' : 'Peça o encerramento a quem pode alterar as restrições, em "Restrições legais", nesta ficha';
  const preconditions = release
    ? [
        ...(stage === "standard" && renajudActive
          ? [{ key: "renajud_active", section: "restricoes", label: "Sem Renajud ativo", detail: "Há Renajud ativo neste veículo. Encerre a restrição em Restrições legais, na ficha, para liberar.", satisfied: false } as const]
          : []),
        ...deriveReleaseGate(release, checks, statement, savedCarrier.state, !amountsVisible),
        ...transportModePending(release),
        ...(stage === "standard" && !legacyBilledOpen
          ? [{ key: "legacy_billed_period", section: "conferencia", label: "Conferência do sistema antigo", detail: legacyCheckText, satisfied: false } as const]
          : []),
      ]
    : [];
  const carrierWarning = isCarrierDenial(savedCarrier.state) ? CARRIER_DENIAL_MESSAGES[savedCarrier.state] : null;
  const errorIn = (scope: ActionScope): string | null => (actionError?.scope === scope ? actionError.message : null);

  // Os dois cartões que mostram a janela do que mudou; nos outros atos a recusa vira aviso e a pessoa clica de novo.
  const isCard = (scope: ActionScope): boolean => scope === "quem-retira" || scope === "transporte";

  async function run(scope: ActionScope, action: () => Promise<unknown>): Promise<CardSaveResult> {
    if (busy || runningRef.current) return { saved: false };
    runningRef.current = true;
    setBusy(true);
    setConsuming(scope === "conclusao");
    setActionError(null);
    setLostAnswerAt(null);
    try {
      await action();
      await reload(true);
      onDone();
      return { saved: true };
    } catch (err) {
      const refused = err instanceof ReleaseActionError && ((err.status >= 400 && err.status < 500) || err.reason === SERVER_BUSY_REASON);
      if (!refused && (scope === "conclusao" || scope === "reparo" || scope === "geral" || scope === "inicio")) {
        refusalRef.current = { reason: null, message: "A resposta do servidor não chegou. O que você informou continua aqui." };
        setLostAnswerAt(new Date().toISOString());
        await reload(true);
        onDone();
        return { saved: false };
      }
      const changed = err instanceof ReleaseActionError ? err.conflict : undefined;
      if (changed && isCard(scope)) {
        const current = await reload(true);
        // `null` ou concluída: a liberação deixou de estar em andamento, e o painel já mostra a etapa nova.
        return current === null || (current && (current.id !== release?.id || current.status === "COMPLETED")) ? { saved: false } : { saved: false, conflict: { ...changed, current: current ?? null } };
      }
      const message = changed
        ? releaseStaleMessage(changed.changedFields)
        : err instanceof ReleaseActionError
          ? err.reason === "release_daily_charges_unpostable" ? dailyUnpostableMessage(statement?.projectionBlockedBy) : err.message
          : isCard(scope) || scope === "completar"
            ? "A resposta do servidor não chegou. O que você informou continua aqui: salve de novo."
            : "Não foi possível concluir a ação de liberação.";
      refusalRef.current = { reason: err instanceof ReleaseActionError ? err.reason : null, message };
      setActionError({ scope, message, reason: err instanceof ReleaseActionError ? err.reason : null });
      // O veículo entrou num leilão depois que a ficha foi lida: relê o detalhe para o aviso aparecer.
      if (err instanceof ReleaseActionError && err.reason === "release_active_auction_lot") onDone();
      // O servidor viu outro estado (autorização vencida no meio, por exemplo): relê, senão a lista seguiria dizendo
      // "autorizado" embaixo da recusa.
      if (err instanceof ReleaseActionError && err.status === 409) {
        void legacyBilled.reload();
        if (savedCarrier.state !== "none") {
          savedCarrier.setState("checking");
          await savedCarrier.recheck(savedPlate);
        }
        await reload(true);
      }
      return { saved: false };
    } finally {
      runningRef.current = false;
      setBusy(false);
      setConsuming(false);
    }
  }

  // Leva à seção e põe o foco no título dela.
  function goToSection(section: ReleaseSection): void {
    const target = rootRef.current?.querySelector<HTMLElement>(`[data-liberacao-secao='${section}']`);
    const title = target?.querySelector<HTMLElement>("h2") ?? target?.querySelector<HTMLElement>("strong");
    if (!title) return;
    title.setAttribute("tabindex", "-1");
    title.scrollIntoView?.({ block: "center" });
    title.focus({ preventScroll: true });
  }

  function togglePending(): void {
    setOnlyPending((current) => !current);
    goToSection("pre-condicoes");
  }

  // O débito mudou no servidor (por esta pessoa ou por outra): a liberação e a guia são relidas.
  function handleSettled(result: RegisteredSettlement | null): void {
    if (result) setSettleResult(result);
    void receipts.reload();
    void reload(true);
    onDone();
  }
  // A quitação foi estornada, ou pode ter sido: recibos, liberação, processo e guia são relidos.
  function handleReversal(reversed: boolean): void {
    if (reversed && settleResult?.settlementId === openReceiptId) setSettleResult(null);
    void receipts.reload();
    void reload(true);
    onDone();
  }
  const settleUnanswered = canSettle && !settleOpen && readPendingSettlement(pendingSettlementKey(activeContext?.tenantId, session?.user.id, process.id)) !== null;

  async function sendRecipient(scope: "inicio" | "completar", action: () => Promise<unknown>): Promise<RetiradorFailure | null> {
    refusalRef.current = null;
    const { saved } = await run(scope, action);
    if (!saved) return refusalRef.current;
    setRecipientOpen(false);
    return null;
  }
  // Liberação aberta antes de o servidor exigir quem retira: completa-se aqui. A saída para reparo não entra.
  const recipientIncomplete =
    stage === "standard" && release !== null && [release.recipientName, release.recipientPhone, release.recipientStreet, release.recipientNumber, release.recipientCity, release.recipientState].some((item) => !item);
  const recipientWindow = recipientOpen && (stage === "start" || recipientIncomplete);
  const reread = () => reload(true);
  const handleRecipient = (input: RecipientInput) => run("quem-retira", async () => applyRelease(await setRecipient(context, process.id, input)));
  const handleTransport = (input: TransportInput) => run("transporte", async () => applyRelease(await setTransport(context, process.id, input)));
  async function saveCheck(code: string, satisfied: boolean): Promise<void> {
    if (busy || savingRef.current.has(code)) return;
    savingRef.current.add(code);
    setSavingCodes(new Set(savingRef.current));
    setActionError(null);
    try {
      const result = await saveRequirementAndReload({
        code,
        satisfied,
        save: (nextCode, nextSatisfied) => setRequirementCheck(context, process.id, { code: nextCode, satisfied: nextSatisfied }),
        applyCheck,
        reload: () => reload(true),
      });
      if (result.automatic) {
        setAutomaticCodes((current) => new Set(current).add(code));
      }
      setActionError(result.error ? { scope: "quem-retira", message: result.error } : null);
      if (result.saved) onDone();
    } finally {
      savingRef.current.delete(code);
      setSavingCodes(new Set(savingRef.current));
    }
  }

  const handleCheck = (code: string, satisfied: boolean) => void saveCheck(code, satisfied);
  const checksSaving = savingCodes.size > 0;
  // Recusada, relê: o documento escolhido pode ter sido apagado, ou outra pessoa já autorizou.
  const handleApprove = (input: ApproveInput) => void run("autoridade", () => approveRelease(context, process.id, input)).then(({ saved }) => (saved ? undefined : reload(true)));
  const approvalCard = {
    processId: process.id,
    context,
    canApprove,
    canAttach: can("impound:create"),
    busy,
    onAttached: () => reload(true),
    onApprove: handleApprove,
    onUndo: (input: Parameters<typeof undoApproval>[2]) => void run("desfazer", () => undoApproval(context, process.id, input)),
    undoError: errorIn("desfazer"),
    undoRefused: actionError?.scope === "desfazer" && isFinalUndoRefusal(actionError.reason ?? null),
    onUndoOpen: () => setActionError(null),
  };
  const handleConsume = () => {
    setConsumeOpen(false);
    void run("conclusao", () => consumeRelease(context, process.id, release?.version ?? "")).then(({ saved }) => setReleasedNow(saved));
  };
  // A recusa da revogação aparece NO cartão de revogação (não no topo do painel); o sucesso relê a liberação (404 →
  // sem liberação ativa) e avisa o pai, que relê o processo (de volta à custódia ativa).
  async function revert(input: RevertInput): Promise<void> {
    if (busy) return;
    setBusy(true);
    setRevertError(null);
    try {
      await revertRelease(context, process.id, input);
      await reload(true);
      onDone();
    } catch (err) {
      setRevertError(err instanceof ReleaseActionError ? err.message : "Não foi possível revogar a autorização da autoridade.");
    } finally {
      setBusy(false);
    }
  }
  const handleRevert = (input: RevertInput) => void revert(input);
  const handlePrepareRepair = (input: ForRepairInput) => void run("reparo", () => startForRepair(context, process.id, input));
  const handleEffectRepair = () => void run("reparo", () => startForRepair(context, process.id, { expectedVersion: release?.version ?? "" }));
  const handleReturnRepair = () => void run("reparo", () => returnFromRepair(context, process.id));

  // B-LEG-M03-CONFERENCIA-PERIODO (F3) — veículo do sistema antigo sem conferência: o motivo do bloqueio e o botão. Não
  // depende da leitura da liberação: quem confere pode não ter acesso ao resto do painel.
  const waitsForLegacyCheck = !denied && (stage === "start" || stage === "standard");
  const legacyNotice = (
    <div data-liberacao-secao="conferencia">
      {legacyBilledUnavailable && waitsForLegacyCheck ? (
        <div style={{ marginBottom: "var(--space-12)" }}>
          <Alert title="Liberação bloqueada" tone="warning">
            {legacyCheckText}{" "}
            <Button type="button" size="sm" variant="secondary" onClick={recheckLegacy}>
              Tentar de novo
            </Button>
          </Alert>
        </div>
      ) : null}
      {legacyNoticeOn || denied ? (
        <ConferenciaPeriodoAviso
          key={legacyRound}
          processId={process.id}
          vehicleLabel={[process.vehiclePlate ?? "Sem placa", process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" · ")}
          enteredAt={process.enteredAt}
          onDone={() => {
            void legacyBilled.reload();
            onDone();
          }}
        />
      ) : null}
      {legacyBilled.view !== null && !legacyBilledOpen && waitsForLegacyCheck ? (
        <Button type="button" size="sm" variant="secondary" onClick={recheckLegacy} style={{ marginBottom: "var(--space-12)" }}>
          Verificar de novo
        </Button>
      ) : null}
    </div>
  );

  if (denied) {
    return (
      <Card title="Liberação">
        {legacyNotice}
        <StatePanel tone="forbidden" title="Sem acesso à liberação" detail={deniedDetail ?? "Você não tem permissão para consultar a liberação deste processo de custódia."} />
      </Card>
    );
  }

  if (loading && !loaded) {
    return (
      <Card title="Liberação">
        <Skeleton lines={4} />
      </Card>
    );
  }

  if (error) {
    return (
      <Card title="Liberação">
        <Alert title="Não foi possível carregar a liberação" tone="warning">
          {error}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={() => void reload()}>
            Tentar novamente
          </Button>
        </Alert>
      </Card>
    );
  }

  // Só com o veículo fora do pátio: saída anterior de quem voltou à custódia não é comprovante.
  const comprovanteAvailable = Boolean(release && ((release.releasedAt && stage === "completed") || stage === "for_repair_out"));

  // Lidos do PROCESSO (a liberação não repete estes campos).
  const vehicleFields: readonly (readonly [string, string | null | undefined])[] = [
    ["Lacre", process.sealNumber],
    ["Chassi", process.vehicleChassis],
    ["RENAVAM", process.vehicleRenavam],
    ["Documento de remoção", process.removalDocumentNumber],
    ["Origem", process.originAuthority],
    ["UOP", process.uopName],
  ];

  return (
    <div ref={rootRef} className="page-stack ondas-liberacaopanel-2"  data-liberacao="">
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void reload(true)} /> : null}
      <Card title="Liberação">
        {showRenajudWarning ? (
          <Alert title="Liberação bloqueada: Renajud ativo" tone="danger">
            {stage === "standard"
              ? `A liberação já aberta não pode ser concluída enquanto a restrição estiver ativa. ${howToClose}.`
              : `O veículo não pode ser liberado nem sair para reparo enquanto a restrição estiver ativa. ${howToClose}, siga pela entrega do leilão ou registre a saída por ordem judicial.`}
          </Alert>
        ) : null}
        {lostAnswerAt ? (
          <div role="alert">
            <Alert title="A resposta do servidor não chegou" tone="warning">
              {outcomeUnknown
                ? "Não dá para saber se o ato foi registrado. Assim que a situação for lida de novo, a tela mostra o que vale."
                : "A situação foi lida de novo. Confira o que aparece aqui antes de tentar outra vez."}
            </Alert>
          </div>
        ) : null}
        {errorIn("geral") ? (
          <Alert title="Não foi possível concluir" tone="danger">
            {errorIn("geral")}
          </Alert>
        ) : null}

        {stage !== "completed" && stage !== "unavailable" ? legacyNotice : null}

        {auctionNotice ? <AvisoLeilao {...auctionNotice} context={context} onReread={onDone} /> : null}

        {release ? (
          <div className="ondas-liberacaopanel-3" >
            <Chip tone={release.kind === "FOR_REPAIR" ? "warning" : "info"}>{release.kindLabel}</Chip>
            <Chip tone={release.status === "COMPLETED" ? "success" : release.status === "RETURNED" ? "default" : "info"}>{release.statusLabel}</Chip>
            {release.repairOverdue ? <Badge tone="warning">Prazo de reparo estourado</Badge> : null}
          </div>
        ) : null}

        {stage === "start" && !auctionNotice ? (
          <>
            <p className="ondas-liberacaopanel-1" >Inicie a restituição definitiva (o total a pagar fica fechado para a quitação) ou prepare a saída para reparo (art. 271 §2º).</p>
            {canTransition && legacyBilledOpen ? (
              <div style={{ display: "flex", justifyContent: "flex-start" }}>
                <Button type="button" onClick={() => setRecipientOpen(true)} disabled={busy || outcomeUnknown || renajudActive} aria-label="Iniciar liberação">
                  <Unlock size={15} aria-hidden /> Iniciar liberação
                </Button>
              </div>
            ) : canTransition ? (
              legacyBilledUnavailable ? null : <p role="status" className="ondas-liberacaopanel-1" >{legacyCheckText}</p>
            ) : (
              <StatePanel tone="empty" title="Somente leitura" detail="Você não tem permissão para iniciar a liberação deste processo." />
            )}
          </>
        ) : null}

        {recipientIncomplete && canProcess ? (
          <Alert title="Faltam dados de quem retira" tone="warning">
            Esta liberação foi aberta sem todos os dados.{" "}
            <Button type="button" size="sm" variant="secondary" onClick={() => setRecipientOpen(true)}>
              Completar quem retira
            </Button>
          </Alert>
        ) : null}

        {stage === "for_repair_prep" ? (
          <p className="ondas-liberacaopanel-1" >Saída para reparo em preparação: identifique quem transporta e registre a autorização da saída, depois efetive a saída.</p>
        ) : null}

        {stage === "standard" ? (
          <p className="ondas-liberacaopanel-1" >Confira quem retira, os requisitos, a quitação e a autorização da saída antes de concluir.</p>
        ) : null}

        {stage === "completed" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {showReleased ? (
              <div ref={releasedRef} role="status" tabIndex={-1}>
                <Alert title="Liberação concluída" tone="info">
                  {`O veículo ${vehicleLabel} foi liberado${release?.recipientName ? ` para ${release.recipientName}` : ""}.`}
                </Alert>
              </div>
            ) : null}
            <p className="ondas-liberacaopanel-1" >Restituição definitiva concluída{release?.releasedAt ? ` em ${formatDateTime(release.releasedAt)}` : ""}.</p>
            {canSeeAmounts && release?.settledTotal != null ? (
              <p style={{ fontSize: 13, color: "var(--tela-ok-forte)", margin: 0 }}>Total quitado: {formatMoney(release.settledTotal, statement?.currency ?? "BRL")}.</p>
            ) : null}
            {fiscalTrigger ?? null}
            <RevogarSaida
              processId={process.id}
              context={context}
              vehicle={[process.vehiclePlate ?? "Sem placa", process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" · ")}
              canRevoke={canRevokeExit}
              isApprovalAuthor={Boolean(session && release?.authorityApprovedAt && release.authorityApprovedBy === session.user.id)}
              returnProcessId={returnProcessId}
              onChanged={() => {
                // Revogada, a saída perde o comprovante: a liberação é relida junto com a ficha.
                void reload(true);
                onDone();
              }}
            />
          </div>
        ) : null}

        {stage === "for_repair_out" ? (
          <p className="ondas-liberacaopanel-1" >Veículo fora do pátio para reparo. Acompanhe o prazo de reapresentação.</p>
        ) : null}

        {stage === "unavailable" ? (
          <StatePanel tone="empty" title="Liberação indisponível" detail="Não há ato de liberação disponível a partir do estado atual do processo." />
        ) : null}

        {stage === "standard" || stage === "for_repair_prep" ? (
          <dl className="ondas-liberacaopanel-4"  aria-label="Dados do veículo">
            {vehicleFields.map(([label, value]) => (
              <div key={label} style={{ minWidth: 0 }}>
                <dt style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--text-secondary)" }}>{label}</dt>
                <dd style={{ margin: 0, fontSize: "var(--text-sm)", overflowWrap: "anywhere" }}>{value || "Não informado"}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {comprovanteAvailable && canProcess ? (
          <div style={{ marginTop: 12 }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setComprovanteOpen(true)} aria-label="Abrir comprovante de liberação">
              <FileText size={14} aria-hidden /> Comprovante de liberação
            </Button>
          </div>
        ) : null}
      </Card>

      <RecibosQuitacaoPanel items={receipts.items} failed={receipts.failed} onRetry={() => void receipts.reload()} onOpen={setOpenReceiptId} />

      {(stage === "standard" || stage === "for_repair_prep") && release ? (
        <>
          <ResumoLiberacao preconditions={preconditions} forRepair={stage === "for_repair_prep"} onlyPending={onlyPending} onTogglePending={togglePending} onGoTo={goToSection} />
          {stage === "standard" ? (
            <div data-liberacao-secao="pre-condicoes">
              <GateLiberacaoChecklist
                preconditions={preconditions}
                canConsume={canTransition}
                busy={busy || checksSaving || outcomeUnknown}
                consuming={consuming}
                error={errorIn("conclusao")}
                onConsume={() => setConsumeOpen(true)}
                onlyPending={onlyPending}
                onClearFilter={() => setOnlyPending(false)}
                onGoTo={goToSection}
              />
            </div>
          ) : null}
          <div className="ondas-liberacaopanel-5" >
            <div data-liberacao-secao="quem-retira">
              <DossieLiberacao
                key={release.id}
                processId={process.id}
                context={context}
                release={release}
                checks={checks}
                canProcess={canProcess}
                canReadPersonal={canReadPersonal}
                busy={busy}
                savingCodes={savingCodes}
                automaticCodes={automaticCodes}
                error={errorIn("quem-retira")}
                onReread={reread}
                onRecipient={handleRecipient}
                onCheck={handleCheck}
                canAttach={permissions.includes("impound:create")}
                onAttached={reread}
              />
            </div>
            <div data-liberacao-secao="transporte">
              <TransporteLiberacao
                key={release.id}
                processId={process.id}
                context={context}
                release={release}
                savedCheck={savedCarrier}
                canProcess={canProcess}
                busy={busy}
                error={errorIn("transporte")}
                onReread={reread}
                onSave={handleTransport}
              />
            </div>
          </div>
        </>
      ) : null}

      {stage === "standard" && release ? (
        <>
          <div className="ondas-liberacaopanel-5" >
            {/* Dinheiro: o pop-up de quitação (B-FECHA-BALCAO-QUITACAO-TELA) abre deste cartão, sem mudar o lugar dele. */}
            <div data-liberacao-secao="quitacao" className="page-stack ondas-liberacaopanel-2" >
              <QuitacaoPanel statement={statement} settleResult={settleResult} canSettle={canSettle} canViewReceipt={canViewReceipt} canOpenStatement={canOpenStatement} canSeeAmounts={amountsVisible} unanswered={settleUnanswered} busy={busy} onSettle={() => setSettleOpen(true)} />
              {canSeeOnlinePayment ? <OnlinePaymentPanel processId={process.id} onConfirmed={() => handleSettled(null)} /> : null}
            </div>
            <div data-liberacao-secao="autoridade" className="page-stack ondas-liberacaopanel-2" >
              <AprovacaoAutoridade key={release.id} {...approvalCard} release={release} error={errorIn("autoridade")} carrierWarning={carrierWarning} />
              {canRevert && release.authorityApprovedAt && !release.approvalUndo ? <EstornarAutoridade busy={busy} error={revertError} onRevert={handleRevert} /> : null}
            </div>
          </div>
          <FotosSaidaPanel processId={process.id} context={context} />
        </>
      ) : null}

      {stage === "for_repair_prep" && release && !auctionNotice ? (
        <div className="ondas-liberacaopanel-5" >
          <div data-liberacao-secao="autoridade">
            <AprovacaoAutoridade key={release.id} {...approvalCard} release={release} error={errorIn("autoridade")} carrierWarning={carrierWarning} />
          </div>
          <ReparoPanel mode="effect" release={release} canTransition={canTransition} busy={busy || checksSaving || outcomeUnknown} error={errorIn("reparo")} blockedReason={repairBlockedReason} onPrepare={handlePrepareRepair} onEffect={handleEffectRepair} onReturn={handleReturnRepair} />
        </div>
      ) : null}

      {stage === "start" && !auctionNotice ? (
        <ReparoPanel mode="prepare" release={null} canTransition={canTransition} busy={busy || outcomeUnknown} error={errorIn("reparo")} blockedReason={repairBlockedReason} onPrepare={handlePrepareRepair} onEffect={handleEffectRepair} onReturn={handleReturnRepair} />
      ) : null}

      {stage === "for_repair_out" && release ? (
        <div className="ondas-liberacaopanel-5" >
          <TransporteLiberacao processId={process.id} context={context} release={release} savedCheck={savedCarrier} canProcess={canProcess} readOnly busy={busy} error={null} onSave={handleTransport} />
          <ReparoPanel mode="return" release={release} canTransition={canTransition} busy={busy || outcomeUnknown} error={errorIn("reparo")} blockedReason={repairBlockedReason} onPrepare={handlePrepareRepair} onEffect={handleEffectRepair} onReturn={handleReturnRepair} />
        </div>
      ) : null}

      {recipientWindow ? (
        <RetiradorModal
          processId={process.id}
          context={context}
          vehicle={[process.vehiclePlate ?? "Sem placa", process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" · ")}
          release={stage === "start" ? null : release}
          canReadPersonal={canReadPersonal}
          busy={busy}
          blocked={outcomeUnknown || (stage === "start" && (auctionNotice !== null || renajudActive || !legacyBilledOpen || !canTransition))}
          notice={lostAnswerAt ? (outcomeUnknown ? "A resposta do servidor não chegou: não dá para saber se a liberação foi aberta." : "A resposta não chegou e a situação foi lida de novo. Tente outra vez.") : errorIn(stage === "start" ? "inicio" : "completar")}
          onSubmit={(input) =>
            stage === "start"
              ? sendRecipient("inicio", () => startRelease(context, process.id, input))
              : sendRecipient("completar", async () => applyRelease(await setRecipient(context, process.id, { ...input, expectedVersion: release?.version ?? "" })))
          }
          onClose={() => setRecipientOpen(false)}
        />
      ) : null}

      {consumeOpen && stage === "standard" && release ? (
        <Modal title="Concluir liberação" open size="lg" onClose={() => setConsumeOpen(false)}>
          <dl className="ondas-liberacaopanel-4">
            {([["Veículo", vehicleLabel], ["Quem retira", release.recipientName]] as const).map(([label, value]) => (
              <div key={label} style={{ minWidth: 0 }}>
                <dt style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--text-secondary)" }}>{label}</dt>
                <dd style={{ margin: 0, fontSize: "var(--text-sm)", overflowWrap: "anywhere" }}>{value || "Não informado"}</dd>
              </div>
            ))}
          </dl>
          <p className="ondas-liberacaopanel-1">Confira a placa e a pessoa. Depois de confirmar, a saída do veículo fica registrada.</p>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" }}>
            <Button type="button" variant="secondary" onClick={() => setConsumeOpen(false)}>
              Voltar
            </Button>
            <Button type="button" onClick={handleConsume} disabled={busy || checksSaving || outcomeUnknown || !isConsumeEnabled(preconditions)}>
              Confirmar saída
            </Button>
          </div>
        </Modal>
      ) : null}

      {settleOpen && canSettle ? (
        <QuitacaoModal process={process} context={context} canOpenStatement={canOpenStatement} canViewReceipt={canViewReceipt} canSeeOnlinePayment={canSeeOnlinePayment} onChanged={handleSettled} onClose={() => setSettleOpen(false)} />
      ) : null}
      {openReceiptId && canPrintReceipt ? <ReciboQuitacao key={openReceiptId} processId={process.id} receiptId={openReceiptId} context={context} reversal={canReverseSettlement ? { place: settlementReversalPlace(process.status), yardId: process.yardId, onChanged: handleReversal } : undefined} onClose={() => setOpenReceiptId(null)} /> : null}
      {comprovanteOpen && comprovanteAvailable && release ? <ComprovanteLiberacao release={release} process={process} context={context} onClose={() => setComprovanteOpen(false)} /> : null}
    </div>
  );
}

export default LiberacaoPanel;
