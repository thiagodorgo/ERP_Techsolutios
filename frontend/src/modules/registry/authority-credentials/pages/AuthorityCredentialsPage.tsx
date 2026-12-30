import { usePaletteSource } from "../../../../components/command-palette/sources";
import { Camera, CheckCircle2, Filter as FilterIcon, MailWarning, MapPin, MapPinOff, PauseCircle, Plus, Send, ShieldX, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Select, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useAuth } from "../../../../providers/AuthProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { availableCredentialActions, credentialAccess, type AuthorityCredentialAccess, type AuthorityCredentialAction } from "../authority-credentials.actions";
import { agentPhoneLabel, nextPhotoState, unitYardLabel } from "../authority-credentials.adapter";
import { describeAuthorityCredentialError } from "../authority-credentials.errors";
import { reactivate, revoke, sendAccessLink, setAuthorityCredentialPhotoUpload, suspend } from "../authority-credentials.service";
import type { AuthorityCredentialItem, AuthorityCredentialStatus } from "../authority-credentials.types";
import { AuthorityCredentialFormModal } from "../components/AuthorityCredentialFormModal";
import { PartnerCredentialsCard } from "../components/PartnerCredentialsCard";
import { UnitYardModal } from "../components/UnitYardModal";
import { useAuthorityCredentials } from "../useAuthorityCredentials";

type Filter = "ACTIVE" | "SUSPENDED" | "REVOKED" | "PHOTO" | "NO_YARD" | "AWAITING";
const filterLabels: Record<Filter, string> = { ACTIVE: "Ativas", SUSPENDED: "Suspensas", REVOKED: "Revogadas", PHOTO: "Com envio de foto", NO_YARD: "Sem pátio", AWAITING: "Aguardando envio" };

/** Sem pátio ativo na unidade, o pedido de remoção do órgão é recusado. Só interessa a credencial em uso. */
function isWithoutYard(item: AuthorityCredentialItem): boolean {
  return item.status === "ACTIVE" && item.authorityUnitYard?.active !== true; // CHAMADO-PATIO:tela
}

/** O link ainda não saiu para o agente. Só interessa a credencial em uso: para a suspensa o servidor não envia. */
function isAwaitingSend(item: AuthorityCredentialItem): boolean {
  return item.status === "ACTIVE" && item.accessStatus === "AWAITING_SEND";
}

function linkNotice(item: AuthorityCredentialItem): string {
  if (item.accessStatus === "AWAITING_SEND") return `Aguardando envio: o e-mail para ${item.agentEmail ?? "o agente"} ainda não saiu. Use Reenviar link quando o envio de e-mail estiver ligado.`;
  return `Link enviado para ${item.agentEmail ?? "o agente"}. Ele vale 24 horas e uma vez só.`;
}

/** Trocar de organização recomeça a tela: filtro, janela aberta, aviso e lista são da organização anterior. */
export function AuthorityCredentialsPage() {
  const { activeContext } = useTenantContext();
  return <AuthorityCredentialsView key={activeContext?.tenantId ?? "sem-organizacao"} />;
}

