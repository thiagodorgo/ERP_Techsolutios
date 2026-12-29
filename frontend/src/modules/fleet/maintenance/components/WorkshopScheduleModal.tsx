import type { CSSProperties } from "react";
import { ApiError } from "../../../../services/api/client";
import { useCallback, useEffect, useState, useRef } from "react";

import { Alert, Button, Chip, Modal } from "../../../../components/ui";
import {
  canConfirmWorkshopAppointment,
  canUseWorkshopTransitions,
  formatMaintenanceDateTime,
  getWorkshopStatusLabel,
  getWorkshopStatusTone,
  getWorkshopTransitions,
  hasSavedWorkshopSchedule,
  interpretWorkshopTransitionError,
  isVehicleStoppedByServer,
} from "../maintenance-orders.adapter";
import { getMaintenanceOrderDetail, transitionMaintenanceWorkshop } from "../maintenance-orders.service";
import type {
  MaintenanceOrder,
  MaintenanceOrdersApiContext,
  WorkshopStatus,
  WorkshopTransitionTarget,
} from "../maintenance-orders.types";

// B-FROTA-COMPRAS fatia (d) — modal de agendamento da oficina e estado REAL de veículo parado.
// Regras do bloco (plano :259–268, API_CONTRACTS.md:3212–3214):
//  · SALVAR oficina e data/hora é o gesto do formulário existente (PATCH update) — `onEditSchedule`;
//  · CONFIRMAR (e avançar em serviço/concluir/cancelar) é gesto DISTINTO: POST .../workshop { status };
//  · o selo "Veículo parado" nasce SÓ do estado devolvido pelo servidor (workshopStatus + vehicleStoppedAt
//    sem vehicleRestoredAt) — nunca do efeito de um clique, nem depois de recusa;
//  · confirmação OCULTA (não desabilitada) para quem criou a ordem (autoria pela leitura de detalhe,
//    createdBy) e para quem não tem as chaves da rota (update + workshop + screen:fleet.maintenance);
//  · em conflito (409) os dados salvos são preservados e o estado é RECARREGADO antes de repetir o gesto.

const STEP_ORDER: readonly WorkshopStatus[] = ["scheduled", "confirmed", "in_service", "done"];

const flowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-8)", listStyle: "none", padding: 0, margin: "var(--space-8) 0" };
const factsStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "var(--space-8)", marginBottom: "var(--space-12)" };
const factLabelStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const hintStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)", flexWrap: "wrap" };
const stepDoneStyle: CSSProperties = { opacity: 0.65 };

const LOAD_FAILED = "Não foi possível carregar o agendamento desta manutenção.";

function loadFailureMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) return "Acesso não permitido: o seu acesso não inclui este agendamento.";
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "Sem conexão. Ligue a internet e tente novamente.";
  return LOAD_FAILED;
}

