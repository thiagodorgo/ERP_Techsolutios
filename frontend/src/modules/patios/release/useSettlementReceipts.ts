import { useCallback, useEffect, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listSettlementReceipts, ReleaseActionError } from "./release.service";
import type { ReleaseApiContext, SettlementReceiptListItem } from "./release.types";

type Entry = { readonly identity: string; readonly items: readonly SettlementReceiptListItem[]; readonly failed: boolean };
const NO_RECEIPTS: readonly SettlementReceiptListItem[] = [];

/** Recibos de quitação do processo. Sem permissão (`enabled` falso), nenhuma chamada sai. */
export function useSettlementReceipts(processId: string, enabled: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const token = session?.accessToken;
  const identity = `${activeContext?.tenantId ?? ""}/${processId}`;
  const [entry, setEntry] = useState<Entry | null>(null);
  const gate = useRef(createLatestRequestGate()).current;

  const reload = useCallback(async (): Promise<void> => {
    if (!enabled || !activeContext?.tenantId) return;
    const ticket = gate.begin();
    const context: ReleaseApiContext = { token, tenantId: activeContext.tenantId, branchId: activeContext.branchId, role: activeContext.role, permissions: activeContext.permissions };
    try {
      const items = await listSettlementReceipts(context, processId);
      if (gate.isLatest(ticket)) setEntry({ identity, items, failed: false });
    } catch (error) {
      if (!gate.isLatest(ticket)) return;
      // Recusado: some da tela. Falhou: diz que falhou, sem apagar os recibos já lidos nem fingir que não há nenhum.
      const refused = error instanceof ReleaseActionError && (error.status === 401 || error.status === 403);
      setEntry((previous) => ({ identity, items: !refused && previous?.identity === identity ? previous.items : NO_RECEIPTS, failed: !refused }));
    }
  }, [activeContext, enabled, gate, identity, processId, token]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const current = enabled && entry?.identity === identity ? entry : null;
  return { items: current?.items ?? NO_RECEIPTS, failed: current?.failed ?? false, reload };
}
