import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import type { ExternalCredentialService } from "./external-credential.service.js";
import type { ExternalCredential, ExternalCredentialActor } from "./external-credential.types.js";

export type ExternalCredentialServiceResolver = () => Promise<ExternalCredentialService>;

export class ExternalCredentialController {
  constructor(private readonly resolveService: ExternalCredentialServiceResolver) {}

  async list(request: Request) {
    const actor = authenticatedActor(request);
    const credentials = await (await this.resolveService()).list(actor);
    return credentials.map(toDto);
  }

  async issue(request: Request) {
    const actor = authenticatedActor(request);
    const { credential, accessKey } = await (await this.resolveService()).issue(actor, request.body);
    await recordRequestAuditBestEffort(request, {
      action: "external_consultation_credential.issued",
      resourceType: "external_consultation_credential",
      resourceId: credential.id,
      outcome: "success",
      severity: "info",
      metadata: { partnerName: credential.partnerName },
    });
    return { ...toDto(credential), accessKey };
  }

  async revoke(request: Request) {
    const actor = authenticatedActor(request);
    const credential = await (await this.resolveService()).revoke(actor, readRouteParam(request.params.credentialId), request.body);
    await recordRequestAuditBestEffort(request, {
      action: "external_consultation_credential.revoked",
      resourceType: "external_consultation_credential",
      resourceId: credential.id,
      outcome: "success",
      severity: "warning",
      metadata: { partnerName: credential.partnerName, reason: credential.revokeReason },
    });
    return toDto(credential);
  }
}

function authenticatedActor(request: Request): ExternalCredentialActor {
  if (!request.actor) {
    throw new CoreSaasError(401, "UNAUTHORIZED", "jwt_required", "Uma sessão autenticada é obrigatória.");
  }
  return { tenantId: request.actor.tenantId, userId: request.actor.userId };
}

function toDto(credential: ExternalCredential) {
  return {
    id: credential.id,
    partnerName: credential.partnerName,
    partnerCnpj: credential.partnerCnpj,
    status: credential.revokedAt ? "Cancelada" : "Ativa",
    createdAt: credential.createdAt,
    revokedAt: credential.revokedAt,
    revokeReason: credential.revokeReason,
  };
}
