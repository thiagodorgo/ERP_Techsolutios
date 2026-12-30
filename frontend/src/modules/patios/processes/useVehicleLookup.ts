import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { getExternalLookupQuota, listVehicleLookups, runVehicleLookup } from "./processes.service";
import type { ImpoundStatus, ProcessesApiContext, VehicleLookupAvailability, VehicleLookupItem, VehicleLookupQuota } from "./processes.types";

// B-LEG-M01-13 (fatia 13b) — leituras e ação do painel "Consulta externa do veículo" na Ficha do processo.
// Estados §7 do PAINEL (a ficha em volta já carregou): carregando, pronto (histórico vazio = "Não consultado"),
// acesso não permitido (403 `scope_forbidden` ou 404 `not_found` do backend, que é a autoridade), erro com "tentar de
// novo" e dado desatualizado (havia histórico e a releitura falhou: o dado fica e a faixa avisa). O saldo do ator vem de
// `GET /parties/external-lookups/me`; o botão só liga com `availability = AVAILABLE` (nunca por conta própria da tela).

export type VehicleLookupState = "carregando" | "sem_acesso" | "erro" | "pronto";

export type QuotaLoad = { readonly status: "loading" } | { readonly status: "ready"; readonly quota: VehicleLookupQuota } | { readonly status: "error" };

/** O que a última tentativa de consulta deixou para a tela dizer. O texto é do painel. */
export type VehicleLookupNotice =
  | { readonly kind: "done"; readonly item: VehicleLookupItem }
  | { readonly kind: "provider_unavailable" }
  | { readonly kind: "daily_limit_reached" }
  | { readonly kind: "daily_limit_not_configured" }
  | { readonly kind: "process_not_confirmed" }
  | { readonly kind: "plate_required" }
  | { readonly kind: "not_applied" }
  | { readonly kind: "generic" };

/** Por que o botão está desligado, quando está. */
export type VehicleLookupBlock = "quota_error" | "provider_unavailable" | "limit_reached" | "no_daily_limit" | "in_removal" | "no_plate";

const BLOCK_BY_AVAILABILITY: Readonly<Record<Exclude<VehicleLookupAvailability, "AVAILABLE">, VehicleLookupBlock>> = {
  PROVIDER_UNAVAILABLE: "provider_unavailable",
  LIMIT_REACHED: "limit_reached",
  NO_DAILY_LIMIT: "no_daily_limit",
};

function newClientActionId(): string {
  return globalThis.crypto.randomUUID();
}

export function useVehicleLookup(
  context: ProcessesApiContext,
  process: { readonly id: string; readonly status: ImpoundStatus; readonly vehiclePlate: string | null },
  onFichaChanged: () => void,
) {
  const processId = process.id;
  const [estado, setEstado] = useState<VehicleLookupState>("carregando");
  const [items, setItems] = useState<readonly VehicleLookupItem[]>([]);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [quotaLoad, setQuotaLoad] = useState<QuotaLoad>({ status: "loading" });
  const [consulting, setConsulting] = useState(false);
  const [notice, setNotice] = useState<VehicleLookupNotice | null>(null);
  const loadedOnce = useRef(false);
  const itemsRef = useRef<readonly VehicleLookupItem[]>([]);

  const loadHistory = useCallback(async (): Promise<readonly VehicleLookupItem[] | null> => {
    try {
      const list = await listVehicleLookups(context, processId);
      loadedOnce.current = true;
      itemsRef.current = list;
      setItems(list);
      setStale(false);
      setLastUpdatedAt(new Date().toISOString());
      setEstado("pronto");
      return list;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
        setEstado("sem_acesso");
      } else if (loadedOnce.current) {
        setStale(true);
      } else {
        setEstado("erro");
      }
      return null;
    }
  }, [context, processId]);

  const loadQuota = useCallback(async () => {
    try {
      const quota = await getExternalLookupQuota(context);
      setQuotaLoad(quota ? { status: "ready", quota } : { status: "error" });
    } catch {
      setQuotaLoad({ status: "error" });
    }
  }, [context]);

  useEffect(() => {
    loadedOnce.current = false;
    setEstado("carregando");
    setQuotaLoad({ status: "loading" });
    void loadHistory();
    void loadQuota();
  }, [loadHistory, loadQuota]);

  const reload = useCallback(() => {
    if (!loadedOnce.current) setEstado("carregando");
    void loadHistory();
    void loadQuota();
  }, [loadHistory, loadQuota]);

  const availability = quotaLoad.status === "ready" ? quotaLoad.quota.availability : null;
  const podeConsultar = availability === "AVAILABLE";
  // O processo trava a consulta antes do saldo (remoção sem entrada confirmada, sem placa); o saldo só explica o porquê.
  const processBlock: VehicleLookupBlock | null = process.status === "IN_REMOVAL" ? "in_removal" : !process.vehiclePlate ? "no_plate" : null;
  const quotaBlock: VehicleLookupBlock | null =
    quotaLoad.status === "error" ? "quota_error" : availability && availability !== "AVAILABLE" ? BLOCK_BY_AVAILABILITY[availability] : null;
  const block = processBlock ?? (podeConsultar ? null : quotaBlock);
  const canConsult = podeConsultar && processBlock === null && !consulting && estado !== "sem_acesso";

  const consult = useCallback(async () => {
    if (!canConsult) return;
    const before = new Set(itemsRef.current.map((item) => item.id));
    setConsulting(true);
    setNotice(null);
    try {
      const result = await runVehicleLookup(context, processId, newClientActionId());
      await Promise.all([loadHistory(), loadQuota()]);
      if (result) {
        setNotice({ kind: "done", item: result });
        // A consulta também registra restrições na ficha, mesmo sem campo vazio a preencher.
        if (result.vehicleApplication === "FILLED" || result.restrictions?.length) onFichaChanged();
      } else {
        setNotice({ kind: "generic" });
      }
    } catch (error) {
      const reason = error instanceof ApiError ? error.reason : undefined;
      const status = error instanceof ApiError ? error.status : 0;
      if (status === 404 || reason === "scope_forbidden") {
        setEstado("sem_acesso");
      } else if (reason === "duplicate_client_action_id") {
        // A mesma ação já foi gravada: relê e mostra o resultado que está no servidor, sem aviso.
        await loadHistory();
      } else if (reason === "provider_unavailable" || reason === "daily_limit_reached" || reason === "daily_limit_not_configured" || reason === "process_not_confirmed" || reason === "plate_required") {
        setNotice({ kind: reason });
      } else {
        // Erro ao gravar depois de a base responder (destino ii): a chamada fica "não aplicada" e consome a consulta.
        const list = await loadHistory();
        const fresh = (list ?? []).find((item) => !before.has(item.id));
        setNotice(fresh?.vehicleApplication === "NOT_APPLIED" ? { kind: "not_applied" } : { kind: "generic" });
      }
      await loadQuota();
    } finally {
      setConsulting(false);
    }
  }, [canConsult, context, processId, loadHistory, loadQuota, onFichaChanged]);

  return { estado, items, stale, lastUpdatedAt, quotaLoad, availability, podeConsultar, block, canConsult, consulting, notice, consult, reload };
}
