import { apiRequest } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";
export type PaymentBatchRow = { processId: string; status: "APPLIED" | "REPLAYED" | "WAITING"; reason?: string };
export type NoticeItem = { id: string; title: string; message: string; status: "PENDING" | "FAILED" | "COMPLETED"; requestedAt: string; attemptedAt: string | null; overdue: boolean; canRetry: boolean };
export type NoticePage = {items:NoticeItem[];total:number;page:number;limit:number};
const eventPath=(eventId:string)=>`/auction-events/${encodeURIComponent(eventId)}`;
export async function confirmAuctionPayments(context:AuctionApiContext,eventId:string,processIds:string[]):Promise<PaymentBatchRow[]> {
 const raw=await apiRequest<{rows:PaymentBatchRow[]}>(`${eventPath(eventId)}/payments/confirm`,{...context,method:"POST",body:{process_ids:processIds,payment_confirmed:true}});
 if(!raw || !Array.isArray(raw.rows) || raw.rows.length!==processIds.length || raw.rows.some((r,i)=>r.processId!==processIds[i] || !["APPLIED","REPLAYED","WAITING"].includes(r.status))) throw new Error("Resposta de pagamento inválida");
 return raw.rows;
}
export async function getLotNotices(context:AuctionApiContext,eventId:string,page:number):Promise<NoticePage> {
 const raw=await apiRequest<NoticePage>(`${eventPath(eventId)}/lot-notices?page=${page}`,context);
 if(!raw || !Array.isArray(raw.items) || !Number.isInteger(raw.total) || raw.total<0 || raw.page!==page || raw.limit!==25 || raw.items.some(r=>typeof r.id!=="string" || typeof r.title!=="string" || typeof r.message!=="string" || !["PENDING","FAILED","COMPLETED"].includes(r.status) || typeof r.overdue!=="boolean" || typeof r.canRetry!=="boolean" || !Number.isFinite(Date.parse(r.requestedAt)))) throw new Error("Resposta de avisos inválida");
 return raw;
}
export async function retryLotNotice(context:AuctionApiContext,eventId:string,id:string,actionId:string,reason:string) {
 await apiRequest(`${eventPath(eventId)}/lot-notices/${encodeURIComponent(id)}/retry`,{...context,method:"POST",body:{client_action_id:actionId,reason,repeat_acknowledged:true}});
}
export function paymentRowLabel(row:PaymentBatchRow) {
 if(row.status==="APPLIED")return "Pagamento confirmado";
 if(row.status==="REPLAYED")return "Pagamento já confirmado";
 if(row.reason==="self_confirmation_forbidden")return "Aguarda outra pessoa confirmar";
 if(row.reason==="payment_confirmation_not_attempted")return "Aguarda nova tentativa";
 if(row.reason==="payment_confirmation_interrupted")return "Confira a situação antes de tentar novamente";
 return "Aguardando conferência no dossiê";
}
