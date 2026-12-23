import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

test("B-LEG-M08-07: conta de remessa exige segundo administrador e preserva trilha",async()=>withApi(async({baseUrl,seed})=>{
  const party=await createCompany(baseUrl,seed.tenantA,seed.adminA);
  const incomplete=await requestJson(baseUrl,`/api/v1/parties/${party.id}/bank-accounts`,{method:"POST",headers:auth(seed.tenantA,seed.adminA,"tenant_admin"),body:{bank_code:"1",agency:"1234",agency_digit:"5",account:"98765",account_digit:"4",account_type:"CHECKING"}});
  assert.equal(incomplete.status,400);assert.equal(incomplete.body.error.reason,"bank_code");
  const pending=await requestJson(baseUrl,`/api/v1/parties/${party.id}/bank-accounts`,{method:"POST",headers:auth(seed.tenantA,seed.adminA,"tenant_admin"),body:{bank_code:"001",agency:"1234",agency_digit:"5",account:"98765",account_digit:"4",account_type:"CHECKING"}});
  assert.equal(pending.status,201);assert.equal(pending.body.data.status,"PENDING_CONFIRMATION");assert.equal(pending.body.data.tenantId,undefined);
  const sameActor=await requestJson(baseUrl,`/api/v1/parties/bank-accounts/${pending.body.data.id}/confirm`,{method:"POST",headers:auth(seed.tenantA,seed.adminA,"tenant_admin"),body:{reason:"Conferencia cadastral"}});
  assert.equal(sameActor.status,409);assert.equal(sameActor.body.error.reason,"same_actor");
  const forbidden=await requestJson(baseUrl,`/api/v1/parties/bank-accounts/${pending.body.data.id}/confirm`,{method:"POST",headers:auth(seed.tenantA,seed.managerA,"manager"),body:{reason:"Sem alcada"}});
  assert.equal(forbidden.status,403);
  const confirmed=await requestJson(baseUrl,`/api/v1/parties/bank-accounts/${pending.body.data.id}/confirm`,{method:"POST",headers:auth(seed.tenantA,seed.adminA2,"tenant_admin"),body:{reason:"Dados conferidos"}});
  assert.equal(confirmed.status,200);assert.equal(confirmed.body.data.status,"CONFIRMED");assert.equal(confirmed.body.data.confirmedBy,seed.adminA2.id);
  const events=await requestJson(baseUrl,`/api/v1/parties/bank-accounts/${pending.body.data.id}/events`,{headers:auth(seed.tenantA,seed.adminA,"tenant_admin")});
  assert.deepEqual(events.body.data.map((event:{action:string})=>event.action),["CREATED","CONFIRMED"]);assert.ok(events.body.data.every((event:Record<string,unknown>)=>event.bankCode===undefined&&event.account===undefined));
}));

test("B-LEG-M08-07: isolamento cobre tres organizacoes e ignora tenant do corpo",async()=>withApi(async({baseUrl,seed})=>{
  const party=await createCompany(baseUrl,seed.tenantA,seed.adminA);
  const incompleteParty=await requestJson(baseUrl,"/api/v1/parties",{method:"POST",headers:auth(seed.tenantA,seed.adminA,"tenant_admin"),body:{kind:"COMPANY",display_name:"Empresa Incompleta",document_type:"CNPJ",document:"19131243000197",contacts:[{kind:"ADDRESS",source:"LEGACY",street:"Rua Teste",city:"Sao Paulo",state:"SP",postal_code:"01001000"},{kind:"PHONE",source:"LEGACY",phone:"1130000000"},{kind:"EMAIL",source:"LEGACY",email:"incompleta@example.invalid"}]}});
  assert.equal(incompleteParty.status,201);
  const rejected=await requestJson(baseUrl,`/api/v1/parties/legal-entities/organization/${incompleteParty.body.data.id}`,{method:"PUT",headers:auth(seed.tenantA,seed.adminA,"tenant_admin")});
  assert.equal(rejected.status,422);assert.equal(rejected.body.error.reason,"address");
  const linked=await requestJson(baseUrl,`/api/v1/parties/legal-entities/organization/${party.id}`,{method:"PUT",headers:auth(seed.tenantA,seed.adminA,"tenant_admin"),body:{tenant_id:seed.tenantC.id}});
  assert.equal(linked.status,200);assert.equal(linked.body.data.document,"11222333000181");
  for(const [tenant,user] of [[seed.tenantB,seed.adminB],[seed.tenantC,seed.adminC]] as const){const hidden=await requestJson(baseUrl,`/api/v1/parties/legal-entities/organization/${party.id}`,{method:"PUT",headers:auth(tenant,user,"tenant_admin")});assert.equal(hidden.status,404);}
  const issuer=await requestJson(baseUrl,"/api/v1/parties/legal-entities/organization",{headers:auth(seed.tenantA,seed.adminA,"tenant_admin")});
  assert.equal(issuer.status,200);assert.equal(issuer.body.data.contacts.find((contact:{kind:string})=>contact.kind==="ADDRESS").ibgeCode,"3550308");
}));

