import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listTenantSettingsFromApi } from "./tenant-settings.service";
import type { TenantSettingsApiContext, TenantSettingsData } from "./tenant-settings.types";

type SettingsState = {
  readonly scope: string;
  readonly data: TenantSettingsData;
  readonly failed: string | null;
  readonly at: string | null;
};

const EMPTY: TenantSettingsData = { items: [], source: "api" };

// Hook de listagem dos Parâmetros da Organização. Carrega tudo uma vez (poucos itens key-value);
// agrupamento/ordenação são derivados no adapter. Expõe o `context` para o upsert das linhas.
export function useTenantSettings() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<TenantSettingsApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const scope = `${context.tenantId ?? ""}|${context.branchId ?? ""}`;
  // A última resposta boa fica presa à organização e filial ativas; `failed` é a falha da última consulta.
  const [state, setState] = useState<SettingsState>({ scope, data: EMPTY, failed: null, at: null });
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const sequence = useRef(0);

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém o valor atual
  // visível, sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;

    const request = ++sequence.current;
    if (background) setIsRefreshing(true);
    else setLoading(true);
    const next = await listTenantSettingsFromApi(context);
    // Resposta atrasada (outra organização ou consulta mais nova) é descartada.
    if (request !== sequence.current) return;
    const failed = next.source === "fallback" ? next.fallbackReason ?? "Fallback local ativo." : null;
    setState((current) =>
      failed && current.scope === scope && current.data.items.length > 0
        ? { ...current, data: { ...current.data, forbidden: next.forbidden || current.data.forbidden }, failed }
        : { scope, data: next, failed, at: failed ? null : new Date().toISOString() },
    );
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, scope]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const current = state.scope === scope ? state : null;

  return {
    items: current?.data.items ?? [],
    source: current?.data.source ?? "api",
    loading: loading || (current === null && Boolean(activeContext)),
    isRefreshing,
    error: current?.failed ?? null,
    forbidden: current?.data.forbidden === true,
    lastUpdatedAt: current?.at ?? null,
    refresh,
    context,
  };
}
