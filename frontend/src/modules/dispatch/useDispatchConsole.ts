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
  loadDispatchConsole,
  readAuthorityRemovalCalls,
  readAuthorityRemovalPreference,
  receiveAuthorityRemoval,
  writeAuthorityRemovalPreference,
  type AuthorityRemovalCall,
  type ConsoleSourceResult,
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

export type RemovalCallsMessage = { readonly tone: "info" | "error"; readonly text: string };

/** Dependências de UMA sessão da fila: um contexto (organização ativa + permissão), um sinal. */
export type RemovalCallsSessionDeps = {
  /** Abortado na troca de organização/pátio, na perda da permissão e no unmount: depois dele nada da sessão é aplicado. */
  readonly signal: AbortSignal;
  readonly list: (signal: AbortSignal) => Promise<ConsoleSourceResult<readonly AuthorityRemovalCall[]>>;
  readonly receive: (callId: string) => Promise<void>;
  readonly apply: (update: (prev: ConsoleBlockState<readonly AuthorityRemovalCall[]>) => ConsoleBlockState<readonly AuthorityRemovalCall[]>) => void;
  readonly setMessage: (message: RemovalCallsMessage | null) => void;
  readonly setReceiving: (callId: string | null) => void;
  readonly alarmEnabled: () => boolean;
  readonly playAlarm: () => void;
};

export type RemovalCallsSession = {
  readonly signal: AbortSignal;
  readonly refresh: (background: boolean) => Promise<void>;
  readonly receive: (callId: string) => Promise<void>;
};

const REMOVAL_CALLS_READ_ERROR = "Não foi possível consultar os chamados novos.";

/**
 * fix981 (conf981-cx7-2320, graves 2 e 3) — a fila de chamados, sem React. Toda resposta (leitura, Receber, 409) só é
 * aplicada se a sessão continua viva (sinal não abortado) e se é a leitura MAIS NOVA da sessão; o 403 entra como
 * "acesso não permitido" e o redutor tira o dado da tela. O chamado só sai da lista pela releitura depois do 2xx.
 */
