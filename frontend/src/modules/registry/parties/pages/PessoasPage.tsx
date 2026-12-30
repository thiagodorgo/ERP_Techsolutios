import { AlertTriangle, FileQuestion, MapPinOff, Plus, UserSearch, Users, Workflow } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Input, Modal, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { newClientActionId } from "../../../finance/entries/useFinanceActions";
import { PartyFormModal } from "../components/PartyFormModal";
import { DuplicadasPage } from "./DuplicadasPage";
import { listPartyDuplicates, listPartyRegistry, readPartyPersonal, readPartyRegistryPreference, savePartyRegistryPreference, updateParty } from "../parties.service";
import type { Party, PartyRegistryFilter, PartyRegistryQuery, PartyRegistryRow } from "../parties.types";
import { useParties } from "../useParties";

const kinds=[{value:"",label:"Todas"},{value:"CLIENT",label:"Clientes"},{value:"SUPPLIER",label:"Fornecedores"},{value:"ROADSIDE_ASSISTANCE",label:"Auto socorro"},{value:"AUTHORIZED_TRANSPORTER",label:"Transportadores"}] as const;
const kindLabel:Record<string,string>={CLIENT:"Cliente",SUPPLIER:"Fornecedor",ROADSIDE_ASSISTANCE:"Auto socorro",YARD:"Pátio",FINANCIAL:"Financeira",AUTHORIZED_TRANSPORTER:"Transportador"};

// B-LEG-M08-04: a fila de duplicadas é uma vista de /cadastros/pessoas (`?vista=duplicadas`), não uma rota própria:
// rota nova exige chave de tela por migração de dados, fora do plano (conflito §A2 registrado no PR).
export function PessoasPage(){const [params]=useSearchParams();const {activeContext}=useTenantContext();const org=`${activeContext?.tenantId??""}:${activeContext?.branchId??""}`;
// Trocar de organização remonta o cadastro: lista, filtro, detalhe e dados abertos da anterior não aparecem na nova.
return params.get("vista")==="duplicadas"?<DuplicadasPage key={`${org}:${params.get("pessoa")??""}`}/>:<PessoasCadastro key={org}/>;}

