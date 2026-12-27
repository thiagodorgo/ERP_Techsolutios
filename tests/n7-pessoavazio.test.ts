import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

test("PATCH pessoa recusa apagar listas existentes e preserva legado", async () => {
  const [{createApp},{CoreSaasRegistry},{MemoryCoreSaasAdapter},{InMemoryCoreSaasStore},{getMemoryPartyRepositoryForTests,resetPartyRuntimeForTests}] = await Promise.all([import("../src/app.js"),import("../src/modules/core-saas/services/core-saas.service.js"),import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),import("../src/modules/core-saas/store/core-saas.store.js"),import("../src/modules/parties/party.service.js")]);
  resetPartyRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({name:"Organização Sintética",modules:["customers"]});
  const user = core.createUser({tenantId:tenant.id,name:"Administrador",email:"admin@example.invalid",roles:["tenant_admin"]});
  const repo = getMemoryPartyRepositoryForTests();
  const create = (complete:boolean) => repo.create({tenantId:tenant.id,kind:"PERSON",displayName:"Original",documentType:complete?"CPF":"NONE",documentKey:complete?"52998224725":undefined,identityConfidence:complete?"CONFIRMED":"PROVISIONAL",isActive:true,documents:complete?[{type:"RG",value:"123",source:"OPERATOR"}]:[],contacts:complete?[{kind:"PHONE",source:"OPERATOR",phone:"11999999999"}]:[],kinds:[],createdBy:user.id,updatedBy:user.id});
  const full=await create(true), old=await create(false);
  const server=createApp(new MemoryCoreSaasAdapter(core)).listen(0,"127.0.0.1"); await new Promise<void>(resolve=>server.once("listening",resolve));
  try {
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/parties`;
    const headers={"content-type":"application/json","x-tenant-id":tenant.id,"x-user-id":user.id,"x-role":"tenant_admin"};
    const patch=(id:string,body:unknown)=>fetch(`${base}/${id}`,{method:"PATCH",headers,body:JSON.stringify(body)});
    for(const [field,reason] of [["documents","document_required"],["contacts","contact_required"]] as const){
      const before=await repo.findById(tenant.id,full.id);
      const response=await patch(full.id,{display_name:"Não gravar",[field]:[]});
      assert.equal(response.status,422,field);
      assert.equal(((await response.json()) as {error:{reason:string}}).error.reason,reason);
      assert.deepEqual(await repo.findById(tenant.id,full.id),before);
    }
    assert.equal((await patch(full.id,{display_name:"Alterada"})).status,200);
    assert.equal((await repo.findById(tenant.id,full.id))?.displayName,"Alterada");
    assert.equal((await patch(old.id,{display_name:"Legado",documents:[],contacts:[]})).status,200);
    assert.equal((await repo.findById(tenant.id,old.id))?.displayName,"Legado");
  } finally { await new Promise<void>(resolve=>server.close(()=>resolve())); resetPartyRuntimeForTests(); }
});
