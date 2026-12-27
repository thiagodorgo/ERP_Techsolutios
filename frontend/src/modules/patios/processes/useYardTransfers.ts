import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { getEntryOptions } from "./entry-options.service";
import { ProcessExitError } from "./processes.service";
import type { ProcessesApiContext, YardTransferView } from "./processes.types";
import { listYardTransfers } from "./yard-transfers.service";

export type YardTransfersState = {
  /** null = ainda não lida. */
  readonly items: readonly YardTransferView[] | null;
  readonly problem: null | "forbidden" | "error";
  /** A releitura falhou depois de já haver lista na tela. */
  readonly stale: boolean;
  readonly reload: () => Promise<void>;
};

/** As trocas em andamento, relidas em segundo plano. Resposta de outra organização ou atrasada é descartada. */
export function useYardTransfers(context: ProcessesApiContext): YardTransfersState {
  const [read, setRead] = useState<{ readonly context: ProcessesApiContext; readonly items: readonly YardTransferView[] | null; readonly problem: null | "forbidden" | "error" } | null>(null);
  const turn = useRef(0);
  const enabled = Boolean(context.tenantId);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const mine = ++turn.current;
    try {
      const items = await listYardTransfers(context);
      if (turn.current === mine) setRead({ context, items, problem: null });
    } catch (error) {
      if (turn.current !== mine) return;
      const forbidden = error instanceof ProcessExitError && (error.status === 401 || error.status === 403);
      setRead((current) => ({ context, items: !forbidden && current?.context === context ? current.items : null, problem: forbidden ? "forbidden" : "error" }));
    }
  }, [context, enabled]);

  useEffect(() => {
    void reload();
    return () => {
      turn.current += 1;
    };
  }, [reload]);
  useAutoRefresh(reload, { enabled });

  const mine = read?.context === context ? read : null;
  return { items: mine?.items ?? null, problem: mine?.problem ?? null, stale: mine?.problem === "error" && mine.items !== null, reload };
}

export type YardTransferReach = {
  readonly canReceive: (transfer: YardTransferView) => boolean;
  readonly canCancel: (transfer: YardTransferView) => boolean;
  /** A pessoa trabalha no pátio de saída: só então a ficha abre para ela. */
  readonly reachesOrigin: (transfer: YardTransferView) => boolean;
  /** Não deu para saber em que pátios a pessoa trabalha: nenhum gesto aparece até reler. */
  readonly failed: boolean;
  readonly retry: () => void;
};

/**
 * Quem pode fechar a troca: a chegada é de quem movimenta veículos e trabalha no pátio de DESTINO; o cancelamento, de quem
 * autoriza saídas e trabalha no pátio de SAÍDA. O recorte de pátios vem da leitura que o servidor já faz para a abertura do
 * processo (id e nome, sem a chave do cadastro de pátios). O servidor confere os dois de novo.
 */
export function useYardTransferReach(context: ProcessesApiContext, enabled: boolean): YardTransferReach {
  const { can } = usePermissions();
  const mayReceive = can("impound:transition");
  const mayCancel = can("release:approve");
  const mayReadYards = can("impound:create");
  const wanted = enabled && mayReadYards && Boolean(context.tenantId);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ readonly context: ProcessesApiContext; readonly yardIds: ReadonlySet<string> | null } | null>(null);

  useEffect(() => {
    if (!wanted) return undefined;
    let active = true;
    getEntryOptions(context).then(
      (options) => active && setRead({ context, yardIds: new Set(options.yards.map((yard) => yard.id)) }),
      () => active && setRead({ context, yardIds: null }),
    );
    return () => {
      active = false;
    };
  }, [context, wanted, attempt]);

  return useMemo(() => {
    const mine = read?.context === context ? read : null;
    const reaches = (yardId: string) => mine?.yardIds?.has(yardId) ?? false;
    return {
      canReceive: (transfer) => mayReceive && reaches(transfer.toYardId),
      canCancel: (transfer) => mayCancel && reaches(transfer.fromYardId),
      reachesOrigin: (transfer) => reaches(transfer.fromYardId),
      failed: wanted && mine !== null && mine.yardIds === null,
      retry: () => setAttempt((value) => value + 1),
    };
  }, [context, mayCancel, mayReceive, read, wanted]);
}
