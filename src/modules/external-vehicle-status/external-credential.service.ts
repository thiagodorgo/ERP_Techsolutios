import { randomBytes } from "node:crypto";

import { env } from "../../config/env.js";
import { hashOpaqueValue } from "../auth/services/account-security.crypto.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import {
  InMemoryExternalCredentialRepository,
  PrismaExternalCredentialRepository,
  type ExternalCredentialRepository,
} from "./external-credential.repository.js";
import type { ExternalCredentialActor } from "./external-credential.types.js";
import { parseExternalCredentialIssue, parseExternalCredentialRevokeReason } from "./external-credential.validators.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ExternalCredentialService {
  constructor(private readonly repository: ExternalCredentialRepository) {}

  async list(actor: ExternalCredentialActor) {
    await this.requireOrganizationWide(actor);
    return this.repository.list(actor.tenantId);
  }

  async issue(actor: ExternalCredentialActor, body: unknown) {
    await this.requireOrganizationWide(actor);
    const partner = parseExternalCredentialIssue(body);
    const secret = randomBytes(32).toString("base64url");
    const credential = await this.repository.create({ actor, ...partner, secretHash: hashOpaqueValue(secret) });
    if (!credential) {
      throw new CoreSaasError(409, "EXTERNAL_CREDENTIAL_CONFLICT", "external_credential_already_active", "Já existe uma credencial ativa para este CNPJ.");
    }
    return { credential, accessKey: `${credential.id}.${secret}` };
  }

  async revoke(actor: ExternalCredentialActor, credentialId: string, body: unknown) {
    await this.requireOrganizationWide(actor);
    const reason = parseExternalCredentialRevokeReason(body);
    const result = uuid.test(credentialId)
      ? await this.repository.revoke({ actor, credentialId: credentialId.toLowerCase(), reason })
      : "not_found";
    if (result === "not_found") {
      throw new CoreSaasError(404, "EXTERNAL_CREDENTIAL_NOT_FOUND", "external_credential_not_found", "Credencial de consulta externa não encontrada.");
    }
    if (result === "already_revoked") {
      throw new CoreSaasError(409, "EXTERNAL_CREDENTIAL_CONFLICT", "external_credential_already_revoked", "A credencial já foi cancelada.");
    }
    return result;
  }

  private async requireOrganizationWide(actor: ExternalCredentialActor): Promise<void> {
    const scope = await resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId }).catch(() => {
      throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "scope_reader_unavailable", "Não foi possível verificar o alcance de acesso.");
    });
    if (!scope.organizationWide) {
      throw new CoreSaasError(403, "FORBIDDEN", "org_wide_required", "Gerenciar credenciais de consulta externa exige alcance da organização inteira.");
    }
  }
}

const memoryService = new ExternalCredentialService(new InMemoryExternalCredentialRepository());
let prismaService: Promise<ExternalCredentialService> | undefined;

export async function createDefaultExternalCredentialService(): Promise<ExternalCredentialService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return memoryService;
  prismaService ??= import("../../database/prisma.js").then(({ prisma }) =>
    new ExternalCredentialService(new PrismaExternalCredentialRepository(prisma)),
  );
  return prismaService;
}