export function createRemovalCallsSession(deps: RemovalCallsSessionDeps): RemovalCallsSession {
  const { signal } = deps;
  let knownIds: Set<string> | null = null;
  let latestRead = 0;
  const alive = () => !signal.aborted;

  async function refresh(background: boolean): Promise<void> {
    if (!alive()) return;
    const seq = ++latestRead;
    let result: ConsoleSourceResult<readonly AuthorityRemovalCall[]>;
    try {
      result = await deps.list(signal);
    } catch (error) {
      if (!alive() || (error instanceof DOMException && error.name === "AbortError")) return;
      result = { kind: "error", message: REMOVAL_CALLS_READ_ERROR };
    }
    if (!alive() || seq !== latestRead) return;
    if (result.kind === "ok") {
      const previous = knownIds;
      const newIds = previous === null ? [] : findNewOpenCallIds(previous, result.data);
      knownIds = new Set([...(previous ?? []), ...result.data.map((call) => call.id)]);
      if (shouldPlayRemovalAlarm(deps.alarmEnabled(), newIds)) deps.playAlarm();
    }
    const settled = result;
    deps.apply((current) => nextBlockState(current, settled, background, isRemovalCallsEmpty));
  }

  async function receive(callId: string): Promise<void> {
    if (!alive()) return;
    deps.setReceiving(callId);
    deps.setMessage(null);
    try {
      await deps.receive(callId);
      if (!alive()) return;
      deps.setMessage({ tone: "info", text: "Chamado recebido. Atualizando a fila…" });
      await refresh(true);
    } catch (error) {
      if (!alive()) return;
      if (error instanceof ApiError && error.status === 409 && error.code === "call_already_received") {
        deps.setMessage({ tone: "info", text: "Chamado já recebido por outro operador" });
        await refresh(true);
      } else {
        deps.setMessage({ tone: "error", text: "Não foi possível receber o chamado. Ele continua na fila." });
      }
    } finally {
      if (alive()) deps.setReceiving(null);
    }
  }

  return { signal, refresh, receive };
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
  const alarmEnabledRef = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  const [alarmEnabled, setAlarmEnabled] = useState(false);
  const [alarmPreferenceLoading, setAlarmPreferenceLoading] = useState(false);
  const [receivingCallId, setReceivingCallId] = useState<string | null>(null);
  const [removalMessage, setRemovalMessage] = useState<RemovalCallsMessage | null>(null);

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
  const sessionRef = useRef<RemovalCallsSession | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  // Uma sessão por contexto (organização ativa, sessão de login e permissão de leitura): trocar qualquer um aborta a
  // sessão anterior, e nada do que ela pediu (fila, Receber, 409) entra na tela do contexto novo.
  useEffect(() => {
    setRemovalMessage(null);
    setReceivingCallId(null);
    setState((current) => ({ ...current, removalCalls: canReadRemovalCalls ? initialBlockState() : { status: "forbidden", data: null, error: null, stale: false, lastUpdatedAt: null } }));
    if (!activeContext || !canReadRemovalCalls) {
      sessionRef.current = null;
      return;
    }
    const controller = new AbortController();
    const session = createRemovalCallsSession({
      signal: controller.signal,
      list: (signal) => readAuthorityRemovalCalls(context, signal),
      receive: async (callId) => {
        await receiveAuthorityRemoval(context, callId);
      },
      apply: (update) => setState((current) => ({ ...current, removalCalls: update(current.removalCalls) })),
      setMessage: setRemovalMessage,
      setReceiving: setReceivingCallId,
      alarmEnabled: () => alarmEnabledRef.current,
      playAlarm: () => playRemovalAlarm(audioRef),
    });
    sessionRef.current = session;
    let first = true;
    scheduleRemovalCallsPolling(controller.signal, 10_000, async () => {
      await session.refresh(!first);
      first = false;
    });
    return () => controller.abort();
  }, [activeContext, canReadRemovalCalls, context]);

  useEffect(() => {
    if (!activeContext || !canReadRemovalCalls) {
      alarmEnabledRef.current = false;
      setAlarmEnabled(false);
      setAlarmPreferenceLoading(false);
      return;
    }
    const controller = new AbortController();
    alarmEnabledRef.current = false;
    setAlarmEnabled(false);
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
    const session = sessionRef.current;
    if (!session || session.signal.aborted) return;
    const next = !alarmEnabledRef.current;
    setAlarmPreferenceLoading(true);
    try {
      if (next && typeof window !== "undefined" && window.AudioContext) {
        const audio = audioRef.current ?? new window.AudioContext();
        audioRef.current = audio;
        await audio.resume();
      }
      await writeAuthorityRemovalPreference(context, next);
      if (session.signal.aborted) return;
      alarmEnabledRef.current = next;
      setAlarmEnabled(next);
      setRemovalMessage({ tone: "info", text: next ? "Alarme de chamados ativado." : "Alarme de chamados desativado." });
    } catch {
      if (!session.signal.aborted) setRemovalMessage({ tone: "error", text: "Não foi possível salvar a preferência do alarme." });
    } finally {
      if (!session.signal.aborted) setAlarmPreferenceLoading(false);
    }
  }, [context]);

  const receiveCall = useCallback(async (callId: string) => {
    const session = sessionRef.current;
    if (!session) return;
    await session.receive(callId);
  }, []);

  const retryRemovalCalls = useCallback(async () => {
    const session = sessionRef.current;
    if (!session) return;
    setState((current) => ({ ...current, removalCalls: retrying(current.removalCalls) }));
    await session.refresh(false);
  }, []);

  return {
    ...state,
    refresh,
    refreshRemovalCalls: retryRemovalCalls,
    tenantName: activeContext?.tenantName ?? null,
    alarmEnabled,
    alarmPreferenceLoading,
    toggleAlarm,
    receivingCallId,
    removalMessage,
    receiveCall,
  };
}
