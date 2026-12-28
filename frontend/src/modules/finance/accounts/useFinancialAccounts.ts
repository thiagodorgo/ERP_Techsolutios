import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { getFinancialAccount, getFinancialAccountBalance, listFinancialAccounts } from "./financial-accounts.service";
import type { FinancialAccount, FinancialAccountBalance, FinancialAccountsApiContext, FinancialAccountsData } from "./financial-accounts.types";

// B-SAN3-12b — contas da organização ativa + o saldo de cada conta ATIVA (um GET /balance por conta, somado no
// servidor). Estado §7 "dados desatualizados": se a atualização em 2º plano falha e já havia dado bom, o dado anterior
// FICA e `stale` liga (a tela mostra a faixa); sem dado anterior, a falha é erro (`source: "fallback"`).

const INITIAL: FinancialAccountsData = { items: [], pagination: { limit: 0, offset: 0, total: 0 }, source: "api" };

export function useFinanceApiContext(): { readonly context: FinancialAccountsApiContext; readonly ready: boolean } {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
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
  return { context, ready: Boolean(activeContext) };
}

export function useFinancialAccounts({ enabled, focusAccountId, onForbidden }: { readonly enabled: boolean; readonly focusAccountId?: string | null; readonly onForbidden?: () => void }) {
  const { context: financeContext, ready } = useFinanceApiContext();
  const context = useMemo(
    () => (onForbidden ? { ...financeContext, onForbidden } : financeContext),
    [financeContext, onForbidden],
  );
  const [data, setData] = useState<FinancialAccountsData>(INITIAL);
  const [balances, setBalances] = useState<Readonly<Record<string, FinancialAccountBalance | null>>>({});
  const [loading, setLoading] = useState(true);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const hasGood = useRef(false);

  const refresh = useCallback(
    async (background = false) => {
      if (!ready || !enabled) {
        setLoading(false);
        return;
      }
      if (!background) setLoading(true);
      const next = await listFinancialAccounts(context);
      if (next.source === "fallback" && hasGood.current) {
        setStale(true);
      } else {
        const pairs = await Promise.all(
          next.items.filter((account) => account.active).map(async (account) => [account.id, await getFinancialAccountBalance(context, account.id)] as const),
        );
        setData(next);
        setBalances(Object.fromEntries(pairs));
        if (next.source !== "fallback") {
          hasGood.current = true;
          setStale(false);
          setLastUpdatedAt(new Date().toISOString());
        }
      }
      setLoading(false);
    },
    [context, ready, enabled],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A conta pedida na URL pode estar fora da primeira página. Consultá-la não recarrega a lista.
  const lookupId = ready && enabled && !loading && data.source === "api" && focusAccountId
    && !data.items.some((account) => account.id === focusAccountId) ? focusAccountId : null;
  const [focus, setFocus] = useState<{
    id: string;
    context: FinancialAccountsApiContext;
    list: FinancialAccountsData;
    account: FinancialAccount | null;
    balance: FinancialAccountBalance | null;
  } | null>(null);
  useEffect(() => {
    if (!lookupId) return;
    let current = true;
    async function load(id: string) {
      const account = await getFinancialAccount(context, id);
      if (!current) return;
      const balance = account?.active ? await getFinancialAccountBalance(context, id) : null;
      if (current) setFocus({ id, context, list: data, account, balance });
    }
    void load(lookupId);
    return () => { current = false; };
  }, [context, data, lookupId]);

  const focused = focus?.id === lookupId && focus.context === context && focus.list === data ? focus : null;
  return {
    ...data,
    items: focused?.account ? [...data.items, focused.account] : data.items,
    balances: focused?.account ? { ...balances, [focused.account.id]: focused.balance } : balances,
    loading: loading || Boolean(lookupId && !focused),
    stale, lastUpdatedAt, refresh, context,
  };
}
