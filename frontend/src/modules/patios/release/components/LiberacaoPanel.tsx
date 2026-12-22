import { FileText, Unlock } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useRef, useState } from "react";

import { Alert, Badge, Button, Card, Chip, EmptyState, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { OnlinePaymentPanel } from "../../payments/OnlinePaymentPanel";
import { formatMoney } from "../../charges/charges.adapter";
import type { ChargeStatementView } from "../../charges/charges.types";
import { ConferenciaPeriodoAviso } from "../../legacy-billing/ConferenciaPeriodoAba";
import { activeRestrictions } from "../../processes/components/aparencias/ProcessoDossieViewA";
import { formatDateTime } from "../../processes/processes.adapter";
import type { ProcessDetail } from "../../processes/processes.types";
import { deriveReleaseGate, resolveReleaseStage } from "../release.adapter";
import {
  approveRelease,
  consumeRelease,
  returnFromRepair,
  ReleaseActionError,
  revertRelease,
  setRecipient,
  setRequirementCheck,
  settleCharges,
  startForRepair,
  startRelease,
} from "../release.service";
import type { ApproveInput, ForRepairInput, RecipientInput, ReleaseApiContext, ReleaseCheckDto, RevertInput, SettleResult } from "../release.types";
import { useRelease } from "../useRelease";
import { AprovacaoAutoridade } from "./AprovacaoAutoridade";
import { ComprovanteLiberacao } from "./ComprovanteLiberacao";
import { DossieLiberacao } from "./DossieLiberacao";
import { EstornarAutoridade } from "./EstornarAutoridade";
import { FotosSaidaPanel } from "./FotosSaidaPanel";
import { GateLiberacaoChecklist } from "./GateLiberacaoChecklist";
import { QuitacaoPanel } from "./QuitacaoPanel";
import { ReparoPanel } from "./ReparoPanel";

// Ω5P PR-11 — painel de Liberação I5 (inserido no dossiê após a Guia de débitos, aditivo/merge-safe). Orquestra
// por process.status × liberação em curso: iniciar → dossiê (quem retira + checklist) + quitação + autorização +
// gate visível → consumar; saída/retorno para reparo; comprovante art. 24. A UI é HINT — o backend é a autoridade
// (gate I5, freeze, hash-chain, reconciliação).
const chipRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 };
const subtitle: CSSProperties = { fontSize: 13, color: "#475569", margin: "0 0 10px" };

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

