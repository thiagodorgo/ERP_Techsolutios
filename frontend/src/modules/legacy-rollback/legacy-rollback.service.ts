import { apiData, ApiError } from "../../services/api/client";
import { rollbackSteps, type RollbackStep } from "./rollback-actions";

const eventLabels = {
  NOT_REQUESTED: "Sem solicitação",
  REQUESTED: "Solicitação",
  PLATFORM_APPROVED: "Carimbo da Plataforma",
  GROUP_APPROVED: "Carimbo do Grupo",
  FINANCE_APPROVED: "Carimbo do Financeiro",
  PREOPEN_READY: "Ensaio conferido",
  PREOPEN_EXECUTED: "Volta executada",
  LEGACY_REOPEN_AUTHORIZED: "Reabertura autorizada",
  LEGACY_REOPEN_CONFIRMED: "Reabertura confirmada",
  WRITES_FROZEN: "Escritas congeladas",
  EVENTS_CAPTURED: "Captura concluída",
  REENTRY_PENDING: "Destino de registro",
  REENTRY_CONFIRMED: "Destino confirmado",
  RECONCILED: "Conciliação concluída",
  FINALIZED: "Volta concluída",
} as const;

const decisionLabels = {
  REENTER_OLD: "Registrar no sistema antigo",
  KEEP_ERP_CONFIRMED: "Preservar confirmação no ERP",
  FIX_FORWARD_ERP: "Corrigir no ERP",
} as const;

type EventKind = keyof typeof eventLabels;
type Decision = keyof typeof decisionLabels;

type RollbackDto = {
  batchId: string;
  rollbackId: string | null;
  actions: string[];
  state: { phase: "BEFORE_OPEN" | "AFTER_OPEN"; status: EventKind; captured: number; confirmed: number };
  events: { kind: EventKind; when: string | null; decision: Decision | null; factRef: string | null; destinationConfirmed: boolean }[];
  pending: { code: string; message: string } | null;
  operationsUnavailableForOperator: boolean;
};

export type RollbackRow = {
  key: string;
  title: string;
  category: "stamps" | "destinations" | "progress";
  kind: EventKind;
  date: string | null;
  detail: string;
  decision: Decision | null;
  factRef: string | null;
  status: "recorded" | "confirmed" | "pending";
};

export type RollbackView = {
  batchId: string;
  rollbackId: string | null;
  phaseCode: "BEFORE_OPEN" | "AFTER_OPEN";
  actions: RollbackStep[];
  phase: string;
  status: string;
  captured: number;
  confirmed: number;
  rows: RollbackRow[];
  pending: string | null;
  operationsUnavailableForOperator: boolean;
};

const stamps = new Set<EventKind>(["PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED"]);

export async function readCurrentRollback(tenantId: string, signal: AbortSignal): Promise<RollbackView | null> {
  try {
    const dto = await apiData<RollbackDto | null>("/legacy-import/rollback/current", {
      tenantId, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), suppressScreenRefusal: true,
    });
    if (dto === null) return null;
    const { batchId, rollbackId, actions, state, events, pending, operationsUnavailableForOperator } = dto;
    if (!Object.hasOwn(eventLabels, state.status) ||
        (state.phase !== "AFTER_OPEN" && state.phase !== "BEFORE_OPEN") ||
        !Number.isSafeInteger(state.captured) || !Number.isSafeInteger(state.confirmed) ||
        state.confirmed < 0 || state.confirmed > state.captured ||
        typeof batchId !== "string" || (rollbackId !== null && typeof rollbackId !== "string") || !Array.isArray(actions) ||
        !Array.isArray(events) || typeof operationsUnavailableForOperator !== "boolean" ||
        (pending !== null && typeof pending?.message !== "string")) {
      throw new Error("Resposta de acompanhamento inválida.");
    }
    const rows: RollbackRow[] = events.map((event, index) => {
      const { kind, when, decision, factRef, destinationConfirmed } = event;
      if (!Object.hasOwn(eventLabels, kind) ||
          (decision !== null && !Object.hasOwn(decisionLabels, decision)) ||
          (when !== null && (typeof when !== "string" || !Number.isFinite(Date.parse(when)))) ||
          (decision === null ? factRef !== null : typeof factRef !== "string") ||
          typeof destinationConfirmed !== "boolean") throw new Error("Registro de acompanhamento inválido.");
      return {
        key: String(index),
        kind,
        title: eventLabels[kind],
        category: decision ? "destinations" : stamps.has(kind) ? "stamps" : "progress",
        date: when,
        decision,
        factRef,
        detail: decision ? decisionLabels[decision] : eventLabels[kind],
        status: decision ? destinationConfirmed ? "confirmed" : "pending" : "recorded",
      };
    });
    return {
      batchId,
      rollbackId,
      phaseCode: state.phase,
      // Ato que esta versão da tela não conhece não é oferecido.
      actions: actions.filter((action): action is RollbackStep => Object.hasOwn(rollbackSteps, action)),
      phase: state.phase === "AFTER_OPEN" ? "Depois da abertura" : "Antes da abertura",
      status: state.status === "REENTRY_PENDING" ? "Destinos em conferência" : eventLabels[state.status],
      captured: state.captured,
      confirmed: state.confirmed,
      rows,
      pending: pending?.message ?? null,
      operationsUnavailableForOperator,
    };
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      throw new Error("Seu perfil não tem acesso ao acompanhamento da volta.", { cause: error });
    }
    throw error;
  }
}
