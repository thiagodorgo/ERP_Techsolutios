import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

test("POST /parties sem parties:create é recusado pelo backend",async()=>{
  process.env.LOG_LEVEL="silent";process.env.CORE_SAAS_PERSISTENCE="memory";
  const [{createApp},{CoreSaasRegistry},{MemoryCoreSaasAdapter},{InMemoryCoreSaasStore},{resetPartyRuntimeForTests}]=await Promise.all([import("../../src/app.js"),import("../../src/modules/core-saas/services/core-saas.service.js"),import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),import("../../src/modules/core-saas/store/core-saas.store.js"),import("../../src/modules/parties/party.service.js")]);
  const core=new CoreSaasRegistry(new InMemoryCoreSaasStore());const tenant=core.createTenant({name:"Organização Sintética",modules:["customers"]});const user=core.createUser({tenantId:tenant.id,name:"Operador Sintético",email:"operator@example.invalid",roles:["operator"]});const server:Server=createApp(new MemoryCoreSaasAdapter(core)).listen(0,"127.0.0.1");await new Promise<void>(resolve=>server.once("listening",resolve));
  try{const port=(server.address() as AddressInfo).port;const response=await fetch(`http://127.0.0.1:${port}/api/v1/parties`,{method:"POST",headers:{"content-type":"application/json","x-tenant-id":tenant.id,"x-user-id":user.id,"x-role":"operator"},body:JSON.stringify({kind:"PERSON",display_name:"Pessoa Sintética",document_type:"NONE"})});assert.equal(response.status,403);}
  finally{await new Promise<void>(resolve=>server.close(()=>resolve()));resetPartyRuntimeForTests();}
});

test("GET /parties/registry devolve a lista sempre mascarada, mesmo para quem lê dado pessoal",async()=>{
  process.env.LOG_LEVEL="silent";process.env.CORE_SAAS_PERSISTENCE="memory";
  const [{createApp},{CoreSaasRegistry},{MemoryCoreSaasAdapter},{InMemoryCoreSaasStore},{resetPartyRuntimeForTests}]=await Promise.all([import("../../src/app.js"),import("../../src/modules/core-saas/services/core-saas.service.js"),import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),import("../../src/modules/core-saas/store/core-saas.store.js"),import("../../src/modules/parties/party.service.js")]);
  resetPartyRuntimeForTests();
  const core=new CoreSaasRegistry(new InMemoryCoreSaasStore());const tenant=core.createTenant({name:"Organização Sintética",modules:["customers"]});const user=core.createUser({tenantId:tenant.id,name:"Administradora Sintética",email:"admin@example.invalid",roles:["tenant_admin"]});const server:Server=createApp(new MemoryCoreSaasAdapter(core)).listen(0,"127.0.0.1");await new Promise<void>(resolve=>server.once("listening",resolve));
  try{
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;const headers={"content-type":"application/json","x-tenant-id":tenant.id,"x-user-id":user.id,"x-role":"tenant_admin"};
    const created=await fetch(`${base}/parties`,{method:"POST",headers,body:JSON.stringify({kind:"PERSON",display_name:"Maria Sintética Souza",document_type:"CPF",document:"52998224725",contacts:[{kind:"PHONE",source:"OPERATOR",phone:"11988887777"},{kind:"EMAIL",source:"OPERATOR",email:"maria@example.invalid"}]})});
    assert.equal(created.status,201);
    // Controle: este ator lê dado pessoal (a criação devolve o nome inteiro); a máscara da lista é regra, não falta de permissão.
    assert.equal(((await created.json()) as {data:{displayName:string}}).data.displayName,"Maria Sintética Souza");
    const registry=await fetch(`${base}/parties/registry`,{headers});assert.equal(registry.status,200);
    const body=(await registry.json()) as {data:{rows:{party:{displayName:string;document:string|null;contacts:{phone:string|null;email:string|null}[]}}[]}};
    assert.equal(body.data.rows.length,1);const party=body.data.rows[0].party;
    assert.equal(party.displayName,"M. S. S.");assert.equal(party.document,"********725");
    assert.deepEqual(party.contacts.map(c=>c.phone??c.email).sort(),["********777","***@example.invalid"]);
    assert.ok(!JSON.stringify(body).includes("Maria")&&!JSON.stringify(body).includes("52998224725"));
  }
  finally{await new Promise<void>(resolve=>server.close(()=>resolve()));resetPartyRuntimeForTests();}
});

