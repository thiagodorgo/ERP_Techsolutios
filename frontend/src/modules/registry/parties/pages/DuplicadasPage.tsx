// B-LEG-M08-04 — Pessoas possivelmente duplicadas (vista `/cadastros/pessoas?vista=duplicadas`). Nasce da tela-modelo de Pessoas (mesmo cabeçalho, mesmos
// indicadores clicáveis, mesma lista densa de uma linha que abre o detalhe embaixo — D-PADRAO-BLOCOS-CLICAVEIS).
// A sugestão é só sugestão: nada funde sozinho. Fundir pede motivo; toda fusão pode ser desfeita, também com motivo.
// Os nomes e documentos chegam mascarados; o dado completo continua só pela tela de Pessoas, com finalidade.
import { GitMerge, Undo2, UserSearch } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Input, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { mergeParties, unmergeParty } from "../parties.service";
import type { Party, PartyActiveMerge, PartyDuplicatePair, PartyDuplicateSignal } from "../parties.types";
import { useDuplicates } from "../useDuplicates";

type View = "pending" | "merged";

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
  // Hora da última leitura boa: separa "erro" (nunca leu) de "dados desatualizados" (leu e a seguinte falhou).
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  useEffect(() => {
    if (!loading && !error) setLastUpdatedAt(new Date().toISOString());
  }, [loading, error]);
  const unavailable = Boolean(error) && !lastUpdatedAt;
  const shown = (value: number) => (unavailable || (loading && !lastUpdatedAt) ? "—" : value);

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
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode unir cadastros de pessoas. Peça a quem administra a organização." />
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
      {error && lastUpdatedAt ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /> : null}
      {unavailable && !loading ? <StatePanel tone="error" title="Não foi possível carregar" detail={error ?? ""} actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />} /> : null}
      {queue.truncated ? (
        <Alert title="Lista parcial" tone="info">
          A organização tem muitos nomes repetidos; a lista mostra os primeiros. Unir ou descartar os de cima libera os demais.
        </Alert>
      ) : null}
      <div className="pat-kpi-row pat-kpi-row--4" data-kpi-duplicadas="">
        <KpiStatCard icon={UserSearch} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown(queue.pending)} label="Possivelmente duplicadas" hint="sugestões para conferir" onClick={() => chooseView("pending")} pressed={view === "pending"} />
        <KpiStatCard icon={GitMerge} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(merges.length)} label="Unidas recentemente" hint="podem ser desfeitas" onClick={() => chooseView("merged")} pressed={view === "merged"} />
      </div>
      <FilterChip label={partyId ? "Parecidas com a pessoa escolhida" : null} onClear={() => { setSearchParams({ vista: "duplicadas" }); setPage(1); }} />
      {unavailable && !loading ? null : view === "pending" ? (
        <Card title="Sugestões para conferir" action={<span>{queue.total} par(es)</span>}>
          {loading && queue.rows.length === 0 ? <Skeleton lines={6} /> : null}
          {!loading && !error && queue.rows.length === 0 ? (
            <StatePanel embedded tone="empty" title="Nenhuma pessoa parecida" detail={partyId ? "Esta pessoa não tem cadastro parecido na organização." : "Não há cadastros parecidos para conferir agora."} />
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
          {!loading && !error && merges.length === 0 ? <StatePanel embedded tone="empty" title="Nenhuma fusão em vigor" detail="Quando dois cadastros forem unidos, eles aparecem aqui e podem ser separados de novo." /> : null}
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
    <div className="pat-ab-detail-col">
      <DetailProp label={title}><b>{party?.displayName ?? "—"}</b></DetailProp>
      <DetailProp label="Documento">{documentText(party)}</DetailProp>
      <DetailProp label="Cidade">{address ? [address.city, address.state].filter(Boolean).join(" / ") || "—" : "Sem endereço"}</DetailProp>
      <DetailProp label="Cadastrada em">{party ? formatDate(party.createdAt) : "—"}</DetailProp>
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
    <div className="pat-ab-detail-actions">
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
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <PartyColumn title="Cadastro que fica" party={pair.target} />
        <PartyColumn title="Cadastro parecido" party={pair.merged} />
      </div>
      <p>
        Por que parece: <b>{signalText(pair.signals)}</b>. Ao unir, os processos do cadastro parecido passam para o que fica; os contatos e documentos dele ficam guardados e voltam se a fusão for desfeita.
      </p>
      <ReasonAction label="Unir cadastros" icon="merge" busyLabel="Unindo…" onConfirm={onMerge} />
    </div>
  );
}

function MergeDetail({ item, onUnmerge }: { readonly item: PartyActiveMerge; readonly onUnmerge: (reason: string) => Promise<void> }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <PartyColumn title="Cadastro que ficou" party={item.target} />
        <PartyColumn title="Cadastro unido" party={item.merged} />
      </div>
      <p>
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
