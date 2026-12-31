import { useCallback, useEffect, useRef, useState } from "react";
import { DenseListPagination, DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { Alert, Button, Card, Input, Modal, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { accountingError, accountingInputCents, getAuctionAccounting, receiveAuctionAccounting, type AccountingReceipt, type AccountingView } from "../auction-accounting.service";
import type { AuctionApiContext } from "../auction.types";
import { formatDateTimeBr } from "../pages/views/leiloes.shared";

const money = (value: number, currency: string) => new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(value / 100);

// Tela irmã: painéis de retirada e suas janelas. Os saldos vêm prontos do servidor.
function AccountingBody({ context, processId, canReceive, onChanged }: { readonly context: AuctionApiContext; readonly processId: string; readonly canReceive: boolean; readonly onChanged: () => Promise<void> }) {
  const [view, setView] = useState<AccountingView | null>(null), [readError, setReadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true), [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const [reference, setReference] = useState(""), [value, setValue] = useState(""), [receivedOn, setReceivedOn] = useState(""), [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null), [page, setPage] = useState(1);
  const generation = useRef(0), alive = useRef(true), running = useRef(false), action = useRef(crypto.randomUUID()), opener = useRef<HTMLButtonElement | null>(null);
  const load = useCallback(async () => {
    const ticket = ++generation.current; setLoading(true); setReadError(null);
    try { const next = await getAuctionAccounting(context, processId); if (alive.current && ticket === generation.current) { setView(next); setReceivedOn((current) => current || next.defaultReceivedOn); } }
    catch (error) { if (alive.current && ticket === generation.current) setReadError(accountingError(error)); }
    finally { if (alive.current && ticket === generation.current) setLoading(false); }
  }, [context, processId]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; generation.current++; }; }, [load]);
  const changed = () => { action.current = crypto.randomUUID(); setProblem(null); };
  function close() { if (!running.current) { setOpen(false); opener.current?.focus(); } }
  async function submit() {
    if (running.current) return;
    const amount = accountingInputCents(value);
    if (!reference.trim() || amount === null || !receivedOn) { setProblem("Confira a referência, o valor recebido e a data."); return; }
    const ticket = ++generation.current; running.current = true; setBusy(true); setProblem(null);
    try {
      await receiveAuctionAccounting(context, processId, { client_action_id: action.current, statement_reference: reference.trim(), received_cents: amount, received_at: receivedOn, ...(note.trim() ? { note: note.trim() } : {}) });
    } catch (error) {
      if (alive.current && ticket === generation.current) setProblem(accountingError(error));
      return;
    } finally { running.current = false; if (alive.current) setBusy(false); }
    if (!alive.current || ticket !== generation.current) return;
    setOpen(false); setNotice("Prestação de contas registrada. A diferença continua anotada como dívida.");
    setReference(""); setValue(""); setNote(""); action.current = crypto.randomUUID(); opener.current?.focus();
    await load();
    try { await onChanged(); } catch { if (alive.current) setReadError("O repasse foi registrado. Atualize a ficha para conferir os demais dados."); }
  }
  const columns: DenseColumn<AccountingReceipt>[] = [
    { key: "reference", header: "Prestação", width: "28%", render: (row) => row.statementReference },
    { key: "received", header: "Recebido", width: "22%", render: (row) => money(row.receivedCents, view?.currency ?? "BRL") },
    { key: "remaining", header: "Dívida após o repasse", width: "22%", render: (row) => money(row.remainingDebtCents, view?.currency ?? "BRL") },
    { key: "date", header: "Recebimento", width: "28%", render: (row) => formatDateTimeBr(row.receivedAt) },
  ];
  return <Card title="Prestação de contas do leiloeiro">
    <p>O leiloeiro faz a divisão. Registre somente o que chegou ao pátio; o valor que faltou continua devido.</p>
    {notice ? <p role="status">{notice}</p> : null}
    {loading && !view ? <Skeleton lines={2} /> : null}
    {readError ? <Alert title="Confira a prestação de contas" tone="warning">{readError} <Button type="button" variant="secondary" onClick={() => void load()}>Atualizar prestação</Button></Alert> : null}
    {view ? <>
      <p>Dívida pendente: <strong>{money(view.dueCents, view.currency)}</strong></p>
      {!view.accountConfigured ? <Alert title="Conta do pátio pendente" tone="warning">Cadastre ou confira a conta financeira do pátio antes de registrar o repasse.</Alert> : null}
      {canReceive && view.canReceive && !readError && !loading ? <Button type="button" variant="secondary" onClick={(event) => { opener.current = event.currentTarget; setProblem(null); setOpen(true); }}>Registrar repasse</Button> : null}
      {view.receipts.length ? <>
        <DenseTable columns={columns} rows={view.receipts.slice((page - 1) * 25, page * 25)} keyForRow={(row) => row.id} sort={null} onSort={() => undefined} />
        <DenseListPagination page={page} pageSize={25} pageSizeOptions={[25]} total={view.receipts.length} totalPages={Math.max(1, Math.ceil(view.receipts.length / 25))} pageStart={(page - 1) * 25 + 1} pageEnd={Math.min(page * 25, view.receipts.length)} onPageChange={setPage} onPageSizeChange={() => undefined} />
      </> : <p>Nenhuma prestação registrada neste processo.</p>}
    </> : null}
    {open ? <Modal open title="Registrar repasse do leiloeiro" onClose={close}>
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }} className="rp-janela">
        <div className="rp-janela__corpo">
          {problem ? <Alert title="Repasse não confirmado" tone="warning">{problem}</Alert> : null}
          <Input disabled={busy} label="Referência da prestação *" value={reference} onChange={(event) => { setReference(event.target.value); changed(); }} maxLength={120} required />
          <Input disabled={busy} label="Valor recebido *" value={value} onChange={(event) => { setValue(event.target.value); changed(); }} inputMode="decimal" placeholder="0,00" required />
          <Input disabled={busy} label="Data do recebimento *" type="date" value={receivedOn} onChange={(event) => { setReceivedOn(event.target.value); changed(); }} required />
          <label className="ui-field"><span>Observação</span><textarea className="ui-input" rows={3} disabled={busy} value={note} onChange={(event) => { setNote(event.target.value); changed(); }} maxLength={1000} /></label>
        </div>
        <footer className="rp-janela__rodape"><Button type="button" variant="secondary" disabled={busy} onClick={close}>Cancelar</Button><Button type="submit" disabled={busy}>{busy ? "Registrando…" : "Registrar repasse"}</Button></footer>
      </form>
    </Modal> : null}
  </Card>;
}
export function AuctionAccountingPanel({ context, processId, status, onChanged }: { readonly context: AuctionApiContext; readonly processId: string; readonly status: string; readonly onChanged: () => Promise<void> }) {
  const { can } = usePermissions();
  if (!can("impound:read") || !can("charging:read") || !can("charging:settle") || !["AUCTION_CLOSED", "TRANSFERRED_OUT"].includes(status)) return null;
  return <AccountingBody context={context} processId={processId} canReceive={can("impound:transition")} onChanged={onChanged} />;
}
