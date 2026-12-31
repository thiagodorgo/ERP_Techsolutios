import { useLayoutEffect, useRef, useState } from "react";
import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { StatePanel } from "../../../../components/patterns/StatePanel";
import { Alert, Button, Select } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import { recordResultBatch, type BatchResultLine, type BatchResultReceipt } from "../auction-result-import";
import { AuctionActionError } from "../auction.service";
import type { AuctionLotRow, SaleInput } from "../auction.types";
import type { EventLotAccess } from "./EventLotActions";
import { SaleForm } from "./SaleForm";

type State = { readonly kind: "editing"; readonly error?: string } | { readonly kind: "sending" } | { readonly kind: "receipt"; readonly receipt: BatchResultReceipt; readonly notice?: string } | { readonly kind: "forbidden" };
const columns: readonly DenseColumn<BatchResultLine>[] = [
  { key: "veiculo", header: "Veículo", render: (row) => row.vehicleLabel },
  { key: "rodada", header: "Rodada", tabular: true, render: (row) => row.roundNumber },
  { key: "valor", header: "Valor arrematado", tabular: true, align: "right", render: (row) => formatMoney(row.soldAmount) },
];
const receiptColumns: readonly DenseColumn<BatchResultReceipt["rows"][number]>[] = [
  { key: "veiculo", header: "Veículo", render: (row) => row.vehicleLabel },
  { key: "situacao", header: "Situação", render: (row) => row.label },
  { key: "motivo", header: "Conferência", render: (row) => row.message ?? "—" },
];

export function EventResultBatch({ eventId, lots, access }: { readonly eventId: string; readonly lots: readonly AuctionLotRow[]; readonly access: EventLotAccess }) {
  const required = ["screen:patios.auctions", "auction:record_result", "impound:transition"] as const;
  if (!access.canRecordResult || !required.every((key) => access.context.permissions?.includes(key))) return null;
  return <BatchForm key={JSON.stringify([eventId, access.context])} eventId={eventId} lots={lots} access={access} />;
}

