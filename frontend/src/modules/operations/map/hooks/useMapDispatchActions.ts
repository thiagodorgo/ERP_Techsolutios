import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../../../../services/api/client";
import { describeDispatchRefusal, dispatchAssignmentLocked, nextDispatchStatuses } from "../../dispatches/dispatches-view.logic";
import { changeDispatchVehicle, createDispatch, getDispatchFromApi, listDispatchesFromApi, reassignDispatch, updateDispatchStatus } from "../../dispatches/dispatches.service";
import type { DispatchCreatePayload, DispatchDetail, DispatchListItem, DispatchReassignPayload, DispatchStatusPayload, DispatchesApiContext } from "../../dispatches/dispatches.types";
import { createDispatchIntentKeySource } from "../../dispatches/useDispatchIntentKey";

export type MapDispatchResult =
  | { readonly kind: "ok"; readonly dispatch: DispatchDetail; readonly recovered?: boolean }
  | { readonly kind: "stale"; readonly fresh: DispatchListItem }
  | { readonly kind: "vehicle-choice" }
  | { readonly kind: "refused"; readonly message?: string; readonly field?: "reason" | "towVehicleId" | "observation"; readonly fresh?: DispatchListItem }
  | { readonly kind: "unconfirmed"; readonly message: string }
  | { readonly kind: "busy" };

export type MapDispatchActionOptions = {
  readonly context: DispatchesApiContext;
  readonly viewerUserId?: string;
  /** Relê os dados do mapa. Falha aqui nunca transforma uma gravação confirmada em erro. */
  readonly onChanged: () => void | Promise<void>;
};

export function changedSince(seen: DispatchListItem, fresh: DispatchListItem): boolean {
  return seen.id !== fresh.id || seen.workOrderId !== fresh.workOrderId || seen.status !== fresh.status
    || seen.operatorUserId !== fresh.operatorUserId || (seen.towVehicleId ?? null) !== (fresh.towVehicleId ?? null)
    || seen.updatedAt !== fresh.updatedAt;
}

export function canRedispatch(status: DispatchListItem["status"]): boolean {
  return status === "cancelled" || status === "failed";
}

/** Predicados de apresentação e execução compartilham as chaves das rotas. */
export function mapDispatchPermissions(context: DispatchesApiContext, seen?: DispatchListItem | null, viewerUserId?: string) {
  const can = (key: string) => context.permissions?.includes(key) === true;
  const terminal = seen && ["completed", "cancelled", "failed"].includes(seen.status);
  return {
    create: can("field_dispatch:create"),
    activate: can("field_dispatch:update") && can("field_dispatch:create"),
    update: can("field_dispatch:update"),
    cancel: can("field_dispatch:cancel"),
    reassign: can("field_dispatch:reassign"),
    vehicle: can("field_dispatch:create"),
    follow: can("field_dispatch:read") && can("field_location:read"),
    redispatch: Boolean(seen && canRedispatch(seen.status)) && can("field_dispatch:create"),
    canCancel: Boolean(seen && !terminal) && can("field_dispatch:cancel"),
    canChangeVehicle: Boolean(seen && !terminal && !dispatchAssignmentLocked(seen)) && can("field_dispatch:create"),
    // Oculto no rascunho; a tela pode apresentar a trava "Atendimento iniciado" nos demais.
    canReassign: Boolean(seen && !terminal && seen.status !== "draft" && !dispatchAssignmentLocked(seen)) && can("field_dispatch:reassign"),
    nextStatuses: seen && can("field_dispatch:update") && (seen.status !== "draft" || can("field_dispatch:create"))
      ? nextDispatchStatuses(seen.status, { viewerIsAssigned: Boolean(viewerUserId && seen.operatorUserId === viewerUserId) }) : [],
  };
}

