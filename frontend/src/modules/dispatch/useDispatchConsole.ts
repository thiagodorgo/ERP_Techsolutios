import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DashboardSummaryModel } from "../dashboard/dashboard.adapter";
import { useAutoRefresh } from "../../hooks/useAutoRefresh";
import { useAuth } from "../../providers/AuthProvider";
import { usePermissions } from "../../providers/PermissionProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import type { FieldLocationItem } from "../operations/map/operations-map.types";
import {
  findNewOpenCallIds,
  initialBlockState,
  isLocationsEmpty,
  isQueueEmpty,
  isRemovalCallsEmpty,
  isSummaryEmpty,
  nextBlockState,
  shouldPlayRemovalAlarm,
  type ConsoleBlockState,
} from "./dispatch-console.logic";
import {
  listAuthorityRemovalCalls,
  loadDispatchConsole,
  readAuthorityRemovalPreference,
  receiveAuthorityRemoval,
  writeAuthorityRemovalPreference,
  type AuthorityRemovalCall,
  type ConsoleWorkOrders,
} from "./dispatch-console.service";
import { ApiError } from "../../services/api/client";

// B-SAN3-06a (D-TELAS-SAN3-06a) — dados do Console Dispatcher. Espelha `useWorkOrders` (a tela-modelo): monta o
// `context` da sessão/organização, faz a 1ª carga no mount e a cada troca de contexto, recarrega sozinho em segundo
// plano (`useAutoRefresh`, 30 s) e decide o estado de cada bloco pelo redutor puro `nextBlockState`. Nada aqui fabrica
// dado; o gate por permissão de cada fonte vive em `loadDispatchConsole` (C7).

export type DispatchConsoleState = {
  readonly summary: ConsoleBlockState<DashboardSummaryModel>;
  readonly workOrders: ConsoleBlockState<ConsoleWorkOrders>;
  readonly locations: ConsoleBlockState<readonly FieldLocationItem[]>;
  readonly removalCalls: ConsoleBlockState<readonly AuthorityRemovalCall[]>;
};

const INITIAL: DispatchConsoleState = {
  summary: initialBlockState(),
  workOrders: initialBlockState(),
  locations: initialBlockState(),
  removalCalls: initialBlockState(),
};

export function scheduleRemovalCallsPolling(signal: AbortSignal, intervalMs: number, run: () => Promise<void>): () => void {
  let inFlight = false;
  const tick = async () => {
    if (signal.aborted || inFlight) return;
    inFlight = true;
    try {
      await run();
    } finally {
      inFlight = false;
    }
  };
  void tick();
  const interval = globalThis.setInterval(() => void tick(), intervalMs);
  const stop = () => globalThis.clearInterval(interval);
  signal.addEventListener("abort", stop, { once: true });
  return stop;
}

function playRemovalAlarm(audioRef: { current: AudioContext | null }) {
  if (typeof window === "undefined") return;
  const Context = window.AudioContext;
  if (!Context) return;
  const audio = audioRef.current ?? new Context();
  audioRef.current = audio;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.0001, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.12, audio.currentTime + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.22);
  oscillator.frequency.value = 880;
  oscillator.connect(gain);
  gain.connect(audio.destination);
  oscillator.start();
  oscillator.stop(audio.currentTime + 0.24);
}

/** Nova tentativa explícita: o bloco em falha volta a "carregando" (o que tem dado fica na tela). */
function retrying<T>(block: ConsoleBlockState<T>): ConsoleBlockState<T> {
  return block.status === "error" || block.status === "forbidden" ? { ...block, status: "loading", error: null } : block;
}

