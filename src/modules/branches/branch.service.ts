import { receitaInput } from './branch-receita-apply.js';
import { env } from "../../config/env.js";
import { inspectSafeSvg, SAFE_SVG_MIME_TYPE } from "../evidence/safe-svg.js";
import {
  createDefaultAttachmentService,
  type AttachmentService,
} from "../attachments/attachment.service.js";
import type { AttachmentDownload, AttachmentUpload } from "../attachments/attachment.storage.js";
import type { Attachment } from "../attachments/attachment.types.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  resolveUserAccessScope,
  type EffectiveUserAccessScope,
  type PersistedUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import {
  InMemoryBranchRepository,
  type BranchRepository,
} from "./branch.repository.js";
import type {
  Branch,
  BranchActorContext,
  ListBranchInput,
  ListBranchResult,
  UpdateBranchInput,
} from "./branch.types.js";
import { BranchError } from "./branch.types.js";
import {
  assertFilialCompanyComplete,
  assertFilialCompanyKept,
  parseBranchCompanyInput,
  parseCode,
  parseLimit,
  parseName,
  parseOffset,
  parseNullableUuid,
  parseOptionalKind,
  parseLetterheadGeometry,
  parseTermTemplate,
  parseOptionalSearch,
  parseOptionalStatus,
  parseOptionalUuid,
  parseRequiredUuid,
} from "./branch.validators.js";

type RawRecord = Record<string, unknown>;

// B-LEG-M12-11b — contrato do logo da filial (tela 3 da maquete lote-cadastros, item t3-05): PNG, JPG ou SVG
// até 1 MB. SVG (decisão do dono de 03/12, emenda E-M12-11b-A2-A3 item 3'): SEM dependência nova e sem
// rasterizar — guardado como veio, exibido só por <img>, e recusado se tiver conteúdo ativo ou referência
// externa (evidence/safe-svg.ts). O gate único só aceita SVG porque ESTA via pede por código (allowSafeSvg).
export const LOGO_MAX_BYTES = 1024 * 1024;
export const LOGO_ALLOWED_MIME_TYPES = ["image/png", "image/jpeg", SAFE_SVG_MIME_TYPE] as const;
export const BRANCH_LOGO_ENTITY_TYPE = "branch";

export type BranchAttachmentsResolver = () => Promise<AttachmentService>;

const WHOLE_COMPANY_SCOPE = resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);

