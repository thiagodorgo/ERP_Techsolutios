import test from "node:test";
import assert from "node:assert/strict";
import { BillingReportService } from "../src/modules/reports/billing/billing.service.js";
import { PrismaBillingSource } from "../src/modules/reports/billing/billing.repository.js";
const query = {view: "services" as const, serviceCatalogId:"service-a",from:"2026-01-01",to:"2026-01-31"};
const historical = {processId:"legacy:vehicle",yardId:"yard",source:"historical" as const,amount:"10.00",currency:"BRL",date:"2026-01-10",quantity:"2.00",eventKind:"receipt" as const, serviceQuantityFact:{chargeId:"item",receiptId:"paid"}};
const scope = {organizationWide:true, branchIds:new Set<string>(),yardIds:new Set<string>(),teamIds:new Set<string>(),authorityIds:new Set<string>()};
test("T-H2 lista inclui a fonte histórica nominal em totais e quantidade",async()=>{
 const source={recordExport:async()=>{},list:async()=>[{...historical,source:"erp" as const,processId:"live",amount:"5.00",quantity:"1.00",serviceQuantityFact:{chargeId:"live",receiptId:"live-paid"}},{...historical,source:"erp" as const,processId:"live",amount:"-5.00",quantity:"1.00",eventKind:"reversal" as const,serviceQuantityFact:{chargeId:"live",receiptId:"live-paid"}}],listHistoricalServices:async()=>({rows:[historical],pendingReviewCount:2})};
 const service=new BillingReportService(source,{listByUserForTenant:async()=>[{scope_type:"ORGANIZATION"}]});
 const result=await service.list({tenantId:"org",userId:"actor",roles:["manager"]},query);
 assert.equal(result.totals.total,"10.00");assert.equal(result.totals.quantity,"2.00");assert.equal(result.pendingReviewCount,2);
 const file=await service.requestExport({tenantId:"org",userId:"actor",roles:["manager"]},query,"csv");
 assert.equal(file.status,200);assert.match(file.file!.body.toString(),/10[.,]00/);
});
test("T-H2 série usa a mesma fonte histórica de Serviços",async()=>{
 const source=Object.create(PrismaBillingSource.prototype) as PrismaBillingSource;
 source.list=async()=>[];
 source.listHistoricalServices=async()=>({rows:[historical],pendingReviewCount:0});
 const series=await source.listPaymentSeries("org",scope,query);
 assert.equal(series.find(row=>row.competence==="2026-01")!.total,"10.00");
});


test("T-H2 leitor aceita somente seleção e mapa provados; ambiguidades ficam na espera",async t=>{
 const {payloadSchemaVersion}=await import("../src/modules/legacy-archive/legacy-archive.types.js");
 const {listHistoricalVehicleBilling}=await import("../src/modules/reports/billing/billing-history.repository.js");
 for (const mode of ["valid","unselected","missing-date","ambiguous","other-service","promoted"] as const) await t.test(mode,async()=>{
  const pair={source_system:"legacy",item_key:"item",item_version:payloadSchemaVersion("veiculos_itens"),item_class:"data",item_period:"historical",vehicle_id:"car",vehicle_version:"veiculos@2",vehicle_class:"data",vehicle_period:"historical",yard_id:"yard",yard_name:"Pátio",branch_id:null,branch_name:null,
   item_payload:{vei_id_veic:"1",vei_empresa:"7",vei_item:"10",vei_id_planilha_setor:"20",vei_valunit:"5.00",vei_valtotal:"10.00",vei_quant_cobrada:"2",vei_descricao:"Apoio",vei_tipo_cobranca:"Valor",vei_apagado:"N",vei_selecionado:mode==="unselected"?"N":"S"},
   vehicle_payload:{ve_id:"1",ve_empresa:"7",ve_apagado:"N",ve_data_pagto:mode==="missing-date"?null:"2026-01-10"}};
  const records=[{source_system:"legacy",source_table:"itens_planilha_setor",source_key:"20",payload_schema_version:payloadSchemaVersion("itens_planilha_setor"),payload:{its_id:"20",its_empresa:"7",its_item:"10",its_apagado:"N"}},
   {source_system:"legacy",source_table:"itens_planilha",source_key:"10",payload_schema_version:payloadSchemaVersion("itens_planilha"),payload:{it_id:"10",it_empresa:"7",it_apagado:"N"}}];
  const map={tenant_id:"org",source_system:"legacy",source_table:"itens_planilha",source_key:"10",target_model:"ServiceCatalog",target_id:mode==="other-service"?"service-b":"service-a",relation_type:"1:1"};
  const maps=[map,...(mode==="ambiguous"?[{...map,target_id:"ambiguous"}]:[]),...(mode==="promoted"?[{...map,source_table:"veiculos",source_key:"1",target_model:"ImpoundProcess"}]:[])];
  let reads=0;
  const tx={$executeRaw:async()=>0,$queryRaw:async()=>{reads++;return[pair];},historicalRecord:{findMany:async()=>{reads++;return records;}},legacyRecordMap:{findMany:async()=>{reads++;return maps;}},serviceCatalog:{findMany:async()=>{reads++;return maps.map(m=>({id:m.target_id}));}}};
  const client={$transaction:async(work:(tx:unknown)=>unknown)=>work(tx)};
  const result=await listHistoricalVehicleBilling(client as unknown as import("@prisma/client").PrismaClient,"org",scope,{...query,view:"vehicles"},"2026-02-01",{serviceCatalogId:"service-a"});
  assert.equal(reads,4,"quatro leituras em lote independentemente de itens");
  assert.equal(result.rows.length,mode==="valid"?1:0);
  assert.equal(result.pendingReviewCount,["unselected","missing-date","ambiguous","promoted"].includes(mode)?1:0);
  if(mode==="valid")assert.equal(result.rows[0].amount,"10.00");
 });
});