function AuthorityCredentialsView() {
  const { can } = usePermissions();
  const { session } = useAuth();
  const canManage = can("authority_credentials:manage");
  const { items, loading, error, stale, lastUpdatedAt, refresh, context } = useAuthorityCredentials({ enabled: canManage });
  const [filter, setFilter] = useState<Filter | null>(null);
  const [foundId, setFoundId] = useState<string | null>(null);
  const [tab, setTab] = useState<"authority" | "partners">("authority");
  const [confirmedContext, setConfirmedContext] = useState<typeof context | null>(null);
  const showPartners = useCallback(() => setConfirmedContext(context), [context]);
  const hidePartners = useCallback(() => {
    setConfirmedContext(null);
    setTab("authority");
  }, []);
  const canManagePartners = Boolean(context.tenantId && session?.tenant?.id === context.tenantId && session.user.backendRoles?.includes("tenant_admin"));
  const partnersActive = canManagePartners && confirmedContext === context && tab === "partners";
  const tabs = canManagePartners && confirmedContext === context ? (
    <div className="pat-os-tabs" role="tablist" aria-label="Tipo de credencial">
      <button type="button" className={partnersActive ? "pat-os-tab" : "pat-os-tab pat-os-tab--active"} role="tab" aria-selected={!partnersActive} onClick={() => setTab("authority")}>Autoridades</button>
      <button type="button" className={partnersActive ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} role="tab" aria-selected={partnersActive} onClick={() => setTab("partners")}>Parceiros</button>
    </div>
  ) : null;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [yardUnit, setYardUnit] = useState<{ readonly id: string; readonly name: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ readonly title: string; readonly detail: string } | null>(null);

  const feedbackRef = useRef<HTMLDivElement>(null);
  /** Lista ainda não lida: número nenhum aparece, nem zero. */
  const unknown = items.length === 0 && (loading || Boolean(error));
  /** Os botões ficam na linha aberta, longe do topo: o resultado da ação precisa ser visto. */
  useEffect(() => { if (actionError || notice) feedbackRef.current?.scrollIntoView?.({ block: "nearest" }); }, [actionError, notice]);

  const filtered = useMemo(() => items.filter((item) => !filter || (filter === "PHOTO" ? item.canUploadPhotos : filter === "NO_YARD" ? isWithoutYard(item) : filter === "AWAITING" ? isAwaitingSend(item) : item.status === filter)), [filter, items]);
  const counts = useMemo(() => ({ ACTIVE: items.filter((item) => item.status === "ACTIVE").length, SUSPENDED: items.filter((item) => item.status === "SUSPENDED").length, REVOKED: items.filter((item) => item.status === "REVOKED").length, PHOTO: items.filter((item) => item.canUploadPhotos).length, NO_YARD: items.filter(isWithoutYard).length, AWAITING: items.filter(isAwaitingSend).length }), [items]);
  const columns: DenseColumn<AuthorityCredentialItem>[] = [
    { key: "agent", header: "Agente", width: "18%", sortable: true, sortValue: (item) => item.agentName ?? item.username, render: (item) => <span title={item.agentName ?? item.username}>{item.agentName ?? item.username}</span> },
    { key: "authority", header: "Órgão", width: "20%", sortable: true, sortValue: (item) => item.authorityName, render: (item) => <span title={item.authorityName}>{item.authorityName}</span> },
    { key: "unit", header: "Unidade", width: "18%", sortable: true, sortValue: (item) => item.authorityUnitName ?? "", render: (item) => <span title={item.authorityUnitName ?? undefined}>{item.authorityUnitName ?? "—"}</span> },
    { key: "access", header: "Acesso", width: "24%", sortable: true, sortValue: (item) => accessLabels[credentialAccess(item)], render: (item) => <CredentialAccess item={item} /> },
    { key: "status", header: "Situação", width: "16%", sortable: true, sortValue: (item) => item.status, render: (item) => <CredentialStatus status={item.status} /> },
  ];
  const found = filtered.find((item) => item.id === foundId);
  const dense = useDenseList({ items: found ? [found] : filtered, columns, filter: (source, values) => { const query = values.search.toLocaleLowerCase("pt-BR").trim(); return source.filter((item) => [item.agentName, item.username, item.authorityName, item.authorityUnitName, item.agentEmail].filter(Boolean).join(" ").toLocaleLowerCase("pt-BR").includes(query)); }, defaultSort: { key: "agent", dir: "asc" } });

  const findCredential = useCallback(async (query: string) => {
    const wanted = query.trim().toLocaleLowerCase("pt-BR");
    if (!wanted) return [];
    return filtered
      .filter((item) => [item.agentName, item.username, item.authorityName, item.authorityUnitName, item.registrationNumber].some((value) => value?.toLocaleLowerCase("pt-BR").includes(wanted)))
      .slice(0, 8)
      .map((item) => ({
        id: item.id,
        label: [item.agentName ?? item.username, item.authorityUnitName].filter(Boolean).join(" · "),
        open: () => {
          dense.setSearch("");
          setFoundId(item.id);
          setExpandedId(item.id);
        },
      }));
  }, [dense.setSearch, filtered]);
  usePaletteSource(canManage && can("screen:registry.authorityCredentials") && !partnersActive && !loading && !error ? findCredential : null);

  async function runAction(item: AuthorityCredentialItem, action: AuthorityCredentialAction) {
    if (busyId || action === "photoUpload") return;
    if ((action === "revoke" || action === "suspend") && !window.confirm(action === "revoke" ? "Revogar esta credencial definitivamente?" : "Suspender esta credencial?")) return;
    setBusyId(item.id); setActionError(null); setNotice(null);
    try {
      if (action === "resendLink" || action === "sendPasswordLink") setNotice({ title: "Link enviado", detail: linkNotice(await sendAccessLink(context, item.id)) });
      else if (action === "suspend") await suspend(context, item.id);
      else if (action === "reactivate") await reactivate(context, item.id);
      else if (action === "revoke") await revoke(context, item.id);
      await refresh();
    } catch (cause) {
      setActionError(describeAuthorityCredentialError(cause, "Não foi possível concluir a ação."));
      await refresh();
    } finally { setBusyId(null); }
  }
  async function togglePhoto(item: AuthorityCredentialItem) {
    if (busyId) return;
    setBusyId(item.id); setActionError(null); setNotice(null);
    const outcome = await setAuthorityCredentialPhotoUpload(context, item.id, !item.canUploadPhotos);
    nextPhotoState(item.canUploadPhotos, outcome);
    if (!outcome.ok) { setActionError(outcome.message); await refresh(); }
    else await refresh();
    setBusyId(null);
  }

  if (!canManage) return <section className="page-stack work-orders-page"><PageHeader kicker="Administração" title="Credenciais da autoridade" subtitle="Acesso das autoridades aos serviços do pátio." /><StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode administrar credenciais da autoridade. Peça ao administrador da organização." /></section>;

  const authorityContent = (
    <>
      <PageHeader kicker="Administração" title="Credenciais" subtitle="Cadastre e administre o acesso de agentes e órgãos." actions={<><button type="button" className="pat-btn" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}><FilterIcon size={15} aria-hidden /> Filtrar</button><button type="button" className="pat-btn pat-btn--primary" onClick={() => { setNotice(null); setModalOpen(true); }}><Plus size={15} aria-hidden /> Nova credencial</button></>} />
      {error && stale ? <div aria-label="Dados desatualizados"><StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /></div> : null}
      {actionError ? <div role="alert" ref={feedbackRef}><Alert title="Ação não concluída" tone="danger">{actionError}</Alert></div> : null}
      {notice ? <div role="status" ref={feedbackRef}><Alert title={notice.title}>{notice.detail}</Alert></div> : null}
      {filtersOpen ? <Card title="Filtros avançados">
        <div className="pat-kpi-row pat-kpi-row--2" aria-busy={loading || undefined}>
        <KpiStatCard icon={Camera} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={unknown ? "—" : counts.PHOTO} label="Com envio de foto" hint="autorizadas a anexar imagens" pressed={filter === "PHOTO"} onClick={() => setFilter(filter === "PHOTO" ? null : "PHOTO")} />
        <KpiStatCard icon={MapPinOff} iconBg="var(--ps-perigo-fundo)" iconColor="var(--ps-perigo)" value={unknown ? "—" : counts.NO_YARD} label="Sem pátio" hint="o pedido de remoção é recusado" pressed={filter === "NO_YARD"} onClick={() => setFilter(filter === "NO_YARD" ? null : "NO_YARD")} />
        </div>
      </Card> : null}
      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={unknown ? "—" : counts.ACTIVE} label="Ativas" hint="credenciais em uso" pressed={filter === "ACTIVE"} onClick={() => setFilter(filter === "ACTIVE" ? null : "ACTIVE")} />
        <KpiStatCard icon={MailWarning} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={unknown ? "—" : counts.AWAITING} label="Aguardando envio" hint="o link ainda não saiu" pressed={filter === "AWAITING"} onClick={() => setFilter(filter === "AWAITING" ? null : "AWAITING")} />
        <KpiStatCard icon={PauseCircle} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={unknown ? "—" : counts.SUSPENDED} label="Suspensas" hint="podem ser reativadas" pressed={filter === "SUSPENDED"} onClick={() => setFilter(filter === "SUSPENDED" ? null : "SUSPENDED")} />
        <KpiStatCard icon={ShieldX} iconBg="var(--ps-perigo-fundo)" iconColor="var(--ps-perigo)" value={unknown ? "—" : counts.REVOKED} label="Revogadas" hint="encerradas definitivamente" pressed={filter === "REVOKED"} onClick={() => setFilter(filter === "REVOKED" ? null : "REVOKED")} />
      </div>
      {filter ? <div className="pat-filtro-chip-bar"><span className="pat-filtro-chip">{filterLabels[filter]}<button type="button" aria-label={`Limpar o filtro ${filterLabels[filter]}`} onClick={() => setFilter(null)}><X size={11} aria-hidden /></button></span></div> : null}
      <FilterChip
        label={found ? found.agentName ?? found.username : dense.search || null}
        onClear={() => { setFoundId(null); dense.setSearch(""); setExpandedId(null); }}
      />
      <Card>
        <div className="pat-table__topbar credentials-toolbar">
          {tabs}
          <Select label="Situação" value={filter ?? ""} onChange={(event) => setFilter((event.target.value || null) as Filter | null)}>
            <option value="">Todas</option>
            {Object.entries(filterLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
          {!unknown ? <span className="pat-table__count">{dense.total} registro(s)</span> : null}
        </div>
        {loading && items.length === 0 ? <><span className="sr-only">Carregando</span><Skeleton lines={7} /></> : null}
        {!loading && error && !stale ? <StatePanel embedded tone="error" title="Não foi possível carregar as credenciais" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} /> : null}
        {!loading && !error && dense.total === 0 ? <StatePanel embedded tone="empty" title={filter || dense.search ? "Nenhuma credencial neste filtro" : "Nenhuma credencial cadastrada"} detail={filter || dense.search ? "Limpe os filtros para ver todas." : "Cadastre a primeira credencial com o órgão, a unidade e o pátio que atende."} /> : null}
        {dense.total > 0 ? <><DenseTable rows={dense.visibleItems} keyForRow={(item) => item.id} columns={columns} detailColumnWidth={32} sort={dense.sort} onSort={dense.toggleSort} onRowClick={(item) => setExpandedId((current) => current === item.id ? null : item.id)} expandedKey={expandedId} renderDetail={(item) => <CredentialDetail item={item} busy={busyId === item.id} onAction={(action) => void runAction(item, action)} onPhoto={() => void togglePhoto(item)} onYard={can("authority_units:update") && item.authorityUnitId ? () => setYardUnit({ id: item.authorityUnitId!, name: item.authorityUnitName ?? "Unidade" }) : undefined} />} /><DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} /></> : null}
      </Card>
      {modalOpen ? <AuthorityCredentialFormModal context={context} canReadYards={can("yard:read")} onClose={() => setModalOpen(false)} onSaved={(credential) => { setModalOpen(false); setExpandedId(credential.id); setNotice({ title: "Credencial cadastrada", detail: linkNotice(credential) }); void refresh(); }} /> : null}
      {yardUnit ? <UnitYardModal key={yardUnit.id} context={context} unit={yardUnit} canReadYards={can("yard:read")} onClose={() => setYardUnit(null)} onSaved={() => { setYardUnit(null); void refresh(); }} /> : null}
    </>
  );

  return (
    <section className="page-stack work-orders-page credentials-page">
      {partnersActive ? null : authorityContent}
      {canManagePartners ? (
        <PartnerCredentialsCard key={session?.user.id} context={context} active={partnersActive} tabs={tabs} onReady={showPartners} onDenied={hidePartners} />
      ) : null}
    </section>
  );
}