export function useDispatchConsole() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const [state, setState] = useState<DispatchConsoleState>(INITIAL);
  const requestSeq = useRef(0);
  const knownCallIds = useRef<Set<string> | null>(null);
  const alarmEnabledRef = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  const [alarmEnabled, setAlarmEnabled] = useState(false);
  const [alarmPreferenceLoading, setAlarmPreferenceLoading] = useState(false);
  const [receivingCallId, setReceivingCallId] = useState<string | null>(null);
  const [removalMessage, setRemovalMessage] = useState<{ readonly tone: "info" | "error"; readonly text: string } | null>(null);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const refresh = useCallback(
    async (background = false) => {
      if (!activeContext) return;
      const seq = ++requestSeq.current;
      if (!background) {
        setState((prev) => ({ ...prev, summary: retrying(prev.summary), workOrders: retrying(prev.workOrders), locations: retrying(prev.locations) }));
      }
      const snapshot = await loadDispatchConsole(context, can);
      if (seq !== requestSeq.current) return;
      setState((prev) => ({
        ...prev,
        summary: nextBlockState(prev.summary, snapshot.summary, background, isSummaryEmpty),
        workOrders: nextBlockState(prev.workOrders, snapshot.workOrders, background, isQueueEmpty),
        locations: nextBlockState(prev.locations, snapshot.locations, background, isLocationsEmpty),
      }));
    },
    [activeContext, can, context],
  );

  const canReadRemovalCalls = can("authority_removals:read");

  const refreshRemovalCalls = useCallback(
    async (signal: AbortSignal, background = false) => {
      if (!activeContext || !canReadRemovalCalls) return;
      try {
        const calls = await listAuthorityRemovalCalls(context, signal);
        if (signal.aborted) return;
        const previous = knownCallIds.current;
        const newIds = previous === null ? [] : findNewOpenCallIds(previous, calls);
        knownCallIds.current = new Set([...(previous ?? []), ...calls.map((call) => call.id)]);
        if (shouldPlayRemovalAlarm(alarmEnabledRef.current, newIds)) playRemovalAlarm(audioRef);
        setState((current) => ({
          ...current,
          removalCalls: nextBlockState(current.removalCalls, { kind: "ok", data: calls }, background, isRemovalCallsEmpty),
        }));
      } catch (error) {
        if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
        setState((current) => ({
          ...current,
          removalCalls: nextBlockState(current.removalCalls, { kind: "error", message: "Não foi possível consultar os chamados novos." }, background, isRemovalCallsEmpty),
        }));
      }
    },
    [activeContext, canReadRemovalCalls, context],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  useEffect(() => {
    knownCallIds.current = null;
    setRemovalMessage(null);
    setState((current) => ({ ...current, removalCalls: canReadRemovalCalls ? initialBlockState() : { status: "forbidden", data: null, error: null, stale: false, lastUpdatedAt: null } }));
    if (!activeContext || !canReadRemovalCalls) return;
    const controller = new AbortController();
    let first = true;
    scheduleRemovalCallsPolling(controller.signal, 10_000, async () => {
      await refreshRemovalCalls(controller.signal, !first);
      first = false;
    });
    return () => controller.abort();
  }, [activeContext, canReadRemovalCalls, refreshRemovalCalls]);

  useEffect(() => {
    if (!activeContext || !canReadRemovalCalls) {
      alarmEnabledRef.current = false;
      setAlarmEnabled(false);
      return;
    }
    const controller = new AbortController();
    setAlarmPreferenceLoading(true);
    void readAuthorityRemovalPreference(context, controller.signal)
      .then((preference) => {
        if (controller.signal.aborted) return;
        alarmEnabledRef.current = preference.alarmSound;
        setAlarmEnabled(preference.alarmSound);
      })
      .catch(() => {
        if (!controller.signal.aborted) setRemovalMessage({ tone: "error", text: "Não foi possível ler a preferência do alarme." });
      })
      .finally(() => {
        if (!controller.signal.aborted) setAlarmPreferenceLoading(false);
      });
    return function stopPreferenceRead() {
      controller.abort();
    };
  }, [activeContext, canReadRemovalCalls, context]);

  const toggleAlarm = useCallback(async () => {
    const next = !alarmEnabledRef.current;
    if (next && typeof window !== "undefined" && window.AudioContext) {
      const audio = audioRef.current ?? new window.AudioContext();
      audioRef.current = audio;
      await audio.resume();
    }
    try {
      await writeAuthorityRemovalPreference(context, next);
      alarmEnabledRef.current = next;
      setAlarmEnabled(next);
      setRemovalMessage({ tone: "info", text: next ? "Alarme de chamados ativado." : "Alarme de chamados desativado." });
    } catch {
      setRemovalMessage({ tone: "error", text: "Não foi possível salvar a preferência do alarme." });
    }
  }, [context]);

  const receiveCall = useCallback(
    async (callId: string) => {
      setReceivingCallId(callId);
      setRemovalMessage(null);
      try {
        await receiveAuthorityRemoval(context, callId);
        setRemovalMessage({ tone: "info", text: "Chamado recebido. Atualizando a fila…" });
        await refreshRemovalCalls(new AbortController().signal, true);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.code === "call_already_received") {
          setRemovalMessage({ tone: "info", text: "Chamado já recebido por outro operador" });
          await refreshRemovalCalls(new AbortController().signal, true);
        } else {
          setRemovalMessage({ tone: "error", text: "Não foi possível receber o chamado. Ele continua na fila." });
        }
      } finally {
        setReceivingCallId(null);
      }
    },
    [context, refreshRemovalCalls],
  );

  return {
    ...state,
    refresh,
    refreshRemovalCalls: () => refreshRemovalCalls(new AbortController().signal),
    tenantName: activeContext?.tenantName ?? null,
    alarmEnabled,
    alarmPreferenceLoading,
    toggleAlarm,
    receivingCallId,
    removalMessage,
    receiveCall,
  };
}
