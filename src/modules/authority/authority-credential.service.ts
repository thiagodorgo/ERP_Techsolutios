import { env } from "../../config/env.js";
import { generateInitialPassword, hashPassword, AUTHORITY_SCRYPT_PARAMS, type ScryptParams } from "./authority-password.js";
import {
  getMemoryAuthorityCredentialRepository,
  PrismaAuthorityCredentialRepository,
  type AuthorityCredentialListFilter,
  type AuthorityCredentialRepository,
} from "./authority-credential.repository.js";
import { AuthorityCredentialError, type AuthorityActorContext, type AuthorityCredential } from "./authority-credential.types.js";
import {
  parseAuthorityName,
  parseAgentFields,
  parseAuthorityUnitName,
  parseCanUploadPhotos,
  parseRequiredAgentEmail,
  parseRequiredAgentPhone,
  parseUsername,
  parseYardId,
  rejectLegacyCreateFields,
} from "./authority-credential.validators.js";
import {
  getMemoryAuthorityUnitRepository,
  PrismaAuthorityUnitRepository,
  type AuthorityUnitRepository,
  type AuthorityUnitYard,
} from "./authority-unit.repository.js";
import { AUTHORITY_UNIT_PERMISSIONS } from "./authority-unit.routes.js";
import type { AuthorityUnitScopeReader } from "./authority-unit.service.js";
import { yardNotFound } from "./authority-unit-text.js";
import type { AuthorityUnit } from "./authority-unit.types.js";
import {
  canAccessRequiredYard,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
} from "../core-saas/access-scope/user-access-scope.js";
import { createTransactionalEmailSender, emailDeliveryConfigFromEnv } from "../../infra/email/create-email-sender.js";
import { createLogger } from "../../infra/logging/logger.js";
import { createAuthorityAccessLinkDelivery } from "./authority-access-link.delivery.js";
import {
  InMemoryAuthorityAccessLinkRepository,
  PrismaAuthorityAccessLinkRepository,
  type AuthorityAccessLinkRepository,
} from "./authority-access-link.repository.js";
import { AuthorityAccessLinkService, type AccessLinkSendResult } from "./authority-access-link.service.js";

type RawRecord = Record<string, unknown>;

// O que o cadastro fez, para a auditoria. Nenhuma senha: o agente cria a dele pelo link (B-CRED-AUTORIDADE-LINK).
export type ProvisionResult = {
  readonly credential: AuthorityCredential;
  readonly delivery: "sent" | "unavailable" | "failed";
  readonly createdUnits: readonly AuthorityUnit[];
  readonly yardFilledUnitId: string | null;
};

export type AuthorityCredentialServiceOptions = {
  readonly scopeReader?: AuthorityUnitScopeReader; // sem leitor de alcance o cadastro falha fechado (503)
  readonly accessLinks?: AuthorityAccessLinkService; // sem ele, o e-mail vale como desligado
};

// Ω5P PR-18a — serviço de PROVISIONAMENTO da AuthorityCredential (console /api/v1, sob RBAC authority_credentials:
// manage). SoD: quem PROVISIONA a autoridade (tenant_admin/admins) ≠ quem OPERA o pátio (manager/operator não têm a
// permissão) ≠ a própria autoridade que faz login no portal. `scryptParams` injetável (default OWASP) para testes
// rápidos; produção usa OWASP.
export class AuthorityCredentialService {
  // `units` resolve o rótulo e o pátio da unidade no console e a exigência de pátio ativo na reativação.
  constructor(
    private readonly repository: AuthorityCredentialRepository,
    private readonly scryptParams: ScryptParams = AUTHORITY_SCRYPT_PARAMS,
    private readonly units?: AuthorityUnitRepository,
    private readonly options: AuthorityCredentialServiceOptions = {},
  ) {}

