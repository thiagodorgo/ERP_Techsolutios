import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toAuthorityCredentialDto, toAuthorityCredentialListDto } from "./authority-credential.dto.js";
import { parseCredentialListQuery, parseRequiredCanUploadPhotos } from "./authority-credential.validators.js";
import type { AuthorityCredentialService } from "./authority-credential.service.js";
import type { AuthorityActorContext, AuthorityCredential } from "./authority-credential.types.js";

export type AuthorityCredentialServiceResolver = () => Promise<AuthorityCredentialService>;

// Ω5P PR-18a — controller do PROVISIONAMENTO (console /api/v1). Toda ESCRITA é auditada pela auditoria global do
// ERP (Ω4C) com allowlist §2.8: NUNCA a senha/hash, NUNCA contadores; só `{status}` + o id do recurso. A senha
// gerada volta UMA vez no corpo da resposta (nunca na auditoria/log).
export class AuthorityCredentialController {
  constructor(private readonly resolveService: AuthorityCredentialServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolve(request);
    // B-LEG-M09-02 — filtros status/authority_unit_id + rótulo da unidade (T-016: a superfície do console
    // traz os campos do agente; NUNCA passwordHash — o DTO é a allowlist).
    const query = parseCredentialListQuery((request.query ?? {}) as Record<string, unknown>);
    const credentials = await service.list(actor, {
      ...(query.status ? { status: query.status as "ACTIVE" | "SUSPENDED" | "REVOKED" } : {}),
      ...(query.authorityUnitId ? { authorityUnitId: query.authorityUnitId } : {}),
    });
    const unitIds = [...new Set(credentials.map((c) => c.authorityUnitId).filter((id): id is string => id !== null))];
    const [unitNames, unitYards] = await Promise.all([service.unitNames(actor, unitIds), service.unitYards(actor, unitIds)]);
    return { body: toAuthorityCredentialListDto(credentials, unitNames, unitYards) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolve(request);
    const { credential, generatedPassword } = await service.create(actor, (request.body ?? {}) as Record<string, unknown>);
    await recordRequestAuditBestEffort(request, {
      action: "authority_credential.created",
      resourceType: "authority_credential",
      resourceId: credential.id,
      outcome: "success",
      severity: "info",
      metadata: {
        status: credential.status,
        // B-LEG-M10-01p — valor EFETIVO da flag na auditoria (allowlisted; nunca senha/hash/username).
        canUploadPhotos: credential.canUploadPhotos,
        passwordGenerated: generatedPassword !== undefined,
      },
    });
    return { status: 201, body: { data: { ...(await this.toDto(service, actor, credential)), generatedPassword: generatedPassword ?? null } } };
  }

  async rotatePassword(request: Request) {
    const [service, actor] = await this.resolve(request);
    const id = readRouteParam(request.params.credentialId);
    const { credential, generatedPassword } = await service.rotatePassword(actor, id, (request.body ?? {}) as Record<string, unknown>);
    await recordRequestAuditBestEffort(request, {
      action: "authority_credential.password_rotated",
      resourceType: "authority_credential",
      resourceId: credential.id,
      outcome: "success",
      severity: "info",
      metadata: { status: credential.status, passwordGenerated: generatedPassword !== undefined },
    });
    return { body: { data: { ...(await this.toDto(service, actor, credential)), generatedPassword: generatedPassword ?? null } } };
  }

  async suspend(request: Request) {
    const [service, actor] = await this.resolve(request);
    const credential = await service.suspend(actor, readRouteParam(request.params.credentialId));
    await recordRequestAuditBestEffort(request, {
      action: "authority_credential.suspended",
      resourceType: "authority_credential",
      resourceId: credential.id,
      outcome: "success",
      severity: "warning",
      metadata: { status: credential.status },
    });
    return { body: { data: await this.toDto(service, actor, credential) } };
  }

  // B-LEG-M09-02 (A-3) — reativar: SÓ SUSPENDED→ACTIVE (REVOKED é terminal → 409 no serviço).
  async reactivate(request: Request) {
    const [service, actor] = await this.resolve(request);
    const credential = await service.reactivate(actor, readRouteParam(request.params.credentialId));
    await recordRequestAuditBestEffort(request, {
      action: "authority_credential.reactivated",
      resourceType: "authority_credential",
      resourceId: credential.id,
      outcome: "success",
      severity: "info",
      metadata: { status: credential.status },
    });
    return { body: { data: await this.toDto(service, actor, credential) } };
  }

  async revoke(request: Request) {
    const [service, actor] = await this.resolve(request);
    const credential = await service.revoke(actor, readRouteParam(request.params.credentialId));
    await recordRequestAuditBestEffort(request, {
      action: "authority_credential.revoked",
      resourceType: "authority_credential",
      resourceId: credential.id,
      outcome: "success",
      severity: "warning",
      metadata: { status: credential.status },
    });
    return { body: { data: await this.toDto(service, actor, credential) } };
  }

  // B-LEG-M10-01p (D-DONO-1512-Q01-FOTO, rota A) — liga/desliga a permissão de lançar foto. Corpo exato
  // { can_upload_photos: boolean }; não booleano/ausente → 400 (parseRequiredCanUploadPhotos). Auditoria allowlisted
  // contém SOMENTE { oldValue, newValue } — nunca senha/hash/username, nunca o valor duplicado em outro shape.
  async photoUpload(request: Request) {
    const [service, actor] = await this.resolve(request);
    const id = readRouteParam(request.params.credentialId);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const canUploadPhotos = parseRequiredCanUploadPhotos(body.can_upload_photos);
    const { credential, oldValue } = await service.setCanUploadPhotos(actor, id, canUploadPhotos);
    await recordRequestAuditBestEffort(request, {
      action: "authority_credential.photo_upload_changed",
      resourceType: "authority_credential",
      resourceId: credential.id,
      outcome: "success",
      severity: "info",
      metadata: { oldValue, newValue: canUploadPhotos },
    });
    return { body: { data: await this.toDto(service, actor, credential) } };
  }

  // B-LEG-M09-02 — DTO + rótulo da unidade (UMA resolução por resposta; unidade sem nome vira null, nunca inventado).
  private async toDto(
    service: AuthorityCredentialService,
    actor: AuthorityActorContext,
    credential: AuthorityCredential,
  ): Promise<ReturnType<typeof toAuthorityCredentialDto>> {
    const unitId = credential.authorityUnitId;
    if (!unitId) return toAuthorityCredentialDto(credential, null);
    const [unitNames, unitYards] = await Promise.all([service.unitNames(actor, [unitId]), service.unitYards(actor, [unitId])]);
    return toAuthorityCredentialDto(credential, unitNames.get(unitId) ?? null, unitYards.get(unitId) ?? null);
  }

  private async resolve(request: Request): Promise<readonly [AuthorityCredentialService, AuthorityActorContext]> {
    const context = requireTenantContext(request);
    return [await this.resolveService(), { tenantId: context.tenantId, userId: context.userId }] as const;
  }
}
