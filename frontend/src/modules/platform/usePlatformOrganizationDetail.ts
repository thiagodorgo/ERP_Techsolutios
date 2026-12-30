import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../hooks/useAutoRefresh";
import { useAuth } from "../../providers/AuthProvider";
import { ApiError } from "../../services/api/client";
import { getPlatformTenantDetail } from "./platform-tenant-detail.service";
import { emptyTenantDetail, type PlatformTenantDetailData } from "./platform-tenant-detail.types";
import { getPlatformTenantById } from "./platform.service";
import type { PlatformOrganization } from "./platform.types";

export type PlatformOrganizationDetailState = {
  readonly organization: PlatformOrganization | null;
  readonly data: PlatformTenantDetailData;
  readonly loading: boolean;
  readonly stale: boolean;
};

export function usePlatformOrganizationDetail(organizationId: string | undefined, initialOrganization?: PlatformOrganization) {
  const { session } = useAuth();
  const generation = useRef(0);
  const [state, setState] = useState<PlatformOrganizationDetailState>({
    organization: initialOrganization ?? null,
    data: emptyTenantDetail("api"),
    loading: true,
    stale: false,
  });
  const context = useMemo(() => ({
    token: session?.accessToken,
    tenantId: session?.tenant?.id,
    role: session?.user.roles[0],
    permissions: session?.user.permissions,
  }), [session]);
  const identity = `${session?.user.id ?? "anonymous"}:${organizationId ?? "missing"}`;

  const refresh = useCallback(async (background = false): Promise<PlatformOrganizationDetailState> => {
    const cycle = ++generation.current;
    if (!organizationId) {
      const next = { organization: null, data: { ...emptyTenantDetail("api"), notFound: true }, loading: false, stale: false };
      setState(next);
      return next;
    }
    if (!background) setState((current) => ({ ...current, loading: true, stale: false }));
    try {
      const [organizationResult, detailResult] = await Promise.allSettled([
        initialOrganization ? Promise.resolve(initialOrganization) : getPlatformTenantById(organizationId),
        getPlatformTenantDetail(organizationId, context),
      ]);
      if (cycle !== generation.current) return state;
      const organizationError = organizationResult.status === "rejected" ? organizationResult.reason : null;
      if (organizationError instanceof ApiError && (organizationError.status === 401 || organizationError.status === 403)) {
        throw organizationError;
      }
      if (detailResult.status === "rejected") throw detailResult.reason;
      const data = detailResult.value;
      const organization = organizationResult.status === "fulfilled" ? organizationResult.value : null;
      if (data.forbidden || data.notFound) {
        const next = { organization: data.forbidden ? null : organization, data, loading: false, stale: false };
        setState(next);
        return next;
      }
      if (organizationResult.status === "rejected") throw organizationResult.reason;
      if (data.source === "fallback") {
        let next = state;
        setState((current) => {
          next = background && current.data.detail ? { ...current, loading: false, stale: true } : { organization, data, loading: false, stale: false };
          return next;
        });
        return next;
      }
      const next = { organization, data, loading: false, stale: false };
      setState(next);
      return next;
    } catch (error) {
      let next = state;
      if (cycle === generation.current) {
        if (error instanceof ApiError && error.status === 404) {
          next = {
            organization: null,
            data: { ...emptyTenantDetail("api"), notFound: true },
            loading: false,
            stale: false,
          };
          setState(next);
          return next;
        }
        // Recusa do servidor não é "desatualizado": tira o dado da tela e mostra acesso não permitido.
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          next = { organization: null, data: { ...emptyTenantDetail("fallback"), forbidden: true }, loading: false, stale: false };
          setState(next);
          return next;
        }
        setState((current) => {
          next = background && current.data.detail ? { ...current, loading: false, stale: true } : { organization: null, data: emptyTenantDetail("fallback"), loading: false, stale: false };
          return next;
        });
      }
      return next;
    }
  }, [context, initialOrganization, organizationId, state]);

  useEffect(() => {
    generation.current += 1;
    setState({ organization: initialOrganization ?? null, data: emptyTenantDetail("api"), loading: true, stale: false });
    void refresh(false);
    return () => { generation.current += 1; };
  }, [identity]);

  const autoRefresh = useCallback(async (background?: boolean) => { await refresh(background); }, [refresh]);
  useAutoRefresh(autoRefresh, { enabled: !state.data.forbidden && !state.data.notFound });
  return { ...state, refresh };
}
