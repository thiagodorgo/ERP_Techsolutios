import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryExternalLookupRepository } from "../../src/modules/parties/external-lookup/external-lookup.repository.js";
import { ExternalLookupService } from "../../src/modules/parties/external-lookup/external-lookup.service.js";

const scope={listByUserForTenant:async()=>[{scope_type:"ORGANIZATION"}]};
test("L1 e L3 contam uso e reserva ainda não liquidada no dia de São Paulo sem escrever",async()=>{
  const tenantId=randomUUID(),userId=randomUUID(),processId=randomUUID(),now=new Date("2026-12-04T15:00:00Z");
  const repository=new InMemoryExternalLookupRepository(); repository.seedUser(tenantId,userId,"Operador Sintético"); repository.seedProcess({tenantId,processId,plate:"ABC1D23"});
  const provider={ready:true,source:"fake",unitCost:"1",currency:"BRL",async lookupOwnerByPlate(){return {status:"NOT_FOUND" as const,opaqueResult:{}};}};
  const service=new ExternalLookupService(repository,provider,scope,()=>now); const actor={tenantId,userId,roles:["operator"],permissions:["parties:external_lookup"]};
  await service.configureDailyLimit(actor,userId,2); await repository.reserve(tenantId,userId,now,processId);
  const state=await service.getMyState(actor); assert.deepEqual({availability:state.availability,dailyLimit:state.dailyLimit,usedToday:state.usedToday,unsettledToday:state.unsettledToday,remainingToday:state.remainingToday},{availability:"AVAILABLE",dailyLimit:2,usedToday:1,unsettledToday:1,remainingToday:1});
  const list=await service.listLimits(actor,50,undefined); assert.equal(list.items[0]?.unsettledToday,1); assert.equal(repository.outcomes.length,0);
});

test("provedor pendente prevalece na disponibilidade e o dia seguinte não conta órfã anterior",async()=>{
  const tenantId=randomUUID(),userId=randomUUID(),processId=randomUUID(); let now=new Date("2026-12-04T15:00:00Z");
  const repository=new InMemoryExternalLookupRepository(); repository.seedProcess({tenantId,processId,plate:"ABC1D23"});
  const service=new ExternalLookupService(repository,{ready:false,source:"pending",unitCost:"0",currency:"BRL",async lookupOwnerByPlate(){throw new Error("pending");}},scope,()=>now);
  const actor={tenantId,userId,roles:["operator"],permissions:["parties:external_lookup"]}; await service.configureDailyLimit(actor,userId,2); await repository.reserve(tenantId,userId,now,processId);
  assert.equal((await service.getMyState(actor)).availability,"PROVIDER_UNAVAILABLE"); now=new Date("2026-12-05T15:00:00Z"); assert.equal((await service.getMyState(actor)).unsettledToday,0);
});
