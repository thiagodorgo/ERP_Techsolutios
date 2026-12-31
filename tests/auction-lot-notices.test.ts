import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { getMemoryLotNoticeUnitForTests } from "../src/modules/auction/auction-lot-notice.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

test("aviso atrasado aparece e reenvio manual preserva o anterior sem repetir o pedido", async () => {
 const tenantId=randomUUID(), eventId=randomUUID(), userId=randomUUID(), id=randomUUID(), dispatchId=randomUUID(), unit=getMemoryLotNoticeUnitForTests(), ago=new Date(Date.now()-25*3600000);
 unit.events.set(eventId,{tenantId,branchId:null});
 unit.rows.push({id,tenantId,eventId,dispatchId,branchId:null,yardIds:[],rootId:id,title:"Veiculo retirado do lote",message:"Retire o veiculo de placa ABC1D23 do leilao.",status:"FAILED",createdAt:ago,firstRequestedAt:ago,processedAt:ago,eventType:"auction.lot_dispatch.manual_withdrawal_notice_requested",payload:{title:"Veiculo retirado do lote",message:"Retire o veiculo de placa ABC1D23 do leilao."},idempotencyKey:"initial"});
 await getMemoryUserAccessScopeStoreForTests().replace({tenantId,userId,actorUserId:userId,scopes:[{scopeType:"ORGANIZATION",resourceId:null}]});
 const app=express();app.use(express.json(),createAuctionRouter());const server=app.listen(0,"127.0.0.1");if(!server.listening)await new Promise<void>(r=>server.once("listening",r));
 const call=async(suffix="",body?:unknown,permissions="impound:read,auction:send_lot")=>{
  const response=await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/auction-events/${eventId}/lot-notices${suffix}`,{method:body===undefined?"GET":"POST",headers:{"content-type":"application/json","x-tenant-id":tenantId,"x-user-id":userId,"x-role":"manager","x-permissions":permissions},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,body:await response.json().catch(()=>({})) as {items?:{overdue:boolean;canRetry:boolean;status:string}[];id?:string}};
 };
 try {
  const list=await call();assert.equal(list.status,200);assert.equal(list.body.items?.[0].overdue,true);assert.equal(list.body.items?.[0].canRetry,true);
  const input={client_action_id:randomUUID(),reason:"Conferido com o destinatario",repeat_acknowledged:true};
  assert.equal((await call(`/${id}/retry`,input,"impound:read")).status,403);
  assert.equal((await call(`/${id}/retry`,{...input,repeat_acknowledged:false})).status,422);
  const retry=await call(`/${id}/retry`,input);assert.equal(retry.status,201);assert.ok(retry.body.id);
  assert.equal(unit.rows.find(r=>r.id===id)?.status,"FAILED");
  const repeated=await call(`/${id}/retry`,input);assert.equal(repeated.status,200);assert.equal(repeated.body.id,retry.body.id);assert.equal(unit.rows.filter(r=>r.tenantId===tenantId).length,2);
  assert.equal((await call(`/${id}/retry`,{...input,client_action_id:input.client_action_id.toUpperCase()})).status,200);
  assert.equal((await call(`/${id}/retry`,{...input,reason:"Outra justificativa do pedido"})).status,409);
  assert.equal((await call(`/${id}/retry`,{...input,client_action_id:randomUUID()})).status,409);
  const after=await call();assert.equal(after.body.items?.length,1);assert.equal(after.body.items?.[0].status,"PENDING");assert.equal(after.body.items?.[0].overdue,true);
 } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
