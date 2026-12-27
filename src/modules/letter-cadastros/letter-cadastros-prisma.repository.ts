import { selectAuthoritySeal } from "./letter-cadastros.repository.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import type { BranchFilter, AuctioneerWrite, LetterCadastrosRepository, SealWrite, SignatoryWrite } from "./letter-cadastros.repository.js";
import type { IssuerContext, OfficialAuctioneer, OfficialAuthoritySeal, OfficialSignatory, ValidSignatory } from "./letter-cadastros.types.js";

const auctioneer=(r:any):OfficialAuctioneer=>({id:r.id,tenantId:r.tenant_id,branchId:r.branch_id,name:r.name,registrationNumber:r.registration_number,email:r.email,status:r.status,createdAt:r.created_at,updatedAt:r.updated_at});
const signatory=(r:any):OfficialSignatory=>({id:r.id,tenantId:r.tenant_id,branchId:r.branch_id,authorityUnitId:r.authority_unit_id,signatoryRole:r.signatory_role,documentType:r.document_type,fullName:r.full_name,position:r.position,registrationNumber:r.registration_number,functionalCard:r.functional_card,attachmentId:r.attachment_id,status:r.status,validFrom:r.valid_from,validUntil:r.valid_until,createdAt:r.created_at,updatedAt:r.updated_at});
const seal=(r:any):OfficialAuthoritySeal=>({id:r.id,tenantId:r.tenant_id,branchId:r.branch_id,authorityUnitId:r.authority_unit_id,roleTitle:r.role_title??null,attachmentId:r.attachment_id,status:r.status,authorizedFrom:r.authorized_from,authorizedUntil:r.authorized_until,createdAt:r.created_at,updatedAt:r.updated_at});

function branchWhere(filter?: BranchFilter) {
  if (!filter) return {};
  const branches = { branch_id: { in: [...filter.branchIds] } };
  return filter.includesGlobal ? { OR: [branches, { branch_id: null }] } : branches;
}

export class PrismaLetterCadastrosRepository implements LetterCadastrosRepository {
  constructor(private readonly client:PrismaClient){}
  listAuctioneers(t:string, filter?: BranchFilter){return withTenantRls(this.client,t,async tx=>(await tx.officialAuctioneer.findMany({where:{tenant_id:t,...branchWhere(filter)},orderBy:{name:"asc"}})).map(auctioneer));}
  findAuctioneer(t:string,id:string){return withTenantRls(this.client,t,async tx=>{const r=await tx.officialAuctioneer.findFirst({where:{tenant_id:t,id}});return r?auctioneer(r):undefined;});}
  findAuctionEdict(t: string, id: string) {
    return withTenantRls(this.client, t, async tx => {
      const edict = await tx.auctionEdict.findFirst({
        where: { tenant_id: t, id },
        select: { event: { select: { branch_id: true } }, process: { select: { branch_id: true, yard_id: true, yard: { select: { branch_id: true } } } } },
      });
      if (!edict) return undefined;
      if (edict.event) return { branchId: edict.event.branch_id };
      return { branchId: edict.process.branch_id ?? edict.process.yard?.branch_id, yardId: edict.process.yard_id };
    });
  }
  createAuctioneer(i:AuctioneerWrite){return withTenantRls(this.client,i.tenantId,async tx=>{const r=await tx.officialAuctioneer.create({data:{tenant_id:i.tenantId,branch_id:i.branchId,name:i.name,registration_number:i.registrationNumber,email:i.email,status:i.status,created_by:i.actorUserId,updated_by:i.actorUserId}});const auctioneerCreateAudit={tenant_id:i.tenantId,actor_user_id:i.actorUserId,action:"official_auctioneer.created",entity:"official_auctioneer",entity_id:r.id,metadata:{purpose:"notification_letter"}} satisfies Prisma.AuditLogCreateArgs["data"];await this.appendAudit(tx, auctioneerCreateAudit);return auctioneer(r);});}
  updateAuctioneer(t: string, id: string, p: Partial<AuctioneerWrite>, u: string, expectedBranch?: string | null) {
    return withTenantRls(this.client, t, async tx => {
      // O cadastro pode ter mudado de filial desde a leitura que autorizou a gravação.
      const before = p.email === undefined ? undefined : await tx.officialAuctioneer.findFirst({ where: { tenant_id: t, id, branch_id: expectedBranch }, select: { email: true } });
      const rows = await tx.officialAuctioneer.updateManyAndReturn({
        where: { tenant_id: t, id, branch_id: expectedBranch },
        data: {
          branch_id: p.branchId, name: p.name, registration_number: p.registrationNumber,
          email: p.email, status: p.status, updated_by: u,
        },
      });
      if (!rows[0]) return undefined;
      const emailChanged = p.email !== undefined && p.email !== (before?.email ?? null);
      await this.appendAudit(tx,{tenant_id:t,actor_user_id:u,action:"official_auctioneer.updated",entity:"official_auctioneer",entity_id:id,metadata:{purpose:"notification_letter",...(emailChanged?{email_changed:true}:{})}});
      return auctioneer(rows[0]);
    });
  }

