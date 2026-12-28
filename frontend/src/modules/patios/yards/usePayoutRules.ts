import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { getYardPayoutRule, listPayoutRecipients, listPendingPayoutRules } from "./payout-rules.service";
import type { PayoutAccess, PayoutRecipient, PayoutRule, PendingPayoutRule } from "./payout-rules.types";
import type { YardsApiContext } from "./yards.types";

/**
 * Quem vê e quem cadastra. Lê a lista de permissões da sessão, sem o atalho de administrador da plataforma: o repasse é
 * da organização e o servidor recusa a plataforma.
 */
export function payoutRuleAccess(permissions: readonly string[]): PayoutAccess {
  const canReadRules = permissions.includes("payouts:read") && permissions.includes("screen:patios.yardPayoutRules");
  return { canReadRules, canManageRules: canReadRules && permissions.includes("payouts:manage_rules") };
}

export type PayoutRulesData = {
  readonly recipients: readonly PayoutRecipient[];
  readonly rule: PayoutRule | null;
  readonly pendingRules: readonly PendingPayoutRule[];
};

export function usePayoutRules(context: YardsApiContext, yardId: string, enabled: boolean) {
  const [data, setData] = useState<PayoutRulesData | null>(null);
  const [failure, setFailure] = useState<"error" | "forbidden" | null>(null);
  const [loading, setLoading] = useState(enabled);
  const request = useRef(0);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const current = ++request.current;
    setLoading(true);
    try {
      const [recipients, rule] = await Promise.all([listPayoutRecipients(context, yardId), getYardPayoutRule(context, yardId)]);
      if (request.current !== current) return;
      const pendingRules = await listPendingPayoutRules(context, yardId, rule);
      if (request.current !== current) return;
      setData({ recipients, rule, pendingRules });
      setFailure(null);
    } catch (error) {
      if (request.current !== current) return;
      const forbidden = error instanceof ApiError && error.status === 403;
      // Falha ao atualizar mantém o último dado bom na tela, com aviso; acesso retirado não mantém nada.
      if (forbidden) setData(null);
      setFailure(forbidden ? "forbidden" : "error");
    } finally {
      if (request.current === current) setLoading(false);
    }
  }, [context, enabled, yardId]);

  useEffect(() => {
    void reload();
    return () => {
      request.current += 1;
    };
  }, [reload]);

  return { data, failure, loading, reload };
}
