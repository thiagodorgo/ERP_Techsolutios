import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { getLegacyGate, getLegacyReview, LegacyBillingError, listLegacyQueue } from "./legacy-billing.service";
import {
  EMPTY_LEGACY_QUEUE,
  type LegacyBillingApiContext,
  type LegacyGate,
  type LegacyOtherChargesAnswer,
  type LegacyQueueData,
  type LegacyQueueQuery,
  type LegacyReview,
} from "./legacy-billing.types";

// B-LEG-M03-CONFERENCIA-PERIODO (F3) — hooks da conferência. Só a leitura mais nova escreve na tela; a lista que está
// na tela só vale para o recorte que a pediu (resposta atrasada ou falha nunca a troca por outra coisa).

export function useLegacyBillingContext(): LegacyBillingApiContext {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );
}

type QueueState = {
  readonly tenantId: string | undefined;
  readonly key: string | null;
  readonly data: LegacyQueueData;
  readonly failedKey: string | null;
  readonly forbidden: boolean;
  readonly updatedAt: string | null;
};
const INITIAL: QueueState = { tenantId: undefined, key: null, data: EMPTY_LEGACY_QUEUE, failedKey: null, forbidden: false, updatedAt: null };

export function useLegacyQueue(query: LegacyQueueQuery, enabled: boolean) {
  const context = useLegacyBillingContext();
  const [state, setState] = useState<QueueState>(INITIAL);
  const gate = useRef(createLatestRequestGate()).current;
  const inFlight = useRef<AbortController | null>(null);
  const tenantId = context.tenantId;
  const key = `${tenantId ?? ""}|${JSON.stringify(query)}`;

  const refresh = useCallback(async () => {
    if (!enabled || !tenantId) return;
    const ticket = gate.begin();
    // Um pedido por vez: o que a pessoa já trocou por outro é cancelado, não só ignorado.
    inFlight.current?.abort(); // LEGACY_QUEUE_ABORT
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const data = await listLegacyQueue(context, query, controller.signal);
      if (gate.isLatest(ticket)) setState({ tenantId, key, data, failedKey: null, forbidden: false, updatedAt: new Date().toISOString() });
    } catch (error) {
      if (!gate.isLatest(ticket)) return;
      const forbidden = error instanceof LegacyBillingError && error.status === 403;
      setState((previous) => ({ ...previous, failedKey: key, forbidden }));
    }
  }, [context, enabled, gate, key, query, tenantId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(
    () => () => {
      gate.invalidate();
      inFlight.current?.abort();
    },
    [gate],
  );

  // Cartões e barras seguem na tela enquanto o recorte novo carrega; as linhas, só se forem deste recorte.
  const sameTenant = state.key !== null && state.tenantId === tenantId;
  const current = state.key === key;
  const failed = state.failedKey === key;
  return {
    context,
    data: sameTenant ? state.data : EMPTY_LEGACY_QUEUE,
    hasData: sameTenant,
    rows: (current ? "ready" : failed ? "error" : "loading") as "ready" | "error" | "loading",
    stale: current && failed,
    forbidden: failed && state.forbidden,
    lastUpdatedAt: state.updatedAt,
    refresh,
  };
}

export type ReviewState = { readonly status: "loading" } | { readonly status: "ready"; readonly review: LegacyReview } | { readonly status: "error"; readonly message: string };

/** Revisão de um veículo para um dia e uma resposta sobre as outras cobranças. `processId` nulo não lê nada. */
export function useLegacyReview(
  context: LegacyBillingApiContext,
  processId: string | null,
  through: string | null,
  version = 0,
  otherCharges: LegacyOtherChargesAnswer | null = null,
) {
  const [entry, setEntry] = useState<{ readonly key: string; readonly state: ReviewState } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const gate = useRef(createLatestRequestGate()).current;
  const key = `${context.tenantId ?? ""}|${processId ?? ""}|${through ?? ""}|${otherCharges ?? ""}|${version}|${attempt}`;

  useEffect(() => {
    const ticket = gate.begin();
    if (!processId) return;
    getLegacyReview(context, processId, through, otherCharges).then(
      (review) => {
        if (gate.isLatest(ticket)) setEntry({ key, state: { status: "ready", review } });
      },
      (error: unknown) => {
        if (gate.isLatest(ticket)) setEntry({ key, state: { status: "error", message: error instanceof LegacyBillingError ? error.message : "Não foi possível carregar a conferência." } });
      },
    );
    return () => gate.invalidate();
  }, [context, gate, key, otherCharges, processId, through]);

  const state: ReviewState = entry?.key === key ? entry.state : { status: "loading" };
  return { state, retry: useCallback(() => setAttempt((value) => value + 1), []) };
}

/** Situação da conferência no dossiê. Sem acesso ou veículo fora do alcance: não mostra nada (a liberação já trata). */
export function useLegacyGate(processId: string) {
  const context = useLegacyBillingContext();
  const [entry, setEntry] = useState<{ readonly processId: string; readonly gate: LegacyGate | null; readonly failed: boolean } | null>(null);
  const requests = useRef(createLatestRequestGate()).current;
  const refresh = useCallback(async () => {
    if (!context.tenantId) return;
    const ticket = requests.begin();
    try {
      const gate = await getLegacyGate(context, processId);
      if (requests.isLatest(ticket)) setEntry({ processId, gate, failed: false });
    } catch (error) {
      const failed = !(error instanceof LegacyBillingError && (error.status === 403 || error.status === 404 || error.status === 401));
      if (requests.isLatest(ticket)) setEntry({ processId, gate: null, failed });
    }
  }, [context, processId, requests]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const mine = entry?.processId === processId ? entry : null;
  return { context, gate: mine?.gate ?? null, failed: mine?.failed ?? false, refresh };
}