export class BranchService {
  constructor(
    private readonly repository: BranchRepository,
    private readonly resolveAttachments: BranchAttachmentsResolver = createDefaultAttachmentService,
    // Sem leitor (servidor em memória, só teste e desenvolvimento) não há alcance gravado: vale a empresa inteira.
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  async list(actor: BranchActorContext, query: RawRecord): Promise<ListBranchResult> {
    const input: ListBranchInput = {
      tenantId: actor.tenantId,
      status: parseOptionalStatus(query.status),
      search: parseOptionalSearch(query.search),
      kind: parseOptionalKind(query.kind),
      parentBranchId: parseOptionalUuid(query.parent_branch_id ?? query.parentBranchId, "parentBranchId"),
      yardId: parseOptionalUuid(query.yard_id ?? query.yardId, "yardId"),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    const scope = await this.resolveReadScope(actor);
    if (!scope.organizationWide) {
      return this.repository.list({ ...input, scope: { organizationWide: false, branchIds: [...scope.branchIds] } });
    }
    return this.repository.list(input);
  }

  async create(actor: BranchActorContext, body: RawRecord): Promise<Branch> {
    const kind = parseOptionalKind(body.kind) ?? "FILIAL";
    const parentBranchId = parseOptionalUuid(body.parent_branch_id ?? body.parentBranchId, "parentBranchId");
    const yardId = parseOptionalUuid(body.yard_id ?? body.yardId, "yardId");
    const scope = await this.resolveWriteScope(actor);
    if (kind === "FILIAL" && !scope.organizationWide) throw onlyWholeCompanyCreatesBranch(); // FILIAL:cria
    await this.validateRelationships(actor.tenantId, kind, parentBranchId, yardId, scope, yardId !== undefined);
    // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
    const name = parseName(body.name);
    const code = parseCode(body.code);
    const company = parseBranchCompanyInput(body);
    if (kind === "FILIAL") assertFilialCompanyComplete(company);
    return this.repository.create({
      tenantId: actor.tenantId,
      parentBranchId,
      yardId,
      name,
      code,
      kind,
      status: parseOptionalStatus(body.status) ?? "active",
      letterheadGeometry: parseLetterheadGeometry(body.letterhead_geometry ?? body.letterheadGeometry) ?? "letterhead_70x70_120x70",
      termTemplate: parseTermTemplate(body.term_template !== undefined ? body.term_template : body.termTemplate),
      receitaLookupId: receitaInput(body),
      cnpj: company.cnpj ?? null,
      tradeName: company.tradeName ?? null,
      stateRegistration: company.stateRegistration ?? null,
      phone: company.phone ?? null,
      companyEmail: company.companyEmail ?? null,
      postalCode: company.postalCode ?? null,
      street: company.street ?? null,
      number: company.number ?? null,
      complement: company.complement ?? null,
      district: company.district ?? null,
      city: company.city ?? null,
      cityIbge: company.cityIbge ?? null,
      state: company.state ?? null,
      contactName: company.contactName ?? null,
      contactEmail: company.contactEmail ?? null,
      contactPhone: company.contactPhone ?? null,
      accountantName: company.accountantName ?? null,
      accountantEmail: company.accountantEmail ?? null,
      accountantPhone: company.accountantPhone ?? null,
    });
  }

  async get(actor: BranchActorContext, branchId: string): Promise<Branch> {
    const branch = await this.findBranchOrThrow(actor, branchId);
    if (!(await this.isReachedByRead(actor, branch))) throw branchNotFound(); // FILIAL:leitura
    return branch;
  }

  async update(actor: BranchActorContext, branchId: string, body: RawRecord): Promise<Branch> {
    const scope = await this.resolveWriteScope(actor);
    const current = await this.getForWrite(actor, branchId, scope); // FILIAL:edita
    const kind = parseOptionalKind(body.kind) ?? current.kind;
    let parentBranchId = parseNullableUuid(body.parent_branch_id ?? body.parentBranchId, "parentBranchId");
    let yardId = parseNullableUuid(body.yard_id ?? body.yardId, "yardId");
    if (kind !== "UOP" && current.kind === "UOP" && body.kind !== undefined) {
      parentBranchId = null;
      yardId = null;
    }
    const nextParentId = parentBranchId === undefined ? current.parentBranchId : parentBranchId ?? undefined;
    // Trocar o tipo ou o pai muda a filial dona: vale a regra das duas pontas. Reenviar os mesmos valores não é mudança.
    const moves = kind !== current.kind || nextParentId !== current.parentBranchId;
    if (moves && !this.reaches(scope, await this.owningFilialId(current))) throw branchNotFound(); // FILIAL:origem
    if (moves && kind === "FILIAL" && !scope.organizationWide) throw onlyWholeCompanyCreatesBranch(); // FILIAL:vira
    await this.validateRelationships(
      actor.tenantId,
      kind,
      nextParentId,
      yardId === undefined ? current.yardId : yardId ?? undefined,
      moves ? scope : WHOLE_COMPANY_SCOPE,
      yardId !== undefined && yardId !== null && yardId !== current.yardId,
    );
    const company = parseBranchCompanyInput(body);
    if (kind === "FILIAL") {
      if (current.kind === "FILIAL") assertFilialCompanyKept(current, company);
      else assertFilialCompanyComplete({ ...current, ...definedOnly(company) });
    }
    const input: UpdateBranchInput = {
      tenantId: actor.tenantId,
      branchId: current.id,
      name: body.name === undefined ? undefined : parseName(body.name),
      code: body.code === undefined ? undefined : parseCode(body.code),
      kind: body.kind === undefined ? undefined : kind,
      parentBranchId,
      yardId,
      // Soft-delete = status "inactive" (o model Branch não tem is_active).
      status: parseOptionalStatus(body.status),
      letterheadGeometry: parseLetterheadGeometry(body.letterhead_geometry ?? body.letterheadGeometry),
      termTemplate: parseTermTemplate(body.term_template !== undefined ? body.term_template : body.termTemplate),
      receitaLookupId: receitaInput(body),
      ...company,
    };
    const updated = await this.repository.update(input);
    if (!updated) {
      throw new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
    }
    return updated;
  }

  // ------------------------------------------------------------------ B-LEG-M12-11b (logo da filial)

  /**
   * Envia/substitui o logo: o binário vai para o storage único de anexos (entity_type 'branch'; posse,
   * RBAC, gate de conteúdo e scan verificados pelo serviço de anexos) e a filial guarda só o id do
   * anexo — nunca storage key nem binário (§B2 item 8). Substituição faz soft-delete do anexo anterior.
   * Autoridade do servidor: só PNG/JPG (o gate ainda sniffa os bytes) ou SVG seguro, e no máximo 1 MB.
   */
  async uploadLogo(
    actor: BranchActorContext,
    branchId: string,
    upload: AttachmentUpload,
  ): Promise<{ readonly branch: Branch; readonly attachment: Attachment }> {
    const branch = await this.getForWrite(actor, branchId); // FILIAL:logo-envia
    if (upload.file.sizeBytes > LOGO_MAX_BYTES) {
      throw new BranchError(413, "BRANCH_LOGO_INVALID", "logo_too_large", "Logo must be at most 1 MB.");
    }
    if (!LOGO_ALLOWED_MIME_TYPES.includes(upload.file.mimeType as (typeof LOGO_ALLOWED_MIME_TYPES)[number])) {
      throw new BranchError(415, "BRANCH_LOGO_INVALID", "logo_unsupported_type", "Logo must be a PNG, JPG or SVG image.");
    }
    const isSvg = upload.file.mimeType === SAFE_SVG_MIME_TYPE;
    if (isSvg) {
      // Recusa ANTES de tocar o storage; o gate único repete a mesma guarda (defesa em profundidade).
      const verdict = inspectSafeSvg(upload.file.buffer);
      if (!verdict.ok) {
        throw new BranchError(415, "BRANCH_LOGO_INVALID", "logo_unsafe_svg", "SVG logo has active content or external references.");
      }
    }
    const attachments = await this.resolveAttachments();
    const attachment = await attachments.createUploadedAttachment(
      actor,
      BRANCH_LOGO_ENTITY_TYPE,
      branch.id,
      { ...upload, entityType: BRANCH_LOGO_ENTITY_TYPE, entityId: branch.id },
      { allowSafeSvg: isSvg },
    );
    let updated: Branch | undefined;
    try {
      updated = await this.repository.update({
        tenantId: actor.tenantId,
        branchId: branch.id,
        logoAttachmentId: attachment.id,
      });
      if (!updated) {
        throw new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
      }
    } catch (error: unknown) {
      // O vínculo anterior ainda é a autoridade. Compensa somente o anexo recém-criado para não
      // deixar órfão nem apagar o logo que continuou vinculado; a falha original é preservada.
      if (attachment.id !== branch.logoAttachmentId) {
        await attachments.deleteAttachment(actor, attachment.id).catch(() => undefined);
      }
      throw error;
    }
    if (branch.logoAttachmentId && branch.logoAttachmentId !== attachment.id) {
      // Só destrói o anterior DEPOIS de o novo vínculo estar confirmado. Falha de limpeza não
      // desfaz o sucesso nem toca no anexo que acabou de ser vinculado.
      await attachments.deleteAttachment(actor, branch.logoAttachmentId).catch(() => undefined);
    }
    return { branch: updated, attachment };
  }

  /** Binário autenticado do logo atual ou do logo guardado em um documento da filial. */
  async getLogoDownload(actor: BranchActorContext, branchId: string, rawAttachmentId?: unknown): Promise<AttachmentDownload> {
    if (actor.roles.length === 0) {
      throw new BranchError(403, "FORBIDDEN", "role_required", "Role is required.");
    }
    const requestedId = rawAttachmentId === undefined ? undefined : parseRequiredUuid(rawAttachmentId, "attachmentId").toLowerCase();
    const branch = await this.findBranchOrThrow(actor, branchId);
    if (!(await this.isReachedByRead(actor, branch))) throw branchNotFound(); // FILIAL:leitura-logo
    const attachmentId = requestedId ?? branch.logoAttachmentId;
    if (!attachmentId) {
      throw new BranchError(404, "BRANCH_LOGO_NOT_FOUND", "logo_not_found", "Branch has no logo.");
    }
    const attachments = await this.resolveAttachments();
    return attachments.getBranchLogoDownload(actor.tenantId, branch.id, attachmentId, {
      requirePrintedRetention: attachmentId !== branch.logoAttachmentId,
    });
  }

  async getLogoDownloadByYard(actor: BranchActorContext, rawYardId: string): Promise<AttachmentDownload> {
    if (actor.roles.length === 0) {
      throw new BranchError(403, "FORBIDDEN", "role_required", "Role is required.");
    }
    const yardId = parseRequiredUuid(rawYardId, "yardId");
    const yardLogoTenantId = actor.tenantId;
    const branchId = await this.repository.findYardBranchId(yardLogoTenantId, yardId);
    if (!branchId) {
      throw new BranchError(404, "BRANCH_LOGO_NOT_FOUND", "logo_not_found", "Branch has no logo.");
    }
    // FILIAL:leitura-logo — o pátio de uma filial fora do alcance responde como o pátio que não existe:
    // código, razão e mensagem iguais, para não oracularizar a existência de pátio/filial fora do alcance.
    // Pátio irmão da MESMA filial alcançada segue a regra de quem só tem o pátio lê a filial que o contém.
    const branch = await this.repository.findById(actor.tenantId, parseRequiredUuid(branchId, "branchId"));
    if (!branch || !(await this.isReachedByRead(actor, branch))) {
      throw new BranchError(404, "BRANCH_LOGO_NOT_FOUND", "logo_not_found", "Branch has no logo.");
    }
    return this.getLogoDownload(actor, branchId);
  }

  /** A cerca da escrita para a rota genérica de anexos, que também troca e apaga o logotipo da filial. */
  async assertLogoWritable(actor: BranchActorContext, branchId: string): Promise<void> {
    await this.assertWritable(actor, branchId);
  }

  async assertWritable(actor: BranchActorContext, branchId: string): Promise<void> {
    await this.getForWrite(actor, branchId);
  }

  async removeLogo(actor: BranchActorContext, branchId: string): Promise<Branch> {
    const branch = await this.getForWrite(actor, branchId); // FILIAL:logo-apaga
    if (!branch.logoAttachmentId) {
      throw new BranchError(404, "BRANCH_LOGO_NOT_FOUND", "logo_not_found", "Branch has no logo.");
    }
    const attachments = await this.resolveAttachments();
    const updated = await this.repository.update({
      tenantId: actor.tenantId,
      branchId: branch.id,
      logoAttachmentId: null,
    });
    if (!updated) {
      throw new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
    }
    // O binário só deixa de ser alcançável depois de o vínculo ter sido limpo com sucesso.
    await attachments.deleteAttachment(actor, branch.logoAttachmentId).catch(() => undefined);
    return updated;
  }

  /**
   * O registro para quem vai ESCREVER nele: quem vê a empresa inteira, quem tem a filial dona ou quem tem o próprio registro
   * gravado no alcance. Ter o pátio não dá a filial. Fora disso, o mesmo 404 do registro que não existe.
   */
  private async getForWrite(actor: BranchActorContext, branchId: string, known?: EffectiveUserAccessScope): Promise<Branch> {
    const scope = known ?? (await this.resolveWriteScope(actor));
    const branch = await this.findBranchOrThrow(actor, branchId);
    if (!(await this.isBranchReached(scope, branch))) throw branchNotFound(); // FILIAL:alcanca
    return branch;
  }

  /** Existência: o mesmo 404 do registro desconhecido, sem recorte de alcance (o recorte é do chamador). */
  private async findBranchOrThrow(actor: BranchActorContext, branchId: string): Promise<Branch> {
    const branch = await this.repository.findById(actor.tenantId, parseRequiredUuid(branchId, "branchId"));
    if (!branch) {
      throw new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
    }
    return branch;
  }

  /** Leitura (PP-SEG-FILIAL-RECURSO): a filial alcançada — ou o geral da organização — decide; fora, o 404 do inexistente. */
  private async isReachedByRead(actor: BranchActorContext, branch: Branch): Promise<boolean> {
    return this.isBranchReached(await this.resolveReadScope(actor), branch);
  }

  /** O registro é alcançado quando está no alcance ou pende de uma filial alcançada (setor/unidade). */
  private async isBranchReached(scope: EffectiveUserAccessScope, branch: Branch): Promise<boolean> {
    if (scope.organizationWide) return true;
    return this.reaches(scope, branch.id) || this.reaches(scope, await this.owningFilialId(branch));
  }

  /**
   * Alcance de LEITURA: o mesmo do serviço de escrita (regra do administrador inclusa) MAIS a filial contida nos pátios
   * concedidos — direção contrária da escrita, em que ter o pátio não dá a filial. Reusa `resolveActorAccessScope` e
   * `findYardBranchId` (mesmo resolvedor do `resolveWriteScope`); nenhum resolvedor novo.
   */
  private async resolveReadScope(actor: BranchActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) return WHOLE_COMPANY_SCOPE;
    const rows = await this.accessScopes.listByUserForTenant(actor.userId, actor.tenantId);
    if (actor.roles.includes("tenant_admin") && !rows.some(isRecordedScope)) return WHOLE_COMPANY_SCOPE; // FILIAL:administrador
    const scope = await resolveActorAccessScope({ listByUserForTenant: async () => rows }, actor);
    if (scope.organizationWide || scope.yardIds.size === 0) return scope;
    const branchIds = new Set(scope.branchIds);
    for (const yardId of scope.yardIds) {
      const branchId = await this.repository.findYardBranchId(actor.tenantId, yardId);
      if (branchId) branchIds.add(branchId);
    }
    return { ...scope, branchIds };
  }

  // Administrador da organização com pátio ou filial gravados é restrito como qualquer pessoa. Sem alcance gravado, vale
  // como empresa inteira: é passagem para a conta antiga, que nasceu sem a linha, e sai daqui quando nenhuma restar.
  // A passagem é só dele: Admin da Plataforma e super administrador seguem o alcance gravado.
  private async resolveWriteScope(actor: BranchActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) return WHOLE_COMPANY_SCOPE;
    const rows = await this.accessScopes.listByUserForTenant(actor.userId, actor.tenantId);
    if (actor.roles.includes("tenant_admin") && !rows.some(isRecordedScope)) return WHOLE_COMPANY_SCOPE; // FILIAL:administrador
    return resolveActorAccessScope({ listByUserForTenant: async () => rows }, actor);
  }

