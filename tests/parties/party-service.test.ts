import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { BranchError } from "../../src/modules/branches/branch.types.js";
import { InMemoryPartyRepository } from "../../src/modules/parties/party.repository.js";
import { PartyError } from "../../src/modules/parties/party.types.js";
import { toPartyDto } from "../../src/modules/parties/party.dto.js";
import { PartyService, createMemoryPartyService, getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../../src/modules/parties/party.service.js";
import { contatoEmail } from "../helpers/pessoa-completa.js";

const body={kind:"PERSON",display_name:"Pessoa Sintética Alfa",document_type:"CPF",document:"52998224725",documents:[{type:"RG",value:"998877",source:"operator"}],contacts:[{kind:"ADDRESS",source:"operator",street:"Rua Exemplo",number:"10",complement:"Sala 2",neighborhood:"Centro",city:"Cidade Teste",state:"SP",postal_code:"01001000",ibge_code:"0000000"},{kind:"PHONE",source:"operator",phone:"11999990000"},{kind:"EMAIL",source:"operator",email:"fixture@example.invalid"}],kinds:["CUSTOMER","SUPPLIER"]};
const actor=(tenantId:string,personal=true)=>({tenantId,userId:randomUUID(),roles:["tenant_admin"],permissions:["parties:read","parties:create","parties:update",...(personal?["parties:read_personal"]:[])]} as never);
test("cria a base completa, isola três organizações e aplica unicidade composta",async()=>{const service=createMemoryPartyService();const a=actor(randomUUID()),b=actor(randomUUID()),c=actor(randomUUID());try{const party=await service.create(a,{...body,tenant_id:b.tenantId});assert.equal(party.tenantId,a.tenantId);assert.equal(party.documents[0]?.type,"RG");assert.equal(party.contacts.length,3);assert.deepEqual(party.kinds,["CUSTOMER","SUPPLIER"]);await assert.rejects(()=>service.create(a,body),/already exists/);assert.equal((await service.create(b,body)).tenantId,b.tenantId);assert.equal((await service.list(a,{})).length,1);assert.equal((await service.list(c,{})).length,0);assert.equal((await service.list(a,{document:"52998224725"})).length,1);assert.equal((await service.list(c,{document:"52998224725"})).length,0);await assert.rejects(()=>service.get(b,party.id),/not found/);await assert.rejects(()=>service.update(b,party.id,{display_name:"Outra"}),/not found/);}finally{resetPartyRuntimeForTests();}});
test("endereço exige fonte e CEP de oito dígitos; atualização preserva vigência",async()=>{const service=createMemoryPartyService(),a=actor(randomUUID());try{await assert.rejects(()=>service.create(a,{...body,contacts:[{kind:"ADDRESS",street:"Rua",city:"Cidade",state:"SP",postal_code:"01001000"}]}),/source/);await assert.rejects(()=>service.create(a,{...body,contacts:[{kind:"ADDRESS",source:"operator",street:"Rua",city:"Cidade",state:"SP",postal_code:"123"}]}),/8 digits/);const p=await service.create(a,body);const updated=await service.update(a,p.id,{contacts:[{kind:"ADDRESS",source:"operator",street:"Avenida Teste",city:"Cidade Teste",state:"SP",postal_code:"01001001"}]});const addresses=updated.contacts.filter(x=>x.kind==="ADDRESS");assert.equal(addresses.length,2);assert.equal(addresses.filter(x=>x.isCurrent).length,1);assert.ok(addresses.find(x=>!x.isCurrent)?.validTo);}finally{resetPartyRuntimeForTests();}});
test("leitura comum mascara e abertura integral exige propósito e registra trilha sem valor",async()=>{const service=createMemoryPartyService(),full=actor(randomUUID()),common=actor(full.tenantId,false);try{const p=await service.create(full,body);const masked=toPartyDto(await service.get(common,p.id),false);assert.equal(masked.displayName,"P. S. A.");assert.equal(masked.document,"********725");await assert.rejects(()=>service.getPersonal(full,p.id,""),/purpose/);const opened=await service.getPersonal(full,p.id,"release verification");assert.equal(opened.documentKey,"52998224725");const log=getMemoryPartyRepositoryForTests().accesses[0];assert.equal(log?.partyId,p.id);assert.equal(log?.purpose,"release verification");assert.equal(JSON.stringify(log).includes("52998224725"),false);}finally{resetPartyRuntimeForTests();}});
test("cadastro operacional pagina, filtra e guarda preferência por usuário e organização",async()=>{const service=createMemoryPartyService(),a=actor(randomUUID()),b=actor(randomUUID());try{await service.create(a,{...body,notes:"conferir endereço"});await service.create(a,{...body,document_type:"NONE",document:undefined,document_absence_reason:"Documento não apresentado",display_name:"Pessoa Sintética Beta",contacts:[contatoEmail()],kinds:["CUSTOMER"]});await service.create(b,body);const result=await service.registry(a,{filter:"no_document",page:1,page_size:10});assert.equal(result.total,1);assert.equal(result.rows[0]?.party.displayName,"Pessoa Sintética Beta");assert.equal(result.summary.active,2);assert.equal(result.summary.noDocument,1);assert.equal(result.summary.noAddress,1);await service.savePreference(a,{kind:"CUSTOMER",filter:"no_address",page_size:50});assert.deepEqual(await service.getPreference(a),{kind:"CUSTOMER",filter:"no_address",pageSize:50});assert.deepEqual(await service.getPreference({...a,userId:randomUUID()}),{});assert.deepEqual(await service.getPreference({...a,tenantId:b.tenantId}),{});}finally{resetPartyRuntimeForTests();}});
test("alterar documento e espécies preserva o documento anterior",async()=>{const service=createMemoryPartyService(),a=actor(randomUUID());try{const p=await service.create(a,body);const updated=await service.update(a,p.id,{documents:[{type:"RG",value:"112233",source:"operator"}],kinds:["CUSTOMER"],notes:"atualizado"});assert.equal(updated.notes,"atualizado");assert.deepEqual(updated.kinds,["CUSTOMER"]);assert.equal(updated.documents.length,2);assert.ok(updated.documents.find(document=>document.value==="998877")?.validTo);assert.equal(updated.documents.find(document=>document.value==="112233")?.validTo,undefined);}finally{resetPartyRuntimeForTests();}});

test("Associação de pessoa jurídica exige autorização de escrita na filial", async () => {
  const a = actor(randomUUID());
  const target = { type: "BRANCH", id: randomUUID() } as const;
  const repository = new InMemoryPartyRepository();
  let mayWrite = false;
  const service = new PartyService(repository, undefined, undefined, async (viewer, branchId) => {
    assert.equal(viewer, a);
    assert.equal(branchId, target.id);
    if (!mayWrite) throw new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
  });
  const company = await service.create(a, { ...body, kind: "COMPANY", document_type: "CNPJ", document: "11222333000181" });
  await assert.rejects(() => service.linkLegalParty(a, company.id, target), (error: unknown) => {
    assert.ok(error instanceof PartyError);
    assert.equal(error.statusCode, 404);
    assert.equal(error.reason, "not_found");
    return true;
  });
  assert.equal(await repository.findLegalParty(a.tenantId, target), undefined);

  mayWrite = true;
  assert.equal((await service.linkLegalParty(a, company.id, target)).id, company.id);
  assert.equal((await repository.findLegalParty(a.tenantId, target))?.id, company.id);
});

test("cadastro recorta o mês UTC antes de contar e paginar", async () => {
  const service = createMemoryPartyService();
  const organization = actor(randomUUID());
  const seed = async (displayName: string, createdAt: string) => {
    const party = await service.create(organization, {
      ...body, document_type: "NONE", document: undefined,
      document_absence_reason: "Documento não apresentado", display_name: displayName,
    });
    party.createdAt.setTime(Date.parse(createdAt));
    return party.id;
  };

  try {
    await seed("Pessoa anterior", "2026-05-31T23:59:59.999Z");
    const start = await seed("Pessoa inicial", "2026-06-01T00:00:00.000Z");
    const end = await seed("Pessoa final", "2026-06-30T23:59:59.999Z");
    await seed("Pessoa posterior", "2026-07-01T00:00:00.000Z");
    const first = await service.registry(organization, { month: "2026-06", page_size: 1 });
    const second = await service.registry(organization, { month: "2026-06", page_size: 1, page: 2 });
    assert.equal(first.total, 2);
    assert.equal(second.total, 2);
    assert.deepEqual(new Set([...first.rows, ...second.rows].map(({ party }) => party.id)), new Set([start, end]));
    assert.deepEqual(first.registrationsByMonth, [
      { month: "2026-05", total: 1 }, { month: "2026-06", total: 2 }, { month: "2026-07", total: 1 },
    ]);
    assert.throws(() => service.registry(organization, { month: "2026-13" }), /month is invalid/);
  } finally {
    resetPartyRuntimeForTests();
  }
});
