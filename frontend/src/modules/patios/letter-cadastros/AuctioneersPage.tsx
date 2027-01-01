import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { Alert, Button, Card, Input, Modal, Select } from "../../../components/ui";
import { PageHeader } from "../../../components/patterns";
import { StatePanel } from "../../../components/patterns/StatePanel";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import type { AuctionApiContext } from "../auction/auction.types";
import { assignAuctioneer, auctioneerBranches, deactivateAuctioneer, listAuctioneers, saveAuctioneer, type Auctioneer, type AuctioneerFields } from "./auctioneers.service";

// Modelo: letter-cadastros/components/SealFormModal.tsx (lista e cadastro no mesmo contexto).
export function AuctioneersPage() {
  const { session } = useAuth();
  const { can } = usePermissions();
  const { activeContext } = useTenantContext();
  const context = useMemo<AuctionApiContext>(() => ({ tenantId: activeContext?.tenantId, token: session?.accessToken, role: activeContext?.role, permissions: activeContext?.permissions }), [activeContext, session?.accessToken]);
  return <AuctioneerList key={JSON.stringify(context)} context={context} canRead={can("impound:read")} canWrite={can("impound:update")} />;
}

function AuctioneerList({ context, canRead, canWrite }: { context: AuctionApiContext; canRead: boolean; canWrite: boolean }) {
  const [params] = useSearchParams();
  const edictId = params.get("edital");
  const [notice, setNotice] = useState<string | null>(null);
  const [rows, setRows] = useState<Auctioneer[] | null>(null);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editing, setEditing] = useState<Auctioneer | "new" | null>(null);
  const [deactivating, setDeactivating] = useState<Auctioneer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!canRead) return;
    const request = new AbortController();
    setError(null);
    void listAuctioneers(context, request.signal).then((items) => { if (!request.signal.aborted) setRows(items); })
      .catch(() => { if (!request.signal.aborted) setError("Não foi possível carregar os leiloeiros. Tente novamente."); });
    if (canWrite) void auctioneerBranches(context, request.signal).then((items) => { if (!request.signal.aborted) setBranches(items); }).catch(() => { if (!request.signal.aborted) setBranches([]); });
    return () => request.abort();
  }, [context, revision, canRead, canWrite]);
  const columns: readonly DenseColumn<Auctioneer>[] = [
    { key: "name", header: "Leiloeiro", render: (row) => row.name },
    { key: "registration", header: "Matrícula", render: (row) => row.registrationNumber ?? "—" },
    { key: "status", header: "Situação", render: (row) => row.status === "ACTIVE" ? "Ativo" : "Inativo" },
  ];
  if (!canRead) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não permite consultar leiloeiros." />;
  async function disable() {
    if (!deactivating || busy) return;
    setBusy(true); setError(null);
    try { await deactivateAuctioneer(context, deactivating.id); setDeactivating(null); setRevision((value) => value + 1); }
    catch { setError("Não foi possível desativar o leiloeiro. Confira sua permissão e tente novamente."); }
    finally { setBusy(false); }
  }
  async function linkToEdict(row: Auctioneer) {
    if (!edictId || !canWrite || busy) return;
    setBusy(true); setError(null); setNotice(null);
    try { await assignAuctioneer(context, edictId, row.id); setNotice("Leiloeiro vinculado ao edital. Volte ao dossiê para conferir o termo."); }
    catch { setError("Não foi possível vincular. Confira seu alcance sobre o edital e o leiloeiro e tente novamente."); }
    finally { setBusy(false); }
  }
  return <div className="pat-page">
    <PageHeader kicker="PÁTIOS" title="Leiloeiros" subtitle="Cadastro dos leiloeiros que recebem os veículos para leilão." actions={<div className="pat-ab-detail-actions"><Link className="pat-btn" to="/patios/leiloes">Voltar aos leilões</Link>{canWrite && branches.length > 0 ? <Button onClick={() => setEditing("new")}>Cadastrar leiloeiro</Button> : null}</div>} />
    <Card><div className="pat-ab-detail-content">
    {edictId ? <p>Escolha o leiloeiro responsável pelo edital que você abriu no dossiê.</p> : null}
    {notice ? <Alert tone="info" title="Vínculo registrado">{notice}</Alert> : null}
    {error ? <Alert tone="danger" title="Não foi possível concluir">{error}<Button variant="secondary" onClick={() => setRevision((value) => value + 1)}>Tentar novamente</Button></Alert> : null}
    {rows === null ? <p role="status">Carregando leiloeiros…</p> : rows.length === 0 ? <StatePanel tone="empty" embedded title="Nenhum leiloeiro cadastrado" detail="Cadastre o leiloeiro para preparar o envio dos veículos." /> : <DenseTable columns={columns} rows={rows} keyForRow={(row) => row.id} sort={null} onSort={() => undefined} expandedKey={expanded} onRowClick={(row) => setExpanded(expanded === row.id ? null : row.id)} renderDetail={(row) => <div className="pat-ab-detail-content">{row.email !== undefined ? <p>{row.email ?? "E-mail não informado"}</p> : null}<div className="pat-ab-detail-actions">{canWrite && edictId && row.status === "ACTIVE" ? <Button variant="secondary" disabled={busy} onClick={() => void linkToEdict(row)}>Vincular ao edital</Button> : null}{canWrite && row.canEdit ? <><Button variant="secondary" onClick={() => setEditing(row)}>Editar</Button>{row.status === "ACTIVE" ? <Button variant="danger" onClick={() => setDeactivating(row)}>Desativar</Button> : null}</> : null}</div></div>} />}
    {editing ? <AuctioneerForm key={editing === "new" ? "new" : editing.id} context={context} value={editing === "new" ? null : editing} branches={branches} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setRevision((value) => value + 1); }} /> : null}
    {deactivating ? <Modal title="Desativar leiloeiro" open onClose={() => { if (!busy) setDeactivating(null); }}><p>Desativar {deactivating.name}? Ele deixará de aparecer para novos envios.</p><div className="pat-ab-detail-actions"><Button variant="secondary" disabled={busy} onClick={() => setDeactivating(null)}>Cancelar</Button><Button variant="danger" disabled={busy} onClick={() => void disable()}>Desativar leiloeiro</Button></div></Modal> : null}
    </div></Card>
  </div>;
}

