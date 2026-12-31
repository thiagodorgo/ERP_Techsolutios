import { STATE_PANEL_LABELS } from "../../../components/patterns/statePanelLabels";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { getCurrentImpoundPayment, getImpoundPaymentHistory, requeryImpoundPayment, type RequeryOutcome } from "./impound-payments.service";
import type { ImpoundPayment, ImpoundPaymentReadError } from "./impound-payments.types";

type PaymentState = {
  readonly payment: ImpoundPayment | null;
  readonly history: readonly ImpoundPayment[];
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly readAt: string | null;
  readonly error: ImpoundPaymentReadError | null;
};

type ConsultOutcome = RequeryOutcome | "unavailable" | "access_denied" | "unknown_response";
export type PaymentRequery = { readonly busy: boolean; readonly outcome: ConsultOutcome | null; readonly paymentId?: string };
const IDLE_REQUERY: PaymentRequery = { busy: false, outcome: null };

const INITIAL_STATE: PaymentState = { payment: null, history: [], loading: false, loaded: false, readAt: null, error: null };

export function impoundPaymentReadError(error: unknown): ImpoundPaymentReadError {
  if (error instanceof ApiError && error.status === 403) {
    return { title: STATE_PANEL_LABELS.forbidden, message: "Você não tem acesso a esta informação.", retryable: false, denied: true };
  }
  if (error instanceof ApiError && error.status === 404 && error.reason === "process_not_found") {
    return { title: "Processo não encontrado", message: "Este processo não está disponível.", retryable: false, denied: false };
  }
  return {
    title: "Não foi possível carregar a cobrança",
    message: "Não foi possível carregar a cobrança agora.",
    retryable: true,
    denied: false,
  };
}

export function useImpoundPayment(processId: string, enabled: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [state, setState] = useState<PaymentState>(INITIAL_STATE);
  const requestSeq = useRef(0);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const commit = useCallback((requestId: number, update: () => void) => {
    if (requestId !== requestSeq.current) return;
    update();
  }, []);

  const reload = useCallback(async (onRead?: (payment: ImpoundPayment | null, history: readonly ImpoundPayment[]) => void) => {
    if (!enabled || !processId || !activeContext) return;
    const requestId = ++requestSeq.current;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const [payment, history] = await Promise.all([
        getCurrentImpoundPayment(context, processId),
        getImpoundPaymentHistory(context, processId),
      ]);
      commit(requestId, () => {
        setState({ payment, history, loading: false, loaded: true, readAt: new Date().toISOString(), error: null });
        onRead?.(payment, history);
      });
    } catch (cause) {
      const refusal = impoundPaymentReadError(cause);
      commit(requestId, () => {
        setState((prev) => ({ ...prev, error: refusal, loading: false }));
      });
    }
  }, [activeContext, commit, context, enabled, processId]);

  useEffect(() => {
    requestSeq.current += 1;
    setState(INITIAL_STATE);
    if (enabled) void reload();
  }, [enabled, processId, reload]);

  // "Consultar pagamento": o resultado vale só para o processo em que foi pedido.
  const [requery, setRequery] = useState<PaymentRequery>(IDLE_REQUERY);
  const currentConsult = useRef(0);
  const paymentId = state.payment?.id;
  useEffect(() => {
    setRequery(IDLE_REQUERY);
    return () => {
      currentConsult.current += 1;
    };
  }, [context, enabled, processId]);
  const consult = useCallback(async () => {
    if (!enabled || !activeContext || !processId) return;
    const consultId = ++currentConsult.current;
    setRequery({ busy: true, outcome: null });
    let outcome: ConsultOutcome;
    try {
      outcome = (await requeryImpoundPayment(context, processId)).status;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) {
        outcome = "access_denied";
      } else if (cause instanceof ApiError && cause.status === 503 && cause.reason === "requery_unavailable") {
        outcome = "unavailable";
      } else {
        outcome = "unknown_response";
      }
    }
    if (currentConsult.current !== consultId) return;
    let refreshProcess = outcome === "confirmed";
    if (outcome !== "unavailable" && outcome !== "access_denied") {
      await reload((payment, history) => {
        if (outcome !== "unknown_response" || !paymentId) return;
        const consulted = payment?.id === paymentId ? payment : history.find((entry) => entry.id === paymentId);
        refreshProcess = consulted?.status === "settled" && consulted.appliedCents > 0;
      });
    }
    if (currentConsult.current !== consultId) return;
    setRequery({ busy: false, outcome, paymentId });
    return refreshProcess;
  }, [activeContext, context, enabled, paymentId, processId, reload]);

  return { ...state, denied: state.error?.denied ?? false, reload, requery, consult, context, tenantId: activeContext?.tenantId ?? "" };
}
