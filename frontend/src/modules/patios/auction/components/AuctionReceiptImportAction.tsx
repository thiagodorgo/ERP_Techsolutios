import { ClipboardCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DenseListPagination, DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { Alert, Button, Chip, Modal, Select, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { getReceiptImport, listReceiptImports, pastedReceiptRows, receiptRowReason, submitReceiptImport, type ReceiptImportBatch, type ReceiptImportRecent, type ReceiptImportRow } from "../auction-receipt-import.service";
import type { AuctionApiContext } from "../auction.types";
import { formatDateTimeBr } from "../pages/views/leiloes.shared";

// Tela irmã: janelas de retorno, com lista densa e detalhe da linha. Nenhuma alteração no shell.
function ReceiptImportWindow({ context, onClose }: { readonly context: AuctionApiContext; readonly onClose: () => void }) {
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null), [recentError, setRecentError] = useState<string | null>(null);
  const [batch, setBatch] = useState<ReceiptImportBatch | null>(null), [recent, setRecent] = useState<readonly ReceiptImportRecent[]>([]);
  const [page, setPage] = useState(1), [expanded, setExpanded] = useState<string | null>(null);
  const action = useRef<string>(crypto.randomUUID()), generation = useRef(0), running = useRef(false);
  const errorText = (cause: unknown) => cause instanceof Error ? cause.message : "Não foi possível concluir. Tente novamente.";
  async function loadRecent() {
    const current = ++generation.current; setLoading(true); setRecentError(null);
    try { const next = await listReceiptImports(context); if (current === generation.current) setRecent(next); }
    catch (cause) { if (current === generation.current) setRecentError(errorText(cause)); }
    finally { if (current === generation.current) setLoading(false); }
  }
  useEffect(() => { void loadRecent(); return () => { generation.current++; }; }, []);
  async function resume(id: string) {
    if (!id || running.current) return;
    running.current = true; setBusy(true); setError(null);
    try { const saved = await getReceiptImport(context, id); setBatch(saved); action.current = saved.clientActionId; setPage(1); setExpanded(null); }
    catch (cause) { setError(errorText(cause)); }
    finally { running.current = false; setBusy(false); }
  }
  async function submit() {
    if (running.current) return;
    const rows = batch ? batch.rows.map((row) => ({ plate: row.plate, ar_number: row.arNumber, returned_at: row.returnedAt, result: row.result, note: row.note })) : pastedReceiptRows(text);
    if (!rows.length || rows.length > 200) { setError("Cole de 1 a 200 avisos de recebimento."); return; }
    running.current = true; setBusy(true); setError(null);
    try { setBatch(await submitReceiptImport(context, action.current, rows)); setPage(1); setExpanded(null); await loadRecent(); }
    catch (cause) { setError(errorText(cause)); }
    finally { running.current = false; setBusy(false); }
  }
  const columns: DenseColumn<ReceiptImportRow>[] = [
    { key: "line", header: "Linha", width: "10%", render: (row) => String(row.line) },
    { key: "plate", header: "Placa", width: "20%", render: (row) => row.plate || "Não informada" },
    { key: "ar", header: "Aviso de recebimento", render: (row) => row.arNumber || "Não informado" },
    { key: "status", header: "Situação", width: "25%", render: (row) => <Chip tone={row.status === "WAITING" ? "warning" : "success"}>{row.status === "WAITING" ? "Em espera" : row.status === "REPLAYED" ? "Já registrado" : "Registrado"}</Chip> },
  ];
  const visible = batch?.rows.slice((page - 1) * 25, page * 25) ?? [];
  return <Modal title="Avisos de recebimento em massa" open size="lg" onClose={() => { if (!running.current) onClose(); }}>
    <form className="rp-janela" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="rp-janela__campos">
        {error ? <div role="alert" className="rp-janela__largo"><Alert title="Não foi possível concluir" tone="danger">{error}</Alert></div> : null}
        <p className="rp-janela__largo">Informe placa, número do AR, data do recebimento, resultado e observação. Separe as colunas por tabulação ou ponto e vírgula. Resultados: Entregue, Recusado, Ausente, Endereço incorreto ou Outro.</p>
        {loading ? <Skeleton lines={1} /> : null}
        {recentError ? <Alert title="Últimos envios indisponíveis" tone="warning">{recentError}<Button type="button" variant="secondary" onClick={() => void loadRecent()}>Tentar novamente</Button></Alert> : null}
        {recent.length ? <Select label="Retomar um processamento seu" value={batch?.id ?? ""} disabled={busy} onChange={(event) => void resume(event.target.value)}><option value="">Novo processamento</option>{recent.map((item) => <option key={item.id} value={item.id}>{formatDateTimeBr(item.createdAt)} · {item.waiting} em espera</option>)}</Select> : <p>Nenhum processamento anterior disponível.</p>}
        {!batch ? <label className="ui-field rp-janela__largo"><span>Dados dos avisos de recebimento *</span><textarea className="ui-input" rows={6} value={text} maxLength={100000} required onChange={(event) => { setText(event.target.value); action.current = crypto.randomUUID(); }} placeholder="ABC1D23;AR-EXEMPLO;20/12/2026;Entregue" /></label> : null}
        {batch?.interrupted ? <Alert title="Processamento interrompido" tone="warning">As linhas confirmadas foram preservadas. Confira a espera e tente processar novamente.</Alert> : null}
        {batch ? <div className="rp-janela__largo" aria-live="polite">
          <DenseTable columns={columns} rows={visible} keyForRow={(row) => String(row.line)} sort={null} onSort={() => undefined} expandedKey={expanded} onRowClick={(row) => setExpanded(expanded === String(row.line) ? null : String(row.line))} renderDetail={(row) => <p>{row.status === "WAITING" ? receiptRowReason(row.reason) : "Aviso de recebimento registrado. O envio repetido não cria outro retorno."}</p>} />
          <DenseListPagination page={page} pageSize={25} pageSizeOptions={[25]} total={batch.rows.length} totalPages={Math.max(1, Math.ceil(batch.rows.length / 25))} pageStart={(page - 1) * 25 + 1} pageEnd={(page - 1) * 25 + visible.length} onPageChange={setPage} onPageSizeChange={() => undefined} />
        </div> : null}
      </div>
      <footer className="rp-janela__rodape">
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Fechar</Button>
        {batch ? <Button type="button" variant="secondary" disabled={busy} onClick={() => { setBatch(null); setText(""); action.current = crypto.randomUUID(); }}>Novo processamento</Button> : null}
        <Button type="submit" disabled={busy || (batch !== null && !batch.rows.some((row) => row.status === "WAITING"))}>{busy ? "Processando…" : batch ? "Conferir a espera novamente" : "Registrar recebimentos"}</Button>
      </footer>
    </form>
  </Modal>;
}

export function AuctionReceiptImportAction({ context }: { readonly context: AuctionApiContext }) {
  const { can } = usePermissions(); const [open, setOpen] = useState(false); const opener = useRef<HTMLButtonElement>(null);
  if (!can("impound:notify") || !can("impound:read")) return null;
  return <><button type="button" className="pat-btn" onClick={(event) => { opener.current = event.currentTarget; setOpen(true); }}><ClipboardCheck size={15} aria-hidden />Recebimentos de AR</button>{open ? <ReceiptImportWindow context={context} onClose={() => { setOpen(false); opener.current?.focus(); }} /> : null}</>;
}
