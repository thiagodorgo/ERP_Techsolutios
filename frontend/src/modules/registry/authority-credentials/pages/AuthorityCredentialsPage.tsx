import { Camera, CheckCircle2, KeyRound, MapPin, MapPinOff, PauseCircle, Plus, ShieldX, X } from "lucide-react";
import { useMemo, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Modal, SearchBar, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useScreenAppearance } from "../../../appearance/useScreenAppearance";
import { availableCredentialActions, type AuthorityCredentialAction } from "../authority-credentials.actions";
import { nextPhotoState, unitYardLabel } from "../authority-credentials.adapter";
import { describeAuthorityCredentialError } from "../authority-credentials.errors";
import { reactivate, revoke, rotatePassword, setAuthorityCredentialPhotoUpload, suspend } from "../authority-credentials.service";
import type { AuthorityCredentialItem, AuthorityCredentialStatus } from "../authority-credentials.types";
import { AuthorityCredentialFormModal } from "../components/AuthorityCredentialFormModal";
import { UnitYardModal } from "../components/UnitYardModal";
import { useAuthorityCredentials } from "../useAuthorityCredentials";

type Filter = "ACTIVE" | "SUSPENDED" | "REVOKED" | "PHOTO" | "NO_YARD";
const filterLabels: Record<Filter, string> = { ACTIVE: "Ativas", SUSPENDED: "Suspensas", REVOKED: "Revogadas", PHOTO: "Com envio de foto", NO_YARD: "Sem pátio" };

/** Sem pátio ativo na unidade, o pedido de remoção do órgão é recusado. Só interessa a credencial em uso. */
function isWithoutYard(item: AuthorityCredentialItem): boolean {
  return item.status === "ACTIVE" && item.authorityUnitYard?.active !== true; // CHAMADO-PATIO:tela
}