function PessoasCadastro() {
const { can } = usePermissions();
const [search, setSearch] = useState("");
const [kind, setKind] = useState("");
const [month, setMonth] = useState("");
const [filter, setFilter] = useState<PartyRegistryFilter>("all");
const [page, setPage] = useState(1);
const [pageSize, setPageSize] = useState(25);
const [openId, setOpenId] = useState<string | null>(null);
const [formOpen, setFormOpen] = useState(false);
const [purposeFor, setPurposeFor] = useState<PartyRegistryRow | null>(null);
const [full, setFull] = useState<Record<string, Party>>({});
const [actionError, setActionError] = useState<string | null>(null);
const query = useMemo<PartyRegistryQuery>(() => ({ search, kind, month, filter, page, pageSize }), [search, filter, kind, month, page, pageSize]);
const { data, refused, lastUpdatedAt, loading, error, refresh, context } = useParties(query);
const navigate=useNavigate();const canMerge=can("parties:merge");const [duplicatePending,setDuplicatePending]=useState<number|null>(null);
useEffect(()=>{if(!canMerge||!context.tenantId)return;let active=true;void listPartyDuplicates(context,{page:1,pageSize:1}).then(value=>{if(active)setDuplicatePending(value.pending);}).catch(()=>{if(active)setDuplicatePending(null);});return()=>{active=false};},[canMerge,context]);
useEffect(()=>{let active=true;void readPartyRegistryPreference(context).then(value=>{if(!active)return;if(value.kind)setKind(value.kind);if(value.filter)setFilter(value.filter);if(value.pageSize)setPageSize(value.pageSize);}).catch(()=>undefined);return()=>{active=false};},[context]);
// O servidor recusou a leitura: detalhe, janelas e dados completos saem e não voltam sozinhos.
useEffect(()=>{if(!refused)return;setOpenId(null);setFull({});setFormOpen(false);setPurposeFor(null);setActionError(null);setDuplicatePending(null);},[refused]);
function remember(nextKind:string,nextFilter:PartyRegistryFilter,nextSize=pageSize){void savePartyRegistryPreference(context,{kind:nextKind||undefined,filter:nextFilter,pageSize:nextSize}).catch(()=>undefined);}
function chooseFilter(next:PartyRegistryFilter){setFilter(current=>current===next?"all":next);setPage(1);remember(kind,filter===next?"all":next);}
function chooseKind(next:string){setKind(next);setPage(1);remember(next,filter);}
function chooseMonth(next: string) {
  setMonth(next);
  setPage(1);
  setOpenId(null);
}
async function reveal(row:PartyRegistryRow,purpose:string){try{const party=await readPartyPersonal(context,row.party.id,purpose);setFull(current=>({...current,[party.id]:party}));setPurposeFor(null);}catch{setActionError("Não foi possível abrir os dados completos. Verifique a finalidade e tente novamente.");}}
const statusAttempts = useRef(new Map<string, string>());
async function toggleActive(row: PartyRegistryRow) {
  if (!window.confirm(`${row.party.isActive ? "Inativar" : "Reativar"} ${row.party.displayName}?`)) return;
  const attempt = `${row.party.id}:${!row.party.isActive}`;
  const clientActionId = statusAttempts.current.get(attempt) ?? newClientActionId();
  statusAttempts.current.set(attempt, clientActionId);
  try {
    await updateParty(context, row.party.id, { is_active: !row.party.isActive, client_action_id: clientActionId });
    statusAttempts.current.delete(attempt);
    setActionError(null);
    await refresh();
  } catch {
    setActionError("Não foi possível alterar a situação da pessoa.");
  }
}
const columns:readonly DenseColumn<PartyRegistryRow>[]=[{key:"name",header:"Nome / Razão social",render:row=><><strong>{row.party.displayName}</strong>{hasContact(row.party)?null:<span title="Falta: telefone ou e-mail" style={{marginLeft:"var(--space-8)"}}><StatusPill label="Falta completar" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" sm/></span>}</>},{key:"document",header:"Documento",render:row=>row.party.document??"Sem documento"},{key:"kinds",header:"Espécies",render:row=>row.party.kinds.length?row.party.kinds.map(value=>kindLabel[value]??value).join(" · "):"Só em processos"},{key:"city",header:"Cidade / UF",render:row=>locationOf(row.party)},{key:"processes",header:"Processos",tabular:true,render:row=>String(row.processCount)},{key:"status",header:"Situação",render:row=><StatusPill label={row.party.isActive?"Ativa":"Inativa"} bg={row.party.isActive?"var(--ps-ok-fundo)":"var(--surface-panel-muted)"} fg={row.party.isActive?"var(--ps-ok)":"var(--text-secondary)"} sm/>}];
const canRead=can("parties:read")&&!refused;
const searchScope = useRef<symbol | null>(null);
useEffect(() => {
  searchScope.current = canRead ? Symbol() : null;
  return () => { searchScope.current = null; };
}, [canRead, context, filter, kind, month, pageSize]);

const paletteSource = useCallback(async (term: string) => {
  const scope = searchScope.current;
  if (!scope) return [];
  const { rows } = await listPartyRegistry(context, { search: term, kind, month, filter, page: 1, pageSize });
  if (searchScope.current !== scope) return [];
  return rows.map(({ party }) => ({
    id: party.id,
    label: party.displayName,
    open: () => {
      if (searchScope.current !== scope) return;
      setSearch(term);
      setPage(1);
      setOpenId(party.id);
    },
  }));
}, [context, filter, kind, month, pageSize]);
usePaletteSource(canRead && context.tenantId ? paletteSource : null);
// Sem leitura boa nenhuma: erro. Com leitura boa e falha depois: dados desatualizados.
const unavailable=Boolean(error)&&!lastUpdatedAt;const noData=unavailable||(loading&&!lastUpdatedAt);const shown=(value:number)=>noData?"—":value;
const totalPages=Math.max(1,Math.ceil(data.total/pageSize));const pageStart=data.total?(page-1)*pageSize+1:0;const pageEnd=Math.min(page*pageSize,data.total);
if(!canRead)return <section className="page-stack work-orders-page"><PageHeader kicker="CADASTROS" title="Pessoas" subtitle="Proprietários, compradores, condutores, clientes, fornecedores e auto socorro num cadastro só."/><StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de pessoas. Peça ao administrador da organização."/></section>;
return <section className="page-stack work-orders-page"><PageHeader kicker="CADASTROS" title="Pessoas" subtitle="Proprietários, compradores, condutores, clientes, fornecedores e auto socorro num cadastro só." actions={can("parties:create")?<button type="button" className="pat-btn pat-btn--primary" onClick={()=>setFormOpen(true)}><Plus size={15} aria-hidden/> Nova pessoa</button>:null}/>
{actionError?<Alert title="Ação não concluída" tone="danger">{actionError}</Alert>:null}{error&&lastUpdatedAt?<StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={()=>void refresh()}/>:null}
<div className={canMerge?"pat-kpi-row pat-kpi-row--5":"pat-kpi-row pat-kpi-row--4"}><KpiStatCard icon={Users} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown(data.summary.active)} label="Pessoas ativas" hint="cadastros vigentes" onClick={()=>chooseFilter("active")} pressed={filter==="active"}/><KpiStatCard icon={FileQuestion} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown(data.summary.noDocument)} label="Sem documento confirmado" hint="precisam de conferência" onClick={()=>chooseFilter("no_document")} pressed={filter==="no_document"}/><KpiStatCard icon={Workflow} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown(data.summary.withProcess)} label="Com veículo em pátio" hint="papel em processo aberto" onClick={()=>chooseFilter("with_process")} pressed={filter==="with_process"}/><KpiStatCard icon={MapPinOff} iconBg="var(--ps-perigo-fundo)" iconColor="var(--ps-perigo)" value={shown(data.summary.noAddress)} label="Sem endereço" hint="a notificação não sai" onClick={()=>chooseFilter("no_address")} pressed={filter==="no_address"}/>{canMerge?<KpiStatCard icon={UserSearch} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={duplicatePending??"—"} label="Possivelmente duplicadas" hint="cadastros parecidos para conferir" onClick={()=>navigate("/cadastros/pessoas?vista=duplicadas")}/>:null}</div>
{!noData?<div className="pat-dash-duo"><Card title="Pessoas por espécie">{Object.keys(data.byKind).length?<ProportionBars ariaLabel="Pessoas por espécie" pressedKey={kind||null} onSelect={next=>chooseKind(kind===next?"":next)} items={Object.entries(data.byKind).map(([key,value])=>({key,label:kindLabel[key]??key,value,displayValue:String(value),color:"var(--color-core-primary)"}))}/>:<p className="pat-cell-muted">Os dados aparecem depois do primeiro cadastro.</p>}</Card>
<Card title="Pessoas novas por mês">
  {data.registrationsByMonth.length ? (
    <ProportionBars
      ariaLabel="Pessoas novas por mês"
      pressedKey={month || null}
      onSelect={next => chooseMonth(month === next ? "" : next)}
      items={data.registrationsByMonth.slice(-6).map(({ month: key, total }) => ({
        key,
        label: registrationMonthLabel(key),
        value: total,
        displayValue: String(total),
        color: "var(--color-core-primary)",
      }))}
    />
  ) : <p className="pat-cell-muted">Os dados aparecem depois do primeiro cadastro.</p>}
</Card></div>:null}
<div className="pat-os-tabs" role="tablist" aria-label="Filtrar pessoas por espécie">{kinds.map(item=><button key={item.value||"all"} type="button" role="tab" aria-selected={kind===item.value} className={kind===item.value?"pat-os-tab pat-os-tab--active":"pat-os-tab"} onClick={()=>chooseKind(item.value)}>{item.label}</button>)}</div>
<FilterChip label={search ? `Busca: ${search}` : null} onClear={() => { setSearch(""); setPage(1); setOpenId(null); }} />
<FilterChip label={kind||filter!=="all"?filterLabel(filter,kind):null} onClear={()=>{setKind("");setFilter("all");setPage(1);remember("","all")}}/>
<FilterChip label={month ? registrationMonthLabel(month) : null} onClear={() => chooseMonth("")} />
<Card title="Pessoas cadastradas" action={<span>{noData?"—":`${data.total} registro(s)`}</span>}>{loading&&data.rows.length===0?<Skeleton lines={7}/>:null}{!loading&&unavailable?<StatePanel embedded tone="error" title="Não foi possível carregar as pessoas" detail="Verifique a conexão e tente de novo." actions={<StatePanelAction label="Tentar de novo" onClick={()=>void refresh()}/>}/>:null}{!loading&&!unavailable&&data.rows.length===0?<StatePanel embedded tone="empty" title="Nenhuma pessoa encontrada" detail={search||kind||month||filter!=="all"?"Ajuste a busca ou os filtros.":"Cadastre a primeira pessoa para começar."}/>:null}{data.rows.length?<><DenseTable rows={data.rows} keyForRow={row=>row.party.id} columns={columns} sort={null} onSort={()=>undefined} expandedKey={openId} onRowClick={row=>setOpenId(current=>current===row.party.id?null:row.party.id)} renderDetail={row=><PartyDetail row={row} party={full[row.party.id]??row.party} personal={Boolean(full[row.party.id])} canReveal={can("parties:read_personal")} canUpdate={can("parties:update")} onReveal={()=>setPurposeFor(row)} onToggle={()=>void toggleActive(row)} onCompare={canMerge?()=>navigate(`/cadastros/pessoas?vista=duplicadas&pessoa=${encodeURIComponent(row.party.id)}`):undefined}/>}/><DenseListPagination page={page} pageSize={pageSize} pageSizeOptions={[10,25,50,100]} total={data.total} totalPages={totalPages} pageStart={pageStart} pageEnd={pageEnd} onPageChange={setPage} onPageSizeChange={size=>{setPageSize(size);setPage(1);remember(kind,filter,size)}}/></>:null}</Card>
{formOpen?<PartyFormModal context={context} onClose={()=>setFormOpen(false)} onSaved={()=>{setFormOpen(false);void refresh()}}/>:null}{purposeFor?<PurposeModal key={purposeFor.party.id} name={purposeFor.party.displayName} onClose={()=>setPurposeFor(null)} onConfirm={purpose=>void reveal(purposeFor,purpose)}/>:null}</section>}