test("GET/PUT /parties/process-filters/preferences: preferência isolada por usuário+organização e allowlist",async()=>{
  process.env.LOG_LEVEL="silent";process.env.CORE_SAAS_PERSISTENCE="memory";
  const [{createApp},{CoreSaasRegistry},{MemoryCoreSaasAdapter},{InMemoryCoreSaasStore},{resetPartyRuntimeForTests}]=await Promise.all([import("../../src/app.js"),import("../../src/modules/core-saas/services/core-saas.service.js"),import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),import("../../src/modules/core-saas/store/core-saas.store.js"),import("../../src/modules/parties/party.service.js")]);
  resetPartyRuntimeForTests();
  const core=new CoreSaasRegistry(new InMemoryCoreSaasStore());const tenant=core.createTenant({name:"Organização Sintética",modules:["customers"]});const other=core.createTenant({name:"Outra Organização Sintética",modules:["customers"]});const userA=core.createUser({tenantId:tenant.id,name:"Gestora A",email:"a@example.invalid",roles:["manager"]});const userB=core.createUser({tenantId:tenant.id,name:"Gestora B",email:"b@example.invalid",roles:["manager"]});const otherUser=core.createUser({tenantId:other.id,name:"Gestora Outra",email:"c@example.invalid",roles:["manager"]});const server:Server=createApp(new MemoryCoreSaasAdapter(core)).listen(0,"127.0.0.1");await new Promise<void>(resolve=>server.once("listening",resolve));
  try{
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/parties/process-filters/preferences`;
    const headers=(tenantId:string,userId:string)=>({"content-type":"application/json","x-tenant-id":tenantId,"x-user-id":userId,"x-role":"manager"});
    const empty=await (await fetch(base,{headers:headers(tenant.id,userA.id)})).json() as {data:Record<string,unknown>};
    assert.deepEqual(empty.data,{});
    const put=await fetch(base,{method:"PUT",headers:headers(tenant.id,userA.id),body:JSON.stringify({person_gap:"missing_owner"})});assert.equal(put.status,200);
    assert.deepEqual((await put.json() as {data:Record<string,unknown>}).data,{personGap:"missing_owner"});
    // Isolamento por usuário na MESMA organização.
    const b=await (await fetch(base,{headers:headers(tenant.id,userB.id)})).json() as {data:Record<string,unknown>};
    assert.deepEqual(b.data,{});
    // Isolamento por organização.
    const cross=await (await fetch(base,{headers:headers(other.id,otherUser.id)})).json() as {data:Record<string,unknown>};
    assert.deepEqual(cross.data,{});
    // Começar do zero limpa SÓ o ator (user+tenant).
    const clear=await fetch(base,{method:"PUT",headers:headers(tenant.id,userA.id),body:JSON.stringify({person_gap:null})});assert.equal(clear.status,200);
    assert.deepEqual((await clear.json() as {data:Record<string,unknown>}).data,{});
    const bAfter=await (await fetch(base,{headers:headers(tenant.id,userB.id)})).json() as {data:Record<string,unknown>};
    assert.deepEqual(bAfter.data,{});
    // Allowlist: valor inválido é 422 com reason person_gap.
    const invalid=await fetch(base,{method:"PUT",headers:headers(tenant.id,userA.id),body:JSON.stringify({person_gap:"none"})});
    assert.equal(invalid.status,422);const invalidBody=await invalid.json() as {error:{reason:string}};assert.equal(invalidBody.error.reason,"person_gap");
  }
  finally{await new Promise<void>(resolve=>server.close(()=>resolve()));resetPartyRuntimeForTests();}
});

test("consulta externa exige permissão própria no backend",async()=>{
  process.env.LOG_LEVEL="silent";process.env.CORE_SAAS_PERSISTENCE="memory";
  const [{createApp},{CoreSaasRegistry},{MemoryCoreSaasAdapter},{InMemoryCoreSaasStore}]=await Promise.all([import("../../src/app.js"),import("../../src/modules/core-saas/services/core-saas.service.js"),import("../../src/modules/core-saas/services/memory-core-saas.adapter.js"),import("../../src/modules/core-saas/store/core-saas.store.js")]);
  const core=new CoreSaasRegistry(new InMemoryCoreSaasStore());const tenant=core.createTenant({name:"Organização Sintética",modules:["customers"]});const viewer=core.createUser({tenantId:tenant.id,name:"Consulta Sintética",email:"viewer@example.invalid",roles:["viewer"]});const server:Server=createApp(new MemoryCoreSaasAdapter(core)).listen(0,"127.0.0.1");await new Promise<void>(resolve=>server.once("listening",resolve));
  try{const port=(server.address() as AddressInfo).port;const response=await fetch(`http://127.0.0.1:${port}/api/v1/impound-processes/${randomUUID()}/external-owner-lookup`,{method:"POST",headers:{"content-type":"application/json","x-tenant-id":tenant.id,"x-user-id":viewer.id,"x-role":"viewer"}});assert.equal(response.status,403);}
  finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
