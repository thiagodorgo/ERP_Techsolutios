// B-LEG-M08-04 — Pessoas possivelmente duplicadas (vista `/cadastros/pessoas?vista=duplicadas`). Nasce da tela-modelo de Pessoas (mesmo cabeçalho, mesmos
// indicadores clicáveis, mesma lista densa de uma linha que abre o detalhe embaixo — D-PADRAO-BLOCOS-CLICAVEIS).
// A sugestão é só sugestão: nada funde sozinho. Fundir pede motivo; toda fusão pode ser desfeita, também com motivo.
// Os nomes e documentos chegam mascarados; o dado completo continua só pela tela de Pessoas, com finalidade.
import { GitMerge, RefreshCw, Undo2, UserSearch } from "lucide-react";
import type { CSSProperties } from "react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader } from "../../../../components/patterns";
import { Alert, Button, Card, EmptyState, Input, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { mergeParties, unmergeParty } from "../parties.service";
import type { Party, PartyActiveMerge, PartyDuplicatePair, PartyDuplicateSignal } from "../parties.types";
import { useDuplicates } from "../useDuplicates";

type View = "pending" | "merged";

const stack: CSSProperties = { display: "grid", gap: "var(--space-12)" };
const sideBySide: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: "var(--space-16)", padding: "var(--space-16)" };
const actions: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap", padding: "0 var(--space-16) var(--space-16)" };

export const SIGNAL_LABEL: Record<PartyDuplicateSignal, string> = {
  same_name: "mesmo nome",
  same_phone: "mesmo telefone",
  same_email: "mesmo e-mail",
  same_address: "mesmo CEP e número",
};

export function signalText(signals: readonly PartyDuplicateSignal[]): string {
  return signals.map((signal) => SIGNAL_LABEL[signal]).join(" · ");
}

function documentText(party: Party | null): string {
  if (!party) return "—";
  return party.document ?? "Sem documento";
}

function pairKey(pair: PartyDuplicatePair): string {
  return `${pair.target.id}:${pair.merged.id}`;
}

