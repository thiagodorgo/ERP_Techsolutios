import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";

import { tenantContextClearedEvent } from "../modules/auth/auth.storage";
import type { TenantContext } from "../modules/context/types";
import { setScreenOrganization } from "../services/api/screen-organization";

const tenantStorageKey = "erp-techsolutions.active-context";

type TenantContextValue = {
  activeContext: TenantContext | null;
  setActiveContext: (context: TenantContext) => void;
  clearContext: () => void;
};

/** O que outra aba gravou. `undefined` = valor que não dá para ler: esta aba fica como está. */
function readContextFromOtherTab(raw: string | null): TenantContext | null | undefined {
  if (!raw) return null;
  try {
    const next = JSON.parse(raw) as TenantContext | null;
    return next && typeof next.tenantId === "string" && next.tenantId ? next : undefined;
  } catch {
    return undefined;
  }
}

const TenantContextState = createContext<TenantContextValue | null>(null);

export function TenantProvider({ children }: { children: ReactNode }) {
  const [activeContext, setStoredActiveContext] = useState<TenantContext | null>(() => {
    const stored = window.localStorage.getItem(tenantStorageKey);
    return stored ? (JSON.parse(stored) as TenantContext) : null;
  });

  useEffect(() => {
    const clearStoredContext = () => setStoredActiveContext(null);

    // Outra aba trocou, saiu ou entrou de novo: esta acompanha, senão mostraria uma organização e gravaria na outra.
    // `key` nula é o armazenamento inteiro apagado. A mesma organização não troca o objeto (nada recomeça à toa).
    const syncFromOtherTab = (event: StorageEvent) => {
      if (event.key !== null && event.key !== tenantStorageKey) return;
      const next = readContextFromOtherTab(event.newValue);
      if (next === undefined) return;
      setStoredActiveContext((current) => (next && current?.tenantId === next.tenantId ? current : next));
    };

    window.addEventListener(tenantContextClearedEvent, clearStoredContext);
    window.addEventListener("storage", syncFromOtherTab);

    return () => {
      window.removeEventListener(tenantContextClearedEvent, clearStoredContext);
      window.removeEventListener("storage", syncFromOtherTab);
    };
  }, []);

  // Efeito de layout: roda antes dos efeitos das telas, então a primeira leitura delas já leva a organização certa.
  useLayoutEffect(() => {
    setScreenOrganization(activeContext?.tenantId ?? null);
  }, [activeContext]);

  const value = useMemo<TenantContextValue>(
    () => ({
      activeContext,
      setActiveContext(context) {
        window.localStorage.setItem(tenantStorageKey, JSON.stringify(context));
        setStoredActiveContext(context);
      },
      clearContext: () => {
        window.localStorage.removeItem(tenantStorageKey);
        setStoredActiveContext(null);
      },
    }),
    [activeContext],
  );

  return <TenantContextState.Provider value={value}>{children}</TenantContextState.Provider>;
}

export function useTenantContext() {
  const context = useContext(TenantContextState);
  if (!context) throw new Error("useTenantContext must be used within TenantProvider");
  return context;
}