/** Núcleo usado pelo hook. Cada instância pertence a uma sessão/contexto e admite só um envio. */
export function createMapDispatchActions(options: MapDispatchActionOptions, notify: (pending: boolean, result: MapDispatchResult | null) => void = () => {}) {
  const { context, viewerUserId } = options;
  const permission = mapDispatchPermissions(context);
  const intents = new Map<string, ReturnType<typeof createDispatchIntentKeySource>>();
  const attempted = new Set<string>();
  const vehicleChoicesRequired = new Set<string>();
  let sending = false;
  let disposed = false;
  const refusal = (message: string, field?: "reason" | "towVehicleId" | "observation"): MapDispatchResult => ({ kind: "refused", message, ...(field ? { field } : {}) });
  const gone = () => refusal("O contexto mudou. Abra a confirmação novamente.");

  async function refresh() {
    if (disposed) return;
    try { await options.onChanged(); } catch { /* A gravação e o erro de atualização são resultados distintos. */ }
  }

  async function exclusive(action: () => Promise<MapDispatchResult>): Promise<MapDispatchResult> {
    if (disposed) return gone();
    if (sending) return { kind: "busy" };
    sending = true;
    notify(true, null);
    let result: MapDispatchResult;
    try { result = await action(); }
    catch (error) { result = { kind: "unconfirmed", message: describeDispatchRefusal(error) }; }
    finally { sending = false; }
    if (disposed) return gone();
    notify(false, result);
    return result;
  }

  async function preflight(seen: DispatchListItem): Promise<DispatchDetail | MapDispatchResult> {
    const read = await getDispatchFromApi(context, seen.id, { enrich: false });
    if (disposed) return gone();
    const fresh = read.dispatch;
    if (!fresh) return refusal(read.notFound ? "O despacho não foi encontrado." : read.fallbackReason ?? "Não foi possível conferir o despacho. Tente novamente.");
    if (changedSince(seen, fresh)) return { kind: "stale", fresh };
    return fresh;
  }

  async function mutate(seen: DispatchListItem, allowed: boolean, write: () => Promise<DispatchDetail>, effect: (fresh: DispatchDetail) => boolean): Promise<MapDispatchResult> {
    if (!allowed) return refusal("O seu perfil ou a situação do despacho não permite esta alteração.");
    const checked = await preflight(seen);
    if ("kind" in checked) return checked;
    try {
      const dispatch = await write();
      if (disposed) return gone();
      await refresh();
      return { kind: "ok", dispatch };
    } catch (error) {
      // PATCH nunca é repetido automaticamente. A releitura confirma eventual efeito do envio perdido.
      const read = await getDispatchFromApi(context, seen.id, { enrich: false });
      if (disposed) return gone();
      await refresh();
      const ambiguous = !(error instanceof ApiError) || error.status >= 500;
      if (ambiguous && read.dispatch && effect(read.dispatch)) return { kind: "ok", dispatch: read.dispatch, recovered: true };
      if (error instanceof ApiError) {
        if (error.reason === "vehicle_choice_required") vehicleChoicesRequired.add(seen.id);
        if (error.reason === "vehicle_choice_required") return { kind: "vehicle-choice" };
        if (error.status < 500) return { kind: "refused", message: describeDispatchRefusal(error), ...(read.dispatch ? { fresh: read.dispatch } : {}) };
      }
      return { kind: "unconfirmed", message: describeDispatchRefusal(error) };
    }
  }

  const changeStatus = (seen: DispatchListItem, payload: DispatchStatusPayload) => exclusive(async () => {
    if (payload.status === "cancelled" && !payload.reason?.trim()) return refusal("Informe o motivo", "reason");
    const permissions = mapDispatchPermissions(context, seen, viewerUserId);
    const allowed = payload.status === "cancelled" ? permissions.canCancel : permissions.nextStatuses.includes(payload.status);
    return mutate(seen, allowed, () => updateDispatchStatus(context, seen.id, { ...payload, ...(payload.reason ? { reason: payload.reason.trim() } : {}) }),
      fresh => fresh.status === payload.status && (payload.status !== "cancelled" || fresh.reason === payload.reason?.trim()));
  });

  const changeVehicle = (seen: DispatchListItem, towVehicleId: string | null) => exclusive(async () => {
    if (dispatchAssignmentLocked(seen)) return refusal("Atendimento iniciado. Não é possível trocar a viatura.");
    if ((seen.towVehicleId ?? null) === towVehicleId) return refusal("A viatura escolhida já é a atual.", "towVehicleId");
    if (towVehicleId === "") return refusal("Escolha uma viatura ou Sem viatura.", "towVehicleId");
    return mutate(seen, mapDispatchPermissions(context, seen).canChangeVehicle,
      () => changeDispatchVehicle(context, seen.id, { towVehicleId }), fresh => (fresh.towVehicleId ?? null) === towVehicleId);
  });

  const reassign = (seen: DispatchListItem, payload: DispatchReassignPayload) => exclusive(async () => {
    if (seen.operatorUserId === payload.operatorUserId) return refusal("Escolha outro técnico.");
    if (vehicleChoicesRequired.has(seen.id) && payload.towVehicleId === undefined) return refusal("Escolha uma viatura ou Sem viatura.", "towVehicleId");
    const result = await mutate(seen, mapDispatchPermissions(context, seen).canReassign,
      () => reassignDispatch(context, seen.id, payload), fresh => fresh.operatorUserId === payload.operatorUserId
        && fresh.status === "reassigned" && (payload.towVehicleId === undefined || (fresh.towVehicleId ?? null) === payload.towVehicleId));
    if (result.kind === "ok") vehicleChoicesRequired.delete(seen.id);
    return result;
  });

  async function confirmCreation(request: DispatchCreatePayload, seen?: DispatchListItem | null): Promise<MapDispatchResult> {
    if (!permission.create) return refusal("O seu perfil não permite despachar.");
    if ((request.observation?.length ?? 0) > 200) return refusal("A observação deve ter até 200 caracteres.", "observation");
    if (seen?.status === "completed") return refusal("Despacho concluído não pode ser despachado de novo.");
    if (seen && seen.workOrderId !== request.workOrderId) return refusal("Confira o chamado da confirmação.");
    // Erro de lista nunca significa chamado sem despacho.
    const list = await listDispatchesFromApi(context, { workOrderId: request.workOrderId }, { enrich: false });
    if (disposed) return gone();
    if (list.source === "fallback") return refusal(list.fallbackReason ?? "Não foi possível conferir os despachos.");
    const existing = list.items.find(item => !["completed", "cancelled", "failed"].includes(item.status));
    let intent = intents.get(request.workOrderId);
    if (!intent) { intent = createDispatchIntentKeySource(); intents.set(request.workOrderId, intent); }
    const payload = { ...request, idempotencyKey: intent.keyFor(request), };
    const activateDraft = async (draft: DispatchListItem) => {
      if (request.status === "draft") return refusal("Rascunho já salvo.");
      if (!seen || seen.id !== draft.id) return { kind: "stale", fresh: draft } as const;
      if (request.towVehicleId !== undefined && request.towVehicleId !== (draft.towVehicleId ?? null)) return refusal("O rascunho mantém a viatura gravada. Use Trocar viatura.", "towVehicleId");
      return mutate(seen, permission.activate, () => updateDispatchStatus(context, draft.id, { status: "assigned", observation: request.observation }), fresh => fresh.status === "assigned" && fresh.operatorUserId === draft.operatorUserId);
    };
    if (!attempted.has(payload.idempotencyKey)) {
      if (existing?.status === "draft") return existing.operatorUserId === request.operatorUserId ? activateDraft(existing) : { kind: "refused" };
    }
    // Uma intenção já enviada pode repetir o POST com sua chave, inclusive se a resposta se perdeu após o commit.
    if (existing && !attempted.has(payload.idempotencyKey)) return { kind: "stale", fresh: existing };
    if (seen && !canRedispatch(seen.status) && !existing) return refusal("O despacho mudou. Confira o estado atual.");
    attempted.add(payload.idempotencyKey);
    try {
      const dispatch = await createDispatch(context, payload);
      if (disposed) return gone();
      attempted.delete(payload.idempotencyKey);
      intent.succeeded();
      await refresh();
      return { kind: "ok", dispatch };
    } catch (error) {
      const current = await listDispatchesFromApi(context, { workOrderId: request.workOrderId }, { enrich: false });
      if (disposed) return gone();
      await refresh();
      const fresh = current.source !== "fallback" ? current.items.find(item => !["completed", "cancelled", "failed"].includes(item.status)) : undefined;
      if (error instanceof ApiError && error.reason === "active_dispatch_exists" && fresh) return { kind: "stale", fresh };
      if (error instanceof ApiError && error.status < 500) return { kind: "refused", message: describeDispatchRefusal(error), ...(fresh ? { fresh } : {}) };
      return { kind: "unconfirmed", message: describeDispatchRefusal(error) };
    }
  }

  return {
    changeStatus,
    cancel: (seen: DispatchListItem, reason: string, observation = "") => changeStatus(seen, { status: "cancelled", reason, observation }),
    changeVehicle,
    reassign,
    confirmDispatch: (request: DispatchCreatePayload, seen?: DispatchListItem | null) => exclusive(() => confirmCreation(request, seen)),
    permissions: (seen?: DispatchListItem | null) => mapDispatchPermissions(context, seen, viewerUserId),
    dispose: () => { disposed = true; intents.clear(); attempted.clear(); vehicleChoicesRequired.clear(); },
  };
}

