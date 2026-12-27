import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { listHeldPayments } from "./held-payments.service";
import type { HeldPaymentPage, HeldPaymentsApiContext, PendingHeldApply } from "./held-payments.types";

/** As chaves que cada rota exige na sessão, sem atalho de perfil: o servidor também não tem. A tela só esconde. */
export function useHeldPaymentsAccess(): { readonly canRead: boolean; readonly canApply: boolean } {
  const { permissions } = usePermissions();
  const has = (...keys: readonly string[]) => keys.every((key) => permissions.includes(key));
  return {
    canRead: has("impound_payments:read", "screen:impound_online_payment"), // HELD_READ_GATE
    canApply: has("charging:settle", "screen:impound_settlement"), // HELD_APPLY_GATE
  };
}

export type HeldPaymentsStatus = "loading" | "ready" | "error" | "forbidden";
const EMPTY: HeldPaymentPage = { items: [], total: 0 };

export function useHeldPayments(page: number) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<HeldPaymentsApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );
  const [data, setData] = useState<HeldPaymentPage>(EMPTY);
  const [status, setStatus] = useState<HeldPaymentsStatus>("loading");
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  // Só a consulta mais recente vale: resposta atrasada é descartada.
  const latest = useRef(0);

  const refresh = useCallback(
    async (background = false) => {
      const mine = ++latest.current;
      if (!background) {
        setData(EMPTY);
        setStatus("loading");
      }
      try {
        const next = await listHeldPayments(context, page);
        if (mine !== latest.current) return;
        setData(next);
        setStatus("ready");
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());
      } catch (error) {
        if (mine !== latest.current) return;
        // Acesso retirado no meio do uso: a lista sai da tela na hora, mesmo em segundo plano.
        const forbidden = error instanceof ApiError && error.status === 403;
        if (background && !forbidden) return setStale(true);
        setData(EMPTY);
        setStatus(forbidden ? "forbidden" : "error");
      }
    },
    [context, page],
  );
  useEffect(() => {
    void refresh();
    return () => {
      latest.current += 1;
    };
  }, [refresh]);
  useAutoRefresh(refresh, { enabled: status === "ready" });

  return { context, items: data.items, total: data.total, status, stale, lastUpdatedAt, refresh };
}

// ── Envio sem resposta, guardado nesta aba do navegador por organização, pessoa e pagamento ───────────────────────────

export function pendingHeldKey(tenantId: string | undefined, userId: string | undefined, intentId: string): string {
  return `patio.retido-sem-resposta.${tenantId ?? ""}.${userId ?? ""}.${intentId}`;
}

export function readPendingHeld(key: string): PendingHeldApply | null {
  try {
    const sent = JSON.parse(window.sessionStorage.getItem(key) ?? "null") as Partial<PendingHeldApply> | null;
    return typeof sent?.body?.client_action_id === "string" && typeof sent.due === "string" ? (sent as PendingHeldApply) : null;
  } catch {
    return null;
  }
}

export function writePendingHeld(key: string, sent: PendingHeldApply | null): void {
  try {
    if (sent === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(sent));
  } catch {
    // Navegador sem armazenamento: a chave continua valendo enquanto a janela estiver aberta.
  }
}