function CredentialStatus({ status }: { readonly status: AuthorityCredentialStatus }) {
  if (status === "ACTIVE") return <StatusPill sm label="Ativa" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />;
  if (status === "SUSPENDED") return <StatusPill sm label="Suspensa" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" dot="var(--ps-aviso)" />;
  return <StatusPill sm label="Revogada" bg="var(--ps-perigo-fundo)" fg="var(--ps-perigo)" dot="var(--ps-perigo)" />;
}

const accessLabels: Record<AuthorityCredentialAccess, string> = { awaiting: "Aguardando envio", sent: "Link enviado", expired: "Link vencido", created: "Senha criada" };

function CredentialAccess({ item }: { readonly item: AuthorityCredentialItem }) {
  const access = credentialAccess(item);
  if (item.status === "REVOKED") return "—";
  if (access === "created") return <StatusPill sm label={accessLabels.created} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />;
  if (access === "sent") return <StatusPill sm label={accessLabels.sent} bg="var(--surface-panel-muted)" fg="var(--color-status-info)" dot="var(--color-status-info)" />;
  return <StatusPill sm label={accessLabels[access]} bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" dot="var(--ps-aviso)" />;
}

function accessDetail(item: AuthorityCredentialItem): string {
  const access = credentialAccess(item);
  if ((access !== "sent" && access !== "created") || !item.accessLinkExpiresAt) return accessLabels[access];
  const until = new Date(item.accessLinkExpiresAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  return access === "sent" ? `${accessLabels.sent}. Vale até ${until}` : `${accessLabels.created}. Link de nova senha vale até ${until}`;
}

function CredentialDetail({ item, busy, onAction, onPhoto, onYard }: { readonly item: AuthorityCredentialItem; readonly busy: boolean; readonly onAction: (action: AuthorityCredentialAction) => void; readonly onPhoto: () => void; readonly onYard?: () => void }) {
  const actions = availableCredentialActions(item);
  return <div className="pat-ab-detail-content" aria-busy={busy || undefined}><div className="pat-ab-detail-grid pat-ab-detail-grid--2"><div className="pat-ab-detail-col"><DetailField label="Usuário">{item.username}</DetailField><DetailField label="Telefone">{agentPhoneLabel(item.agentPhone)}</DetailField><DetailField label="E-mail">{item.agentEmail ?? "—"}</DetailField><DetailField label="Matrícula">{item.registrationNumber ?? "—"}</DetailField><DetailField label="Carteira funcional">{item.functionalCard ?? "—"}</DetailField></div><div className="pat-ab-detail-col">{item.status === "REVOKED" ? null : <DetailField label="Acesso">{accessDetail(item)}</DetailField>}<DetailField label="Unidade">{item.authorityUnitName ?? "—"}</DetailField><DetailField label="Pátio da unidade">{unitYardLabel(item)}{!item.authorityUnitId && item.status !== "REVOKED" ? ". Cadastre uma nova credencial com a unidade certa e revogue esta." : null}</DetailField><DetailField label="Envio de foto">{item.canUploadPhotos ? "Permitido" : "Não permitido"}</DetailField>{item.status === "REVOKED" ? <DetailField label="Situação">Revogada definitivamente</DetailField> : null}</div></div>{item.status === "ACTIVE" && !item.agentEmail ? <p className="quitacao__ajuda">Para enviar o link é preciso o e-mail do agente, e esta credencial não tem. Cadastre outra credencial com o e-mail e revogue esta.</p> : null}<div className="pat-ab-detail-actions">{actions.includes("photoUpload") ? <label className="ui-checkbox"><input type="checkbox" role="switch" aria-checked={item.canUploadPhotos} aria-busy={busy || undefined} checked={item.canUploadPhotos} disabled={busy} onChange={onPhoto} /><span>Permitir envio de foto</span></label> : null}{onYard ? <Button size="sm" variant="secondary" disabled={busy} onClick={onYard}><MapPin size={14} aria-hidden /> Definir pátio</Button> : null}{actions.includes("resendLink") ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAction("resendLink")}><Send size={14} aria-hidden /> Reenviar link</Button> : null}{actions.includes("sendPasswordLink") ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAction("sendPasswordLink")}><Send size={14} aria-hidden /> Enviar link de nova senha</Button> : null}{actions.includes("suspend") ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAction("suspend")}>Suspender</Button> : null}{actions.includes("reactivate") ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAction("reactivate")}>Reativar</Button> : null}{actions.includes("revoke") ? <Button size="sm" variant="danger" disabled={busy} onClick={() => onAction("revoke")}>Revogar</Button> : null}</div></div>;
}

function DetailField({ label, children }: { readonly label: string; readonly children: React.ReactNode }) { return <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">{label}</span><span className="pat-ab-detail-val">{children}</span></div>; }

export default AuthorityCredentialsPage;
