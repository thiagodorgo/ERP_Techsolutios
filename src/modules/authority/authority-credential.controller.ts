import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toAuthorityCredentialDto, toAuthorityCredentialListDto } from "./authority-credential.dto.js";
import { parseCredentialListQuery, parseRequiredCanUploadPhotos } from "./authority-credential.validators.js";
import type { AuthorityCredentialService } from "./authority-credential.service.js";
import { AuthorityCredentialError, type AuthorityActorContext, type AuthorityCredential } from "./authority-credential.types.js";

export type AuthorityCredentialServiceResolver = () => Promise<AuthorityCredentialService>;

// Ω5P PR-18a — controller do PROVISIONAMENTO (console /api/v1). Toda ESCRITA é auditada pela auditoria global do
// ERP (Ω4C) com allowlist §2.8: NUNCA a senha/hash, NUNCA contadores; só estados + o id do recurso. Nenhuma
// resposta traz senha, token ou link (B-CRED-AUTORIDADE-LINK).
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
    const [unitNames, unitYards, linkExpiries] = await Promise.all([
      service.unitNames(actor, unitIds),
      service.unitYards(actor, unitIds),
      service.accessLinkExpiries(actor, credentials.map((c) => c.id)),
    ]);
    return { body: toAuthorityCredentialListDto(credentials, unitNames, unitYards, linkExpiries) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolve(request);
    const { credential, delivery, createdUnits, yardFilledUnitId } = await service.create(actor, (request.body ?? {}) as Record<string, unknown>);
    for (const unit of createdUnits) {
      await recordRequestAuditBestEffort(request, {
        action: "authority_unit.created",
        resourceType: "authority_unit",
        resourceId: unit.id,
        outcome: "success",
        severity: "info",
        metadata: { kind: unit.kind, isActive: unit.isActive },
      });
    }
    if (yardFilledUnitId) {
      await recordRequestAuditBestEffort(request, {
        action: "authority_unit.default_yard_filled",
        resourceType: "authority_unit",
        resourceId: yardFilledUnitId,
        outcome: "success",
        severity: "info",
        metadata: {},
      });
    }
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
        accessStatus: credential.accessStatus,
        delivery,
      },
    });
    return { status: 201, body: { data: await this.toDto(service, actor, credential) } };
  }

  // B-CRED-AUTORIDADE-LINK — envia (ou reenvia) o link de criar senha. A auditoria leva só { accessStatus, delivery }:
  // nunca e-mail, telefone, token ou link.
  async sendAccessLink(request: Request) {
    const [service, actor] = await this.resolve(request);
    const result = await service.sendAccessLink(actor, readRouteParam(request.params.credentialId));
    const credential = result.delivery === "sent" ? result.credential : result.current;
    await recordRequestAuditBestEffort(request, {
      action: "authority_credential.access_link_requested",
      resourceType: "authority_credential",
      resourceId: credential.id,
      outcome: result.delivery === "sent" ? "success" : "failure",
      severity: "info",
      metadata: { accessStatus: credential.accessStatus, delivery: result.delivery },
    });
    if (result.delivery === "rate_limited") {
      throw new AuthorityCredentialError(429, "ACCESS_LINK_RATE_LIMITED", "delivery_rate_limited", "The access link sending limit was reached.");
    }
    if (result.delivery !== "sent") {
      throw new AuthorityCredentialError(503, "ACCESS_LINK_DELIVERY_UNAVAILABLE", "delivery_unavailable", "The access link could not be sent.");
    }
    return { body: { data: await this.toDto(service, actor, credential) } };
  }

  async rotatePassword(request: Request): Promise<never> {
    const [service, actor] = await this.resolve(request);
    return service.rotatePassword(actor, readRouteParam(request.params.credentialId));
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
    const linkExpiresAt = (await service.accessLinkExpiries(actor, [credential.id])).get(credential.id) ?? null;
    if (!unitId) return toAuthorityCredentialDto(credential, null, null, linkExpiresAt);
    const [unitNames, unitYards] = await Promise.all([service.unitNames(actor, [unitId]), service.unitYards(actor, [unitId])]);
    return toAuthorityCredentialDto(credential, unitNames.get(unitId) ?? null, unitYards.get(unitId) ?? null, linkExpiresAt);
  }

  private async resolve(request: Request): Promise<readonly [AuthorityCredentialService, AuthorityActorContext]> {
    const context = requireTenantContext(request);
    return [await this.resolveService(), { tenantId: context.tenantId, userId: context.userId, permissions: context.permissions }] as const;
  }
}
