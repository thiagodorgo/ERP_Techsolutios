import { Gavel, LogOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Alert, Button, Input } from "../../../../components/ui";
import { AuctionActionError, recordEventLotResult, withdrawAuctionLot } from "../auction.service";
import type { AuctionApiContext, AuctionLotRow, AuctionOutcome, EventLotResultInput } from "../auction.types";
import { SaleForm } from "./SaleForm";

export type EventLotAccess = {
  readonly context: AuctionApiContext;
  readonly canRecordResult: boolean;
  readonly canWithdraw: boolean;
  /** Relê os veículos do leilão depois de um ato (ou de uma recusa por estado mudado). */
  readonly onChanged: () => void;
};

type Mode = "SOLD" | "DESERTED" | "NO_PAYMENT" | "withdraw";

const MODE_LABEL: Record<Mode, string> = { SOLD: "Arrematado", DESERTED: "Deserto", NO_PAYMENT: "Sem pagamento", withdraw: "Retirar do leilão" };

const DONE: Record<Mode, string> = {
  SOLD: "Arremate registrado. As diárias deste veículo pararam de contar no arremate.",
  DESERTED: "Veículo de volta ao pátio. As diárias voltam a contar.",
  NO_PAYMENT: "Veículo de volta ao pátio por falta de pagamento. As diárias voltam a contar.",
  withdraw: "Veículo retirado do leilão.",
};

/** Atos sobre UM veículo do leilão: registrar o resultado ou retirar o lote. Quem decide se cabe é o servidor. */
export function EventLotActions({ eventId, lot, access, onDone }: { readonly eventId: string; readonly lot: AuctionLotRow; readonly access: EventLotAccess; readonly onDone: (message: string) => void }) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Uma chave por abertura do veículo: o reenvio da mesma tentativa não vira um segundo ato.
  const actionId = useRef(crypto.randomUUID());
  const alive = useRef(true);
  const sending = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const choose = (next: Mode) => { setMode(next); setError(null); };

  async function run(done: Mode, act: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await act();
      // Resposta que chega depois de trocar de veículo, de leilão ou de organização é descartada.
      if (!alive.current) return;
      onDone(DONE[done]);
      access.onChanged();
    } catch (cause) {
      if (!alive.current) return;
      setError(cause instanceof AuctionActionError ? cause.message : "Sem conexão com o servidor. Confira o resultado antes de tentar de novo.");
    } finally {
      sending.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const record = (outcome: AuctionOutcome, input: Omit<EventLotResultInput, "lotId" | "outcome" | "clientActionId">) =>
    void run(outcome, () => recordEventLotResult(access.context, eventId, { ...input, roundNumber: undefined, custodySeq: lot.custodySeq, lotId: lot.id, outcome, clientActionId: actionId.current }));

  function submitSimple(outcome: "DESERTED" | "NO_PAYMENT") {
    record(outcome, {});
  }

  function submitWithdraw() {
    if (!reason.trim()) { setError("Informe o motivo da retirada."); return; }
    void run("withdraw", () => withdrawAuctionLot(access.context, eventId, lot.id, reason.trim()));
  }

  // A volta exige as mesmas permissões das rotas; o servidor escolhe a rodada.
  const results: readonly Mode[] = ["SOLD", ...((access.context.permissions ?? []).includes("auction:reclaim") ? ["DESERTED" as const] : []), "NO_PAYMENT"];
  const modes: Mode[] = [...(access.canRecordResult ? results.filter((result) => result !== "SOLD" || lot.conduct === "INTERNAL") : []), ...(access.canWithdraw ? (["withdraw"] as const) : [])];

  return (
    <div className="pat-ab-detail-content" aria-busy={busy || undefined}>
      <div className="pat-ab-detail-actions">
        {modes.map((item) => (
          <Button key={item} size="sm" variant={mode === item ? "primary" : "secondary"} aria-pressed={mode === item} disabled={busy} onClick={() => choose(item)}>
            {item === "withdraw" ? <LogOut size={14} aria-hidden /> : <Gavel size={14} aria-hidden />} {MODE_LABEL[item]}
          </Button>
        ))}
      </div>
      {mode === "SOLD" ? (
        <SaleForm defaultRound={0} busy={busy} error={error} onSubmit={(input) => record("SOLD", input)} />
      ) : null}
      {mode && mode !== "SOLD" ? (
        <>
          {error ? <div role="alert"><Alert title="Ação não concluída" tone="danger">{error}</Alert></div> : null}
          {mode === "withdraw" ? (
            <Input label="Motivo da retirada *" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
          ) : (
            <p>O veículo volta à custódia e as diárias voltam a contar a partir da volta, até o teto de 180. Confirma a volta ao pátio?</p>
          )}
          <div className="pat-ab-detail-actions">
            <Button size="sm" variant={mode === "withdraw" ? "danger" : "primary"} disabled={busy} onClick={() => (mode === "withdraw" ? submitWithdraw() : submitSimple(mode))}>
              {busy ? "Enviando…" : mode === "withdraw" ? "Confirmar retirada" : "Confirmar volta ao pátio"}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