  private reaches(scope: EffectiveUserAccessScope, branchId: string | undefined): boolean {
    return canAccessScopedResource(scope, { branchId });
  }

  /** A filial de que o registro pende: ela mesma, o pai do setor ou o pai do setor da unidade. */
  private async owningFilialId(branch: Branch): Promise<string | undefined> {
    if (branch.kind === "FILIAL") return branch.id;
    if (branch.kind === "SETOR") return branch.parentBranchId; // FILIAL:dona-do-setor
    const sector = branch.parentBranchId ? await this.repository.findById(branch.tenantId, branch.parentBranchId) : undefined;
    return sector?.parentBranchId;
  }

  // Pai fora de `scope` responde como o pai que não existe.
  private async validateRelationships(
    tenantId: string,
    kind: Branch["kind"],
    parentBranchId: string | undefined,
    yardId: string | undefined,
    scope: EffectiveUserAccessScope,
    requireActiveYard: boolean,
  ): Promise<void> {
    if (kind !== "UOP") {
      if (yardId !== undefined) {
        throw new BranchError(422, "BRANCH_RELATION_INVALID", "yard_only_for_uop", "Only UOP branches can reference a yard.");
      }
      if (kind === "SETOR" && parentBranchId === undefined) {
        throw new BranchError(422, "BRANCH_RELATION_INVALID", "sector_parent_required", "SETOR requires a parent branch of kind FILIAL.");
      }
      if (parentBranchId !== undefined) {
        const parent = await this.repository.findById(tenantId, parentBranchId);
        if (kind !== "SETOR" || parent?.kind !== "FILIAL" || !this.reaches(scope, parent.id)) { // FILIAL:destino
          throw new BranchError(422, "BRANCH_RELATION_INVALID", "invalid_parent", "A sector parent must be a branch of kind FILIAL.");
        }
      }
      return;
    }

    if (!parentBranchId || !yardId) {
      throw new BranchError(422, "BRANCH_RELATION_INVALID", "uop_scope_required", "UOP requires a sector and a yard.");
    }
    const parent = await this.repository.findById(tenantId, parentBranchId);
    const yardBranchId = await this.repository.findYardBranchId(tenantId, yardId);
    const parentReached = this.reaches(scope, parent?.parentBranchId); // FILIAL:destino-unidade
    if (parent?.kind !== "SETOR" || yardBranchId === undefined || yardBranchId !== parent.parentBranchId || !parentReached) {
      throw new BranchError(422, "BRANCH_RELATION_INVALID", "uop_scope_mismatch", "UOP sector and yard must belong to the same organization scope.");
    }
    if (requireActiveYard && (await this.repository.findYardBranchId(tenantId, yardId, true)) === undefined) {
      throw new BranchError(422, "BRANCH_RELATION_INVALID", "uop_yard_inactive", "A unidade precisa de um pátio ativo.");
    }
  }
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;
}

