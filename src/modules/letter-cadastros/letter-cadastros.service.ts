import { canAccessScopedResource, resolveUserAccessScope, scopeFromPersistedRows, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { canReadBranchResource, canWriteBranchResource, resolveReadableBranchResourceScope, RlsYardBranchReader, type YardBranchReader } from "../core-saas/access-scope/branch-resource-scope.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { env } from "../../config/env.js";
import { resolveAttachmentDownload } from "../attachments/attachment.storage.js";
import type { AttachmentRepository } from "../attachments/attachment.repository.js";
import { getMemoryAuthorityUnitRepository, PrismaAuthorityUnitRepository, type AuthorityUnitRepository } from "../authority/authority-unit.repository.js";
import { OFFICIAL_AUTHORITY_SEAL_ENTITY_TYPE, OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE } from "../attachments/attachment.types.js";
import { InMemoryLetterCadastrosRepository, type LetterCadastrosRepository } from "./letter-cadastros.repository.js";
import { LetterCadastrosError, type LetterActor } from "./letter-cadastros.types.js";
import { parseDate, parseDateWindow, parseOptionalEmail, parseOptionalText, parseOptionalUuid, parseSignatoryRole, parseText, parseUuid } from "./letter-cadastros.validators.js";

type Raw = Record<string, unknown>;
type ScopeReader = (actor: LetterActor) => Promise<EffectiveUserAccessScope>;

export class LetterCadastrosService {
  constructor(
    private readonly repository: LetterCadastrosRepository,
    private readonly attachments?: AttachmentRepository,
    private readonly scopeReader?: ScopeReader,
    private readonly yards?: YardBranchReader,
    private readonly authorityUnits: Pick<AuthorityUnitRepository, "findById"> = getMemoryAuthorityUnitRepository(),
  ) {}

  private unavailable() {
    return new LetterCadastrosError(503, "LETTER_CADASTROS_UNAVAILABLE", "scope_reader_unavailable", "Scope reader unavailable.");
  }

  private async scope(actor: LetterActor) {
    if (!this.scopeReader) throw this.unavailable(); // segrecorte:n7:reader predicate
    const scope = await this.scopeReader(actor);
    if (!scope.organizationWide && scope.yardIds.size && !this.yards) throw this.unavailable();
    return scope;
  }

  private async readable(actor: LetterActor, scope: EffectiveUserAccessScope) {
    // O predicado não consulta pátios para organização inteira ou alcance sem pátios.
    const reach = await resolveReadableBranchResourceScope(scope, this.yards ?? {
      listYardBranches: async () => { throw this.unavailable(); },
    }, actor.tenantId);
    return { ...reach, includesGlobal: true };
  }

  private async filter(actor: LetterActor, scope?: EffectiveUserAccessScope) {
    const reach = await this.readable(actor, scope ?? await this.scope(actor));
    return reach.organizationWide ? undefined : { branchIds: [...reach.branchIds], includesGlobal: reach.includesGlobal };
  }

  private requireWrite(scope: EffectiveUserAccessScope, branchId: string | null) {
    if (!canWriteBranchResource(scope, branchId)) throw this.notFound(); // segrecorte:n7:global predicate
  }

  private requireLetterArtifactWrite(scope: EffectiveUserAccessScope, branchId: string) {
    if (!canWriteBranchResource(scope, branchId)) {
      throw new LetterCadastrosError(403, "LETTER_CADASTROS_FORBIDDEN", "branch_write_forbidden", "Branch write forbidden.");
    }
  }

  private async requireReadableLetterArtifact<T extends { readonly branchId: string }>(
    actor: LetterActor,
    scope: EffectiveUserAccessScope,
    record: T | undefined,
  ): Promise<T> {
    if (!record || !canReadBranchResource(await this.readable(actor, scope), record.branchId)) {
      throw this.notFound();
    }
    return record;
  }

  private async scopedAuctioneerList(actor: LetterActor) {
    const scope = await this.scope(actor);
    const filter = await this.filter(actor, scope);
    const auctioneers = await this.repository.listAuctioneers(actor.tenantId, filter); // segrecorte:n7:listAuctioneers predicate
    return { auctioneers, scope };
  }

  async listAuctioneers(actor: LetterActor) {
    const { auctioneers } = await this.scopedAuctioneerList(actor);
    return auctioneers;
  }
  async writableBranches(actor: LetterActor) {
    const scope = await this.scope(actor);
    const { createDefaultBranchService } = await import("../branches/branch.service.js");
    const branches = await createDefaultBranchService();
    const items: { id: string; name: string }[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = await branches.list({ tenantId: actor.tenantId, userId: actor.userId, roles: actor.roles?.includes("tenant_admin") ? ["tenant_admin"] : [], permissions: [] }, { kind: "FILIAL", status: "active", limit: 100, offset });
      items.push(...page.items.filter((branch) => canWriteBranchResource(scope, branch.id)).map(({ id, name }) => ({ id, name })));
      if (offset + page.items.length >= page.total || !page.items.length) break;
    }
    return items;
  }

  async listAuctioneersWithEditAccess(actor: LetterActor) {
    const { auctioneers, scope } = await this.scopedAuctioneerList(actor);
    return auctioneers.map((auctioneer) => ({
      auctioneer,
      canWrite: canWriteBranchResource(scope, auctioneer.branchId),
    }));
  }

  async createAuctioneer(actor: LetterActor, b: Raw) {
    const scope = await this.scope(actor);
    const branchId = parseOptionalUuid(b.branch_id ?? b.branchId, "branch_id");
    this.requireWrite(scope, branchId); // segrecorte:n7:createAuctioneer predicate
    const registrationNumber = b.registration_number ?? b.registrationNumber;
    assertCreationRequirements("officialAuctioneer", {
      branch_id: branchId,
      registration_number: registrationNumber,
    });
    return this.repository.createAuctioneer({
      tenantId: actor.tenantId, branchId, name: parseText(b.name, "name"),
      registrationNumber: parseOptionalText(registrationNumber, "registration_number"),
      email: parseOptionalEmail(b.email, "email"), status: "ACTIVE", actorUserId: actor.userId,
    });
  }

  async updateAuctioneer(actor: LetterActor, idRaw: string, b: Raw) {
    const scope = await this.scope(actor);
    const id = parseUuid(idRaw, "auctioneerId");
    const current = await this.repository.findAuctioneer(actor.tenantId, id);
    if (!current) throw this.notFound();
    this.requireWrite(scope, current.branchId); // segrecorte:n7:updateAuctioneer predicate
    const moving = b.branch_id !== undefined || b.branchId !== undefined;
    const target = parseOptionalUuid(b.branch_id !== undefined ? b.branch_id : b.branchId, "branch_id");
    if (moving) this.requireWrite(scope, target); // segrecorte:n7:destination predicate
    const x = await this.repository.updateAuctioneer(actor.tenantId, id, {
      ...(moving ? { branchId: target } : {}),
      ...(b.name === undefined ? {} : { name: parseText(b.name, "name") }),
      ...(b.registration_number === undefined && b.registrationNumber === undefined ? {} :
        { registrationNumber: parseOptionalText(b.registration_number ?? b.registrationNumber, "registration_number") }),
      ...(b.email === undefined ? {} : { email: parseOptionalEmail(b.email, "email") }),
      ...(b.status === undefined ? {} : { status: b.status === "ACTIVE" ? "ACTIVE" : "INACTIVE" }),
    }, actor.userId, current.branchId);
    if (!x) throw this.notFound();
    return x;
  }

  async deleteAuctioneer(actor: LetterActor, id: string) {
    const scope = await this.scope(actor);
    const current = await this.repository.findAuctioneer(actor.tenantId, parseUuid(id, "auctioneerId"));
    if (!current) throw this.notFound();
    this.requireWrite(scope, current.branchId); // segrecorte:n7:deleteAuctioneer predicate
    const x = await this.repository.deleteAuctioneer(actor.tenantId, current.id, actor.userId, current.branchId);
    if (!x) throw this.notFound();
    return x;
  }

  async assignAuctioneer(actor: LetterActor, b: Raw) {
    const scope = await this.scope(actor);
    const edict = parseUuid(b.auction_edict_id ?? b.auctionEdictId, "auction_edict_id");
    const auctioneer = parseUuid(b.official_auctioneer_id ?? b.officialAuctioneerId, "official_auctioneer_id");
    const record = await this.repository.findAuctioneer(actor.tenantId, auctioneer);
    if (!record || !canReadBranchResource(await this.readable(actor, scope), record.branchId)) throw this.notFound(); // segrecorte:n7:assignAuctioneer predicate
    const target = await this.repository.findAuctionEdict(actor.tenantId, edict);
    if (!target || !canAccessScopedResource(scope, target)) throw this.notFound(); // segrecorte:n7:edict predicate
    await this.repository.assignAuctioneerToEdict(actor.tenantId, edict, auctioneer, actor.userId);
    return this.repository.loadAuctioneerForEdict(actor.tenantId, edict);
  }

  loadAuctioneerForEdict(tenantId:string,edictId:string){return this.repository.loadAuctioneerForEdict(tenantId,edictId);}

  async listSignatories(actor: LetterActor) {
    const filter = await this.filter(actor);
    return this.repository.listSignatories(actor.tenantId, filter); // segrecorte:n7:listSignatories predicate
  }

  async getSignatory(actor: LetterActor, id: string) {
    const scope = await this.scope(actor);
    const record = await this.repository.findSignatory(actor.tenantId, parseUuid(id, "signatoryId"));
    return this.requireReadableLetterArtifact(actor, scope, record); // segrecorte:n7:getSignatory predicate
  }

  async assertSignatoryWritable(actor: LetterActor, id: string) {
    const scope = await this.scope(actor);
    const record = await this.repository.findSignatory(actor.tenantId, parseUuid(id, "signatoryId"));
    const current = await this.requireReadableLetterArtifact(actor, scope, record);
    this.requireLetterArtifactWrite(scope, current.branchId);
  }

  async createSignatory(actor: LetterActor, b: Raw) {
    const scope = await this.scope(actor);
    const branchId = parseUuid(b.branch_id ?? b.branchId, "branch_id");
    this.requireLetterArtifactWrite(scope, branchId); // segrecorte:n7:createSignatory predicate
    if (b.attachment_id !== undefined || b.attachmentId !== undefined) throw new LetterCadastrosError(422, "LETTER_CADASTROS_INVALID", "artifact_link_requires_patch", "Create the record before linking its artifact.");
    const unit = b.authority_unit_id ?? b.authorityUnitId;
    assertCreationRequirements("officialSignatory", { authority_unit_id: unit });
    const authorityUnitId = parseUuid(unit, "authority_unit_id");
    const [from, until] = parseDateWindow(b.valid_from ?? b.validFrom, b.valid_until ?? b.validUntil);
    if (!await this.authorityUnits.findById(actor.tenantId, authorityUnitId)) {
      throw new LetterCadastrosError(422, "LETTER_CADASTROS_INVALID", "authority_unit_not_available", "Unidade da autoridade não encontrada.");
    }
    return this.repository.createSignatory({
      tenantId: actor.tenantId, branchId,
      authorityUnitId,
      signatoryRole: parseSignatoryRole(b.signatory_role ?? b.role),
      documentType: "NOTIFICATION_LETTER",
      fullName: parseText(b.full_name ?? b.fullName, "full_name"), position: parseText(b.position, "position"),
      registrationNumber: parseOptionalText(b.registration_number ?? b.registrationNumber, "registration_number"),
      functionalCard: parseOptionalText(b.functional_card ?? b.functionalCard, "functional_card"),
      attachmentId: null, status: "ACTIVE", validFrom: from, validUntil: until, actorUserId: actor.userId,
    });
  }

  async updateSignatory(actor: LetterActor, idRaw: string, b: Raw) {
    const scope = await this.scope(actor);
    const id = parseUuid(idRaw, "signatoryId");
    const record = await this.repository.findSignatory(actor.tenantId, id);
    const current = await this.requireReadableLetterArtifact(actor, scope, record);
    this.requireLetterArtifactWrite(scope, current.branchId); // segrecorte:n7:updateSignatory predicate
    if (b.attachment_id !== undefined || b.attachmentId !== undefined) await this.assertArtifactBelongsToRecord(actor.tenantId, parseUuid(b.attachment_id ?? b.attachmentId, "attachment_id"), OFFICIAL_SIGNATORY_SIGNATURE_ENTITY_TYPE, id);
    const patch: Record<string, unknown> = {};
    if (b.attachment_id !== undefined || b.attachmentId !== undefined) patch.attachmentId = b.attachment_id ?? b.attachmentId;
    if (b.status !== undefined) patch.status = b.status;
    if (b.full_name !== undefined || b.fullName !== undefined) patch.fullName = parseText(b.full_name ?? b.fullName, "full_name");
    const x = await this.repository.updateSignatory(actor.tenantId, id, patch, actor.userId);
    if (!x) throw this.notFound();
    return x;
  }

  async deleteSignatory(actor: LetterActor, id: string) {
    const scope = await this.scope(actor);
    const record = await this.repository.findSignatory(actor.tenantId, parseUuid(id, "signatoryId"));
    const current = await this.requireReadableLetterArtifact(actor, scope, record);
    this.requireLetterArtifactWrite(scope, current.branchId); // segrecorte:n7:deleteSignatory predicate
    const x = await this.repository.deleteSignatory(actor.tenantId, current.id, actor.userId);
    if (!x) throw this.notFound();
    return x;
  }

  async listSeals(actor: LetterActor, query: Raw = {}) {
    const filter = await this.filter(actor);
    const visible = await this.repository.listSeals(actor.tenantId, filter);
    const missing = query.missing_role === true || query.missing_role === "true";
    return missing ? visible.filter((seal) => !seal.roleTitle?.trim()) : visible;
  }

  async getSeal(actor: LetterActor, id: string) {
    const scope = await this.scope(actor);
    const record = await this.repository.findSeal(actor.tenantId, parseUuid(id, "sealId"));
    return this.requireReadableLetterArtifact(actor, scope, record);
  }
  async assertSealWritable(actor: LetterActor, id: string) {
    const scope = await this.scope(actor);
    const record = await this.repository.findSeal(actor.tenantId, parseUuid(id, "sealId"));
    const current = await this.requireReadableLetterArtifact(actor, scope, record);
    this.requireLetterArtifactWrite(scope, current.branchId);
  }
  async createSeal(actor: LetterActor, b: Raw) {
    const scope = await this.scope(actor);
    if (b.attachment_id !== undefined || b.attachmentId !== undefined) throw new LetterCadastrosError(422, "LETTER_CADASTROS_INVALID", "artifact_link_requires_patch", "Create the record before linking its artifact.");
    const roleTitle = this.parseSealRole(b.role_title ?? b.roleTitle);
    const branchId = parseUuid(b.branch_id ?? b.branchId, "branch_id");
    const authorityUnitId = parseUuid(b.authority_unit_id ?? b.authorityUnitId, "authority_unit_id");
    this.requireLetterArtifactWrite(scope, branchId);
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
    const scope = await this.scope(actor);
    const id = parseUuid(idRaw, "sealId");
    const record = await this.repository.findSeal(actor.tenantId, id);
    const current = await this.requireReadableLetterArtifact(actor, scope, record);
    this.requireLetterArtifactWrite(scope, current.branchId);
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
  async deleteSeal(actor: LetterActor, id: string) {
    const scope = await this.scope(actor);
    const record = await this.repository.findSeal(actor.tenantId, parseUuid(id, "sealId"));
    const current = await this.requireReadableLetterArtifact(actor, scope, record);
    this.requireLetterArtifactWrite(scope, current.branchId);
    const deleted = await this.repository.deleteSeal(actor.tenantId, current.id, actor.userId);
    if (!deleted) throw this.notFound();
    return deleted;
  }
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
export function createMemoryLetterCadastrosService(attachments?: AttachmentRepository) {
  const access: ScopeReader = async actor => {
    const { getMemoryUserAccessScopeStoreForTests } = await import("../core-saas/services/user-access-scope.service.js");
    const rows = await getMemoryUserAccessScopeStoreForTests().listByUserForTenant(actor.userId, actor.tenantId);
    if (actor.roles?.includes("tenant_admin") && rows.length === 0) return resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
    return scopeFromPersistedRows(rows);
  };
  const yards: YardBranchReader = {
    async listYardBranches(ids, tenantId) {
      const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
      const repository = getMemoryYardRepositoryForTests();
      const rows = await Promise.all(ids.map(id => repository.findYardById(tenantId, id)));
      return rows.flatMap(row => row ? [{ yardId: row.id, branchId: row.branchId ?? null }] : []);
    },
  };
  return new LetterCadastrosService(memoryRepository, attachments, access, yards);
}

export async function createDefaultLetterCadastrosService() {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const { getMemoryAttachmentRepositoryForTests } = await import("../attachments/attachment.service.js");
    return createMemoryLetterCadastrosService(getMemoryAttachmentRepositoryForTests());
  }
  defaultService ??= (async () => {
    const [{createPrismaLetterCadastrosRepository},{createPrismaAttachmentRepository},{RlsUserAccessScopeRepository},{prisma}] = await Promise.all([
      import("./letter-cadastros-prisma.repository.js"), import("../attachments/attachment-prisma.repository.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"), import("../../database/prisma.js"),
    ]);
    const reader = new RlsUserAccessScopeRepository(prisma);
    const access: ScopeReader = actor => reader.readEffectiveReachForTenant(actor.userId, actor.tenantId);
    return new LetterCadastrosService(
      await createPrismaLetterCadastrosRepository(),
      await createPrismaAttachmentRepository(),
      access,
      new RlsYardBranchReader(prisma),
      new PrismaAuthorityUnitRepository(prisma),
    );
  })();
  return defaultService;
}
export const findMemoryAuctioneer = (tenantId: string, id: string) => memoryRepository.findAuctioneer(tenantId, id);
export function resetLetterCadastrosRuntimeForTests(){memoryRepository.reset();defaultService=undefined;}
