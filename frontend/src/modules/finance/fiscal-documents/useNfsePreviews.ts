import { useCallback, useEffect, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { previewNfse } from "./fiscal-documents.service";
import type { FiscalApiContext } from "./fiscal-documents.types";
import type { NfseChargeLine } from "./nfse-process-rows";

// F19 (4B) — o "aviso antes de emitir": quais cobranças estão sem serviço fiscal no pátio, perguntado ao SERVIDOR. É só
// aviso: o envio confere de novo cada cobrança, com a chave da tentativa, antes de pedir a nota. A leitura pertence a
// organização + pátio + processo + cobranças: mudou qualquer um, o aviso anterior some e a resposta atrasada é descartada.

export type PendingFiscalService = { readonly canManageSelectedYard: boolean };

const PARALLEL = 4;

/** Diárias e serviços iguais têm o mesmo serviço fiscal no pátio: uma consulta por tipo de cobrança, não uma por diária. */
export function previewGroups(chargeIds: readonly string[], lines: readonly NfseChargeLine[] | null): ReadonlyMap<string, string> {
  const byLine = new Map((lines ?? []).map((line) => [line.id, JSON.stringify([line.kindLabel, line.serviceCatalogName])]));
  const first = new Map<string, string>();
  return new Map(
    chargeIds.map((id) => {
      const kind = byLine.get(id) ?? id;
      if (!first.has(kind)) first.set(kind, id);
      return [id, first.get(kind)!];
    }),
  );
}

export function useNfsePreviews(input: {
  readonly context: FiscalApiContext;
  readonly processId: string;
  readonly yardId: string | null;
  readonly chargeIds: readonly string[];
  readonly lines: readonly NfseChargeLine[] | null;
  readonly reissue?: boolean;
  readonly enabled: boolean;
}) {
  const { context, processId, yardId, chargeIds, lines, reissue = false, enabled } = input;
  const groups = previewGroups(chargeIds, lines);
  const owner = JSON.stringify([context.tenantId ?? null, yardId, processId, reissue, [...groups]]);
  const [slot, setSlot] = useState<{ readonly owner: string; readonly pending: ReadonlyMap<string, PendingFiscalService> } | null>(null);
  const [checking, setChecking] = useState(false);
  const [gate] = useState(createLatestRequestGate);
  const now = useRef({ context, groups });
  now.current = { context, groups };

  const refresh = useCallback(async () => {
    const ticket = gate.begin();
    const { context: api, groups: current } = now.current;
    const targets = [...new Set(current.values())];
    if (!enabled || targets.length === 0) return setChecking(false);
    setChecking(true);
    const pending = new Map<string, PendingFiscalService>();
    for (let index = 0; index < targets.length; index += PARALLEL) {
      await Promise.all(
        targets.slice(index, index + PARALLEL).map(async (chargeId) => {
          // Prévia que falhou não vira aviso: o envio confere de novo e diz o que houve.
          const preview = await previewNfse(api, { processId, chargeId }, { reissue }).catch(() => null);
          if (preview?.status === "pending") pending.set(chargeId, { canManageSelectedYard: preview.canManageSelectedYard });
        }),
      );
      if (!gate.isLatest(ticket)) return;
    }
    setSlot({ owner, pending });
    setChecking(false);
  }, [enabled, gate, owner, processId, reissue]);

  useEffect(() => {
    void refresh();
    return () => gate.invalidate();
  }, [gate, refresh]);

  const pendingOf = (chargeId: string): PendingFiscalService | null => (slot?.owner === owner ? (slot.pending.get(groups.get(chargeId) ?? "") ?? null) : null);
  return { pendingOf, checking, refresh };
}
