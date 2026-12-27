import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const connection=process.env.DATABASE_URL;
test("Postgres preserva a pessoa ao recusar listas vazias", {skip: !connection && "DATABASE_URL ausente"}, async()=>{
  const {prisma}=await import("../src/database/prisma.js");
  const {RlsPrismaPartyRepository}=await import("../src/modules/parties/party-prisma.repository.js");
  const {PartyService}=await import("../src/modules/parties/party.service.js");
  const {withTenantRls}=await import("../src/database/rls.js");
  const tenant=await prisma.tenant.create({data:{name:"Pessoa sintética",slug:`n7-${randomUUID()}`}});
  const service=new PartyService(new RlsPrismaPartyRepository(prisma));
  const actor={tenantId:tenant.id,userId:randomUUID(),roles:["tenant_admin" as const],permissions:[]};
  try {
    const person=await service.create(actor,{kind:"PERSON",display_name:"Original",document_type:"CPF",document:"52998224725",documents:[{type:"RG",value:"123",source:"OPERATOR"}],contacts:[{kind:"PHONE",source:"OPERATOR",phone:"11999999999"}]});
    for(const field of ["documents","contacts"]){
      const before=await service.get(actor,person.id);
      await assert.rejects(service.update(actor,person.id,{display_name:"Não gravar",[field]:[]}), (error:unknown)=>(error as {statusCode?:number}).statusCode===422);
      assert.deepEqual(await service.get(actor,person.id),before);
    }
  } finally {
    await withTenantRls(prisma,tenant.id,async tx=>{await tx.partyContact.deleteMany({where:{tenant_id:tenant.id}});await tx.partyDocument.deleteMany({where:{tenant_id:tenant.id}});await tx.partyKind.deleteMany({where:{tenant_id:tenant.id}});await tx.party.deleteMany({where:{tenant_id:tenant.id}});});
    await prisma.tenant.deleteMany({where:{id:tenant.id}});await prisma.$disconnect();
  }
});
