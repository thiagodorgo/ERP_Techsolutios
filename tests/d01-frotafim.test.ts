import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { FuelLogService } from "../src/modules/fuel-logs/fuel-log.service.js";
import { InMemoryFuelLogRepository } from "../src/modules/fuel-logs/fuel-log.repository.js";
import express from "express";
import { ROLE_PERMISSIONS, resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { buildIndividualGrantPolicy, assertIndividualGrantActor } from "../src/modules/core-saas/permissions/individual-grant-policy.js";
import { createFuelLogRouter } from "../src/modules/fuel-logs/fuel-log.routes.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { createPersistentRbacContextMiddleware } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import type { AuthenticatedActor, UpsertUserPermissionGrantInput } from "../src/modules/core-saas/types/core-saas.types.js";

// P-R1/P-R2 e nominal-http: regressões funcionais da concessão individual.
const actor: AuthenticatedActor = {tenantId:"organization-a",userId:"manager-a",roles:["tenant_admin"],permissions:resolvePermissionsForRoles(["tenant_admin"]),explicitPermissions:true};
const input = (permission="screen:fleet.fuel", accessMode:"view"|"use"="view"):UpsertUserPermissionGrantInput => ({tenantId:actor.tenantId,userId:"00000000-0000-4000-8000-000000000002",permission,effect:"allow",accessMode,reason:"Acesso individual de teste",expiresAt:new Date("2090-01-01")});
const saved = (policy:unknown=null,effect="allow") => ({effect,starts_at:new Date(0),expires_at:null,revoked_at:null,permission:{key:"screen:fleet.fuel"},access_policy:policy});
async function resolve(grants:ReturnType<typeof saved>[], legacy=false, role="operator") {
 const keys=[...ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS],...(legacy?["fuel_logs:read","fuel_logs:create","fuel_logs:update"]:[])];
 return new PersistentAuthorizationService(
  {listByUserForTenant:async()=>[{role:{id:role,key:role}}]},
  {listPermissionsByRoleId:async()=>keys.map(key=>({permission:{key}}))},
  {findStatusForTenant:async()=>({status:"active"})},
  {listByUserForTenant:async()=>grants} as never,
  ()=>new Date("2027-01-01"),()=>["vehicles","telemetry","patios","finance","inventory","operations"],async()=>({organizationWide:true})
 ).resolveForActor({tenantId:actor.tenantId,userId:"00000000-0000-4000-8000-000000000002"});
}

