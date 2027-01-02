import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isMockMode } from "../../config/env";
import { useAutoRefresh } from "../../hooks/useAutoRefresh";
import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { appendAuditPage, getAuditEvents } from "./audit-events.service";
import type { AuditEventsData, AuditEventsQuery } from "./audit-events.types";
import { emptyAuditEvents } from "./audit-events.types";

// PR-SCALE-3 + Ω4C PR-11 — carrega a trilha de auditoria da organização ativa (GET /api/v1/audit-events) para
// a tela "Auditoria". D-Ω4C-AUD-FILTERS: filtros server-side (ação/ator/período) + paginação server-side por
// páginas de tamanho fixo (o backend informa `nextOffset` quando há mais). Os eventos
// vêm do backend (o front nunca inventa; D-007). Em modo mock a lista já nasce VAZIA e honesta.

export type AuditFilters = {
  readonly action: string;
  readonly actorId: string;
  readonly from: string;
  readonly to: string;
};

const EMPTY_FILTERS: AuditFilters = { action: "", actorId: "", from: "", to: "" };
const PAGE_STEP = 50;

export function useAuditEvents() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<AuditEventsData>(() => emptyAuditEvents(isMockMode() ? "mock" : "api"));
  // Organização de onde vieram os eventos em `data`: na troca, os antigos ficam na tela até a resposta nova.
  const [dataTenantId, setDataTenantId] = useState<string>();
  const [loading, setLoading] = useState(!isMockMode());
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_FILTERS);
  const generation = useRef(0);
  const loadingMore = useRef(false);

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

  const query = useMemo<AuditEventsQuery>(
    () => ({
      action: filters.action || undefined,
      actorId: filters.actorId || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined,
      limit: PAGE_STEP,
    }),
    [filters],
  );

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém a lista atual visível,
  // sem flicker no auto-refresh); só a 1ª carga / mudança de filtro usa `loading`.
  const refresh = useCallback(
    async (background = false) => {
      if (!activeContext) return;
      const request = ++generation.current;
      loadingMore.current = false;
      if (background) setIsRefreshing(true);
      else setLoading(true);
      const result = await getAuditEvents(context, query);
      if (request !== generation.current) return;
      setData(result);
      setDataTenantId(context.tenantId);
      setLoading(false);
      setIsRefreshing(false);
    },
    [activeContext, context, query],
  );

  useEffect(() => {
    void refresh();
    return () => { generation.current++; };
  }, [refresh]);

  // Sem re-polling quando o gate `audit.read` respondeu 403 (mantém a mensagem de acesso negado).
  useAutoRefresh(refresh, { enabled: !data.forbidden });

  // Trocar um filtro reinicia a consulta na primeira página.
  const setFilter = useCallback((key: keyof AuditFilters, value: string) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  }, []);

  const clearFilters = useCallback(() => {
    setFilters(EMPTY_FILTERS);
  }, []);

  const loadMore = useCallback(async () => {
    if (!activeContext || data.nextOffset === undefined || loadingMore.current) return;
    loadingMore.current = true;
    const request = generation.current;
    const result = await getAuditEvents(context, { ...query, offset: data.nextOffset });
    if (request !== generation.current) return;
    setData((previous) => appendAuditPage(previous, result));
    loadingMore.current = false;
  }, [activeContext, context, data.nextOffset, query]);

  const hasActiveFilters = Boolean(filters.action || filters.actorId || filters.from || filters.to);
  const hasMore = data.nextOffset !== undefined;

  return { data, dataTenantId, loading, isRefreshing, refresh, filters, setFilter, clearFilters, loadMore, hasMore, hasActiveFilters, context, organizationName: activeContext?.tenantName ?? "" };
}