  // B-CRED-AUTORIDADE-LINK — órgão e unidade em texto, pátio do alcance do ator, telefone e e-mail obrigatórios. Todas as
  // guardas vêm antes da primeira escrita.
  async create(actor: AuthorityActorContext, body: RawRecord): Promise<ProvisionResult> {
    rejectLegacyCreateFields(body);
    const authorityName = parseAuthorityName(body.authority_name ?? body.authorityName);
    const unitName = parseAuthorityUnitName(body.authority_unit_name ?? body.authorityUnitName);
    const yardId = parseYardId(body.yard_id ?? body.yardId).toLowerCase();
    const agentFields = parseAgentFields(body);
    const agentPhone = parseRequiredAgentPhone(body.agent_phone ?? body.agentPhone);
    const agentEmail = parseRequiredAgentEmail(body.agent_email ?? body.agentEmail);
    const username = parseUsername(body.username);
    // B-LEG-M10-01p (D-DONO-1512-Q01-FOTO) — flag opcional, fail-closed: ausente/null → false. Não booleano → 400.
    const canUploadPhotos = parseCanUploadPhotos(body.can_upload_photos ?? body.canUploadPhotos) ?? false;

    const scope = await this.resolveScope(actor);
    if (!canAccessRequiredYard(scope, yardId)) throw yardNotFound();
    // Unidade é cadastro da organização: além da permissão, só o alcance de organização inteira cria ou completa uma
    // (mesma regra do cadastro de unidades, B-SEG-RECORTE-PATIO F10c).
    const mayChangeUnit = (permission: string): boolean => scope.organizationWide && (actor.permissions ?? []).includes(permission);
    const { credential, createdUnits, yardFilledUnitId } = await this.repository.provisionWithUnitText({
      tenantId: actor.tenantId,
      authorityName,
      unitName,
      yardId,
      username,
      passwordHash: await hashPassword(generateInitialPassword(), this.scryptParams),
      createdBy: actor.userId,
      registrationNumber: agentFields.registrationNumber ?? null,
      functionalCard: agentFields.functionalCard ?? null,
      agentName: agentFields.agentName ?? null,
      agentPhone,
      agentEmail,
      canUploadPhotos,
      mayCreateUnit: mayChangeUnit(AUTHORITY_UNIT_PERMISSIONS.create),
      mayUpdateUnit: mayChangeUnit(AUTHORITY_UNIT_PERMISSIONS.update),
      scope,
    });
    const sent = await this.sendLink(credential, actor.userId);
    return {
      credential: sent.delivery === "sent" ? sent.credential : credential,
      delivery: sent.delivery,
      createdUnits,
      yardFilledUnitId,
    };
  }

  // Envia de novo o link de criar senha, sempre para o e-mail gravado. A senha atual vale até a nova ser criada.
  async sendAccessLink(actor: AuthorityActorContext, id: string): Promise<AccessLinkSendResult & { readonly current: AuthorityCredential }> {
    const current = await this.get(actor, id);
    if (current.status === "REVOKED") throw this.revokedIsTerminal();
    if (current.status !== "ACTIVE") throw this.conflict("credential_not_active", "The credential is not active.");
    if (!current.agentEmail) throw this.conflict("agent_email_missing", "The credential has no agent e-mail on record.");
    return { ...(await this.sendLink(current, actor.userId)), current };
  }

  // Validade do link enviado e ainda em aberto, por credencial.
  async accessLinkExpiries(actor: AuthorityActorContext, ids: readonly string[]): Promise<ReadonlyMap<string, Date>> {
    return this.options.accessLinks && ids.length > 0 ? this.options.accessLinks.openExpiries(actor.tenantId, ids) : new Map();
  }

  // B-LEG-M09-02 — lista do console com filtros (status, authority_unit_id); ausente = tudo do tenant.
  async list(actor: AuthorityActorContext, filter?: AuthorityCredentialListFilter): Promise<readonly AuthorityCredential[]> {
    return this.repository.list(actor.tenantId, filter);
  }

  // B-LEG-M09-02 — rótulos das unidades p/ o DTO do console (id → nome), UMA leitura por lista.
  async unitNames(actor: AuthorityActorContext, unitIds: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    if (!this.units || unitIds.length === 0) return names;
    const units = await this.units.list(actor.tenantId);
    for (const unit of units) {
      if (unitIds.includes(unit.id)) names.set(unit.id, unit.name);
    }
    return names;
  }

