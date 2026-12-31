import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DenseListPagination, DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { Alert, Button, Chip, Input, Modal } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { getLotNotices, retryLotNotice, type NoticeItem, type NoticePage } from "../auction-comfort.service";
import type { AuctionApiContext } from "../auction.types";
import { formatDateTimeBr } from "../pages/views/leiloes.shared";

export function AuctionLotNotices({eventId}:{readonly eventId:string}) {
 const {session}=useAuth(),{activeContext}=useTenantContext(),{can}=usePermissions();
 const context=useMemo<AuctionApiContext>(()=>({token:session?.accessToken,tenantId:activeContext?.tenantId,branchId:activeContext?.branchId,role:activeContext?.role,permissions:activeContext?.permissions}),[session?.accessToken,activeContext]);
 return can("impound:read")?<NoticesBody key={`${eventId}:${context.tenantId}:${context.branchId}`} eventId={eventId} context={context} canRetry={can("auction:send_lot")}/>:null;
}
function NoticesBody({context,eventId,canRetry}:{readonly context:AuctionApiContext;readonly eventId:string;readonly canRetry:boolean}) {
 const [page,setPage]=useState(1),[data,setData]=useState<NoticePage|null>(null),[error,setError]=useState<string|null>(null),[loading,setLoading]=useState(true);
 const [selected,setSelected]=useState<NoticeItem|null>(null),[open,setOpen]=useState(false),[reason,setReason]=useState(""),[ack,setAck]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState<string|null>(null);
 const generation=useRef(0),alive=useRef(true),running=useRef(false),action=useRef(crypto.randomUUID());
 const load=useCallback(async()=>{const ticket=++generation.current;setLoading(true);try{const next=await getLotNotices(context,eventId,page);if(alive.current && ticket===generation.current){setData(next);setError(null);setSelected(current=>current ? next.items.find(row=>row.id===current.id) ?? current : null);}}catch{if(alive.current && ticket===generation.current)setError("Não foi possível consultar os avisos. Atualize a lista.");}finally{if(alive.current && ticket===generation.current)setLoading(false);}},[context,eventId,page]);
 useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;generation.current++;};},[load]);
 useAutoRefresh(load,{enabled:!open && !loading && !error});
 async function retry(){if(running.current || !selected || !ack || reason.trim().length<1)return;running.current=true;setBusy(true);setError(null);try{await retryLotNotice(context,eventId,selected.id,action.current,reason.trim());if(alive.current){setOpen(false);setNotice("Reenvio solicitado. A lista mostrará quando o envio for confirmado.");void load();}}catch{if(alive.current)setError("Não foi possível confirmar o reenvio. Repetir o mesmo pedido não cria outra tentativa.");}finally{running.current=false;if(alive.current)setBusy(false);}}
 const columns:DenseColumn<NoticeItem>[]=[
  {key:"assunto",header:"Aviso",render:row=><span>{row.title}{row.overdue?<Chip tone="danger"> · Pendente há mais de 24 horas</Chip>:null}</span>},
  {key:"data",header:"Solicitado em",width:145,render:row=>formatDateTimeBr(row.requestedAt)},
  {key:"situação",header:"Situação",width:145,render:row=>row.status==="COMPLETED"?"Envio confirmado":row.status==="PENDING"?"Aguardando envio":"Conferir envio"},
 ];
 return <section className="leiloes-lote" aria-label="Avisos ao leiloeiro">
  <div className="leiloes-lote__top">Avisos ao leiloeiro</div>
  {notice?<p role="status">{notice}</p>:null}
  {error?<div role="alert"><Alert title="Confira os avisos" tone="warning">{error}</Alert></div>:null}
  {canRetry || error ? <Button type="button" variant="secondary" disabled={busy || loading} onClick={()=>void load()}>Atualizar avisos</Button> : null}
  {loading && !data?<p>Carregando avisos…</p>:null}
  {data?.items.length?<><DenseTable key={data.page} columns={columns} rows={data.items} keyForRow={row=>row.id} sort={null} onSort={()=>undefined} onRowClick={row=>setSelected(current=>current?.id===row.id?null:row)} expandedKey={selected?.id ?? null} renderDetail={row=><div className="pat-ab-detail-content"><p>{row.message}</p>{canRetry && row.canRetry?<Button type="button" variant="secondary" disabled={busy} onClick={()=>{setReason("");setAck(false);action.current=crypto.randomUUID();setError(null);setOpen(true);}}>Solicitar reenvio do aviso</Button>:null}</div>}/>
   <DenseListPagination page={page} pageSize={25} pageSizeOptions={[25]} total={data.total} totalPages={Math.max(1,Math.ceil(data.total/25))} pageStart={(page-1)*25+1} pageEnd={Math.min(page*25,data.total)} onPageChange={setPage} onPageSizeChange={()=>undefined}/></>:data?<p>Nenhum aviso de retirada ou restrição neste leilão.</p>:null}

  {open?<Modal open title="Reenviar aviso ao leiloeiro" onClose={()=>{if(!running.current)setOpen(false);}}><form className="rp-janela" onSubmit={event=>{event.preventDefault();void retry();}}><div className="rp-janela__campos">
   <p className="rp-janela__largo">A tentativa anterior será preservada. Confira com o destinatário antes de reenviar um aviso sem confirmação.</p>
   <Input label="Motivo do reenvio" value={reason} minLength={1} maxLength={500} disabled={busy} onChange={event=>setReason(event.target.value)} required/>
   <label className="rp-janela__largo" style={{minHeight:44,display:"flex",alignItems:"center",gap:8}}><input type="checkbox" checked={ack} disabled={busy} onChange={event=>setAck(event.target.checked)}/>Confirmo o reenvio; se a primeira cópia chegou, o leiloeiro receberá outra.</label>
   {error?<p role="alert">{error}</p>:null}
  </div><footer className="rp-janela__rodape"><Button type="button" variant="secondary" disabled={busy} onClick={()=>setOpen(false)}>Cancelar</Button><Button type="submit" disabled={busy || !ack || reason.trim().length<1}>{busy?"Solicitando…":"Solicitar reenvio"}</Button></footer></form></Modal>:null}
 </section>;
}