export function DuplicadasPage() {
  const { can } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const partyId = searchParams.get("pessoa") ?? undefined;
  const [view, setView] = useState<View>("pending");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const query = useMemo(() => ({ page, pageSize, ...(partyId ? { partyId } : {}) }), [page, pageSize, partyId]);
  const { queue, merges, loading, error, refresh, context } = useDuplicates(query);
  const allowed = can("parties:merge");

  async function runMerge(pair: PartyDuplicatePair, reason: string) {
    setActionError(null);
    try {
      await mergeParties(context, { targetPartyId: pair.target.id, mergedPartyId: pair.merged.id, reason });
      setOpenKey(null);
      setNotice("Cadastros unidos. A fusão pode ser desfeita na lista de fundidas.");
      await refresh();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Não foi possível unir os cadastros.");
    }
  }

  async function runUnmerge(item: PartyActiveMerge, reason: string) {
    if (!item.merged) return;
    setActionError(null);
    try {
      await unmergeParty(context, item.merged.id, reason);
      setOpenKey(null);
      setNotice("Fusão desfeita. Os dois cadastros voltaram como eram antes.");
      await refresh();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Não foi possível desfazer a fusão.");
    }
  }

  function chooseView(next: View) {
    setView(next);
    setOpenKey(null);
  }

  if (!allowed) {
    return (
      <section className="page-stack work-orders-page">
        <PageHeader kicker="CADASTROS" title="Pessoas possivelmente duplicadas" subtitle="Conferência de cadastros parecidos." />
        <EmptyState title="Acesso não permitido" detail="Seu perfil não pode unir cadastros de pessoas. Peça a quem administra a organização." />
      </section>
    );
  }

  const pairColumns: readonly DenseColumn<PartyDuplicatePair>[] = [
    { key: "target", header: "Cadastro que fica", render: (pair) => <strong>{pair.target.displayName}</strong> },
    { key: "targetDocument", header: "Documento", render: (pair) => documentText(pair.target) },
    { key: "merged", header: "Cadastro parecido", render: (pair) => pair.merged.displayName },
    { key: "signals", header: "Por que parece", render: (pair) => <span title={signalText(pair.signals)}>{signalText(pair.signals)}</span> },
  ];
  const mergeColumns: readonly DenseColumn<PartyActiveMerge>[] = [
    { key: "target", header: "Cadastro que ficou", render: (item) => <strong>{item.target?.displayName ?? "—"}</strong> },
    { key: "merged", header: "Cadastro unido", render: (item) => item.merged?.displayName ?? "—" },
    { key: "reason", header: "Motivo", render: (item) => <span title={item.reason}>{item.reason}</span> },
    { key: "when", header: "Quando", render: (item) => formatDate(item.createdAt) },
  ];
  const totalPages = Math.max(1, Math.ceil(queue.total / pageSize));
  const pageStart = queue.total ? (page - 1) * pageSize + 1 : 0;
  const pageEnd = Math.min(page * pageSize, queue.total);

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="CADASTROS"
        title="Pessoas possivelmente duplicadas"
        subtitle="Mesmo nome com o mesmo telefone, e-mail ou endereço, e documento faltando de um lado. Nada é unido sem a sua conferência."
        actions={
          <Link className="pat-btn" to="/cadastros/pessoas">
            Voltar para Pessoas
          </Link>
        }
      />
      {notice ? <Alert title="Feito" tone="info">{notice}</Alert> : null}
      {actionError ? <Alert title="Ação não concluída" tone="danger">{actionError}</Alert> : null}
      {error ? (
        <Alert title="Não foi possível carregar" tone="warning">
          {error}{" "}
          <Button size="sm" variant="secondary" onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden /> Tentar novamente
          </Button>
        </Alert>
      ) : null}
      {queue.truncated ? (
        <Alert title="Lista parcial" tone="info">
          A organização tem muitos nomes repetidos; a lista mostra os primeiros. Unir ou descartar os de cima libera os demais.
        </Alert>
      ) : null}
      <div className="pat-kpi-row pat-kpi-row--4" data-kpi-duplicadas="">
        <KpiStatCard icon={UserSearch} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={queue.pending} label="Possivelmente duplicadas" hint="sugestões para conferir" onClick={() => chooseView("pending")} pressed={view === "pending"} />
        <KpiStatCard icon={GitMerge} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={merges.length} label="Unidas recentemente" hint="podem ser desfeitas" onClick={() => chooseView("merged")} pressed={view === "merged"} />
      </div>
      {partyId ? (
        <div className="pat-filtro-chip-bar">
          <span className="pat-filtro-chip">
            Filtro: parecidas com a pessoa escolhida{" "}
            <button type="button" aria-label="Tirar o filtro" onClick={() => { setSearchParams({ vista: "duplicadas" }); setPage(1); }}>
              ×
            </button>
          </span>
        </div>
      ) : null}
      {view === "pending" ? (
        <Card title="Sugestões para conferir" action={<span>{queue.total} par(es)</span>}>
          {loading && queue.rows.length === 0 ? <Skeleton lines={6} /> : null}
          {!loading && !error && queue.rows.length === 0 ? (
            <EmptyState title="Nenhuma pessoa parecida" detail={partyId ? "Esta pessoa não tem cadastro parecido na organização." : "Não há cadastros parecidos para conferir agora."} />
          ) : null}
          {queue.rows.length ? (
            <>
              <DenseTable
                rows={queue.rows}
                keyForRow={pairKey}
                columns={pairColumns}
                sort={null}
                onSort={() => undefined}
                expandedKey={openKey}
                onRowClick={(pair) => setOpenKey((current) => (current === pairKey(pair) ? null : pairKey(pair)))}
                renderDetail={(pair) => <PairDetail pair={pair} onMerge={(reason) => runMerge(pair, reason)} />}
              />
              <DenseListPagination
                page={page}
                pageSize={pageSize}
                pageSizeOptions={[10, 25, 50, 100]}
                total={queue.total}
                totalPages={totalPages}
                pageStart={pageStart}
                pageEnd={pageEnd}
                onPageChange={setPage}
                onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
              />
            </>
          ) : null}
        </Card>
      ) : (
        <Card title="Unidas recentemente" action={<span>{merges.length} fusão(ões)</span>}>
          {loading && merges.length === 0 ? <Skeleton lines={4} /> : null}
          {!loading && !error && merges.length === 0 ? <EmptyState title="Nenhuma fusão em vigor" detail="Quando dois cadastros forem unidos, eles aparecem aqui e podem ser separados de novo." /> : null}
          {merges.length ? (
            <DenseTable
              rows={merges}
              keyForRow={(item) => item.eventId}
              columns={mergeColumns}
              sort={null}
              onSort={() => undefined}
              expandedKey={openKey}
              onRowClick={(item) => setOpenKey((current) => (current === item.eventId ? null : item.eventId))}
              renderDetail={(item) => <MergeDetail item={item} onUnmerge={(reason) => runUnmerge(item, reason)} />}
            />
          ) : null}
        </Card>
      )}
    </section>
  );
}