test("B-LEG-M08-07: complemento autorizado cadastra somente dono com documento, telefone e email",async()=>withApi(async({baseUrl,seed})=>{
  const forbidden=await requestJson(baseUrl,"/api/v1/parties/authorized-transporters",{headers:auth(seed.tenantA,seed.managerA,"manager")});
  assert.equal(forbidden.status,403);
  const invalid=await requestJson(baseUrl,"/api/v1/parties/authorized-transporters",{method:"POST",headers:auth(seed.tenantA,seed.transporterA,"legacy_complement_transport_authorizations"),body:{display_name:"Responsavel Teste",document_type:"CPF",document:"52998224725",contacts:[{kind:"PHONE",source:"LEGACY",phone:"11900000000"}]}});
  assert.equal(invalid.status,400);assert.equal(invalid.body.error.reason,"contacts");
  const created=await requestJson(baseUrl,"/api/v1/parties/authorized-transporters",{method:"POST",headers:auth(seed.tenantA,seed.transporterA,"legacy_complement_transport_authorizations"),body:{tenant_id:seed.tenantB.id,display_name:"Responsavel Teste",document_type:"CPF",document:"52998224725",contacts:[{kind:"PHONE",source:"LEGACY",phone:"11900000000"},{kind:"EMAIL",source:"LEGACY",email:"responsavel@example.invalid"}]}});
  assert.equal(created.status,201);assert.deepEqual(created.body.data.kinds,["AUTHORIZED_TRANSPORTER"]);assert.equal(created.body.data.tenantId,undefined);
  const own=await requestJson(baseUrl,"/api/v1/parties/authorized-transporters",{headers:auth(seed.tenantA,seed.transporterA,"legacy_complement_transport_authorizations")});
  const other=await requestJson(baseUrl,"/api/v1/parties/authorized-transporters",{headers:auth(seed.tenantB,seed.transporterB,"legacy_complement_transport_authorizations")});
  assert.equal(own.body.data.length,1);assert.equal(other.body.data.length,0);
}));

type Seed={tenantA:Tenant;tenantB:Tenant;tenantC:Tenant;adminA:User;adminA2:User;adminB:User;adminC:User;managerA:User;transporterA:User;transporterB:User};
async function withApi(callback:(context:{baseUrl:string;seed:Seed})=>Promise<void>){process.env.LOG_LEVEL="silent";process.env.CORE_SAAS_PERSISTENCE="memory";const [{createApp},parties,{CoreSaasRegistry},{MemoryCoreSaasAdapter},{InMemoryCoreSaasStore}]=await Promise.all([import("../src/app.js"),import("../src/modules/parties/index.js"),import("../src/modules/core-saas/services/core-saas.service.js"),import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),import("../src/modules/core-saas/store/core-saas.store.js")]);parties.resetPartyRuntimeForTests();parties.resetPartyBankAccountRuntimeForTests();const core=new CoreSaasRegistry(new InMemoryCoreSaasStore());const tenantA=core.createTenant({name:"Organizacao A",modules:["customers"]}),tenantB=core.createTenant({name:"Organizacao B",modules:["customers"]}),tenantC=core.createTenant({name:"Organizacao C",modules:["customers"]});const user=(tenant:Tenant,suffix:string,role:any)=>core.createUser({tenantId:tenant.id,name:`Usuario ${suffix}`,email:`usuario-${suffix.toLowerCase()}@example.invalid`,roles:[role]});const seed:Seed={tenantA,tenantB,tenantC,adminA:user(tenantA,"A1","tenant_admin"),adminA2:user(tenantA,"A2","tenant_admin"),adminB:user(tenantB,"B1","tenant_admin"),adminC:user(tenantC,"C1","tenant_admin"),managerA:user(tenantA,"M1","manager"),transporterA:user(tenantA,"T1","legacy_complement_transport_authorizations"),transporterB:user(tenantB,"T2","legacy_complement_transport_authorizations")};const server=createApp(new MemoryCoreSaasAdapter(core)).listen(0);const baseUrl=await getBaseUrl(server);try{await callback({baseUrl,seed});}finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));parties.resetPartyRuntimeForTests();parties.resetPartyBankAccountRuntimeForTests();}}
async function createCompany(baseUrl:string,tenant:Tenant,user:User){const response=await requestJson(baseUrl,"/api/v1/parties",{method:"POST",headers:auth(tenant,user,"tenant_admin"),body:{kind:"COMPANY",display_name:"Empresa Teste",trade_name:"Unidade Teste",document_type:"CNPJ",document:"11222333000181",contacts:[{kind:"ADDRESS",source:"LEGACY",street:"Rua Teste",number:"10",city:"Sao Paulo",state:"SP",postal_code:"01001000",ibge_code:"3550308"},{kind:"PHONE",source:"LEGACY",phone:"1130000000"},{kind:"EMAIL",source:"LEGACY",email:"empresa@example.invalid"}]}});assert.equal(response.status,201,JSON.stringify(response.body));return response.body.data;}
function auth(tenant:Tenant,user:User,role:string){return {"x-tenant-id":tenant.id,"x-user-id":user.id,"x-role":role};}
async function requestJson(baseUrl:string,route:string,options:{method?:string;headers?:Record<string,string>;body?:unknown}={}){const response=await fetch(`${baseUrl}${route}`,{method:options.method??"GET",headers:{"content-type":"application/json",...options.headers},body:options.body===undefined?undefined:JSON.stringify(options.body)});const text=await response.text();return {status:response.status,body:text?JSON.parse(text):null};}
async function getBaseUrl(server:Server){if(!server.listening)await new Promise<void>(resolve=>server.once("listening",resolve));const address=server.address();assert.ok(address&&typeof address!=="string");return `http://127.0.0.1:${(address as AddressInfo).port}`;}