// A filial antiga do cadastro chega do leitor como linha sintética (e traz os pátios dela), só quando nada está gravado.
function isRecordedScope(row: PersistedUserAccessScope & { readonly id?: string }): boolean {
  return !row.id?.startsWith("legacy-branch:") && !row.id?.startsWith("derived-yard:"); // FILIAL:gravado
}

function branchNotFound(): BranchError {
  return new BranchError(404, "BRANCH_NOT_FOUND", "not_found", "Branch was not found.");
}

function onlyWholeCompanyCreatesBranch(): BranchError {
  return new BranchError(403, "FORBIDDEN", "org_scope_forbidden", "Só quem vê a empresa inteira pode criar filial.");
}

const memoryRepository = new InMemoryBranchRepository();
let defaultServicePromise: Promise<BranchService> | undefined;

export function createMemoryBranchService(): BranchService {
  return new BranchService(memoryRepository);
}

export function getMemoryBranchRepositoryForTests(): InMemoryBranchRepository {
  return memoryRepository;
}

export async function createDefaultBranchService(): Promise<BranchService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryBranchService();
  }
  defaultServicePromise ??= createPrismaBranchService();
  return defaultServicePromise;
}

export function resetBranchRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaBranchService(): Promise<BranchService> {
  const { createPrismaBranchRepository } = await import("./branch-prisma.repository.js");
  const repository = await createPrismaBranchRepository();
  const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js");
  const { prisma } = await import("../../database/prisma.js");
  return new BranchService(repository, createDefaultAttachmentService, new RlsUserAccessScopeRepository(prisma)); // FILIAL:leitor
}