function PartyColumn({ title, party }: { readonly title: string; readonly party: Party | null }) {
  const address = party?.contacts.find((contact) => contact.kind === "ADDRESS" && contact.isCurrent);
  return (
    <div>
      <h3>{title}</h3>
      <p>
        <b>{party?.displayName ?? "—"}</b>
      </p>
      <p>Documento: {documentText(party)}</p>
      <p>Cidade: {address ? [address.city, address.state].filter(Boolean).join(" / ") || "—" : "Sem endereço"}</p>
      <p>Cadastrada em: {party ? formatDate(party.createdAt) : "—"}</p>
    </div>
  );
}

function ReasonAction({ label, icon, busyLabel, onConfirm }: { readonly label: string; readonly icon: "merge" | "undo"; readonly busyLabel: string; readonly onConfirm: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);
  async function confirm() {
    if (!reason.trim()) {
      setMissing(true);
      return;
    }
    setBusy(true);
    try {
      await onConfirm(reason.trim());
    } finally {
      setBusy(false);
    }
  }
  return (
    <div style={actions}>
      <div style={{ flex: "1 1 280px" }}>
        <Input label="Motivo *" value={reason} maxLength={500} onChange={(event) => { setReason(event.target.value); setMissing(false); }} placeholder="Ex.: mesmo telefone e mesmo endereço, conferido com a pessoa" />
        {missing ? <small role="alert">Informe o motivo para continuar.</small> : null}
      </div>
      <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
        {icon === "merge" ? <GitMerge size={15} aria-hidden /> : <Undo2 size={15} aria-hidden />} {busy ? busyLabel : label}
      </Button>
    </div>
  );
}

function PairDetail({ pair, onMerge }: { readonly pair: PartyDuplicatePair; readonly onMerge: (reason: string) => Promise<void> }) {
  return (
    <div style={stack}>
      <div style={sideBySide}>
        <PartyColumn title="Cadastro que fica" party={pair.target} />
        <PartyColumn title="Cadastro parecido" party={pair.merged} />
      </div>
      <p style={{ padding: "0 var(--space-16)" }}>
        Por que parece: <b>{signalText(pair.signals)}</b>. Ao unir, os processos do cadastro parecido passam para o que fica; os contatos e documentos dele ficam guardados e voltam se a fusão for desfeita.
      </p>
      <ReasonAction label="Unir cadastros" icon="merge" busyLabel="Unindo…" onConfirm={onMerge} />
    </div>
  );
}

function MergeDetail({ item, onUnmerge }: { readonly item: PartyActiveMerge; readonly onUnmerge: (reason: string) => Promise<void> }) {
  return (
    <div style={stack}>
      <div style={sideBySide}>
        <PartyColumn title="Cadastro que ficou" party={item.target} />
        <PartyColumn title="Cadastro unido" party={item.merged} />
      </div>
      <p style={{ padding: "0 var(--space-16)" }}>
        Motivo da fusão: <b>{item.reason}</b> · {item.movedRoles} papel(éis) em processo foram passados. Desfazer devolve exatamente o que existia antes.
      </p>
      <ReasonAction label="Desfazer a fusão" icon="undo" busyLabel="Desfazendo…" onConfirm={onUnmerge} />
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("pt-BR").format(date);
}

export default DuplicadasPage;