function BatchForm({ eventId, lots, access }: { readonly eventId: string; readonly lots: readonly AuctionLotRow[]; readonly access: EventLotAccess }) {
  const [opened, setOpened] = useState(false);
  const [selected, setSelected] = useState("");
  const [lines, setLines] = useState<readonly BatchResultLine[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [state, setState] = useState<State>({ kind: "editing" });
  const actionId = useRef(crypto.randomUUID());
  const request = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const sending = useRef(false);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; request.current?.abort(); }; }, []);
  const busy = state.kind === "sending";
  const eligible = lots.filter((lot) => lot.conduct === "INTERNAL" && lot.status === "PLANNED" && !lot.withdrawnAt && !lot.processRestricted && !lines.some((line) => line.lotId === lot.id));
  const current = eligible.find((lot) => lot.id === selected) ?? eligible[0];
  const edit = (next: readonly BatchResultLine[]) => { setLines(next); setConfirmed(false); actionId.current = crypto.randomUUID(); setState({ kind: "editing" }); };
  function add(input: SaleInput) {
    if (!current || busy || lines.length >= 20) return;
    edit([...lines, { ...input, outcome: "SOLD", lotId: current.id, vehicleLabel: current.plate ?? current.vehicleLabel ?? "Veículo do lote" }]);
    setSelected("");
  }
  async function send() {
    if (!confirmed || lines.length === 0 || sending.current) return;
    sending.current = true; setConfirmed(false); setState({ kind: "sending" });
    const controller = new AbortController(); request.current = controller;
    try {
      const receipt = await recordResultBatch(access.context, eventId, lines, actionId.current, controller.signal);
      if (!alive.current) return;
      setState({ kind: "receipt", receipt });
      setLines(lines.filter((_line, index) => receipt.rows.some((row) => row.row === index + 1 && row.label === "Recusado")));
      actionId.current = crypto.randomUUID();
      try { await access.onChanged(); } catch { if (alive.current) setState({ kind: "receipt", receipt, notice: "Resultados recebidos. Recarregue a lista para conferir a situação dos veículos." }); }
    } catch (error) {
      if (!alive.current) return;
      setState(error instanceof AuctionActionError && error.status === 403 ? { kind: "forbidden" } : { kind: "editing", error: error instanceof AuctionActionError ? error.message : "O envio não pôde ser confirmado. Confira os resultados antes de reenviar a mesma seleção." });
    } finally { sending.current = false; if (request.current === controller) request.current = null; }
  }
  return <section className="leiloes-lote" aria-label="Resultados manuais em lote" aria-busy={busy || undefined}>
    <div className="pat-ab-detail-actions"><Button size="sm" variant="secondary" disabled={busy} aria-expanded={opened} onClick={() => setOpened(!opened)}>Registrar resultados em lote</Button></div>
    {opened ? <div className="pat-ab-detail-content">
      {state.kind === "forbidden" ? <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="A sua permissão para registrar resultados mudou. Recarregue a tela." /> : state.kind === "receipt" ? <>
        <p role="status">Recibo dos resultados: {state.receipt.accepted} confirmado(s), {state.receipt.rejected} recusado(s).</p>
        {state.notice ? <Alert tone="warning" title="Atualizar a lista">{state.notice}</Alert> : null}
        <DenseTable key={state.receipt.rows.map((row) => row.row).join("|")} columns={receiptColumns} rows={state.receipt.rows} keyForRow={(row) => String(row.row)} sort={null} onSort={() => undefined} />
        <div className="pat-ab-detail-actions"><Button size="sm" variant="secondary" onClick={() => edit(lines)}>{lines.length ? `Corrigir ${lines.length} resultado(s) recusado(s)` : "Nova seleção"}</Button></div>
      </> : <>
        <p className="rnota">Adicione até 20 arremates dos veículos carregados nesta lista. Nada é gravado antes da confirmação da seleção. Deserto e sem pagamento aguardam a liberação do retorno à custódia.</p>
        {state.kind === "editing" && state.error ? <div role="alert"><Alert tone="warning" title="Resultados não confirmados">{state.error}</Alert></div> : null}
        {current && lines.length < 20 ? <>
          <Select label="Veículo para adicionar" value={current.id} disabled={busy} onChange={(event) => setSelected(event.currentTarget.value)}>{eligible.map((lot) => <option key={lot.id} value={lot.id}>{lot.plate ?? lot.vehicleLabel ?? "Veículo do lote"}</option>)}</Select>
          <SaleForm key={current.id} defaultRound={1} busy={busy} error={null} onSubmit={add} submitLabel="Adicionar à seleção" />
        </> : <p className="rnota">{lines.length >= 20 ? "Seleção com 20 veículos. Confirme-a antes de preparar outra." : "Nenhum outro veículo disponível nas linhas carregadas. Use o carregamento da lista para ver os demais."}</p>}
        {lines.length > 0 ? <>
          <DenseTable key={lines.map((line) => line.lotId).join("|")} columns={columns} rows={lines} keyForRow={(row) => row.lotId} sort={null} onSort={() => undefined} expandedKey={expanded} onRowClick={(row) => setExpanded(expanded === row.lotId ? null : row.lotId)} renderDetail={(row) => <div className="pat-ab-detail-actions"><Button size="sm" variant="secondary" disabled={busy} onClick={() => { edit(lines.filter((line) => line.lotId !== row.lotId)); setExpanded(null); }}>Retirar da seleção</Button></div>} />
          <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.currentTarget.checked)} /> Conferi os {lines.length} resultado(s) da seleção.</label>
          <div className="pat-ab-detail-actions"><Button size="sm" disabled={!confirmed || busy} onClick={() => { void send(); }}>{busy ? "Registrando seleção…" : "Confirmar resultados da seleção"}</Button></div>
        </> : null}
      </>}
    </div> : null}
  </section>;
}
