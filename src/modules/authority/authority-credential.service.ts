import { env } from "../../config/env.js";
import { generateInitialPassword, hashPassword, AUTHORITY_SCRYPT_PARAMS, type ScryptParams } from "./authority-password.js";
import {
  getMemoryAuthorityCredentialRepository,
  type AuthorityCredentialListFilter,
  type AuthorityCredentialRepository,
} from "./authority-credential.repository.js";
import { AuthorityCredentialError, type AuthorityActorContext, type AuthorityCredential } from "./authority-credential.types.js";
import {
  parseAuthorityName,
  parseAgentFields,
  parseCanUploadPhotos,
  parseOptionalPassword,
  parseUsername,
} from "./authority-credential.validators.js";
import {
  getMemoryAuthorityUnitRepository,
  type AuthorityUnitRepository,
  type AuthorityUnitYard,
} from "./authority-unit.repository.js";

type RawRecord = Record<string, unknown>;

// Resultado de create/rotate: a credencial + a senha em CLARO SÓ quando o serviço a GEROU (admin não definiu). A
// senha gerada é devolvida UMA vez ao admin (nunca persistida em claro; no banco só o hash scrypt).
export type ProvisionResult = {
  readonly credential: AuthorityCredential;
  readonly generatedPassword?: string;
};

// Ω5P PR-18a — serviço de PROVISIONAMENTO da AuthorityCredential (console /api/v1, sob RBAC authority_credentials:
// manage). SoD: quem PROVISIONA a autoridade (tenant_admin/admins) ≠ quem OPERA o pátio (manager/operator não têm a
// permissão) ≠ a própria autoridade que faz login no portal. `scryptParams` injetável (default OWASP) para testes
// rápidos; produção usa OWASP.
export class AuthorityCredentialService {
  // B-LEG-M09-02 — `units` valida o vínculo authority_unit_id no provisionamento (unidade inexistente ou de
  // outro tenant → 404; a FK composta tenant-first é invisível ≠ inexistente). OPCIONAL para não quebrar a
  // construção antiga (testes de 18a); o wiring default injeta o repositório de unidades do mesmo env-gate.
  constructor(
    private readonly repository: AuthorityCredentialRepository,
    private readonly scryptParams: ScryptParams = AUTHORITY_SCRYPT_PARAMS,
    private readonly units?: AuthorityUnitRepository,
  ) {}

  async create(actor: AuthorityActorContext, body: RawRecord): Promise<ProvisionResult> {
    const authorityName = parseAuthorityName(body.authority_name ?? body.authorityName);
    const username = parseUsername(body.username);
    const provided = parseOptionalPassword(body.password);
    const password = provided ?? generateInitialPassword();
    const passwordHash = await hashPassword(password, this.scryptParams);
    // B-LEG-M09-02 — campos do agente + unidade (opcionais). A unidade é validada no tenant do ator ANTES do
    // INSERT: inexistente/cross-tenant → 404 uniforme (não vira oráculo de id de outra organização).
    const agentFields = parseAgentFields(body);
    if (!agentFields.authorityUnitId) throw this.unitRequired();
    if (!this.units) throw this.unitRequired();
    const unit = await this.units.findById(actor.tenantId, agentFields.authorityUnitId);
    if (!unit) throw this.unitNotFound();
    await this.requireActiveYard(actor.tenantId, unit.id);
    // B-LEG-M10-01p (D-DONO-1512-Q01-FOTO) — flag opcional, fail-closed: ausente/null → false (o serviço grava o
    // boolean EXPLÍCITO, sem depender só do DEFAULT do banco, e a memória segue a mesma regra). Não booleano → 400.
    const canUploadPhotos = parseCanUploadPhotos(body.can_upload_photos ?? body.canUploadPhotos) ?? false;
    const credential = await this.repository.create({
      tenantId: actor.tenantId,
      authorityName,
      username,
      passwordHash,
      createdBy: actor.userId,
      registrationNumber: agentFields.registrationNumber ?? null,
      functionalCard: agentFields.functionalCard ?? null,
      agentName: agentFields.agentName ?? null,
      authorityUnitId: agentFields.authorityUnitId ?? null,
      canUploadPhotos,
    });
    return { credential, generatedPassword: provided ? undefined : password };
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

  // Rotaciona a senha (gerada aleatória OU definida pelo admin). Também ZERA o lockout (senha nova = conta
  // destravada) — é o caminho administrativo de desbloqueio.
  async rotatePassword(actor: AuthorityActorContext, id: string, body: RawRecord): Promise<ProvisionResult> {
    const provided = parseOptionalPassword(body.password);
    const password = provided ?? generateInitialPassword();
    const passwordHash = await hashPassword(password, this.scryptParams);
    const credential = await this.repository.rotatePassword(actor.tenantId, id, passwordHash);
    if (!credential) throw this.notFound();
    return { credential, generatedPassword: provided ? undefined : password };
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

  private unitNotFound(): AuthorityCredentialError {
    return new AuthorityCredentialError(404, "AUTHORITY_UNIT_NOT_FOUND", "unit_not_found", "Authority unit was not found.");
  }

  private unitRequired(): AuthorityCredentialError {
    return new AuthorityCredentialError(400, "AUTHORITY_UNIT_REQUIRED", "authority_unit_required", "Authority unit is required.");
  }

  private unitYardRequired(): AuthorityCredentialError {
    return new AuthorityCredentialError(400, "AUTHORITY_UNIT_YARD_REQUIRED", "authority_unit_yard_required", "Authority unit must have an active yard.");
  }

  private revokedIsTerminal(): AuthorityCredentialError {
    return new AuthorityCredentialError(409, "AUTHORITY_CREDENTIAL_CONFLICT", "revoked_is_terminal", "A revoked credential is terminal.");
  }
}

// ── wiring DEFAULT (memory×prisma pelo env-gate) ───────────────────────────────────────────────────────────────
let defaultServicePromise: Promise<AuthorityCredentialService> | undefined;

export function createMemoryAuthorityCredentialService(scryptParams?: ScryptParams): AuthorityCredentialService {
  return new AuthorityCredentialService(getMemoryAuthorityCredentialRepository(), scryptParams, getMemoryAuthorityUnitRepository());
}

export async function createDefaultAuthorityCredentialService(): Promise<AuthorityCredentialService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryAuthorityCredentialService();
  }
  defaultServicePromise ??= (async () => {
    const [{ createPrismaAuthorityCredentialRepository }, { createPrismaAuthorityUnitRepository }] = await Promise.all([
      import("./authority-credential.repository.js"),
      import("./authority-unit.repository.js"),
    ]);
    return new AuthorityCredentialService(
      await createPrismaAuthorityCredentialRepository(),
      AUTHORITY_SCRYPT_PARAMS,
      await createPrismaAuthorityUnitRepository(),
    );
  })();
  return defaultServicePromise;
}

export function resetAuthorityCredentialRuntimeForTests(): void {
  getMemoryAuthorityCredentialRepository().reset();
  defaultServicePromise = undefined;
}