test("P-R1 · concessão nova Ver lê com fonte antiga e catálogo novo", async()=>{
 const policy=buildIndividualGrantPolicy(input(),actor,false);
 for(const legacy of [false,true]) {
  const auth=await resolve([saved(policy)],legacy);
  assert.ok(auth.permissions.includes("fuel_logs:read"));
  assert.ok(!auth.permissions.includes("fuel_logs:create"));
  assert.ok(!auth.permissions.includes("fuel_logs:update"));
 }
});
test("P-R1-USE · Usar concede ações capturadas e fechar vence o perfil",async()=>{
 const use=buildIndividualGrantPolicy(input(undefined,"use"),actor,false);
 const auth=await resolve([saved(use)]);
 assert.ok(auth.permissions.includes("fuel_logs:read"));
 assert.ok(auth.permissions.includes("fuel_logs:create"));
 const deny=buildIndividualGrantPolicy({...input(),effect:"deny"},actor,false);
 const closed=await resolve([saved(use),saved(deny,"deny")],true,"manager");
 assert.ok(!closed.permissions.includes("fuel_logs:read"));
 assert.ok(!closed.permissions.includes("fuel_logs:create"));
});
test("P-LEGACY · registro sem política mantém exatamente o acesso anterior",async()=>{
 const current=await resolve([saved()]);
 assert.ok(current.permissions.includes("screen:fleet.fuel"));
 assert.ok(!current.permissions.includes("fuel_logs:read"));
 const legacy=await resolve([saved()],true);
 assert.ok(legacy.permissions.includes("fuel_logs:read"));
 for(const key of ["fuel_logs:create","fuel_logs:update"]) assert.ok(!legacy.permissions.includes(key), "operador preserva consulta, conforme politica anterior");
});
test("P-R2 · marca vigente autoriza política de Frota/Rastreamento para outra pessoa e para si",()=>{
 for(const userId of [actor.userId,"00000000-0000-4000-8000-000000000002"]) for(const permission of ["screen:fleet.fuel","screen:telemetry.rastreamento"]) {
  assert.doesNotThrow(()=>assertIndividualGrantActor(actor,userId,true));
  const policy=buildIndividualGrantPolicy({...input(permission),userId},actor,true);
  assert.ok(policy?.allow.includes(permission as never));
  assert.ok(policy?.allow.includes((permission.includes("fuel")?"fuel_logs:read":"telemetry:read") as never));
 }
});
test("P-R1-HTTP · Ver retorna leitura real nas duas fontes",async()=>{
 let auth:Awaited<ReturnType<typeof resolve>>;
 const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator: async () => true });
 const router=createFuelLogRouter(async()=>service);
 const injection=express.Router();injection.use(createPersistentRbacContextMiddleware({resolveAuthorization:async()=>auth}));
 assert.equal((router as any).stack[0].handle.name,"tenantContextMiddleware");
 (router as any).stack.splice(2,0,(injection as any).stack[0]);
 const app=express();app.use(express.json());app.use("/api/v1",attachAuthenticatedActor(),router);
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 try {
  const token=await signAccessToken({tenant_id:actor.tenantId,user_id:"00000000-0000-4000-8000-000000000002",roles:["operator"],email:"operator@example.invalid"});
  for(const legacy of [false,true]) {
   auth=await resolve([saved(buildIndividualGrantPolicy(input(),actor,false))],legacy);
   const response=await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/v1/fuel-logs`,{headers:{authorization:`Bearer ${token}`}});
   assert.equal(response.status,200,await response.text());
  }
  const url=`http://127.0.0.1:${(server.address() as any).port}/api/v1/fuel-logs`;
  const post=()=>fetch(url,{method:"POST",headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},
    body:JSON.stringify({vehicle_id:"00000000-0000-4000-8000-000000000001",operator_id:"00000000-0000-4000-8000-000000000002",liters:10,total_value:0,odometer:100})});
  assert.equal((await post()).status,403,"Ver nao grava");
  auth=await resolve([saved(buildIndividualGrantPolicy(input(undefined,"use"),actor,false))]);
  const created=await post();
  assert.equal(created.status,201,await created.text());
  const listed=await fetch(url,{headers:{authorization:`Bearer ${token}`}});
  assert.equal(listed.status,200);
  assert.equal((await listed.json()).pagination.total,1,"Usar gravou no repositorio em memoria");
 } finally {server.closeAllConnections();await new Promise<void>((done,reject)=>server.close(error=>error?reject(error):done()));}
});
test("P-R2-HTTP · administrador com posse concede Frota na rota de usuários",async()=>{
 const {createApp}=await import("../src/app.js");
 const core=new CoreSaasRegistry();
 const tenant=core.createTenant({name:"Organização sintética",modules:["vehicles"]});
 const admin=core.createUser({tenantId:tenant.id,name:"Administrador",email:"admin@example.invalid",roles:["tenant_admin"]});
 const target=core.createUser({tenantId:tenant.id,name:"Pessoa",email:"target@example.invalid",roles:["operator"]});
 const server=createApp(new MemoryCoreSaasAdapter(core)).listen(0,"127.0.0.1");await once(server,"listening");
 try {
  const token=await signAccessToken({tenant_id:tenant.id,user_id:admin.id,roles:["tenant_admin"],email:admin.email});
  for(const accessMode of ["view","use"]) {
   const response=await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/v1/users/${target.id}/permission-grants`,{method:"POST",headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},body:JSON.stringify({permission:"screen:fleet.fuel",effect:"allow",accessMode,reason:"Acesso sintético",expiresAt:"2090-01-01T00:00:00Z"})});
   assert.equal(response.status,200,await response.text());
   const grant=core.listUserPermissionGrants(target.id,tenant.id)[0];
   assert.equal(grant.accessPolicy?.mode,accessMode);
   assert.ok(grant.accessPolicy?.allow.includes("fuel_logs:read"));
  }
 } finally {server.closeAllConnections();await new Promise<void>((done,reject)=>server.close(error=>error?reject(error):done()));}
});
