import { useEffect, useRef, useState } from "react";
import { Alert, Button, Modal } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { confirmAuctionPayments, paymentRowLabel, type PaymentBatchRow } from "../auction-comfort.service";
import type { AuctionApiContext } from "../auction.types";
import type { ReturnItem } from "../auction-return.adapter";

export function AuctionPaymentBatchAction({context,eventId,items,onChanged}:{readonly context:AuctionApiContext;readonly eventId:string;readonly items:readonly ReturnItem[];readonly onChanged:()=>Promise<void>}) {
 const {can}=usePermissions();
 const [open,setOpen]=useState(false),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[result,setResult]=useState<PaymentBatchRow[]|null>(null);
 const submitting=useRef(false),alive=useRef(true);
 useEffect(()=>()=>{alive.current=false;},[]);
 if(!["impound:read","auction:record_result","impound:transition"].every(key=>can(key)))return null;
 const candidates=items.filter(item=>item.situation==="sold");
 if(candidates.length===0)return null;
 async function submit() {
  if(submitting.current || selected.length===0)return;submitting.current=true;setBusy(true);setError(null);
  try { const rows=await confirmAuctionPayments(context,eventId,selected);if(alive.current){setResult(rows);setOpen(false);setSelected([]);void onChanged().catch(()=>undefined);} }
  catch {if(alive.current)setError("Não foi possivel confirmar a resposta. Confira a lista; repetir não duplica pagamentos.");}
  finally{submitting.current=false;if(alive.current)setBusy(false);}
 }
 return <div className="leilões-envio__aviso">
  <Button type="button" variant="secondary" onClick={()=>{setOpen(true);setError(null);setResult(null);}}>Confirmar pagamentos</Button>
  {result?<div><Alert title="Resultado da confirmação" tone={result.some(row=>row.status==="WAITING")?"warning":"success"}>Confira o resultado de cada veículo.</Alert><ul>{result.map(row=><li key={row.processId}>{items.find(item=>item.processId===row.processId)?.plate ?? "Veículo"}: {paymentRowLabel(row)}</li>)}</ul></div>:null}
  {open?<Modal open title="Confirmar pagamentos" onClose={()=>{if(!submitting.current)setOpen(false);}}>
   <form className="rp-janela" onSubmit={event=>{event.preventDefault();void submit();}}>
    <div className="rp-janela__campos"><p className="rp-janela__largo">Marque os veículos desta página cujo pagamento do arrematante foi conferido. Quem registrou a venda precisa de outra pessoa para confirmar. O repasse do leiloeiro é registrado separadamente na ficha.</p>
     {error?<div role="alert" className="rp-janela__largo"><Alert title="Confira o resultado" tone="danger">{error}</Alert></div>:null}
     {candidates.map(item=><label key={item.processId} className="rp-janela__largo" style={{minHeight:44,display:"flex",alignItems:"center",gap:8}}><input type="checkbox" checked={selected.includes(item.processId)} disabled={busy} onChange={event=>setSelected(current=>event.target.checked?[...current,item.processId]:current.filter(id=>id!==item.processId))}/>{item.plate ?? "Veículo sem placa"} · lote {item.lotNumber ?? "sem número"}</label>)}
    </div><footer className="rp-janela__rodape"><Button type="button" variant="secondary" disabled={busy} onClick={()=>setOpen(false)}>Cancelar</Button><Button type="submit" disabled={busy || selected.length===0}>{busy?"Confirmando…":"Confirmar selecionados"}</Button></footer>
   </form></Modal>:null}
 </div>;
}