export function AuthorityCredentialsPage() {
  const { can } = usePermissions();
  const canManage = can("authority_credentials:manage");
  const { appearance } = useScreenAppearance("credenciais-autoridade");
  const { items, units, loading, error, stale, lastUpdatedAt, refresh, context } = useAuthorityCredentials({ enabled: canManage });
  const [filter, setFilter] = useState<Filter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [yardUnit, setYardUnit] = useState<{ readonly tenantId: string | undefined; readonly id: string; readonly name: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [generatedPassword, setGeneratedPassword] = useState<string | null>(null);

  const filtered = useMemo(() => items.filter((item) => !filter || (filter === "PHOTO" ? item.canUploadPhotos : filter === "NO_YARD" ? isWithoutYard(item) : item.status === filter)), [filter, items]);
  const counts = useMemo(() => ({ ACTIVE: items.filter((item) => item.status === "ACTIVE").length, SUSPENDED: items.filter((item) => item.status === "SUSPENDED").length, REVOKED: items.filter((item) => item.status === "REVOKED").length, PHOTO: items.filter((item) => item.canUploadPhotos).length, NO_YARD: items.filter(isWithoutYard).length }), [items]);
  const columns: DenseColumn<AuthorityCredentialItem>[] = [
    { key: "agent", header: "Agente", width: "28%", sortable: true, sortValue: (item) => item.agentName ?? item.username, render: (item) => <strong title={item.agentName ?? item.username}>{item.agentName ?? item.username}</strong> },
    { key: "authority", header: "Órgão", width: "25%", sortable: true, sortValue: (item) => item.authorityName, render: (item) => <span title={item.authorityName}>{item.authorityName}</span> },
    { key: "unit", header: "Unidade", width: "25%", sortable: true, sortValue: (item) => item.authorityUnitName ?? "", render: (item) => item.authorityUnitName ?? "—" },
    { key: "status", header: "Situação", width: "14%", sortable: true, sortValue: (item) => item.status, render: (item) => <CredentialStatus status={item.status} /> },
  ];
  const dense = useDenseList({ items: filtered, columns, filter: (source, values) => { const query = values.search.toLocaleLowerCase("pt-BR").trim(); return source.filter((item) => [item.agentName, item.username, item.authorityName, item.authorityUnitName].filter(Boolean).join(" ").toLocaleLowerCase("pt-BR").includes(query)); }, defaultSort: { key: "agent", dir: "asc" } });

  function closePassword() { setGeneratedPassword(null); }
  async function runAction(item: AuthorityCredentialItem, action: AuthorityCredentialAction) {
    if (busyId || action === "photoUpload") return;
    if ((action === "revoke" || action === "suspend") && !window.confirm(action === "revoke" ? "Revogar esta credencial definitivamente?" : "Suspender esta credencial?")) return;
    setBusyId(item.id); setActionError(null);
    try {
      if (action === "rotatePassword") { const result = await rotatePassword(context, item.id); setGeneratedPassword(result.generatedPassword); }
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
    setBusyId(item.id); setActionError(null);
    const outcome = await setAuthorityCredentialPhotoUpload(context, item.id, !item.canUploadPhotos);
    nextPhotoState(item.canUploadPhotos, outcome);
    if (!outcome.ok) { setActionError(outcome.message); await refresh(); }
    else await refresh();
    setBusyId(null);
  }

  if (!canManage) return <section className="page-stack work-orders-page"><PageHeader kicker="Administração" title="Credenciais da autoridade" subtitle="Acesso das autoridades aos serviços do pátio." /><StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode administrar credenciais da autoridade. Peça ao administrador da organização." /></section>;

  return <section className="page-stack work-orders-page" data-aparencia={appearance}>
    <PageHeader kicker="Administração" title="Credenciais da autoridade" subtitle="Cadastre e administre o acesso de agentes e órgãos." actions={<><SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar agente, órgão ou unidade…" /><button type="button" className="pat-btn pat-btn--primary" onClick={() => setModalOpen(true)}><Plus size={15} aria-hidden /> Nova credencial</button></>} />
    {error && stale ? <div aria-label="Dados desatualizados"><StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} /></div> : null}
    {actionError ? <Alert title="Ação não concluída" tone="danger">{actionError}</Alert> : null}
    <div className="pat-kpi-row pat-kpi-row--5" aria-busy={loading || undefined}>
      <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={error && !items.length ? "—" : counts.ACTIVE} label="Ativas" hint="acesso liberado" pressed={filter === "ACTIVE"} onClick={() => setFilter(filter === "ACTIVE" ? null : "ACTIVE")} />
      <KpiStatCard icon={PauseCircle} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={error && !items.length ? "—" : counts.SUSPENDED} label="Suspensas" hint="podem ser reativadas" pressed={filter === "SUSPENDED"} onClick={() => setFilter(filter === "SUSPENDED" ? null : "SUSPENDED")} />
      <KpiStatCard icon={ShieldX} iconBg="var(--ps-perigo-fundo)" iconColor="var(--ps-perigo)" value={error && !items.length ? "—" : counts.REVOKED} label="Revogadas" hint="encerradas definitivamente" pressed={filter === "REVOKED"} onClick={() => setFilter(filter === "REVOKED" ? null : "REVOKED")} />
      <KpiStatCard icon={Camera} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={error && !items.length ? "—" : counts.PHOTO} label="Com envio de foto" hint="autorizadas a anexar imagens" pressed={filter === "PHOTO"} onClick={() => setFilter(filter === "PHOTO" ? null : "PHOTO")} />
      <KpiStatCard icon={MapPinOff} iconBg="var(--ps-perigo-fundo)" iconColor="var(--ps-perigo)" value={error && !items.length ? "—" : counts.NO_YARD} label="Sem pátio" hint="o pedido de remoção é recusado" pressed={filter === "NO_YARD"} onClick={() => setFilter(filter === "NO_YARD" ? null : "NO_YARD")} />
    </div>
    {filter ? <div className="pat-filtro-chip-bar"><span className="pat-filtro-chip">{filterLabels[filter]}<button type="button" aria-label={`Limpar o filtro ${filterLabels[filter]}`} onClick={() => setFilter(null)}><X size={11} aria-hidden /></button></span></div> : null}
    <Card title="Credenciais cadastradas" action={<span>{dense.total} registro(s)</span>}>
      {loading && items.length === 0 ? <><span className="sr-only">Carregando</span><Skeleton lines={7} /></> : null}
      {!loading && error && !stale ? <StatePanel embedded tone="error" title="Não foi possível carregar as credenciais" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} /> : null}
      {!loading && !error && dense.total === 0 ? <StatePanel embedded tone="empty" title={filter || dense.search ? "Nenhuma credencial neste filtro" : "Nenhuma credencial cadastrada"} detail={filter || dense.search ? "Tire o filtro ou ajuste a busca." : "Cadastre a primeira credencial para uma unidade vinculada a pátio."} /> : null}
      {dense.total > 0 ? <><DenseTable rows={dense.visibleItems} keyForRow={(item) => item.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} onRowClick={(item) => setExpandedId((current) => current === item.id ? null : item.id)} expandedKey={expandedId} renderDetail={(item) => <CredentialDetail item={item} busy={busyId === item.id} onAction={(action) => void runAction(item, action)} onPhoto={() => void togglePhoto(item)} onYard={can("authority_units:update") && item.authorityUnitId ? () => setYardUnit({ tenantId: context.tenantId, id: item.authorityUnitId!, name: item.authorityUnitName ?? "Unidade" }) : undefined} />} /><DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} /></> : null}
    </Card>
    {modalOpen ? <AuthorityCredentialFormModal context={context} units={units} onClose={() => setModalOpen(false)} onSaved={(result) => { setModalOpen(false); setExpandedId(result.credential.id); setGeneratedPassword(result.generatedPassword); void refresh(); }} /> : null}
    {yardUnit && yardUnit.tenantId === context.tenantId ? <UnitYardModal key={yardUnit.id} context={context} unit={yardUnit} canReadYards={can("yard:read")} onClose={() => setYardUnit(null)} onSaved={() => { setYardUnit(null); void refresh(); }} /> : null}
    <Modal open={generatedPassword !== null} title="Senha gerada" onClose={closePassword}><div className="page-stack"><Alert title="Mostrada uma única vez" tone="warning">Copie a senha agora. Ela será descartada ao fechar.</Alert><strong>{generatedPassword}</strong><div className="pat-ab-detail-actions"><Button type="button" variant="secondary" onClick={() => generatedPassword && void navigator.clipboard.writeText(generatedPassword)}>Copiar</Button><Button type="button" onClick={closePassword}>Fechar</Button></div></div></Modal>
  </section>;
}