  deleteAuctioneer(t: string, id: string, u: string, expectedBranch?: string | null) {
    return this.updateAuctioneer(t, id, { status: "INACTIVE" }, u, expectedBranch);
  }
  assignAuctioneerToEdict(t:string,e:string,a:string,u:string){return withTenantRls(this.client,t,async tx=>{await tx.auctionEdictOfficialAuctioneer.upsert({where:{tenant_id_auction_edict_id:{tenant_id:t,auction_edict_id:e}},create:{tenant_id:t,auction_edict_id:e,official_auctioneer_id:a,created_by:u},update:{official_auctioneer_id:a}});await this.appendAudit(tx,{tenant_id:t,actor_user_id:u,action:"official_auctioneer.assigned",entity:"auction_edict_official_auctioneer",entity_id:e,metadata:{purpose:"notification_letter"}});});}
  loadAuctioneerForEdict(t:string,e:string){return withTenantRls(this.client,t,async tx=>{const x=await tx.auctionEdictOfficialAuctioneer.findFirst({where:{tenant_id:t,auction_edict_id:e},select:{official_auctioneer_id:true}});if(!x)return undefined;const a=await tx.officialAuctioneer.findFirst({where:{tenant_id:t,id:x.official_auctioneer_id,status:"ACTIVE"}});return a?{name:a.name,registrationNumber:a.registration_number}:undefined;});}
  listSignatories(t:string, filter?: BranchFilter){return withTenantRls(this.client,t,async tx=>(await tx.officialSignatory.findMany({where:{tenant_id:t,...(filter ? {branch_id:{in:[...filter.branchIds]}} : {})}})).map(signatory));}
  findSignatory(t:string,id:string){return withTenantRls(this.client,t,async tx=>{const r=await tx.officialSignatory.findFirst({where:{tenant_id:t,id}});return r?signatory(r):undefined;});}
  createSignatory(i:SignatoryWrite){return withTenantRls(this.client,i.tenantId,async tx=>{const r=await tx.officialSignatory.create({data:{tenant_id:i.tenantId,branch_id:i.branchId,authority_unit_id:i.authorityUnitId,signatory_role:i.signatoryRole,document_type:i.documentType,full_name:i.fullName,position:i.position,registration_number:i.registrationNumber,functional_card:i.functionalCard,attachment_id:i.attachmentId,status:i.status,valid_from:i.validFrom,valid_until:i.validUntil,created_by:i.actorUserId,updated_by:i.actorUserId}});await this.appendAudit(tx,{tenant_id:i.tenantId,actor_user_id:i.actorUserId,action:"official_signatory.created",entity:"official_signatory",entity_id:r.id,metadata:{purpose:"notification_letter"}});return signatory(r);});}
  updateSignatory(t:string,id:string,p:Partial<SignatoryWrite>,u:string){return withTenantRls(this.client,t,async tx=>{const rows=await tx.officialSignatory.updateManyAndReturn({where:{tenant_id:t,id},data:{full_name:p.fullName,attachment_id:p.attachmentId,status:p.status,updated_by:u}});if(!rows[0])return undefined;await this.appendAudit(tx,{tenant_id:t,actor_user_id:u,action:"official_signatory.updated",entity:"official_signatory",entity_id:id,metadata:{purpose:"notification_letter"}});return signatory(rows[0]);});}
  deleteSignatory(t:string,id:string,u:string){return this.updateSignatory(t,id,{status:"REVOKED"},u);}
  listSeals(t:string, filter?: BranchFilter){return withTenantRls(this.client,t,async tx=>(await tx.officialAuthoritySeal.findMany({where:{tenant_id:t,...(filter ? {branch_id:{in:[...filter.branchIds]}} : {})}})).map(seal));}
  findSeal(t:string,id:string){return withTenantRls(this.client,t,async tx=>{const r=await tx.officialAuthoritySeal.findFirst({where:{tenant_id:t,id}});return r?seal(r):undefined;});}
  createSeal(i:SealWrite){return withTenantRls(this.client,i.tenantId,async tx=>{const r=await tx.officialAuthoritySeal.create({data:{tenant_id:i.tenantId,branch_id:i.branchId,authority_unit_id:i.authorityUnitId,role_title:i.roleTitle,attachment_id:i.attachmentId,status:i.status,authorized_from:i.authorizedFrom,authorized_until:i.authorizedUntil,created_by:i.actorUserId,updated_by:i.actorUserId} as any});await this.appendAudit(tx,{tenant_id:i.tenantId,actor_user_id:i.actorUserId,action:"official_authority_seal.created",entity:"official_authority_seal",entity_id:r.id,metadata:{purpose:"notification_letter"}});return seal(r);});}
  updateSeal(t:string,id:string,p:Partial<SealWrite>,u:string){return withTenantRls(this.client,t,async tx=>{const rows=await tx.officialAuthoritySeal.updateManyAndReturn({where:{tenant_id:t,id},data:{role_title:p.roleTitle,attachment_id:p.attachmentId,status:p.status,updated_by:u} as any});if(!rows[0])return undefined;await this.appendAudit(tx,{tenant_id:t,actor_user_id:u,action:"official_authority_seal.updated",entity:"official_authority_seal",entity_id:id,metadata:{purpose:"notification_letter"}});return seal(rows[0]);});}
  deleteSeal(t:string,id:string,u:string){return this.updateSeal(t,id,{status:"REVOKED"},u);}
  resolveIssuerContext(t:string,p:string):Promise<IssuerContext|undefined>{return withTenantRls(this.client,t,async tx=>{const process=await tx.impoundProcess.findFirst({where:{tenant_id:t,id:p},select:{yard_id:true,service_order:{select:{authority_unit_id:true}}}});if(!process?.yard_id)return undefined;const yard=await tx.yard.findFirst({where:{tenant_id:t,id:process.yard_id},select:{branch_id:true}});if(!yard?.branch_id)return undefined;return{branchId:yard.branch_id,authorityUnitId:process.service_order?.authority_unit_id??null};});}
  loadValidSignatories(t:string,p:string,d:"NOTIFICATION_LETTER",date:Date){return withTenantRls(this.client,t,async tx=>{const c=await this.resolveIssuerContextTx(tx,t,p);if(!c)return{};const authorityUnitId=c.authorityUnitId;const rows=await tx.officialSignatory.findMany({where:{tenant_id:t,branch_id:c.branchId,document_type:d,status:"ACTIVE",valid_from:{lte:date},valid_until:{gte:date},attachment_id:{not:null},OR:[{signatory_role: "AUTHORITY", authority_unit_id: authorityUnitId},{signatory_role:"REPRESENTATIVE",authority_unit_id:null}]}});const out:{authority?:ValidSignatory;representative?:ValidSignatory}={};for(const r of rows){if(r.signatory_role==="AUTHORITY"&&authorityUnitId)out.authority=this.valid(r);if(r.signatory_role==="REPRESENTATIVE")out.representative=this.valid(r);}return out;});}
  loadAuthoritySeal(t:string,p:string,date:Date,roleTitle?:string){return withTenantRls(this.client,t,async tx=>{const c=await this.resolveIssuerContextTx(tx,t,p);if(!c?.authorityUnitId)return undefined;const rows=await tx.officialAuthoritySeal.findMany({where:{tenant_id:t,branch_id:c.branchId,authority_unit_id:c.authorityUnitId,status:"ACTIVE",authorized_from:{lte:date},OR:[{authorized_until:null},{authorized_until:{gte:date}}]}});return selectAuthoritySeal(rows.map(seal),roleTitle);});}
  private async resolveIssuerContextTx(tx:Prisma.TransactionClient,t:string,p:string){const process=await tx.impoundProcess.findFirst({where:{tenant_id:t,id:p},select:{yard_id:true,service_order:{select:{authority_unit_id:true}}}});if(!process?.yard_id)return undefined;const yard=await tx.yard.findFirst({where:{tenant_id:t,id:process.yard_id},select:{branch_id:true}});return yard?.branch_id?{branchId:yard.branch_id,authorityUnitId:process.service_order?.authority_unit_id??null}:undefined;}
  private valid(r:any):ValidSignatory{return{id:r.id,fullName:r.full_name,position:r.position,registrationNumber:r.registration_number,functionalCard:r.functional_card,attachmentId:r.attachment_id};}
  private async appendAudit(tx:Prisma.TransactionClient,entry:Prisma.AuditLogCreateArgs["data"]){await tx.auditLog.create({ data: entry });}
}
export async function createPrismaLetterCadastrosRepository(){const {prisma}=await import("../../database/prisma.js");return new PrismaLetterCadastrosRepository(prisma);}