export function LiberacaoPanel({
  process,
  statement,
  context,
  onDone,
  fiscalTrigger,
}: {
  readonly process: ProcessDetail;
  readonly statement: ChargeStatementView | null;
  readonly context: ReleaseApiContext;
  readonly onDone: () => void;
  /** B-NFSE-TELA (F3) — o gatilho das notas de serviço, mostrado na liberação CONCLUÍDA (a ficha monta e passa). */
  readonly fiscalTrigger?: ReactNode;
}) {
  const { can, permissions } = usePermissions();
  const { release, checks, loading, error, denied, loaded, reload, applyCheck } = useRelease(process.id);

  const canTransition = can("impound:transition");
  const canProcess = can("release:process");
  const canApprove = can("release:approve");
  const canSettle = can("charging:settle") && can("screen:impound_settlement");
  const canSeeOnlinePayment = can("impound_payments:read") && can("screen:impound_online_payment");
  // B-LEG-M04-10 — abrir o recebimento exige o MESMO que o destino: a rota /finance (`financial_entries:read` OU
  // `finance:read`, App.tsx) e a aba A receber (`financial_titles:read`, FinanceiroPage). Quitar não basta.
  const canViewReceipt = can("financial_titles:read") && (can("financial_entries:read") || can("finance:read"));
  // B-LEG-M09-05 — revogar o ato da autoridade exige as DUAS chaves da rota (release:revert + impound:transition).
  // `release:revert` é lida LITERAL da sessão, sem o atalho de admin do `can`: o backend a bloqueia para os admins
  // (born-block M01 + revogação 20261217020000), então mostrar o cartão a eles seria um botão que sempre dá 403.
  const canRevert = permissions.includes("release:revert") && can("impound:transition");

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [revertError, setRevertError] = useState<string | null>(null);
  const [settleResult, setSettleResult] = useState<SettleResult | null>(null);
  const [comprovanteOpen, setComprovanteOpen] = useState(false);
  // Requisitos em gravação, por código. Cada requisito grava sozinho (não trava o painel inteiro) e fica
  // indisponível, com "Salvando…", até o servidor responder — um 2º clique não desfaz o 1º (demo 02/11).
  const savingRef = useRef<Set<string>>(new Set());
  const [savingCodes, setSavingCodes] = useState<ReadonlySet<string>>(() => new Set());
  const [automaticCodes, setAutomaticCodes] = useState<ReadonlySet<string>>(() => new Set());

  const stage = resolveReleaseStage(process.status, release);
  // Aviso antes de tentar: quem recusa é o servidor. Só nas etapas em que a liberação ainda pode andar.
  const renajudActive = activeRestrictions(process, new Date()).some((restriction) => restriction.type === "RENAJUD");
  const showRenajudWarning = renajudActive && (stage === "start" || stage === "standard" || stage === "for_repair_prep");
  const preconditions = release ? deriveReleaseGate(release, checks, statement) : [];

  async function run(action: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
      await reload(true);
      onDone();
    } catch (err) {
      setActionError(err instanceof ReleaseActionError ? err.message : "Não foi possível concluir a ação de liberação.");
    } finally {
      setBusy(false);
    }
  }

  function handleSettle(): void {
    void run(async () => {
      const result = await settleCharges(context, process.id);
      setSettleResult(result);
    });
  }

  const handleStart = () => void run(() => startRelease(context, process.id));
  const handleRecipient = (input: RecipientInput) => void run(() => setRecipient(context, process.id, input));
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
      setActionError(result.error);
      if (result.saved) onDone();
    } finally {
      savingRef.current.delete(code);
      setSavingCodes(new Set(savingRef.current));
    }
  }

  const handleCheck = (code: string, satisfied: boolean) => void saveCheck(code, satisfied);
  const checksSaving = savingCodes.size > 0;
  const handleApprove = (input: ApproveInput) => void run(() => approveRelease(context, process.id, input));
  const handleConsume = () => void run(() => consumeRelease(context, process.id));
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
  const handlePrepareRepair = (input: ForRepairInput) => void run(() => startForRepair(context, process.id, input));
  const handleEffectRepair = () => void run(() => startForRepair(context, process.id));
  const handleReturnRepair = () => void run(() => returnFromRepair(context, process.id));

  // B-LEG-M03-CONFERENCIA-PERIODO (F3) — veículo do sistema antigo sem conferência: o motivo do bloqueio e o botão. Não
  // depende da leitura da liberação: quem confere pode não ter acesso ao resto do painel.
  const legacyNotice = (
    <ConferenciaPeriodoAviso
      processId={process.id}
      vehicleLabel={[process.vehiclePlate ?? "Sem placa", process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" · ")}
      enteredAt={process.enteredAt}
      onDone={onDone}
    />
  );

  if (denied) {
    return (
      <Card title="Liberação">
        {legacyNotice}
        <EmptyState title="Sem acesso à liberação" detail="Você não tem permissão para consultar a liberação deste processo de custódia." />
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

  const comprovanteAvailable = Boolean(release && (release.releasedAt || stage === "for_repair_out"));

  return (
    <>
      <Card title="Liberação">
        {showRenajudWarning ? (
          <Alert title="Liberação bloqueada: Renajud ativo" tone="danger">
            O veículo não pode ser liberado nem sair para reparo enquanto a restrição estiver ativa. Dê baixa na restrição, siga pela entrega do leilão ou registre a saída por ordem judicial.
          </Alert>
        ) : null}
        {actionError ? (
          <Alert title="Não foi possível concluir" tone="danger">
            {actionError}
          </Alert>
        ) : null}

        {stage !== "completed" && stage !== "unavailable" ? legacyNotice : null}

        {release ? (
          <div style={chipRow}>
            <Chip tone={release.kind === "FOR_REPAIR" ? "warning" : "info"}>{release.kindLabel}</Chip>
            <Chip tone={release.status === "COMPLETED" ? "success" : release.status === "RETURNED" ? "default" : "info"}>{release.statusLabel}</Chip>
            {release.repairOverdue ? <Badge tone="warning">Prazo de reparo estourado</Badge> : null}
          </div>
        ) : null}

        {stage === "start" ? (
          <>
            <p style={subtitle}>Inicie a restituição definitiva (congela o total para quitação) ou prepare a saída para reparo (art. 271 §2º).</p>
            {canTransition ? (
              <div style={{ display: "flex", justifyContent: "flex-start" }}>
                <Button type="button" onClick={handleStart} disabled={busy || renajudActive} aria-label="Iniciar liberação">
                  <Unlock size={15} aria-hidden /> {busy ? "Iniciando…" : "Iniciar liberação"}
                </Button>
              </div>
            ) : (
              <EmptyState title="Somente leitura" detail="Você não tem permissão para iniciar a liberação deste processo." />
            )}
          </>
        ) : null}

        {stage === "for_repair_prep" ? (
          <p style={subtitle}>Saída para reparo em preparação: identifique quem transporta e registre a autorização da autoridade, depois efetive a saída.</p>
        ) : null}

        {stage === "standard" ? (
          <p style={subtitle}>Monte o dossiê (quem retira e requisitos), registre a quitação e a autorização da autoridade; então consuma a liberação.</p>
        ) : null}

        {stage === "completed" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <p style={subtitle}>Restituição definitiva concluída{release?.releasedAt ? ` em ${formatDateTime(release.releasedAt)}` : ""}.</p>
            {release?.settledTotal != null ? (
              <p style={{ fontSize: 13, color: "#166534", margin: 0 }}>Total quitado: {formatMoney(release.settledTotal, statement?.currency ?? "BRL")}.</p>
            ) : null}
            {fiscalTrigger ?? null}
          </div>
        ) : null}

        {stage === "for_repair_out" ? (
          <p style={subtitle}>Veículo em reparo fora do pátio (custódia jurídica ativa). Registre o retorno quando reapresentado.</p>
        ) : null}

        {stage === "unavailable" ? (
          <EmptyState title="Liberação indisponível" detail="Não há ato de liberação disponível a partir do estado atual do processo." />
        ) : null}

        {comprovanteAvailable && canProcess ? (
          <div style={{ marginTop: 12 }}>
            <Button type="button" variant="secondary" size="sm" onClick={() => setComprovanteOpen(true)} aria-label="Abrir comprovante de liberação">
              <FileText size={14} aria-hidden /> Comprovante de liberação
            </Button>
          </div>
        ) : null}
      </Card>

      {stage === "standard" && release ? (
        <>
          <DossieLiberacao processId={process.id} context={context} release={release} checks={checks} canProcess={canProcess} busy={busy} savingCodes={savingCodes} automaticCodes={automaticCodes} error={null} onRecipient={handleRecipient} onCheck={handleCheck} />
          <FotosSaidaPanel processId={process.id} context={context} />
          <QuitacaoPanel statement={statement} settleResult={settleResult} canSettle={canSettle} canViewReceipt={canViewReceipt} busy={busy} error={null} onSettle={handleSettle} />
          {canSeeOnlinePayment ? <OnlinePaymentPanel processId={process.id} /> : null}
          <AprovacaoAutoridade release={release} canApprove={canApprove} busy={busy} error={null} onApprove={handleApprove} />
          {canRevert && release.authorityApprovedAt ? <EstornarAutoridade busy={busy} error={revertError} onRevert={handleRevert} /> : null}
          <GateLiberacaoChecklist preconditions={preconditions} canConsume={canTransition} busy={busy || checksSaving} error={null} onConsume={handleConsume} />
        </>
      ) : null}

      {stage === "for_repair_prep" && release ? (
        <>
          <DossieLiberacao processId={process.id} context={context} release={release} checks={checks} canProcess={canProcess} busy={busy} savingCodes={savingCodes} automaticCodes={automaticCodes} error={null} onRecipient={handleRecipient} onCheck={handleCheck} />
          <AprovacaoAutoridade release={release} canApprove={canApprove} busy={busy} error={null} onApprove={handleApprove} />
          <ReparoPanel mode="effect" release={release} canTransition={canTransition} busy={busy || checksSaving} error={null} onPrepare={handlePrepareRepair} onEffect={handleEffectRepair} onReturn={handleReturnRepair} />
        </>
      ) : null}

      {stage === "start" ? (
        <ReparoPanel mode="prepare" release={null} canTransition={canTransition} busy={busy} error={null} onPrepare={handlePrepareRepair} onEffect={handleEffectRepair} onReturn={handleReturnRepair} />
      ) : null}

      {stage === "for_repair_out" && release ? (
        <ReparoPanel mode="return" release={release} canTransition={canTransition} busy={busy} error={null} onPrepare={handlePrepareRepair} onEffect={handleEffectRepair} onReturn={handleReturnRepair} />
      ) : null}

      {comprovanteOpen && release ? <ComprovanteLiberacao release={release} process={process} context={context} onClose={() => setComprovanteOpen(false)} /> : null}
    </>
  );
}

export default LiberacaoPanel;