function CredentialStatus({ status }: { readonly status: AuthorityCredentialStatus }) {
  if (status === "ACTIVE") return <StatusPill sm label="Ativa" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />;
  if (status === "SUSPENDED") return <StatusPill sm label="Suspensa" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" dot="var(--ps-aviso)" />;
  return <StatusPill sm label="Revogada" bg="var(--ps-perigo-fundo)" fg="var(--ps-perigo)" dot="var(--ps-perigo)" />;
}

function CredentialDetail({ item, busy, onAction, onPhoto, onYard }: { readonly item: AuthorityCredentialItem; readonly busy: boolean; readonly onAction: (action: AuthorityCredentialAction) => void; readonly onPhoto: () => void; readonly onYard?: () => void }) {
  const actions = availableCredentialActions(item.status);
  return <div className="pat-ab-detail-content" aria-busy={busy || undefined}><div className="pat-ab-detail-grid pat-ab-detail-grid--2"><div className="pat-ab-detail-col"><DetailField label="Usuário">{item.username}</DetailField><DetailField label="Matrícula">{item.registrationNumber ?? "—"}</DetailField><DetailField label="Carteira funcional">{item.functionalCard ?? "—"}</DetailField></div><div className="pat-ab-detail-col"><DetailField label="Unidade">{item.authorityUnitName ?? "—"}</DetailField><DetailField label="Pátio da unidade">{unitYardLabel(item)}{!item.authorityUnitId && item.status !== "REVOKED" ? ". Cadastre uma nova credencial com a unidade certa e revogue esta." : null}</DetailField><DetailField label="Envio de foto">{item.canUploadPhotos ? "Permitido" : "Não permitido"}</DetailField>{item.status === "REVOKED" ? <DetailField label="Situação">Revogada definitivamente</DetailField> : null}</div></div><div className="pat-ab-detail-actions">{actions.includes("photoUpload") ? <label className="ui-checkbox"><input type="checkbox" role="switch" aria-checked={item.canUploadPhotos} aria-busy={busy || undefined} checked={item.canUploadPhotos} disabled={busy} onChange={onPhoto} /><span>Permitir envio de foto</span></label> : null}{onYard ? <Button size="sm" variant="secondary" disabled={busy} onClick={onYard}><MapPin size={14} aria-hidden /> Definir pátio</Button> : null}{actions.includes("rotatePassword") ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAction("rotatePassword")}><KeyRound size={14} aria-hidden /> Trocar senha</Button> : null}{actions.includes("suspend") ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAction("suspend")}>Suspender</Button> : null}{actions.includes("reactivate") ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => onAction("reactivate")}>Reativar</Button> : null}{actions.includes("revoke") ? <Button size="sm" variant="danger" disabled={busy} onClick={() => onAction("revoke")}>Revogar</Button> : null}</div></div>;
}

function DetailField({ label, children }: { readonly label: string; readonly children: React.ReactNode }) { return <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">{label}</span><span className="pat-ab-detail-val">{children}</span></div>; }

export default AuthorityCredentialsPage;
