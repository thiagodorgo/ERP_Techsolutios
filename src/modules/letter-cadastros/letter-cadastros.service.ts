import { canAccessScopedResource, resolveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { env } from "../../config/env.js";
import { resolveAttachmentDownload } from "../attachments/attachment.storage.js";
import type { AttachmentRepository } from "../attachments/attachment.repository.js";
import { OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE, OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE } from "../attachments/attachment.types.js";
import { InMemoryLetterCadastrosRepository, type LetterCadastrosRepository } from "./letter-cadastros.repository.js";
import { LetterCadastrosError, type LetterActor } from "./letter-cadastros.types.js";
import { parseDate, parseDateWindow, parseOptionalEmail, parseOptionalText, parseOptionalUuid, parseSignatoryRole, parseText, parseUuid } from "./letter-cadastros.validators.js";

type Raw = Record<string, unknown>;
type SealBranchAccess = (actor: LetterActor, branchId: string) => Promise<boolean>;
export class LetterCadastrosService {
  constructor(private readonly repository: LetterCadastrosRepository, private readonly attachments?: AttachmentRepository, private readonly sealBranchAccess?: SealBranchAccess) {}
  listAuctioneers(actor:LetterActor){return this.repository.listAuctioneers(actor.tenantId);}
  async createAuctioneer(actor:LetterActor,b:Raw){return this.repository.createAuctioneer({tenantId:actor.tenantId,branchId:parseOptionalUuid(b.branch_id??b.branchId,"branch_id"),name:parseText(b.name,"name"),registrationNumber:parseOptionalText(b.registration_number??b.registrationNumber,"registration_number"),email:parseOptionalEmail(b.email,"email"),status:"ACTIVE",actorUserId:actor.userId});}
  async updateAuctioneer(actor:LetterActor,idRaw:string,b:Raw){const id=parseUuid(idRaw,"auctioneerId");const x=await this.repository.updateAuctioneer(actor.tenantId,id,{...(b.name===undefined?{}:{name:parseText(b.name,"name")}),...(b.registration_number===undefined&&b.registrationNumber===undefined?{}:{registrationNumber:parseOptionalText(b.registration_number??b.registrationNumber,"registration_number")}),...(b.email===undefined?{}:{email:parseOptionalEmail(b.email,"email")}),...(b.status===undefined?{}:{status:b.status==="ACTIVE"?"ACTIVE":"INACTIVE"})},actor.userId);if(!x)throw this.notFound();return x;}
  async deleteAuctioneer(actor:LetterActor,id:string){const x=await this.repository.deleteAuctioneer(actor.tenantId,parseUuid(id,"auctioneerId"),actor.userId);if(!x)throw this.notFound();return x;}
  async assignAuctioneer(actor:LetterActor,b:Raw){const edict=parseUuid(b.auction_edict_id??b.auctionEdictId,"auction_edict_id");const auctioneer=parseUuid(b.official_auctioneer_id??b.officialAuctioneerId,"official_auctioneer_id");if(!await this.repository.findAuctioneer(actor.tenantId,auctioneer))throw this.notFound();if(!await this.repository.findAuctionEdict(actor.tenantId,edict))throw this.notFound();await this.repository.assignAuctioneerToEdict(actor.tenantId,edict,auctioneer,actor.userId);return this.repository.loadAuctioneerForEdict(actor.tenantId,edict);}
  loadAuctioneerForEdict(tenantId:string,edictId:string){return this.repository.loadAuctioneerForEdict(tenantId,edictId);}
  async listSignatories(actor: LetterActor) {
    return this.withinBranchReach(actor, await this.repository.listSignatories(actor.tenantId));
  }
  async getSignatory(actor:LetterActor,id:string){const x=await this.repository.findSignatory(actor.tenantId,parseUuid(id,"signatoryId"));if(!x)throw this.notFound();return x;}
  async createSignatory(actor:LetterActor,b:Raw){if(b.attachment_id!==undefined||b.attachmentId!==undefined)throw new LetterCadastrosError(422,"LETTER_CADASTROS_INVALID","artifact_link_requires_patch","Create the record before linking its artifact.");const [from,until]=parseDateWindow(b.valid_from??b.validFrom,b.valid_until??b.validUntil);return this.repository.createSignatory({tenantId:actor.tenantId,branchId:parseUuid(b.branch_id??b.branchId,"branch_id"),authorityUnitId:parseOptionalUuid(b.authority_unit_id??b.authorityUnitId,"authority_unit_id"),signatoryRole:parseSignatoryRole(b.signatory_role??b.role),documentType:"NOTIFICATION_LETTER",fullName:parseText(b.full_name??b.fullName,"full_name"),position:parseText(b.position,"position"),registrationNumber:parseOptionalText(b.registration_number??b.registrationNumber,"registration_number"),functionalCard:parseOptionalText(b.functional_card??b.functionalCard,"functional_card"),attachmentId:null,status:"ACTIVE",validFrom:from,validUntil:until,actorUserId:actor.userId});}
  async updateSignatory(actor:LetterActor,idRaw:string,b:Raw){const id=parseUuid(idRaw,"signatoryId");if(b.attachment_id!==undefined||b.attachmentId!==undefined)await this.assertArtifactBelongsToRecord(actor.tenantId,parseUuid(b.attachment_id??b.attachmentId,"attachment_id"),OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE,id);const patch:Record<string,unknown>={};if(b.attachment_id!==undefined||b.attachmentId!==undefined)patch.attachmentId=b.attachment_id??b.attachmentId;if(b.status!==undefined)patch.status=b.status;if(b.full_name!==undefined||b.fullName!==undefined)patch.fullName=parseText(b.full_name??b.fullName,"full_name");const x=await this.repository.updateSignatory(actor.tenantId,id,patch,actor.userId);if(!x)throw this.notFound();return x;}
  async deleteSignatory(actor:LetterActor,id:string){const x=await this.repository.deleteSignatory(actor.tenantId,parseUuid(id,"signatoryId"),actor.userId);if(!x)throw this.notFound();return x;}
  async listSeals(actor:LetterActor, query: Raw = {}) {
    const seals = await this.repository.listSeals(actor.tenantId);
    const missing = query.missing_role === true || query.missing_role === "true";
    const visible = await this.withinBranchReach(actor, seals);
    return missing ? visible.filter((seal) => !seal.roleTitle?.trim()) : visible;
  }

  private async withinBranchReach<T extends { readonly branchId: string }>(actor: LetterActor, entries: readonly T[]): Promise<T[]> {
    const branches = [...new Set(entries.map((entry) => entry.branchId))];
    const decisions = await Promise.all(branches.map(async (branchId) => ({
      branchId, allowed: await this.canReachSeal(actor, branchId),
    })));
    const visible = new Set(decisions.filter(({ allowed }) => allowed).map(({ branchId }) => branchId));
    return entries.filter(({ branchId }) => visible.has(branchId));
  }
  private async canReachSeal(actor: LetterActor, branchId: string): Promise<boolean> {
    return this.sealBranchAccess ? this.sealBranchAccess(actor, branchId) : true;
  }
  private async requireSealReach(actor: LetterActor, branchId: string): Promise<void> {
    if (!await this.canReachSeal(actor, branchId)) throw this.notFound();
  }
  async getSeal(actor:LetterActor,id:string){const x=await this.repository.findSeal(actor.tenantId,parseUuid(id,"sealId"));if(!x)throw this.notFound();await this.requireSealReach(actor,x.branchId);return x;}
  async createSeal(actor: LetterActor, b: Raw) {
    if (b.attachment_id !== undefined || b.attachmentId !== undefined) throw new LetterCadastrosError(422, "LETTER_CADASTROS_INVALID", "artifact_link_requires_patch", "Create the record before linking its artifact.");
    const roleTitle = this.parseSealRole(b.role_title ?? b.roleTitle);
    const branchId = parseUuid(b.branch_id ?? b.branchId, "branch_id");
    const authorityUnitId = parseUuid(b.authority_unit_id ?? b.authorityUnitId, "authority_unit_id");
    await this.requireSealReach(actor, branchId);
    const authorizedFrom = parseDate(b.authorized_from ?? b.authorizedFrom, "authorized_from");
    const rawUntil = b.authorized_until ?? b.authorizedUntil;
    const authorizedUntil = rawUntil === undefined ? null : parseDate(rawUntil, "authorized_until");
    if (authorizedUntil && authorizedUntil < authorizedFrom) {
      throw new LetterCadastrosError(422, "LETTER_CADASTROS_INVALID", "invalid_seal_validity", "O fim da autorização deve ser igual ou posterior ao início.");
    }
    assertCreationRequirements("officialAuthoritySeal", {
      branch_id: branchId, authority_unit_id: authorityUnitId, role_title: roleTitle, authorized_from: authorizedFrom,
    });
    await this.assertSealRoleAvailable(actor.tenantId, branchId, authorityUnitId, roleTitle);
    try {
      return await this.repository.createSeal({tenantId:actor.tenantId,branchId,authorityUnitId,roleTitle,attachmentId:null,status:"ACTIVE",authorizedFrom,authorizedUntil,actorUserId:actor.userId});
    } catch (error) { this.mapSealConflict(error); }
  }
  async updateSeal(actor: LetterActor, idRaw: string, b: Raw) {
    const id = parseUuid(idRaw, "sealId");
    const current = await this.repository.findSeal(actor.tenantId, id);
    if (!current) throw this.notFound();
    await this.requireSealReach(actor, current.branchId);
    const roleTitle = this.parseSealRole(b.role_title ?? b.roleTitle ?? current.roleTitle);
    if (b.attachment_id !== undefined || b.attachmentId !== undefined) await this.assertArtifactBelongsToRecord(actor.tenantId, parseUuid(b.attachment_id ?? b.attachmentId,"attachment_id"), OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE,id);
    const patch: Record<string, unknown> = {roleTitle};
    if (b.attachment_id !== undefined || b.attachmentId !== undefined) patch.attachmentId = b.attachment_id ?? b.attachmentId;
    if (b.status !== undefined) {
      if (b.status !== "ACTIVE" && b.status !== "REVOKED") {
        throw new LetterCadastrosError(422, "LETTER_CADASTROS_INVALID", "invalid_seal_status", "A situação do selo deve ser Ativo ou Revogado.");
      }
      patch.status = b.status;
    }
    if ((b.status ?? current.status) === "ACTIVE") await this.assertSealRoleAvailable(actor.tenantId,current.branchId,current.authorityUnitId,roleTitle,id);
    try {
      const updated = await this.repository.updateSeal(actor.tenantId,id,patch,actor.userId);
      if (!updated) throw this.notFound();
      return updated;
    } catch (error) { this.mapSealConflict(error); }
  }
  private parseSealRole(value: unknown): string {
    if (typeof value !== "string" || !value.trim() || value.trim().length > 200) throw new LetterCadastrosError(422,"LETTER_CADASTROS_INVALID","seal_role_required","Papel/função do selo é obrigatório e deve ter até 200 caracteres.");
    return value.trim();
  }
  private async assertSealRoleAvailable(tenantId:string,branchId:string,authorityUnitId:string,roleTitle:string,exceptId?:string): Promise<void> {
    if ((await this.repository.listSeals(tenantId)).some(x => x.id !== exceptId && x.status === "ACTIVE" && x.branchId === branchId && x.authorityUnitId === authorityUnitId && x.roleTitle === roleTitle)) throw new LetterCadastrosError(409,"LETTER_CADASTROS_CONFLICT","seal_role_exists","Já existe selo ativo com este papel na unidade e filial.");
  }
  private mapSealConflict(error: unknown): never {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2003") throw this.notFound();
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") throw new LetterCadastrosError(409,"LETTER_CADASTROS_CONFLICT","seal_role_exists","Já existe selo ativo com este papel na unidade e filial.");
    throw error;
  }
  async deleteSeal(actor:LetterActor,id:string){await this.getSeal(actor,id);const x=await this.repository.deleteSeal(actor.tenantId,parseUuid(id,"sealId"),actor.userId);if(!x)throw this.notFound();return x;}
  async loadValidSignatories(tenantId:string,processId:string,documentType:"NOTIFICATION_LETTER",onDate:Date){const result=await this.repository.loadValidSignatories(tenantId,processId,documentType,onDate);return{...(result.authority&&await this.hasValidArtifact(tenantId,result.authority.attachmentId,OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE,result.authority.id)?{authority:result.authority}:{}),...(result.representative&&await this.hasValidArtifact(tenantId,result.representative.attachmentId,OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE,result.representative.id)?{representative:result.representative}:{})};}
  async loadAuthoritySeal(tenantId:string,processId:string,onDate=new Date(),roleTitle?:string){const seal=await this.repository.loadAuthoritySeal(tenantId,processId,onDate,roleTitle);if(!seal?.attachmentId||!await this.hasValidArtifact(tenantId,seal.attachmentId,OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE,seal.id))return undefined;return seal;}
  async downloadAuthoritySeal(tenantId: string, sealId: string, attachmentId: string) {
    const attachment = await this.attachments?.findById(tenantId, attachmentId);
    if (!attachment || attachment.entityType !== OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE
      || attachment.entityId !== sealId || attachment.status !== "stored") {
      throw new LetterCadastrosError(404, "ATTACHMENT_NOT_FOUND", "seal_attachment_not_found", "Imagem do selo não encontrada.");
    }
    return resolveAttachmentDownload(attachment);
  }

  async assertArtifactBelongsToRecord(tenantId:string,attachmentId:string,expectedEntityType:string,recordId:string):Promise<void>{if(!this.attachments)throw new LetterCadastrosError(503,"LETTER_CADASTROS_UNAVAILABLE","attachment_repository_unavailable","Attachment repository is unavailable.");const attachment=await this.attachments.findById(tenantId,attachmentId);if(!attachment)throw new LetterCadastrosError(404,"ATTACHMENT_NOT_FOUND","attachment_not_found","Attachment was not found.");if(attachment.entityType!==expectedEntityType||attachment.entityId !== recordId)throw new LetterCadastrosError(422,"LETTER_CADASTROS_INVALID","artifact_entity_mismatch","Artifact does not belong to the record.");if(attachment.status!=="stored")throw new LetterCadastrosError(409,"ATTACHMENT_NOT_READY","attachment_not_ready","Attachment is not ready.");}
  private async hasValidArtifact(tenantId:string,attachmentId:string,expectedEntityType:string,recordId:string):Promise<boolean>{if(!this.attachments)return false;const attachment=await this.attachments.findById(tenantId,attachmentId);return attachment?.entityType===expectedEntityType&&attachment.entityId===recordId&&attachment.status==="stored";}
  private notFound(){return new LetterCadastrosError(404,"LETTER_CADASTROS_NOT_FOUND","not_found","Official letter record was not found.");}
}

const memoryRepository=new InMemoryLetterCadastrosRepository(); let defaultService:Promise<LetterCadastrosService>|undefined;
export function getMemoryLetterCadastrosRepositoryForTests(){return memoryRepository;}
export function createMemoryLetterCadastrosService(){return new LetterCadastrosService(memoryRepository);}
export async function createDefaultLetterCadastrosService() {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const [{getMemoryAttachmentRepositoryForTests},{getMemoryUserAccessScopeStoreForTests}] = await Promise.all([import("../attachments/attachment.service.js"),import("../core-saas/services/user-access-scope.service.js")]);
    const reader = getMemoryUserAccessScopeStoreForTests();
    const access: SealBranchAccess = async (actor, branchId) => {
      const rows = await reader.listByUserForTenant(actor.userId, actor.tenantId);
      if (actor.roles?.includes("tenant_admin") && rows.length === 0) return true;
      return canAccessScopedResource(await resolveActorAccessScope(reader, actor), { branchId });
    };
    return new LetterCadastrosService(memoryRepository, getMemoryAttachmentRepositoryForTests(), access);
  }
  defaultService ??= (async () => {
    const [{createPrismaLetterCadastrosRepository},{createPrismaAttachmentRepository},{RlsUserAccessScopeRepository},{prisma}] = await Promise.all([
      import("./letter-cadastros-prisma.repository.js"), import("../attachments/attachment-prisma.repository.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"), import("../../database/prisma.js"),
    ]);
    const reader = new RlsUserAccessScopeRepository(prisma);
    const access: SealBranchAccess = async (actor, branchId) => canAccessScopedResource(await reader.readEffectiveReachForTenant(actor.userId, actor.tenantId), { branchId });
    return new LetterCadastrosService(await createPrismaLetterCadastrosRepository(), await createPrismaAttachmentRepository(), access);
  })();
  return defaultService;
}
export function resetLetterCadastrosRuntimeForTests(){memoryRepository.reset();defaultService=undefined;}