function AuctioneerForm({ context, value, branches, onClose, onSaved }: { context: AuctionApiContext; value: Auctioneer | null; branches: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const [fields, setFields] = useState<AuctioneerFields>({ name: value?.name ?? "", registration_number: value?.registrationNumber ?? "", email: value?.email ?? "", branch_id: value?.branchId ?? (branches.length === 1 ? branches[0]!.id : "") });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = (key: keyof AuctioneerFields, text: string) => setFields((current) => ({ ...current, [key]: text }));
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError(null);
    try { await saveAuctioneer(context, fields, value?.id); onSaved(); }
    catch { setError("Não foi possível salvar. Confira nome, matrícula, e-mail e filial, além do seu alcance para editar."); }
    finally { setBusy(false); }
  }
  return <Modal title={value ? "Editar leiloeiro" : "Cadastrar leiloeiro"} size="lg" open onClose={() => { if (!busy) onClose(); }}><form className="leiloes-form" onSubmit={(event) => void submit(event)}>
    <div className="leiloes-form__grade-janela"><Input label="Nome do leiloeiro *" value={fields.name} required onChange={(event) => field("name", event.target.value)} /><Input label="Matrícula *" value={fields.registration_number} required onChange={(event) => field("registration_number", event.target.value)} /><Input label="E-mail para envio" type="email" value={fields.email} onChange={(event) => field("email", event.target.value)} /><Select label="Filial *" value={fields.branch_id} required disabled={Boolean(value)} onChange={(event) => field("branch_id", event.target.value)}><option value="">Escolha a filial</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</Select></div>
    {error ? <Alert tone="danger" title="Cadastro não salvo">{error}</Alert> : null}<footer className="leiloes-form__footer"><Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancelar</Button><Button type="submit" disabled={busy}>{busy ? "Salvando…" : "Salvar leiloeiro"}</Button></footer>
  </form></Modal>;
}