  // J1154-G1 — o pátio de atendimento de cada unidade, para o console dizer quem está sem pátio.
  async unitYards(actor: AuthorityActorContext, unitIds: readonly string[]): Promise<ReadonlyMap<string, AuthorityUnitYard>> {
    return this.units && unitIds.length > 0 ? this.units.yardStates(actor.tenantId, unitIds) : new Map();
  }

  async get(actor: AuthorityActorContext, id: string): Promise<AuthorityCredential> {
    const credential = await this.repository.findById(actor.tenantId, id);
    if (!credential) throw this.notFound();
    return credential;
  }

  // P-CRED-3 — ninguém da empresa define nem vê a senha da autoridade: a rota fica, e responde que é só pelo link.
  async rotatePassword(actor: AuthorityActorContext, id: string): Promise<never> {
    await this.get(actor, id);
    throw this.conflict("password_by_link_only", "Passwords are created by the agent through the access link.");
  }

  async suspend(actor: AuthorityActorContext, id: string): Promise<AuthorityCredential> {
    const current = await this.repository.findById(actor.tenantId, id);
    if (!current) throw this.notFound();
    if (current.status === "REVOKED") throw this.revokedIsTerminal();
    const credential = await this.repository.updateStatus(actor.tenantId, id, "SUSPENDED");
    if (!credential) throw this.notFound();
    return credential;
  }

  async revoke(actor: AuthorityActorContext, id: string): Promise<AuthorityCredential> {
    const credential = await this.repository.updateStatus(actor.tenantId, id, "REVOKED");
    if (!credential) throw this.notFound();
    return credential;
  }

  // B-LEG-M09-02 (A-3) — reativar é o INVERSO de suspender e SÓ vale para SUSPENDED: ACTIVE já está ativa
  // (409, idempotência falsa mudaria updatedAt sem ato) e REVOKED é TERMINAL (409 — revogação não tem volta;
  // o caminho é provisionar outra credencial).
  async reactivate(actor: AuthorityActorContext, id: string): Promise<AuthorityCredential> {
    const current = await this.repository.findById(actor.tenantId, id);
    if (!current) throw this.notFound();
    if (current.status !== "SUSPENDED") {
      throw new AuthorityCredentialError(
        409,
        "AUTHORITY_CREDENTIAL_CONFLICT",
        current.status === "REVOKED" ? "revoked_is_terminal" : "already_active",
        current.status === "REVOKED"
          ? "A revoked credential cannot be reactivated."
          : "The credential is already active.",
      );
    }
    await this.requireActiveYard(actor.tenantId, current.authorityUnitId); // CHAMADO-PATIO:reativar
    const credential = await this.repository.updateStatus(actor.tenantId, id, "ACTIVE");
    if (!credential) throw this.notFound();
    return credential;
  }

  // B-LEG-M10-01p (D-DONO-1512-Q01-FOTO, rota A) — set absoluto da permissão de lançar foto. Lê o valor ANTIGO
  // antes do UPDATE para a auditoria e devolve { credential, oldValue }; o controller grava { oldValue, newValue }
  // allowlisted (nunca senha/hash/username). Inexistente ou de outro tenant → 404 uniforme.
  async setCanUploadPhotos(
    actor: AuthorityActorContext,
    id: string,
    canUploadPhotos: boolean,
  ): Promise<{ readonly credential: AuthorityCredential; readonly oldValue: boolean }> {
    const current = await this.repository.findById(actor.tenantId, id);
    if (!current) throw this.notFound();
    const credential = await this.repository.updateCanUploadPhotos(actor.tenantId, id, canUploadPhotos);
    if (!credential) throw this.notFound();
    return { credential, oldValue: current.canUploadPhotos };
  }