export function WorkshopScheduleModal({
  order,
  context,
  currentUserId,
  canUpdate,
  canWorkshop,
  canScreen,
  onClose,
  onEditSchedule,
  onTransitioned,
}: {
  /** Linha da lista (abre o modal); o estado EXIBIDO vem da leitura de detalhe. */
  readonly order: MaintenanceOrder;
  readonly context: MaintenanceOrdersApiContext;
  /** id da pessoa na sessão — comparado com o `createdBy` do detalhe para ocultar a confirmação do autor. */
  readonly currentUserId: string | null;
  readonly canUpdate: boolean;
  readonly canWorkshop: boolean;
  readonly canScreen: boolean;
  readonly onClose: () => void;
  /** Gesto de salvar oficina e data/hora pelo formulário existente (PATCH update). */
  readonly onEditSchedule: () => void;
  /** A lista da página é recarregada depois de cada transição aceita pelo servidor. */
  readonly onTransitioned: () => void;
}) {
  // Estado REAL: só a leitura de detalhe (GET) alimenta a tela — a linha da lista não traz createdBy.
  const [detail, setDetail] = useState<MaintenanceOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<WorkshopTransitionTarget | null>(null);
  const [feedback, setFeedback] = useState<{ message: string; conflict: boolean } | null>(null);

  const access = { canUpdate, canWorkshop, canScreen, currentUserId };

  // Só a leitura mais nova vale; trocar de organização, pessoa ou ordem recomeça a janela.
  const readSequence = useRef(0);
  const loadDetail = useCallback(async () => {
    const sequence = ++readSequence.current;
    setLoadError(null);
    try {
      const loaded = await getMaintenanceOrderDetail(context, order.id);
      if (sequence !== readSequence.current) return;
      if (loaded) setDetail(loaded.order);
      else setLoadError(LOAD_FAILED);
    } catch (error) {
      if (sequence === readSequence.current) setLoadError(loadFailureMessage(error));
    } finally {
      if (sequence === readSequence.current) setLoading(false);
    }
  }, [context, order.id]);

  useEffect(() => {
    setDetail(null);
    setLoading(true);
    setFeedback(null);
    void loadDetail();
  }, [loadDetail]);

  async function applyTransition(target: WorkshopTransitionTarget) {
    setBusy(target);
    setFeedback(null);
    try {
      await transitionMaintenanceWorkshop(context, order.id, target);
      // O estado (e o selo "Veículo parado") só vale depois que o SERVIDOR devolve: recarrega o detalhe.
      await loadDetail();
      onTransitioned();
    } catch (error) {
      const interpreted = interpretWorkshopTransitionError(error);
      // Conflito/etapa velha: os dados salvos ficam preservados (nada é limpo aqui) e o estado é
      // RECARREGADO antes de permitir a repetição do gesto.
      if (interpreted.reload) await loadDetail();
      setFeedback({ message: interpreted.message, conflict: interpreted.conflict });
    } finally {
      setBusy(null);
    }
  }

  const shown = detail;
  // Leitura que falhou = o que está na tela pode estar velho: nenhum gesto até reler.
  const stale = loadError != null;
  const workshopStatus: WorkshopStatus = shown?.workshopStatus ?? "scheduled";
  const stopped = shown ? isVehicleStoppedByServer(shown) : false;
  const scheduleSaved = shown ? hasSavedWorkshopSchedule(shown) : false;
  const transitions = shown ? getWorkshopTransitions(shown.workshopStatus) : [];
  const currentStepIndex = STEP_ORDER.indexOf(workshopStatus);
  const canceled = workshopStatus === "canceled";

  return (
    <Modal title="Agendamento da oficina" size="lg" open onClose={onClose}>
      {loading ? <p style={hintStyle}>Carregando o agendamento…</p> : null}

      {!loading && loadError ? (
        <Alert title={shown ? "Não foi possível atualizar" : "Não foi possível carregar"} tone="danger">
          {loadError}
          <Button type="button" size="sm" variant="secondary" onClick={() => { setLoading(true); void loadDetail(); }}>
            Tentar novamente
          </Button>
        </Alert>
      ) : null}

      {!loading && shown ? (
        <>
          <div style={flowStyle} aria-label="Etapa do agendamento da oficina">
            <Chip tone={getWorkshopStatusTone(workshopStatus)}>{getWorkshopStatusLabel(workshopStatus)}</Chip>
            {stopped ? <Chip tone="danger">Veículo parado</Chip> : null}
            {shown.vehicleRestoredAt != null && (workshopStatus === "done" || workshopStatus === "canceled") ? (
              <span style={hintStyle}>Viatura liberada em {formatMaintenanceDateTime(shown.vehicleRestoredAt)}</span>
            ) : null}
          </div>

          {/* Fluxo de transições do serviço (scheduled → confirmed → in_service → done; cancelamento encerra). */}
          <ol style={flowStyle} aria-label="Fluxo do agendamento da oficina">
            {STEP_ORDER.map((step, index) => {
              const isCurrent = !canceled && index === currentStepIndex;
              const isDone = !canceled && currentStepIndex >= 0 && index < currentStepIndex;
              return (
                <li
                  key={step}
                  aria-current={isCurrent ? "step" : undefined}
                  style={isDone ? stepDoneStyle : undefined}
                >
                  <Chip tone={isCurrent ? getWorkshopStatusTone(step) : "default"}>
                    {getWorkshopStatusLabel(step)}
                    {isDone ? " ✓" : ""}
                  </Chip>
                </li>
              );
            })}
            {canceled ? <li aria-current="step"><Chip tone="audit">Cancelado</Chip></li> : null}
          </ol>

          <div style={factsStyle}>
            <div>
              <div style={factLabelStyle}>Oficina</div>
              <div>{shown.supplier ?? "—"}</div>
            </div>
            <div>
              <div style={factLabelStyle}>Horário</div>
              <div>{formatMaintenanceDateTime(shown.scheduledFor)}</div>
            </div>
            <div>
              <div style={factLabelStyle}>Ida à oficina</div>
              <div>{formatMaintenanceDateTime(shown.vehicleStoppedAt)}</div>
            </div>
            <div>
              <div style={factLabelStyle}>Volta da oficina</div>
              <div>{formatMaintenanceDateTime(shown.vehicleRestoredAt)}</div>
            </div>
          </div>

          {!scheduleSaved ? (
            <p style={hintStyle}>
              Salve a oficina e o horário do agendamento para poder confirmar. A confirmação exige uma oficina
              do cadastro e data/hora marcadas.
            </p>
          ) : null}

          {feedback ? (
            <Alert title={feedback.conflict ? "Conflito: nada foi gravado" : "Ação não concluída"} tone={feedback.conflict ? "warning" : "danger"}>
              {feedback.message}
            </Alert>
          ) : null}

          {canUseWorkshopTransitions(access) && shown.createdBy != null && shown.createdBy === currentUserId && workshopStatus === "scheduled" ? (
            <p style={hintStyle}>A confirmação do agendamento é feita por outra pessoa — quem criou a ordem não confirma.</p>
          ) : null}

          <footer style={footerStyle}>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy != null}>
              Fechar
            </Button>
            {canUpdate ? (
              <Button type="button" variant="secondary" id="maintenance-workshop-save" onClick={onEditSchedule} disabled={busy != null || stale}>
                Salvar oficina e data
              </Button>
            ) : null}
            {transitions.map((transition) => {
              const isConfirm = transition.to === "confirmed";
              // SEM PERMISSÃO / AUTORIA IMPEDITIVA → OCULTO (não desabilitado): o mesmo predicado da rota.
              if (isConfirm && !canConfirmWorkshopAppointment(shown, access)) return null;
              if (!isConfirm && !canUseWorkshopTransitions(access)) return null;
              const missingDetails = isConfirm && !scheduleSaved;
              return (
                <Button
                  key={transition.to}
                  type="button"
                  id={`maintenance-workshop-${transition.to}`}
                  variant={transition.to === "canceled" ? "danger" : "primary"}
                  // Cancelar é ação de risco: fica à esquerda, longe da ação principal.
                  style={transition.to === "canceled" ? { marginRight: "auto", order: -1 } : { order: 1 }}
                  disabled={busy != null || missingDetails || stale}
                  title={missingDetails ? "Salve a oficina e o horário antes de confirmar" : undefined}
                  onClick={() => void applyTransition(transition.to)}
                >
                  {busy === transition.to ? "Enviando…" : transition.label}
                </Button>
              );
            })}
          </footer>
        </>
      ) : null}
    </Modal>
  );
}

export default WorkshopScheduleModal;