/** A janela chama confirmDispatch só depois do sim e conserva seu snapshot `seen` até nova confirmação. */
export function useMapDispatchActions(options: MapDispatchActionOptions) {
  const [state, setState] = useState<{ pending: boolean; result: MapDispatchResult | null }>({ pending: false, result: null });
  const changed = useRef(options.onChanged);
  changed.current = options.onChanged;
  const { context, viewerUserId } = options;
  const scope = JSON.stringify([context.token, context.tenantId, context.branchId, context.role, context.permissions, viewerUserId]);
  // A instância nasce no efeito para suportar também o setup/cleanup extra do StrictMode.
  const holder = useMemo<{ current: ReturnType<typeof createMapDispatchActions> | null }>(() => ({ current: null }), [scope]);
  useEffect(() => {
    const actions = createMapDispatchActions({ context, viewerUserId, onChanged: () => changed.current() },
      (pending, result) => setState({ pending, result }));
    holder.current = actions;
    setState({ pending: false, result: null });
    return () => { actions.dispose(); holder.current = null; };
  }, [holder]);
  const unavailable = (): Promise<MapDispatchResult> => Promise.resolve({ kind: "refused", message: "Abra a confirmação novamente." });
  return {
    confirmDispatch: (request: DispatchCreatePayload, seen?: DispatchListItem | null) => holder.current?.confirmDispatch(request, seen) ?? unavailable(),
    changeStatus: (seen: DispatchListItem, payload: DispatchStatusPayload) => holder.current?.changeStatus(seen, payload) ?? unavailable(),
    cancel: (seen: DispatchListItem, reason: string, observation = "") => holder.current?.cancel(seen, reason, observation) ?? unavailable(),
    reassign: (seen: DispatchListItem, payload: DispatchReassignPayload) => holder.current?.reassign(seen, payload) ?? unavailable(),
    changeVehicle: (seen: DispatchListItem, vehicle: string | null) => holder.current?.changeVehicle(seen, vehicle) ?? unavailable(),
    permissions: (seen?: DispatchListItem | null) => mapDispatchPermissions(context, seen, viewerUserId),
    ...state, resetResult: () => setState(value => ({ ...value, result: null })),
  };
}
