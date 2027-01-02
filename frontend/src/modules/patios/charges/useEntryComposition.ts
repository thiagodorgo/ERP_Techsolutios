import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { usePermissions } from "../../../providers/PermissionProvider";
import { ApiError } from "../../../services/api/client";
import { getEntryChargeOptions, getEntryComposition, registerEntryComposition } from "./charges.service";
import type {
  ChargeStatementView,
  ChargesApiContext,
  EntryChargeOption,
  EntryCompositionBody,
  EntryCompositionReceiptView,
  EntryCompositionResult,
} from "./charges.types";

export type EntryCompositionError = { readonly message: string; readonly itemIndex?: number };

function entryErrorMessage(reason: string | undefined): string {
  switch (reason) {
    case "no_current_tariff": return "Não há tarifa vigente para este serviço.";
    case "billing_mode_unset": return "O serviço não tem modalidade de cobrança configurada.";
    case "quantity_below_allowance": return "A quantidade informada está abaixo da franquia configurada.";
    case "quantity_above_cap": return "A quantidade informada ultrapassa o limite configurado.";
    case "zero_quantity": return "Informe uma quantidade maior que zero.";
    case "invalid_exemption_reason": return "Informe um motivo de isenção entre 5 e 500 caracteres.";
    case "exemption_with_items": return "Escolha itens ou isenção, não os dois.";
    case "entry_amount_forbidden": return "O seu perfil usa o preço da tarifa neste serviço.";
    case "no_charge_items": return "Inclua pelo menos um item ou registre uma isenção.";
    case "entry_composition_already_registered": return "A composição da entrada já foi registrada.";
    case "removal_already_charged": return "A remoção deste veículo já foi lançada. Atualize a página para ver a guia.";
    case "process_left_custody": return "O veículo já saiu do pátio. Não é possível lançar itens da entrada.";
    case "entry_exempted": return "A entrada foi registrada com isenção. A remoção não é cobrada.";
    case "legacy_billed_period_unconfirmed": return "Confira o período cobrado no sistema antigo antes de lançar a remoção.";
    case "legacy_removal_needs_check_correction": return "Corrija a conferência do sistema antigo antes de lançar a remoção.";
    case "legacy_removal_settled_in_legacy": return "O reboque deste veículo já foi recebido no sistema antigo.";
    default: return "Não foi possível registrar a composição da entrada.";
  }
}

const REMOVAL_LAUNCH_STATUSES: ReadonlySet<string> = new Set([
  "ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "JUDICIAL_HOLD", "AUCTION_ELIGIBLE",
]);

/** Recebido sem a remoção: a ficha ainda oferece o lançamento enquanto o veículo está no pátio. O servidor decide. */
export function canLaunchMissingRemoval(status: string | undefined, statement: ChargeStatementView | null): boolean {
  if (!status || !REMOVAL_LAUNCH_STATUSES.has(status) || !statement) return false;
  if (statement.lines.some((line) => line.kind === "REMOVAL")) return false;
  return statement.legacyRemovalState === undefined || statement.legacyRemovalState === "not_applicable";
}

export function newEntryClientActionId(): string | null {
  return globalThis.crypto?.randomUUID?.() ?? null; // M03-03e-b uuid
}

export function useEntryComposition(
  context: ChargesApiContext,
  processId: string | undefined,
  onSubmitted?: () => Promise<void> | void,
) {
  const { can } = usePermissions();
  const canRead = (can("charging:read") || can("charging:entry_items")) && can("screen:impound_charges");
  const canCreate = can("charging:entry_items") && can("screen:impound_charges"); // M03-03e-b entry create
  // Isentar e digitar valor são de quem lança cobrança; quem só lança os itens da entrada usa o preço da tarifa.
  const canPrice = can("charging:create");
  const stableContext = useMemo(() => context, [context]);
  const [options, setOptions] = useState<readonly EntryChargeOption[]>([]);
  const [receipt, setReceipt] = useState<EntryCompositionReceiptView | null>(null);
  const [result, setResult] = useState<EntryCompositionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<EntryCompositionError | null>(null);
  const requestSequence = useRef(0);
  const pendingRef = useRef<{ readonly bodyKey: string; readonly clientActionId: string } | null>(null);
  const inFlightRef = useRef(false);

  const reload = useCallback(async () => {
    if (!processId || !canRead) return;
    const sequence = ++requestSequence.current;
    setLoading(true);
    setError(null);
    try {
      const [nextReceipt, nextOptions] = await Promise.all([
        getEntryComposition(stableContext, processId),
        canCreate ? getEntryChargeOptions(stableContext, processId) : Promise.resolve([]),
      ]);
      if (sequence !== requestSequence.current) return;
      setReceipt(nextReceipt);
      setOptions(nextOptions);
    } catch {
      if (sequence === requestSequence.current) setError({ message: "Não foi possível carregar a composição da entrada." });
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [canCreate, canRead, processId, stableContext]);

  useEffect(() => { void reload(); }, [reload]);

  const submit = useCallback(async (input: Omit<EntryCompositionBody, "clientActionId">): Promise<boolean> => {
    if (!processId || !canCreate || inFlightRef.current) return false;
    const bodyKey = JSON.stringify(input);
    const pending = pendingRef.current;
    const clientActionId = pending && pending.bodyKey === bodyKey ? pending.clientActionId : newEntryClientActionId(); // M03-03e-b origin key
    if (!clientActionId) {
      setError({ message: "Este navegador não conseguiu criar uma chave segura. Atualize a página e tente novamente." });
      return false;
    }
    pendingRef.current = { bodyKey, clientActionId };
    inFlightRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const nextResult = await registerEntryComposition(stableContext, processId, { ...input, clientActionId });
      setResult(nextResult);
      pendingRef.current = null;
      // A guia não espera a releitura da composição: com a rede lenta ela seguia em zero ao lado do lançamento já gravado.
      await Promise.all([reload(), onSubmitted?.()]);
      return true;
    } catch (caught) {
      if (caught instanceof ApiError) {
        pendingRef.current = null;
        setError({ message: entryErrorMessage(caught.reason), itemIndex: caught.details?.itemIndex });
      } else {
        setError({ message: "A conexão falhou. Tente novamente; o mesmo envio será retomado com segurança." });
      }
      return false;
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  }, [canCreate, onSubmitted, processId, reload, stableContext]);

  return { receipt, result, options, loading, saving, error, canRead, canCreate, canPrice, submit, retry: reload };
}