  // Credencial só fica ativa com unidade e pátio ativo: sem ele, o pedido de remoção do órgão seria recusado.
  private async requireActiveYard(tenantId: string, unitId: string | null): Promise<void> {
    if (!unitId || !this.units) throw this.unitRequired();
    if (!(await this.units.yardStates(tenantId, [unitId])).get(unitId)?.active) throw this.unitYardRequired();
  }

  private notFound(): AuthorityCredentialError {
    return new AuthorityCredentialError(404, "AUTHORITY_CREDENTIAL_NOT_FOUND", "not_found", "Authority credential was not found.");
  }

  private async sendLink(credential: AuthorityCredential, createdBy: string): Promise<AccessLinkSendResult> {
    return this.options.accessLinks ? this.options.accessLinks.issueAndSend(credential, createdBy) : { delivery: "unavailable" };
  }

  private async resolveScope(actor: AuthorityActorContext): Promise<EffectiveUserAccessScope> {
    const reader = this.options.scopeReader;
    if (!reader) {
      throw new AuthorityCredentialError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    return reader.readEffectiveReachForTenant ? reader.readEffectiveReachForTenant(actor.userId, actor.tenantId) : resolveActorAccessScope(reader, actor);
  }

  private unitRequired(): AuthorityCredentialError {
    return new AuthorityCredentialError(400, "AUTHORITY_UNIT_REQUIRED", "authority_unit_required", "Authority unit is required.");
  }

  private unitYardRequired(): AuthorityCredentialError {
    return new AuthorityCredentialError(400, "AUTHORITY_UNIT_YARD_REQUIRED", "authority_unit_yard_required", "Authority unit must have an active yard.");
  }

  private revokedIsTerminal(): AuthorityCredentialError {
    return this.conflict("revoked_is_terminal", "A revoked credential is terminal.");
  }

  private conflict(reason: string, message: string): AuthorityCredentialError {
    return new AuthorityCredentialError(409, "AUTHORITY_CREDENTIAL_CONFLICT", reason, message);
  }
}

// ── wiring DEFAULT (memory×prisma pelo env-gate) ───────────────────────────────────────────────────────────────
let defaultServicePromise: Promise<AuthorityCredentialService> | undefined;

function defaultAccessLinks(links: AuthorityAccessLinkRepository): AuthorityAccessLinkService {
  return new AuthorityAccessLinkService({
    links,
    delivery: createAuthorityAccessLinkDelivery(createTransactionalEmailSender(emailDeliveryConfigFromEnv(env)), createLogger()),
    portalUrl: env.AUTHORITY_PORTAL_PUBLIC_URL,
  });
}

export function createMemoryAuthorityCredentialService(scryptParams?: ScryptParams): AuthorityCredentialService {
  const repository = getMemoryAuthorityCredentialRepository();
  return new AuthorityCredentialService(repository, scryptParams, getMemoryAuthorityUnitRepository(), {
    // Em memória não há concessão persistida: o leitor devolve ORGANIZATION de forma EXPLÍCITA (nunca por ausência).
    scopeReader: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    accessLinks: defaultAccessLinks(new InMemoryAuthorityAccessLinkRepository(repository)),
  });
}

export async function createDefaultAuthorityCredentialService(): Promise<AuthorityCredentialService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryAuthorityCredentialService();
  }
  defaultServicePromise ??= (async () => {
    const [{ prisma }, { RlsUserAccessScopeRepository }] = await Promise.all([
      import("../../database/prisma.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"),
    ]);
    return new AuthorityCredentialService(
      new PrismaAuthorityCredentialRepository(prisma),
      AUTHORITY_SCRYPT_PARAMS,
      new PrismaAuthorityUnitRepository(prisma),
      {
        scopeReader: new RlsUserAccessScopeRepository(prisma),
        accessLinks: defaultAccessLinks(new PrismaAuthorityAccessLinkRepository(prisma)),
      },
    );
  })();
  return defaultServicePromise;
}

export function resetAuthorityCredentialRuntimeForTests(): void {
  getMemoryAuthorityCredentialRepository().reset();
  defaultServicePromise = undefined;
}
