import { createOpaqueToken, hashOpaqueValue } from "../auth/services/account-security.crypto.js";
import { INVITATION_TTL_MS } from "../auth/services/account-security.service.js";
import { buildAuthorityAccessLinkMessage, type AuthorityAccessLinkDelivery } from "./authority-access-link.delivery.js";
import type { AuthorityAccessLinkRepository } from "./authority-access-link.repository.js";
import type { AuthorityCredential } from "./authority-credential.types.js";

// Prazo do link: o mesmo do convite do usuário do sistema (P-CRED-2).
export const AUTHORITY_ACCESS_LINK_TTL_MS = INVITATION_TTL_MS;

export type AccessLinkSendResult =
  | { readonly delivery: "sent"; readonly credential: AuthorityCredential }
  | { readonly delivery: "unavailable" | "failed" | "rate_limited" };

export type AuthorityAccessLinkServiceDeps = {
  readonly links: AuthorityAccessLinkRepository;
  readonly delivery: AuthorityAccessLinkDelivery;
  readonly portalUrl: string | undefined; // sem o endereço do portal não há link a mandar: vale como e-mail desligado
  readonly now?: () => number;
};

// B-CRED-AUTORIDADE-LINK — lado do CONSOLE: gera e envia o link de criar senha. O token existe só dentro de
// `issueAndSend`; vai no FRAGMENTO do endereço, que o navegador não manda ao servidor.
export class AuthorityAccessLinkService {
  constructor(private readonly deps: AuthorityAccessLinkServiceDeps) {}

  async issueAndSend(credential: AuthorityCredential, createdBy: string): Promise<AccessLinkSendResult> {
    const { links, delivery, portalUrl } = this.deps;
    if (!delivery.isAvailable() || !portalUrl || !credential.agentEmail) return { delivery: "unavailable" };
    if (!delivery.admit({ tenantId: credential.tenantId, credentialId: credential.id })) return { delivery: "rate_limited" };
    const token = createOpaqueToken();
    const expiresAt = new Date((this.deps.now ?? Date.now)() + AUTHORITY_ACCESS_LINK_TTL_MS);
    const issued = await links.issue({
      tenantId: credential.tenantId,
      credentialId: credential.id,
      tokenHash: hashOpaqueValue(token),
      expiresAt,
      createdBy,
    });
    if (!issued) return { delivery: "failed" };
    try {
      await delivery.send({
        to: credential.agentEmail,
        ...buildAuthorityAccessLinkMessage({
          agentName: credential.agentName,
          authorityName: credential.authorityName,
          username: credential.username,
          link: `${portalUrl.replace(/\/+$/, "")}/#criar-senha=${token}`,
          expiresAt,
        }),
      });
    } catch {
      // O erro do transporte pode citar o corpo da mensagem, e nele o link: não é registrado nem repassado.
      await links.revoke(credential.tenantId, issued.linkId);
      return { delivery: "failed" };
    }
    const updated = await links.markSent(credential.tenantId, credential.id, issued.linkId);
    return updated ? { delivery: "sent", credential: updated } : { delivery: "failed" };
  }

  openExpiries(tenantId: string, credentialIds: readonly string[]): Promise<ReadonlyMap<string, Date>> {
    return this.deps.links.openExpiries(tenantId, credentialIds);
  }
}