function PartyDetail({row,party,personal,canReveal,canUpdate,onReveal,onToggle,onCompare}:{readonly row:PartyRegistryRow;readonly party:Party;readonly personal:boolean;readonly canReveal:boolean;readonly canUpdate:boolean;readonly onReveal:()=>void;readonly onToggle:()=>void;readonly onCompare?:()=>void}){
  const currentAddress=party.contacts.find(contact=>contact.kind==="ADDRESS"&&contact.isCurrent);
  const older=party.contacts.filter(contact=>contact.kind==="ADDRESS"&&!contact.isCurrent);
  const phone=party.contacts.find(contact=>contact.kind==="PHONE"&&contact.isCurrent)?.phone??"Sem telefone";
  const email=party.contacts.find(contact=>contact.kind==="EMAIL"&&contact.isCurrent)?.email??"Sem e-mail";
  return <div className="pat-ab-detail-content">
    <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
      <div className="pat-ab-detail-col">
        <DetailProp label="Identificação"><b>{party.kind==="COMPANY"?"Pessoa jurídica":"Pessoa física"}</b> · {party.documentType} {party.document??"a confirmar"}</DetailProp>
        {party.tradeName?<DetailProp label="Apelido / fantasia">{party.tradeName}</DetailProp>:null}
        <DetailProp label="Espécies">{party.kinds.map(value=>kindLabel[value]??value).join(", ")||"somente em processos"}</DetailProp>
        {party.notes?<DetailProp label="Observações">{party.notes}</DetailProp>:null}
      </div>
      <div className="pat-ab-detail-col">
        <DetailProp label="Endereço">{currentAddress?`${currentAddress.street??""}, ${currentAddress.number??"s/n"} · ${currentAddress.city??""}/${currentAddress.state??""}`:"Sem endereço vigente"}</DetailProp>
        <DetailProp label="Contato">{phone} · {email}</DetailProp>
        {older.length?<details><summary>Endereços anteriores ({older.length})</summary>{older.map(address=><p key={address.id}>{address.street}, {address.number} · até {formatDate(address.validTo)}</p>)}</details>:null}
        <DetailProp label="Onde aparece">{row.processCount} processo(s), {row.activeProcessCount} em aberto.</DetailProp>
        <DetailProp label="Próximo passo">{party.identityConfidence!=="CONFIRMED"?"Confirmar o documento desta pessoa.":!currentAddress?"Completar o endereço para permitir a notificação.":"Cadastro pronto para uso."}</DetailProp>
      </div>
    </div>
    {row.activeProcessCount>1?<Alert title="Fora do normal" tone="warning">Esta pessoa aparece em mais de um processo aberto. Confira os papéis antes de continuar.</Alert>:null}
    <div className="pat-ab-detail-actions">{canReveal&&!personal?<Button size="sm" onClick={onReveal}>Ver dados completos</Button>:null}{canUpdate?<Button size="sm" variant="secondary" onClick={onToggle}>{party.isActive?"Inativar":"Reativar"}</Button>:null}{onCompare?<Button size="sm" variant="ghost" onClick={onCompare}>Comparar com a parecida</Button>:null}</div>
  </div>;
}
function PurposeModal({name,onClose,onConfirm}:{readonly name:string;readonly onClose:()=>void;readonly onConfirm:(purpose:string)=>void}){const [purpose,setPurpose]=useState("");return <Modal title="Ver dados completos" open onClose={onClose}><div className="pat-ab-detail-content"><Alert title="Acesso registrado" tone="info">Informe por que precisa abrir os dados completos de {name}. O valor consultado não entra no registro.</Alert><Input label="Finalidade *" value={purpose} onChange={event=>setPurpose(event.target.value)} placeholder="Ex.: confirmar endereço para notificação"/><div className="pat-ab-detail-actions"><Button variant="ghost" onClick={onClose}>Cancelar</Button><Button disabled={!purpose.trim()} onClick={()=>onConfirm(purpose.trim())}>Abrir dados</Button></div></div></Modal>}
const registrationMonth = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
function registrationMonthLabel(month: string): string {
  const parsed = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!parsed) return month;
  return registrationMonth.format(new Date(`${month}-01T00:00:00Z`));
}

function hasContact(party:Party){return party.contacts.some(contact=>(contact.kind==="PHONE"||contact.kind==="EMAIL")&&contact.isCurrent);}
function locationOf(party:Party){const address=party.contacts.find(contact=>contact.kind==="ADDRESS"&&contact.isCurrent);return address?[address.city,address.state].filter(Boolean).join(" / "):"Sem endereço";}
function formatDate(value:string|null){return value?new Intl.DateTimeFormat("pt-BR").format(new Date(value)):"hoje";}
function filterLabel(filter:PartyRegistryFilter,kind:string){if(kind)return kinds.find(item=>item.value===kind)?.label??kindLabel[kind]??kind;return {all:"Todas",active:"Ativas",inactive:"Inativas",no_document:"Sem documento confirmado",no_address:"Sem endereço",with_process:"Com veículo em pátio"}[filter];}

export default PessoasPage;
